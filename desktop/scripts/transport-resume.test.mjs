import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { projectPublicEventPayload } from '../bridge/agent-event-log.mjs'
import { MobileLink } from '../bridge/mobile-link.mjs'
import { decodePairingLink, deviceIdFor } from '../bridge/mobile-noise.mjs'
import { PeerConnection } from '../bridge/peer-client.mjs'
import { PeerMesh } from '../bridge/peer-mesh.mjs'
import { createRelayServer, generateRelayAccessKey } from '../bridge/relay-server.mjs'
import { DesktopHost, JSON_PACKET } from '../bridge/remote-desktop.mjs'
import { SessionEventBuffer } from '../bridge/session-event-buffer.mjs'
import { StreamMux } from '../bridge/stream-mux.mjs'

async function until(check, timeout = 4000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await sleep(15)
  }
  assert.fail('Timed out waiting for condition')
}

function fakeHelper() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} })
  return child
}

test('SessionEventBuffer coalesces streaming deltas, preserves approvals/deletes, and flags evicted gaps', () => {
  const buf = new SessionEventBuffer({
    epoch: 'ep-1',
    maxSessionEvents: 4,
    coalesceMs: 100,
  })

  // Rapid streaming deltas within coalesceMs collapse in place
  buf.recordSession({
    sessionId: 's1',
    seq: 1,
    digest: { id: 's1', running: true, tone: 'running', pending: [] },
    fullEvent: { channel: 'acp:session', sessionId: 's1', running: true, session: { id: 's1', entries: [{ id: 'a', kind: 'assistant', text: 'he' }] } },
    stateChanged: false,
    now: 1000,
  })
  buf.recordSession({
    sessionId: 's1',
    seq: 2,
    digest: { id: 's1', running: true, tone: 'running', pending: [] },
    fullEvent: { channel: 'acp:session', sessionId: 's1', running: true, session: { id: 's1', entries: [{ id: 'a', kind: 'assistant', text: 'hello' }] } },
    stateChanged: false,
    now: 1040,
  })
  // Approval state transition is NEVER coalesced
  buf.recordSession({
    sessionId: 's1',
    seq: 3,
    digest: { id: 's1', running: true, tone: 'waiting', pending: [{ id: 'p1', command: 'rm -rf' }] },
    fullEvent: { channel: 'acp:session', sessionId: 's1', running: true, session: { id: 's1', entries: [{ id: 'p1', kind: 'permission', status: 'pending' }] } },
    stateChanged: true,
    now: 1060,
  })

  const resumed = buf.resume({ sessionId: 's1', epoch: 'ep-1', afterSeq: 0, now: 1100 })
  assert.equal(resumed.requiresSnapshot, false)
  assert.equal(resumed.events.length, 2, 'coalesced streaming delta + uncoalesced approval')
  assert.equal(resumed.events[0].seq, 2)
  assert.equal(resumed.events[1].seq, 3)

  // Epoch mismatch forces snapshot fallback
  const wrongEpoch = buf.resume({ sessionId: 's1', epoch: 'old-ep', afterSeq: 1, now: 1100 })
  assert.equal(wrongEpoch.requiresSnapshot, true)

  // Eviction beyond maxSessionEvents flags requiresSnapshot for old cursors
  for (let seq = 4; seq <= 10; seq++) {
    buf.recordSession({
      sessionId: 's1',
      seq,
      digest: { id: 's1', running: false, tone: 'idle', pending: [] },
      fullEvent: { channel: 'acp:session', sessionId: 's1', running: false, session: { id: 's1', entries: [] } },
      stateChanged: true,
      now: 1200 + seq * 200,
    })
  }
  const stale = buf.resume({ sessionId: 's1', epoch: 'ep-1', afterSeq: 2, now: 4000 })
  assert.equal(stale.requiresSnapshot, true)
  const fresh = buf.resume({ sessionId: 's1', epoch: 'ep-1', afterSeq: 8, now: 4000 })
  assert.equal(fresh.requiresSnapshot, false)
  assert.deepEqual(fresh.events.map((e) => e.seq), [9, 10])

  // Deletion marker replays cleanly
  buf.recordDeleted({ sessionId: 's1', seq: 11, now: 4100 })
  const del = buf.resume({ sessionId: 's1', epoch: 'ep-1', afterSeq: 10, now: 4200 })
  assert.equal(del.deleted, true)
  assert.equal(del.events[0].channel, 'acp:session:deleted')
})

