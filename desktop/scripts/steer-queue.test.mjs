import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { AcpHost } from '../bridge/acp-host.mjs'
import { DashboardStore } from '../bridge/dashboard-store.mjs'
import { MobileLink } from '../bridge/mobile-link.mjs'
import { PeerMesh } from '../bridge/peer-mesh.mjs'
import { createRpcRegistry } from '../bridge/rpc/registry.mjs'
import { sessionsRpc } from '../bridge/rpc/sessions.mjs'

const phone = { sourceDeviceId: 'phone', sourceGrantEpoch: 3 }
const pc = { sourceDeviceId: 'pc', sourceGrantEpoch: 1 }
const texts = (items) => items.map((q) => q.text)

// Use the real reservation, finalizer, queue, store and RPC handlers. Only the adapter is simulated.
async function setup(t, { mode = 'confirm_writes', origin = {}, cold = false, supported = true } = {}) {
  const previous = process.env.HSOCIAL_HOME
  const root = mkdtempSync(join(tmpdir(), 'hsocial-steer-'))
  process.env.HSOCIAL_HOME = root
  const store = new DashboardStore(() => {})
  const events = [], turns = [], injections = []
  const host = new AcpHost({ store, emitEvent: (event) => events.push(event) })
  const grants = new Map([
    ['phone', { valid: true, grant: mode, epoch: 3 }], ['pc', { valid: true, grant: 'full', epoch: 1 }],
    ['reader', { valid: true, grant: 'readonly', epoch: 1 }],
  ])
  host.attachDeviceGrantValidator((id) => grants.get(id))
  host.listAgents = async () => ({ agents: [{
    id: 'claude-code', protocol: 'acp', binary: 'test', installed: true, models: [],
    capabilities: { steering: supported ? 'supported' : 'unavailable' },
  }] })
  const accept = async (text, prompt, files) => { injections.push({ text, prompt, files }); return { status: 'accepted' } }
  host._runNativeAcpTurn = async (_session, _agent, text, _prior, _dir, _cancelled, abort, run) => {
    if (supported && !cold) run.steerer = accept
    await new Promise((finish) => {
      const turn = { text, run, finish, aborted: false }
      turns.push(turn)
      abort.push(() => { turn.aborted = true; finish() })
    })
  }
  t.after(async () => {
    await host.dispose()
    store.saveNow()
    if (previous == null) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = previous
    rmSync(root, { recursive: true, force: true })
  })
  const { sessionId } = await host.sendPrompt({ agentId: 'claude-code', text: 'initial', permissionMode: mode, ...origin })
  const session = store.getSession(sessionId)
  const send = (text, params) => host.sendPrompt({ sessionId, text, ...params })
  const queue = async (text, params) => {
    const receipt = await send(text, { ...params, followUpMode: 'queue' })
    assert.equal(receipt.queueReason, 'user_pref_queue')
    assert.ok(receipt.queued && receipt.queueId)
    return receipt.queueId
  }
  const act = (queueId, action, params) => host.queueAction({ sessionId, queueId, action, ...params })
  return { root, host, sessionId, session, turns, injections, events, grants, send, queue, act, accept, run: turns[0].run }
}

for (const mode of ['confirm_writes', 'full']) {
  test(`local ${mode} accepts phone and peer steering, then stops on participant revocation or downgrade`, async (t) => {
    const { host, sessionId, injections, run, send, turns } = await setup(t, { mode })
    assert.equal((await send('phone', phone)).steered, true)
    assert.equal((await send('hub', { ...pc, viaDeviceId: 'phone' })).steered, true)
    assert.deepEqual(texts(injections), ['phone', 'hub'])
    assert.deepEqual([...run.participatingDevices], ['phone', 'pc'])
    assert.equal(host.revokeSourceDevice('phone', mode).cancelledRuns, 0)
    assert.equal(host.revokeSourceDevice('phone', mode === 'full' ? 'confirm_writes' : null).cancelledRuns, 1)
    assert.equal(host.activeRuns.has(sessionId), false)
    assert.ok(turns[0].aborted)
  })
}

test('local steering of a phone turn, explicit preference overrides, approvals and questions', async (t) => {
  const { host, sessionId, run, send, injections } = await setup(t, { origin: phone })
  host.agentManager = { agentPrefs: () => ({ followUp: 'queue' }) }
  assert.equal((await send('default')).queueReason, 'user_pref_queue')
  assert.equal((await send('local', { followUpMode: 'steer' })).steered, true)
  assert.ok(run.participatingDevices.has('phone'))
  for (const pending of [host.pendingQuestions, host.pendingPermissions]) {
    pending.set('id', { sessionId })
    assert.equal((await send('waiting', { followUpMode: 'steer' })).queueReason, 'pending_approval')
    pending.clear()
  }
  assert.deepEqual(texts(injections), ['local'])
})