test('agent-event-log projects question.request and question.resolve payloads cleanly', () => {
  const req = projectPublicEventPayload('question.request', {
    questionId: 'q_1',
    title: '选择发布平台',
    summary: '确认目标渠道',
    status: 'pending',
    secretField: 'must-be-dropped',
  })
  assert.deepEqual(req, {
    questionId: 'q_1',
    title: '选择发布平台',
    summary: '确认目标渠道',
    status: 'pending',
  })

  const res = projectPublicEventPayload('question.resolve', {
    questionId: 'q_1',
    status: 'resolved',
    action: 'accept',
  })
  assert.deepEqual(res, {
    questionId: 'q_1',
    status: 'resolved',
    action: 'accept',
  })
})

test('MobileLink records offline events into Ring Buffer and serves mobile.resume with redaction and approval reconciliation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hsocial-resume-'))
  t.after(async () => rm(root, { recursive: true, force: true, maxRetries: 3 }))

  let emitEvent = null
  const liveSession = {
    id: 'sess_1',
    title: '弱网恢复测试',
    agentId: 'codex',
    modelId: 'gpt-5.4',
    createdAt: '2026-12-27T00:00:00.000Z',
    updatedAt: '2026-12-27T00:00:01.000Z',
    entries: [
      { id: 'e1', kind: 'assistant', at: '2026-12-27T00:00:01.000Z', text: '第一段输出' },
      { id: 'p_local', kind: 'permission', at: '2026-12-27T00:00:02.000Z', status: 'pending', localOnly: true, command: 'secret-local-cmd' },
      { id: 'q_sec', kind: 'question', at: '2026-12-27T00:00:03.000Z', status: 'resolved', questions: [{ id: 'k', kind: 'text', isSecret: true }], answers: { k: 'top-secret-val' } },
    ],
  }

  const host = new MobileLink({
    homeDir: join(root, 'host'),
    hostName: 'Host',
    lanHost: '127.0.0.1',
    lanPort: 0,
    advertiseLan: false,
    defaultRelay: '',
    dispatch: async (method, params) => {
      if (method === 'acp.getSession' && params.sessionId === 'sess_1') {
        return { session: liveSession, running: true }
      }
      return {}
    },
    subscribeEvents: (cb) => {
      emitEvent = cb
      return () => {}
    },
  })
  t.after(() => host.dispose())
  await host.init({ autoStart: true })
  await host.setEnabled({ enabled: true })

  // ZERO connected clients right now: emit events while offline!
  assert.equal(host.peers.size, 0)
  const initialSeq = host.eventSeq
  emitEvent({ channel: 'acp:session', sessionId: 'sess_1', running: true, session: liveSession })
  assert.equal(host.eventSeq, initialSeq + 1, 'eventSeq must advance even with 0 connected peers')

  // Simulate peer calling mobile.resume directly
  const fakePeer = { deviceId: 'dev_1', role: 'mobile', grant: 'confirm_writes', subscribed: null }
  const resumed = await host.handleMethod(fakePeer, 'mobile.resume', {
    sessionId: 'sess_1',
    epoch: host.getStreamEpoch(),
    afterSeq: initialSeq,
    subscribe: true,
  })
  assert.equal(fakePeer.subscribed, 'sess_1', 'subscribe: true atomically subscribes peer')
  assert.equal(resumed.requiresSnapshot, false)
  assert.equal(resumed.events.length, 1)
  // Verify localOnly redaction and secret question masking in Ring Buffer replay!
  const replayedEntries = resumed.events[0].session.entries
  assert.equal(replayedEntries[1].command, '请在执行设备上查看此操作')
  assert.equal(replayedEntries[2].answers.k, '••••••')
  assert.equal(resumed.pendingPermissions.length, 1)
  assert.equal(resumed.pendingPermissions[0].command, '请在执行设备上查看此操作')

  // Wrong epoch returns requiresSnapshot: true with inline redacted session snapshot
  const snapshotFallback = await host.handleMethod(fakePeer, 'mobile.resume', {
    sessionId: 'sess_1',
    epoch: 'stale-epoch',
    afterSeq: 0,
  })
  assert.equal(snapshotFallback.requiresSnapshot, true)
  assert.equal(snapshotFallback.session.entries[1].command, '请在执行设备上查看此操作')
  assert.equal(snapshotFallback.session.entries[2].answers.k, '••••••')
})