test('P0-02 rejects lower grants, a tighter hub ceiling, expired grants and unauthorized queue operations', async (t) => {
  const { send, grants, injections, queue, act, turns, session } = await setup(t, { mode: 'full' })
  grants.get('phone').grant = 'confirm_writes'
  const high = await queue('high')
  for (const source of [{ sourceDeviceId: 'reader' }, phone, { ...pc, permissionCeiling: 'confirm_writes' }]) {
    const r = await send('lower', { ...source, permissionMode: 'full' })
    assert.equal(r.queued, true)
    assert.equal(r.queueReason, 'permission_mismatch')
    await assert.rejects(act(r.queueId, 'interrupt', source), { code: 'restricted' })
    for (const action of ['front', 'steer', 'interrupt']) await assert.rejects(act(high, action, source), { code: 'restricted' })
    assert.equal((await act(r.queueId, 'steer')).reason, 'permission_mismatch')
    assert.equal(session.queuedPrompts[0].id, r.queueId)
  }
  await assert.rejects(send('stale', { ...phone, sourceGrantEpoch: 2 }), { code: 'GRANT_CHANGED' })
  await assert.rejects(send('revoked', { sourceDeviceId: 'gone' }), { code: 'DEVICE_REVOKED' })
  assert.equal(injections.length, 0)
  assert.equal(turns[0].aborted, false)
})

test('front, deferred, pending and successful steering retain order and publish sanitized snapshots', async (t) => {
  const { host, sessionId, session, act, queue, events, run, accept } = await setup(t)
  const a = await queue('a'), b = await queue('b', phone), c = await queue('c')
  assert.deepEqual(texts((await act(c, 'front')).queuedPrompts), ['c', 'a', 'b'])
  run.steerer = async () => ({ status: 'deferred' })
  const fallback = await act(b, 'steer', pc)
  assert.ok(fallback.promoted && !fallback.steered)
  assert.equal(fallback.reason, 'steerer_deferred')
  assert.deepEqual(texts(fallback.queuedPrompts), ['b', 'c', 'a'])
  assert.equal(fallback.queuedPrompts[0].sourceDeviceId, undefined)
  assert.equal(run.participatingDevices.size, 0)
  host.pendingQuestions.set('ask', { sessionId })
  assert.equal((await act(a, 'steer')).reason, 'pending_approval')
  host.pendingQuestions.clear()
  run.steerer = accept
  const success = await act(b, 'steer', pc)
  assert.equal(success.steered, true)
  assert.deepEqual(texts(success.queuedPrompts), ['a', 'c'])
  assert.deepEqual([...run.participatingDevices], ['phone', 'pc'])
  await assert.rejects(act(b, 'front'), { code: 'NOT_FOUND' })
  assert.ok(events.some((e) => e.event?.type === 'queue.updated'))
  host.store.saveNow()
  assert.deepEqual(texts(new DashboardStore(() => {}).getSession(session.id).queuedPrompts), ['a', 'c'])
})

test('unsupported steering promotes once and idle steering starts the selected message', async (t) => {
  const { host, sessionId, send, queue, act, turns } = await setup(t, { supported: false })
  assert.equal((await send('first')).queueReason, 'agent_unsupported')
  const b = await queue('second', phone)
  const r = await act(b, 'steer')
  assert.ok(r.promoted && !r.steered)
  assert.equal(r.reason, 'agent_unsupported')
  assert.deepEqual(texts(r.queuedPrompts), ['second', 'first'])
  host.cancelPrompt(sessionId, { keepQueue: true })
  assert.equal((await act(b, 'steer')).started, true)
  assert.deepEqual(texts(turns), ['initial', 'second'])
  assert.equal(turns[1].run.sourceDeviceId, 'phone')
})

test('interrupt reserves a single replacement before the old finalizer runs, then drains FIFO', async (t) => {
  const { queue, act, turns } = await setup(t)
  await queue('a')
  const b = await queue('b', phone)
  await queue('c')
  const start = act(b, 'interrupt', pc)
  await assert.rejects(act(b, 'interrupt', pc), { code: 'NOT_FOUND' })
  const result = await start
  assert.ok(result.interrupted && result.started && turns[0].aborted)
  assert.deepEqual(texts(result.queuedPrompts), ['a', 'c'])
  await tick()
  assert.deepEqual(texts(turns), ['initial', 'b'])
  for (const i of [1, 2]) { turns[i].finish(); await tick() }
  assert.deepEqual(texts(turns), ['initial', 'b', 'a', 'c'])
})