test('PeerConnection fast-first relay probing ignores a hung 2s relay and resolves within grace window', async () => {
  const client = new PeerConnection({
    host: {
      hostId: 'aaaaaaaaaaaaaaaaaaaaaaaaaa',
      hostStatic: Buffer.alloc(32, 1),
      relays: ['https://hung.example', 'https://fast.example'],
    },
    identity: { hostId: 'bbbbbbbbbbbbbbbbbbbbbbbbbb', staticKey: { publicKey: Buffer.alloc(32, 2) } },
    measureRelay: async (origin) => {
      if (origin === 'https://hung.example') {
        await sleep(1800)
        return null
      }
      await sleep(15)
      return 18
    },
  })
  const t0 = performance.now()
  const ranked = await client._rankRelays(['https://hung.example', 'https://fast.example'])
  const elapsed = performance.now() - t0
  assert.equal(ranked[0], 'https://fast.example')
  assert.ok(elapsed < 700, `expected fast-first relay ranking under 700ms, got ${Math.round(elapsed)}ms`)
})

test('Bidirectional heartbeat prevents 30s idle false-kick during continuous one-way output and same-device reconnect supersedes stale peer', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hsocial-hb-'))
  const accessKey = generateRelayAccessKey()
  const relay = createRelayServer({ accessKey, limits: { heartbeatMs: 10_000 } })
  const { port } = await relay.listen(0, '127.0.0.1')
  const origin = `http://127.0.0.1:${port}`

  let emitEvent = null
  const host = new MobileLink({
    homeDir: join(root, 'host'),
    hostName: 'HostHB',
    lanHost: '127.0.0.1',
    lanPort: 0,
    advertiseLan: false,
    defaultRelay: '',
    peerIdleMs: 360, // short idle window for fast deterministic test
    dispatch: async () => ({}),
    subscribeEvents: (cb) => {
      emitEvent = cb
      return () => {}
    },
  })
  const peer = new MobileLink({
    homeDir: join(root, 'peer'),
    hostName: 'PeerHB',
    lanHost: '127.0.0.1',
    lanPort: 0,
    advertiseLan: false,
    defaultRelay: '',
    dispatch: async () => ({}),
    subscribeEvents: () => () => {},
  })
  const clients = []
  t.after(async () => {
    for (const c of clients) c.dispose()
    host.dispose()
    peer.dispose()
    await relay.close()
    await Promise.all([host.saveChain, peer.saveChain])
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })

  await host.init({ autoStart: false })
  await host.setRelays([{ origin, accessKey }])
  await host.setEnabled({ enabled: true })
  await until(() => host.status().relays.every((r) => r.connection === 'online'))

  await peer.init({ autoStart: false })
  const identity = await peer.ensureIdentity()
  const pairing = decodePairingLink(host.createPairing().link)
  const c1 = new PeerConnection({
    identity,
    pairing,
    localHostId: identity.hostId,
    host: { ...pairing, addresses: [], relays: [origin] },
  })
  clients.push(c1)
  c1.start()
  const req = await until(() => host.status().requests[0])
  await host.approvePairing({ requestId: req.code, approve: true })
  await until(() => c1.snapshot().online)

  // Continuously push one-way server events past 2× peerIdleMs; bidirectional ping/pong must keep c1 alive!
  for (let i = 0; i < 8; i++) {
    emitEvent({
      channel: 'acp:session',
      sessionId: 's_stream',
      running: true,
      session: { id: 's_stream', title: 'stream', updatedAt: new Date().toISOString(), entries: [] },
    })
    await sleep(90)
  }
  assert.equal(c1.snapshot().online, true, 'healthy client must NOT be falsely kicked during one-way output')

  // Opening a second connection from the SAME deviceId atomically supersedes the first peer
  const c2 = new PeerConnection({
    identity,
    localHostId: identity.hostId,
    host: { ...pairing, addresses: [], relays: [origin] },
  })
  clients.push(c2)
  c2.start()
  await until(() => c2.snapshot().online)
  await until(() => [...host.peers].filter((p) => p.stage === 'open').length === 1)
  assert.equal([...host.peers].filter((p) => p.stage === 'open').length, 1, 'old open peer must be atomically superseded')
})