test('cold start waits for adapter readiness, rechecks epoch and releases waiters on cancellation', async (t) => {
  const { host, sessionId, send, queue, act, run, accept, grants, injections } = await setup(t, { cold: true })
  const b = await queue('b')
  const direct = send('phone', phone)
  const queued = act(b, 'steer', pc)
  grants.get('phone').epoch++
  run.steerer = accept
  await assert.rejects(direct, { code: 'GRANT_CHANGED' })
  assert.equal((await queued).steered, true)
  assert.deepEqual(texts(injections), ['b'])
  run.steerer = null
  const cancelled = send('cancel me', pc)
  host.cancelPrompt(sessionId)
  assert.equal((await cancelled).cancelled, true)
})

test('revocation during submission cancels before acknowledgement', async (t) => {
  const { host, send, run, turns } = await setup(t)
  let acknowledge
  run.steerer = () => new Promise((resolve) => { acknowledge = resolve })
  const result = send('pending', phone)
  assert.equal(host.revokeSourceDevice('phone').cancelledRuns, 1)
  assert.ok(turns[0].aborted)
  acknowledge({ status: 'aborted' })
  assert.equal((await result).cancelled, true)
})

test('uncertain delivery is recoverable, never automatically re-sent, even after persistence', async (t) => {
  const { host, session, queue, act, turns, run } = await setup(t)
  const id = await queue('uncertain')
  await queue('other')
  run.steerer = async () => ({ status: 'error', error: 'internal transport details' })
  await assert.rejects(act(id, 'steer'), (e) => e.code === 'STEER_FAILED' && !e.message.includes('internal'))
  turns[0].finish()
  await tick()
  assert.deepEqual(texts(turns), ['initial', 'other'])
  host.store.saveNow()
  const [held] = new DashboardStore(() => {}).getSession(session.id).queuedPrompts
  assert.equal(held.id, id)
  assert.equal(held.deliveryUncertain, true)
})

for (const mode of ['confirm_writes', 'full']) {
  test(`MobileLink ${mode} direct and hub RPC use authenticated grants and reject readonly actions`, async (t) => {
    const { root, host, sessionId, queue, injections } = await setup(t, { mode })
    const rpc = createRpcRegistry({ target: mode === 'full' ? 'desktop' : 'daemon', modules: [sessionsRpc], context: { acpHost: host } })
    const hostId = 'a'.repeat(26)
    const mobile = { role: 'mobile', deviceId: 'phone', grant: mode }
    const reader = { role: 'mobile', deviceId: 'reader', grant: 'readonly' }
    const hubPeer = { role: 'peer', deviceId: 'pc', grant: 'full' }
    const received = []
    const target = new MobileLink({ homeDir: join(root, 'target'), subscribeEvents: () => () => {}, dispatch: (method, params) => {
      received.push(params)
      return rpc.dispatch(method, params, { remote: true })
    } })
    const hub = new MobileLink({ homeDir: join(root, 'hub'), subscribeEvents: () => () => {},
      callMeshPeer: (id, method, params) => {
        assert.equal(id, hostId)
        assert.equal(params.sourceDeviceId, 'phone')
        assert.equal(params.sourceGrantEpoch, 4)
        return target.handleMethod(hubPeer, method, params)
      },
    })
    t.after(() => { target.dispose(); hub.dispose() })
    target.identity = { hostId }
    target.devices = [mobile, reader, hubPeer]
    target.deviceGrantEpochs.set('phone', 3)
    hub.devices = [mobile, reader]
    hub.deviceGrantEpochs.set('phone', 4)
    host.attachDeviceGrantValidator((id) => target.getDeviceGrantState(id))
    const spoof = { sourceDeviceId: 'fake', sourceGrantEpoch: 99, viaDeviceId: 'other', permissionCeiling: 'full' }
    for (const proxy of [false, true]) {
      const call = (peer, method, params) => proxy
        ? hub.handleMethod(peer, 'mobile.peers.call', { hostId, method, params })
        : target.handleMethod(peer, method, params)
      const queueId = await queue('queued')
      const action = { ...spoof, expectedHostId: hostId, sessionId, queueId, action: 'steer' }
      await assert.rejects(call(reader, 'acp.queueAction', action), { code: 'restricted' })
      await assert.rejects(call(mobile, 'acp.queueAction', { ...action, expectedHostId: 'wrong' }), { code: 'invalid_target' })
      const prompt = { ...spoof, sessionId, text: 'direct', followUpMode: proxy ? 'steer' : 'invalid' }
      assert.equal((await call(mobile, 'acp.prompt', prompt)).steered, true)
      assert.equal(received.at(-1).followUpMode, proxy ? 'steer' : undefined)
      assert.equal((await call(mobile, 'acp.queueAction', action)).steered, true)
      for (const request of received.slice(-2)) {
        assert.equal(request.sourceDeviceId, proxy ? 'pc' : 'phone')
        assert.equal(request.sourceGrantEpoch, proxy ? 1 : 3)
        assert.equal(request.permissionCeiling, mode)
        assert.equal(request.viaDeviceId, proxy ? 'phone' : undefined)
      }
    }
    assert.deepEqual(texts(injections), ['direct', 'queued', 'direct', 'queued'])
  })
}

test('a steered attachment is resolved in its own inbox, rechecked on promotion and registered on the turn', async (t) => {
  const { host, sessionId, send, act, queue, run, injections } = await setup(t, { origin: phone })
  const source = { ...pc, viaDeviceId: 'phone' }
  let count = 0
  host.transfers = { check() {}, attachments: async (ids, params) => {
    assert.equal(params.sourceDeviceId, 'pc')
    assert.equal(params.sourceGrantEpoch, 1)
    assert.equal(params.viaDeviceId, 'phone')
    count++
    return ids.map((id) => ({ id, name: id, path: `/inbox/${id}` }))
  } }
  assert.equal((await send('one', { ...source, attachmentIds: ['first'] })).steered, true)
  const id = await queue('two', { ...source, attachmentIds: ['second'] })
  await assert.rejects(act(id, 'steer', { ...pc, viaDeviceId: 'sibling' }), { code: 'restricted' })
  assert.equal((await act(id, 'steer', source)).steered, true)
  assert.deepEqual([...run.attachmentIds], ['first', 'second'])
  assert.match(injections[1].prompt, /inbox\/second/)
  assert.equal(count, 3)
  const { files } = await host._handleCollabCall({ callerSessionId: sessionId, tool: 'list_attachments' })
  assert.deepEqual(files.map((f) => f.id), ['first', 'second'])
  assert.equal(count, 5)
})

test('a revoked queue origin cannot reappear after a pending steer is aborted', async (t) => {
  const { host, grants, run, queue, act, session } = await setup(t)
  const id = await queue('revoked', phone)
  let acknowledge
  run.steerer = () => new Promise((resolve) => { acknowledge = resolve })
  const result = act(id, 'steer', pc)
  grants.delete('phone')
  assert.equal(host.revokeSourceDevice('phone').cancelledRuns, 1)
  acknowledge({ status: 'aborted' })
  await assert.rejects(result, { code: 'DEVICE_REVOKED' })
  assert.equal(session.queuedPrompts.length, 0)
})

test('a failed queue action must not retry over the alternate peer route', async () => {
  const id = 'a'.repeat(26)
  const mesh = new PeerMesh({ localName: 'Hub', getInboundPeer: () => ({ generation: 2 }) })
  mesh.saved.set(id, { hostId: id, hostStatic: Buffer.alloc(32, 4) })
  mesh.connections.set(id, { state: 'connected', generation: 1, call: async () => {
    throw Object.assign(new Error('offline'), { code: 'OFFLINE' })
  } })
  let retries = 0
  mesh.callInboundPeer = async () => { retries++ }
  await assert.rejects(mesh.callPeer(id, 'acp.queueAction', { action: 'interrupt' }), { code: 'OFFLINE' })
  assert.equal(retries, 0)
  await mesh.callPeer(id, 'mobile.sessions')
  assert.equal(retries, 1)
})

test('a follow-up during listAgents follows the same reserved turn through adapter startup', async (t) => {
  const { host, sessionId, send, turns, injections } = await setup(t)
  host.cancelPrompt(sessionId)
  const catalog = await host.listAgents()
  let resume
  host.listAgents = () => new Promise((resolve) => { resume = resolve })
  const start = send('restart')
  const reserved = host.activeRuns.get(sessionId)
  assert.equal(reserved.starting, true)
  const followUp = send('right away', phone)
  resume(catalog)
  assert.equal((await start).turnId, reserved.turnId)
  assert.equal((await followUp).steered, true)
  assert.equal(turns[1].run, reserved)
  assert.deepEqual(texts(injections), ['right away'])
})

test('an unavailable adapter has a bounded startup wait and never consumes an expired queue origin', async (t) => {
  const { send, act, grants, session, injections } = await setup(t, { cold: true })
  const r = await send('late', phone)
  assert.equal(r.queueReason, 'steerer_deferred')
  grants.get('phone').epoch++
  await assert.rejects(act(r.queueId, 'steer'), { code: 'GRANT_CHANGED' })
  assert.deepEqual(texts(session.queuedPrompts), ['late'])
  assert.deepEqual(injections, [])
})

test('an approved session upgrade does not widen a turn that received a remote steer', async (t) => {
  const { host, sessionId, send, run } = await setup(t)
  assert.equal((await send('device', phone)).steered, true)
  host.updateSessionConfig({ sessionId, permissionMode: 'full' })
  assert.equal(run.permissionMode, 'confirm_writes')
  assert.equal((await send('higher')).queueReason, 'permission_mismatch')
})