test('Cross-host DesktopHost isolates viewerKey per phone and Hub propagates transport_lost when upstream closes', async (t) => {
  // 1. Two handsets behind the same Hub deviceId do NOT replace each other when viewerKey differs
  const host = new DesktopHost({ supported: true, helper: () => fakeHelper() })
  t.after(() => host.dispose())
  let b1, b2
  const a1 = new StreamMux((id, d) => b1.receive(id, Buffer.from(d)))
  b1 = new StreamMux((id, d) => a1.receive(id, Buffer.from(d)))
  const a2 = new StreamMux((id, d) => b2.receive(id, Buffer.from(d)))
  b2 = new StreamMux((id, d) => a2.receive(id, Buffer.from(d)))

  const s1 = a1.view({})
  const s2 = a2.view({})
  host.open({ deviceId: 'hub_1', viewerKey: 'hub_1:phone_A', name: 'Phone A', mux: b1, relay: true, check: () => {} }, { streamId: s1.id })
  host.open({ deviceId: 'hub_1', viewerKey: 'hub_1:phone_B', name: 'Phone B', mux: b2, relay: true, check: () => {} }, { streamId: s2.id })
  assert.equal(host.streams.size, 2, 'two phones behind one hub must coexist without kicking each other')

  // 2. Hub _relayStream propagates ended(transport_lost) downstream when upstream drops
  const root = await mkdtemp(join(tmpdir(), 'hsocial-hub-stream-'))
  t.after(async () => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  let upstreamHandlers = null
  const hub = new MobileLink({
    homeDir: join(root, 'hub'),
    hostName: 'Hub',
    lanHost: '127.0.0.1',
    lanPort: 0,
    advertiseLan: false,
    defaultRelay: '',
    dispatch: async () => ({}),
    subscribeEvents: () => () => {},
    openMeshStream: async (_target, params, handlers) => {
      upstreamHandlers = handlers
      assert.equal(params.viewerDeviceId, 'phone_1')
      return { send() {}, close() {} }
    },
  })
  t.after(() => hub.dispose())
  hub.devices = [{ deviceId: 'phone_1', name: 'iPhone', role: 'mobile', grant: 'full', remoteControl: true }]

  let hubMux
  const phonePackets = []
  let phoneClosed = false
  const phoneMux = new StreamMux((id, d) => hubMux.receive(id, Buffer.from(d)))
  hubMux = new StreamMux((id, d) => phoneMux.receive(id, Buffer.from(d)))
  const phoneStream = phoneMux.view({
    onData: (d) => phonePackets.push(Buffer.from(d)),
    onClose: () => { phoneClosed = true },
  })
  const fakePhonePeer = { deviceId: 'phone_1', role: 'mobile', grant: 'full', mux: hubMux, transport: { kind: 'relay' } }
  await hub._relayStream(fakePhonePeer, 'aaaaaaaaaaaaaaaaaaaaaaaaaa', { streamId: phoneStream.id, quality: 'auto' })
  assert.ok(upstreamHandlers)

  // Simulate upstream target computer dropping unexpectedly
  upstreamHandlers.onClose()
  const endedRaw = phonePackets.find((p) => p[0] === JSON_PACKET)
  assert.ok(endedRaw, 'phone must receive an ended JSON packet on upstream disconnect')
  const parsed = JSON.parse(endedRaw.subarray(1).toString('utf8'))
  assert.equal(parsed.type, 'ended')
  assert.equal(parsed.code, 'transport_lost')
  // Once phone processes ended(transport_lost) it closes its view stream cleanly
  phoneStream.close()
  assert.equal(phoneClosed, true)
})

function meshFixture() {
  const id = 'a'.repeat(26)
  const inbound = { mux: new StreamMux(() => {}), generation: 3 }
  const conn = { state: 'connected', generation: 2, mux: new StreamMux(() => {}) }
  const mesh = new PeerMesh({ localName: 'Hub', getInboundPeer: () => inbound })
  mesh.saved.set(id, { hostId: id, hostStatic: Buffer.alloc(32, 4) })
  mesh.connections.set(id, conn)
  return { mesh, conn, inbound, id }
}

test('only idempotent reads retry on a still authorized route within the original budget', async () => {
  const { mesh, conn, id } = meshFixture()
  const attempts = []
  mesh.callInboundPeer = async (_, method, params, timeout) => attempts.push({ method, timeout })
  for (const code of ['TIMEOUT', 'OFFLINE']) {
    conn.call = async () => { await sleep(5); throw Object.assign(Error(), { code }) }
    for (const method of ['acp.createSession', 'acp.prompt', 'remote.desktop', 'projects.gitSwitch', 'unknown']) {
      await assert.rejects(mesh.callPeer(id, method), { code })
    }
    await mesh.callPeer(id, 'mobile.sessions', {}, 500)
  }
  assert.deepEqual(attempts.map(a => a.method), ['mobile.sessions', 'mobile.sessions'])
  assert.ok(attempts.every(a => a.timeout > 0 && a.timeout < 500))
  const pending = mesh.callPeer(id, 'mobile.sessions')
  mesh.saved.get(id).hostStatic = Buffer.alloc(32, 7)
  await assert.rejects(pending)
  assert.equal(attempts.length, 2)
})

test('desktop fallback closes the first view and allocates on the exact reverse mux', async () => {
  const { mesh, conn, inbound, id } = meshFixture()
  inbound.mux.view({})
  const received = []
  let closed = 0
  conn.call = async (_, params) => {
    assert.equal(params.streamId, 1)
    conn.mux.receive(1, 'early stale')
    throw Object.assign(Error(), { code: 'OFFLINE' })
  }
  mesh.callInboundPeer = async (_, method, params) => {
    assert.equal(method, 'remote.desktop')
    assert.equal(params.streamId, 2)
    conn.mux.receive(1, 'stale')
    inbound.mux.receive(2, 'fresh')
  }
  const stream = await mesh.openDesktop(id, {}, { onData: d => received.push(d), onClose: () => closed++ })
  assert.deepEqual(received, ['fresh'])
  assert.equal(closed, 0)
  stream.close()
  assert.equal(closed, 1)
})

test('whole-session eviction survives recreation, deletion purges history and digests obey the byte cap', () => {
  const b = new SessionEventBuffer({ epoch: 'e', maxSessions: 1 })
  for (const [seq, sessionId] of [[1, 'a'], [2, 'b'], [3, 'a']]) {
    b.recordSession({ sessionId, seq, fullEvent: { sessionId }, digest: { id: sessionId } })
    if (seq > 1) assert.equal(b.resume({ epoch: 'e', sessionId: 'a' }).requiresSnapshot, true)
  }
  b.recordDeleted({ sessionId: 'a', seq: 4 })
  assert.equal(b.sessions.has('a'), false)
  assert.equal(b.resume({ epoch: 'e', sessionId: 'a' }).deleted, true)
  const tiny = new SessionEventBuffer({ epoch: 'e', maxTotalBytes: 10 })
  tiny.recordSession({ sessionId: 'a', seq: 1, digest: { id: 'a' } })
  assert.ok(tiny.totalBytes <= 10)
  assert.equal(tiny.resume({ epoch: 'e' }).requiresSnapshot, true)
})

function testLink(t, options = {}) {
  const link = new MobileLink({ defaultRelay: '', advertiseLan: false, hostName: 'Fixture', ...options })
  link.settings.enabled = true
  link.identity = { hostId: 'h'.repeat(26), staticKey: { publicKey: Buffer.alloc(32) } }
  link.emitStatus = () => {}
  t.after(() => link.dispose())
  return link
}

test('reverse resume installs subscription before the watermark and only explicit absence deletes', async t => {
  const host = testLink(t, { dispatch: async () => { throw Error('read temporarily unavailable') } })
  const remoteStaticKey = Buffer.alloc(32, 3)
  host.devices = [{ deviceId: deviceIdFor(remoteStaticKey), role: 'peer', grant: 'full' }]
  let subscribed
  const original = host.eventBuffer.resume.bind(host.eventBuffer)
  host.eventBuffer.resume = args => { assert.equal(subscribed, 's'); return original(args) }
  const resume = () => host.handleExternalPeerRpc({ remoteStaticKey, method: 'mobile.resume',
    params: { sessionId: 's', epoch: host.streamEpoch, subscribe: true }, onSubscribed: id => { subscribed = id } })
  const failed = await resume()
  assert.equal(failed.deleted, false)
  assert.equal(failed.requiresSnapshot, true)
  host.dispatch = async () => ({ session: null, error: 'unavailable' })
  assert.equal((await resume()).deleted, false)
  host.dispatch = async () => ({ session: null })
  assert.equal((await resume()).deleted, true)
})

test('pagination exposes the covered prefix, expires idle rings and skips disabled capture', t => {
  const host = testLink(t)
  const b = new SessionEventBuffer({ epoch: 'e', ttlMs: 100 })
  for (let seq = 1; seq <= 3; seq++) b.recordSession({ sessionId: 's', seq, fullEvent: { seq }, stateChanged: true, now: seq })
  const first = b.resume({ epoch: 'e', sessionId: 's', limit: 2, now: 5 })
  assert.deepEqual([first.hasMore, first.throughSeq, first.nextCursor, first.latestSeq], [true, 2, 2, 3])
  assert.equal(b.resume({ epoch: 'e', sessionId: 's', afterSeq: first.nextCursor, now: 5 }).events[0].seq, 3)
  b.recordSession({ sessionId: 't', seq: 4, fullEvent: {}, now: 200 })
  assert.equal(b.sessions.has('s'), false)
  assert.equal(b.resume({ epoch: 'e', sessionId: 's', now: 201 }).requiresSnapshot, true)
  host.settings.enabled = false
  host.forwardEvent({ channel: 'acp:session', sessionId: 's', session: { id: 's', entries: [] } })
  assert.equal(host.eventBuffer.totalBytes, 0)
})

test('upstream loss during desktop open produces one recoverable RPC error, no duplicate ended', async t => {
  let stopped = 0
  const hub = testLink(t, { openMeshStream: async (_, params, handlers) => {
    handlers.onClose()
    handlers.onClose()
    return { send() {}, close() { stopped++; handlers.onClose() } }
  } })
  hub.devices = [{ deviceId: 'p', grant: 'full', remoteControl: true }]
  const packets = []
  const peer = { deviceId: 'p', role: 'mobile', grant: 'full', mux: new StreamMux((id, d) => packets.push(d)) }
  await assert.rejects(hub._relayStream(peer, 'host', { streamId: 1 }), { code: 'transport_lost' })
  assert.equal(stopped, 1)
  assert.deepEqual(packets, [])
})

test('late handshakes cannot evict the winner, even after the winner disconnects', async t => {
  const host = testLink(t)
  const messages = []
  const attach = () => Object.assign(host.attachPeer({ kind: 'relay', close() {} }), {
    deviceId: 'phone', channel: { sendJson: msg => messages.push(msg) },
  })
  const late = attach(), older = attach(), winning = attach()
  await host.openPeer(winning)
  await host.openPeer(older)
  assert.deepEqual([...host.peers], [late, winning])
  host.dropPeer(winning)
  await host.openPeer(late)
  assert.equal(host.peers.size, 0)
  assert.deepEqual(messages.map(m => m.reason ?? m.type), ['welcome', 'superseded', 'superseded'])
  const client = new PeerConnection({ host: { hostId: 'h', hostStatic: Buffer.alloc(32) } })
  client._onChannelMessage(messages[1], client.generation)
  assert.equal(client.terminalReason, 'superseded')
  assert.equal(client.wantsConnection, false)
})

test('hub subscriptions reference-count phones, filter details and restore the reverse route', async t => {
  const { mesh, conn, id } = meshFixture()
  const reverse = []
  mesh.callInboundPeer = async (_, method, params) => reverse.push(params.sessionIds)
  conn.call = async (_, params) => params
  mesh.emitStatus = () => {}
  const hub = testLink(t, { subscribeMeshPeer: (...args) => mesh.subscribeSession(...args) })
  const received = []
  const phone = deviceId => Object.assign(hub.attachPeer({ kind: 'relay', close() {} }), {
    stage: 'open', role: 'mobile', deviceId, channel: { sendJson: msg => received.push([deviceId, msg.event.event.sessionId]) },
  })
  const a = phone('a'), b = phone('b'), c = phone('c')
  const subscribe = (peer, sessionId) => hub.handleMethod(peer, 'mobile.peers.subscribe', { hostId: id, sessionId })
  await subscribe(a, 'first')
  await subscribe(b, 'second')
  await subscribe(c, 'first')
  assert.equal(mesh.desiredSubscriptions.get(id).get('first').size, 2)
  hub.dropPeer(c)
  assert.equal(mesh.desiredSubscriptions.get(id).get('first').size, 1)
  reverse.length = 0
  mesh.notifyInboundPeerChange(id, true)
  assert.deepEqual(reverse, [['first', 'second']])
  for (const sessionId of ['first', 'second', 'other']) hub.forwardEvent({ channel: 'peer:event', hostId: id,
    event: { channel: 'acp:session', sessionId, session: { id: sessionId } } })
  assert.deepEqual(received, [['a', 'first'], ['b', 'second']])
  hub.dropPeer(a)
  hub.dropPeer(b)
  assert.equal(mesh.desiredSubscriptions.size, 0)
})

test('healthy cached relay starts the grace window before any slow probe completes', async () => {
  const client = new PeerConnection({ host: { hostId: 'h', hostStatic: Buffer.alloc(32) }, measureRelay: async () => new Promise(() => {}) })
  client.probeCache.set('fast', { latency: 20, expires: Date.now() + 5000 })
  const ranked = await Promise.race([client._rankRelays(['slow', 'fast']), sleep(650).then(() => null)])
  assert.equal(ranked?.[0], 'fast')
})

test('control heartbeat detaches a half-open socket despite unrelated downstream traffic', async t => {
  class HalfOpen extends EventEmitter {
    readyState = 1
    addEventListener(...args) { this.on(...args) }
    send() {}
    close() {}
  }
  const link = testLink(t, { WebSocketImpl: HalfOpen })
  link.controlPingIntervalMs = 100
  link.controlPongTimeoutMs = 90
  const control = { origin: 'http://127.0.0.1:1', retryDelay: 1000 }
  link.controls.set(control.origin, control)
  link.connect(control)
  const ws = control.ws
  ws.emit('message', { data: '{"type":"ready"}' })
  await until(() => control.pingPendingAt)
  ws.emit('message', { data: '{"type":"notice"}' })
  assert.ok(control.pingPendingAt)
  await until(() => !control.ws, 500)
  assert.equal(control.keepaliveTimer, null)
  const retry = control.retryTimer
  assert.ok(retry)
  ws.emit('close', {})
  assert.equal(control.retryTimer, retry)
})

test('congestion releases native slots, waits for IDR, preserves non-video bytes and reports viewer_limit', t => {
  const helper = fakeHelper()
  const commands = [], sent = []
  helper.stdin.on('data', buf => commands.push(JSON.parse(buf)))
  const host = new DesktopHost({ supported: true, helper: () => helper })
  t.after(() => host.dispose())
  let congested = true
  const mux = new StreamMux((_, data) => sent.push(data))
  const link = { deviceId: 'phone', mux, relay: true, check() {}, isCongested: () => congested }
  host.open(link, { streamId: 1 })
  const frame = (seq, key = 0) => {
    const data = Buffer.alloc(16)
    data.writeUInt32BE(12)
    data[4] = 1
    data[5] = key
    data.writeUInt32BE(seq, 6)
    helper.stdout.write(data)
  }
  for (let i = 1; i <= 12; i++) frame(i)
  congested = false
  frame(13)
  frame(14, 1)
  frame(15)
  assert.deepEqual(sent.map(p => p.readUInt32BE(2)), [14, 15])
  assert.equal(commands.filter(c => c.op === 'ack').length, 13)
  assert.ok(commands.some(c => c.op === 'rate' && c.window < 8 && c.bitrate < 4e6))
  assert.ok(commands.some(c => c.op === 'keyframe'))
  const mobile = testLink(t)
  const peer = mobile.attachPeer({ kind: 'relay', isCongested: () => true, close() {} })
  peer.stage = 'open'
  peer.channel = { sendBytes: (_, bytes) => sent.push(bytes) }
  peer.mux.accept(10, {}).send(Buffer.from([1, 0]))
  assert.deepEqual(sent.at(-1), Buffer.from([1, 0]))
  host.helper = fakeHelper
  for (let i = 2; i <= 4; i++) host.open({ ...link, deviceId: String(i) }, { streamId: i })
  assert.throws(() => host.open({ ...link, deviceId: 'extra' }, { streamId: 5 }), { code: 'viewer_limit' })
})

test('slow LAN gets a full second dial after all relays fail, jitter stays capped', async t => {
  let attempts = 0
  t.mock.method(net, 'createConnection', () => {
    attempts++
    const sock = Object.assign(new EventEmitter(), { setNoDelay() {}, setKeepAlive() {}, destroy() { clearTimeout(timer) } })
    const timer = setTimeout(() => sock.emit('connect'), 450)
    return sock
  })
  const client = new PeerConnection({
    host: { hostId: 'h', hostStatic: Buffer.alloc(32), addresses: ['127.0.0.1:5555'], relays: ['https://dead.example'] },
    WebSocketImpl: class { constructor() { throw Error('offline') } },
  })
  t.after(() => client.dispose())
  let attached = false
  client._attachLan = ({ socket }) => { attached = true; socket.destroy() }
  client.start()
  await until(() => attached, 2500)
  assert.equal(attempts, 2)
  t.mock.method(Math, 'random', () => 0.99)
  client.failures = 10
  client._handleDrop('gone', client.generation)
  assert.equal(client.retryTimer._idleTimeout, 15_000)
})

test('reverse and direct delivery share the ring sequence and preserve question replacements', t => {
  const host = testLink(t)
  const { mesh, conn, id } = meshFixture()
  const events = []
  conn.host = { hostId: id, hostStatic: Buffer.alloc(32, 4) }
  conn.reverseSubscribed = new Set(['s'])
  conn.sendReverseEvent = event => events.push(event)
  mesh.isInboundPeerAuthorized = () => true
  mesh.nextEventSeq = event => host.nextEventSeq(event, true)
  mesh.getStreamEpoch = () => host.streamEpoch
  for (let i = 1; i <= 3; i++) {
    const event = { channel: 'acp:session', sessionId: 's', running: true,
      session: { id: 's', entries: [{ id: `q${i}`, kind: 'question', status: 'pending' }] } }
    if (i % 2) mesh.forwardReverseEvent(event)
    host.forwardEvent(event)
    if (!(i % 2)) mesh.forwardReverseEvent(event)
  }
  assert.deepEqual(events.filter(e => e.channel === 'acp:session').map(e => e.seq), [1, 2, 3])
  assert.deepEqual(events.filter(e => e.channel === 'acp:session:digest').map(e => e.seq), [1, 2, 3])
  const replay = host.eventBuffer.resume({ epoch: host.streamEpoch, sessionId: 's' })
  assert.deepEqual(replay.events.map(e => e.seq), [1, 2, 3])
  assert.equal(replay.latestSeq, 3)
})

test('generation changes during desktop open reject the stale stream even if the RPC resolves', async () => {
  const { mesh, conn, id } = meshFixture()
  let stopCount = 0
  conn.mux = new StreamMux(() => stopCount++)
  conn.call = async () => { conn.generation++ }
  await assert.rejects(mesh.openDesktop(id, {}, {}), { code: 'OFFLINE' })
  assert.equal(stopCount, 1)
})

test('eviction metadata is bounded and a forgotten gap never looks complete', () => {
  const b = new SessionEventBuffer({ epoch: 'e', maxSessions: 1, maxTotalBytes: 200 })
  for (let seq = 1; seq <= 200; seq++) {
    b.recordSession({ sessionId: `s${seq}`, seq, digest: { id: `s${seq}` }, fullEvent: { text: 'body' } })
    assert.ok(b.totalBytes <= 200)
  }
  assert.ok(b.evictedSessionWatermarks.size <= b.markerLimit)
  assert.equal(b.evictedSessionWatermarks.has('s1'), false)
  assert.equal(b.resume({ epoch: 'e', sessionId: 's1' }).requiresSnapshot, true)
  for (let seq = 201; seq <= 400; seq++) b.recordDeleted({ sessionId: `s${seq}`, seq })
  assert.ok(b.deletedSessions.size <= b.markerLimit)
  assert.equal(b.resume({ epoch: 'e', sessionId: 's201' }).requiresSnapshot, true)
  assert.equal(b.resume({ epoch: 'e', sessionId: 's400' }).deleted, true)
})

test('discarded pictures do not trip the 20s viewer ACK watchdog', t => {
  const helper = fakeHelper()
  const host = new DesktopHost({ supported: true, helper: () => helper })
  t.after(() => host.dispose())
  let tick
  t.mock.method(globalThis, 'setInterval', callback => { tick = callback; return { unref() {} } })
  let now = 10000
  t.mock.method(Date, 'now', () => now)
  const mux = new StreamMux(() => {})
  host.open({ deviceId: 'p', mux, check() {}, isCongested: () => true }, { streamId: 1 })
  const frame = Buffer.alloc(16)
  frame.writeUInt32BE(12)
  frame[4] = 1
  frame.writeUInt32BE(1, 6)
  helper.stdout.write(frame)
  now += 21000
  tick()
  assert.equal(host.streams.size, 1)
  frame[5] = 1
  frame.writeUInt32BE(2, 6)
  helper.stdout.write(frame)
  now += 21000
  tick()
  assert.equal(host.streams.size, 0, 'a forwarded frame still requires a real viewer ACK')
})
