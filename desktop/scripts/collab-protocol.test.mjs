import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AcpHost } from '../bridge/acp-host.mjs'
import { DashboardStore, sanitizeSessionForStorage, summarizeSessionForIndex } from '../bridge/dashboard-store.mjs'
import { MobileLink } from '../bridge/mobile-link.mjs'
import { PeerMesh, desktopSubscriptionOwner } from '../bridge/peer-mesh.mjs'
import {
  COLLAB_ACTIONS, appendCollab, detectCollabToolAction, finishRunningCollabs, sanitizeCollabList, sanitizeCollabMeta, sanitizeRemoteOrigin,
} from '../bridge/sessions/collab.mjs'
import { digestSession, projectSessionDigest } from '../bridge/sessions/digest.mjs'
import { projectPublicEntry, sanitizeSessionForClient, summarizeOpaqueToolStep } from '../bridge/sessions/projection.mjs'

const sourceHost = { hostId: 'one', hostName: '电脑', platform: 'darwin', headless: false }
const targetHost = { hostId: 'two', hostName: '服务器', platform: 'linux', headless: true }
const sample = { id: 'clb_1', sourceHost, targetHost, action: 'start_session', direction: 'outbound',
  scope: 'device', status: 'running', role: '后端联调', startedAt: new Date().toISOString() }

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'hsocial-collab-'))
  const previous = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = home
  const events = []
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent: (e) => events.push(e) })
  t.after(async () => {
    await host.dispose()
    if (previous === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const parent = host.createSession({ title: '来源', permissionMode: 'full' })
  host.activeRuns.set(parent.id, { permissionMode: 'full', abort() {} })
  host.listAgents = async () => ({ agents: [{ id: 'codex', name: 'Codex', installed: true, binary: 'stub', defaultModel: 'demo', models: [] }] })
  host.sendPrompt = async () => ({})
  const call = (tool, args) => host._handleCollabCall({ callerSessionId: parent.id, tool, args })
  const entry = (tool) => host._upsertToolEntry(parent, { command: `mcp__workbench_agents__${tool}`, status: 'running' })
  return { host, store, parent, events, call, entry }
}

function mesh(host, callPeer) {
  const peer = { ...targetHost, name: targetHost.hostName, online: true, grant: 'full' }
  host.attachPeerMesh({
    status: () => ({ peers: [peer], localHost: { ...sourceHost, name: sourceHost.hostName } }),
    resolvePeer: (id) => id === peer.hostId ? { hostId: id, conn: { host: peer } } : null,
    listTargets: async () => ({ targets: [] }), callPeer,
  })
}

test('metadata validates enums, bounds history, removes paths, credentials and unlisted fields', () => {
  const dirty = { ...sample, prompt: 'hidden', summary: '文件 C:\\Users\\hidden name', targetTitle: '标题 /home/hidden',
    error: 'password=hidden', targetModelId: 'provider/model', role: 'x'.repeat(80),
    targets: Array(12).fill({ sessionId: 'a'.repeat(150), title: 'cookie: hidden', prompt: 'hidden' }) }
  const safe = sanitizeCollabMeta(dirty)
  assert.doesNotMatch(JSON.stringify(safe), /hidden|Users|home/)
  assert.equal(safe.role.length, 48)
  assert.equal(safe.targetModelId, 'provider/model')
  assert.equal(safe.targets.length, 8)
  assert.equal(safe.targets[0].sessionId.length, 128)
  for (const key of ['action', 'scope', 'status', 'direction', 'startedAt']) assert.equal(sanitizeCollabMeta({ ...dirty, [key]: 'invalid' }), null)
  const from = sanitizeRemoteOrigin({ ...sourceHost, agentId: 'Bearer hidden', sessionTitle: 'a'.repeat(130), hostName: 'API_KEY=hidden', extra: 'hidden' })
  assert.equal(from.sessionTitle.length, 96)
  assert.doesNotMatch(JSON.stringify(from), /hidden/)
  assert.equal(sanitizeRemoteOrigin({ hostName: 'no id' }), null)
  const list = sanitizeCollabList([sample, ...Array(45).fill({ ...sample, status: 'done' })])
  assert.equal(list.length, 40)
  assert.equal(list[0].status, 'running')
  for (const action of COLLAB_ACTIONS) assert.equal(detectCollabToolAction('', `mcp__workbench_agents__${action}`), action)
  assert.equal(detectCollabToolAction('rg start_session'), null)
  assert.equal(detectCollabToolAction('mcp__other__send_message'), null)
})

test('target state accepts only explicit response flags and survives storage and projection', () => {
  for (const invalid of [true, 'done', 1, null, {}, undefined]) {
    assert.deepEqual(sanitizeCollabMeta({ ...sample, targetStatus: invalid, timedOut: false, hasReply: 'false' }), sample)
  }
  assert.deepEqual(sanitizeCollabMeta({ ...sample, timedOut: 'true', hasReply: 0, reply: 'hidden', dispatchAccepted: 'true' }), sample)
  assert.deepEqual(sanitizeCollabMeta({ ...sample, dispatchAccepted: false }), sample)
  for (const hasReply of [false, true]) {
    const meta = { ...sample, targetStatus: 'running', timedOut: true, hasReply, dispatchAccepted: true }
    const session = { id: 's', collabs: [meta], entries: [{ kind: 'tool', collab: meta }] }
    const projected = sanitizeSessionForClient(sanitizeSessionForStorage(session))
    assert.deepEqual(projected.entries[0].collab, meta)
    assert.deepEqual(projected.collabs, [meta])
  }
})

test('Antigravity tool titles identify calls, not shell arguments, other servers or schema files', () => {
  for (const action of COLLAB_ACTIONS) {
    assert.equal(detectCollabToolAction(`MCP Tool ${action}`), action)
    assert.equal(detectCollabToolAction('call_mcp_tool', `MCP Tool ${action}`), action)
  }
  assert.equal(summarizeOpaqueToolStep('', 'MCP Tool get_session').label, '获取子智能体结果')
  assert.equal(summarizeOpaqueToolStep('MCP Tool start_session').label, '启动子智能体会话')
  assert.equal(summarizeOpaqueToolStep('MCP Tool list_targets').label, '查看在线设备')
  for (const command of ['rg start_session', 'echo workbench_agents get_session', 'mcp__other__send_message',
    'MCP Tool get_session/schema',
    'MCP Tool get_session.json', 'File /tmp/mcp/workbench_agents/get_session.json', 'read C:\\mcp\\workbench_agents\\start_session.json']) {
    assert.equal(detectCollabToolAction(command), null)
    assert.doesNotMatch(summarizeOpaqueToolStep(command).label, /子智能体/)
  }
  assert.equal(summarizeOpaqueToolStep('read', 'File /tmp/mcp/workbench_agents/get_session.json').category, 'read')
})

test('bounded history evicts completed probes before dispatches and running calls', () => {
  const start = { ...sample, status: 'done' }
  const send = { ...start, id: 'send', action: 'send_message', status: 'error' }
  const probe = { ...start, id: 'probe', action: 'get_session' }
  const running = { ...probe, id: 'active', status: 'running' }
  const list = [start, send, running, probe]
  const next = { ...probe, id: 'next', status: 'error' }
  appendCollab(list, next, 4)
  assert.deepEqual(list, [start, send, running, next])
  appendCollab(list, sample, 3)
  assert.deepEqual(list, [send, running, sample])
  appendCollab(list, { ...sample, id: 'last' }, 2)
  assert.deepEqual(list.map(item => item.id), [sample.id, 'last'])
  const history = sanitizeCollabList([start, send, ...Array(60).fill(probe)])
  assert.equal(history.length, 40)
  assert.deepEqual(history.slice(0, 2), [start, send])
})

test('tool snapshots, detail, index and fast digest agree, legacy sessions omit optional fields', () => {
  const session = { id: 's', collabs: [sample], remoteOrigin: sourceHost, entries: [{ kind: 'tool', collab: sample, _collabId: sample.id }] }
  const projected = sanitizeSessionForClient(sanitizeSessionForStorage(session))
  assert.deepEqual(projected.entries[0].collab, sample)
  assert.equal(projected.entries[0]._collabId, undefined)
  assert.deepEqual(projected.collabs, [sample])
  const digest = digestSession(projected, true)
  assert.equal(digest.line, '正在与「服务器」协作 · 后端联调')
  assert.deepEqual(digest.remoteOrigin, sourceHost)
  assert.deepEqual(projectSessionDigest(session, true, sanitizeSessionForStorage), digest)
  assert.deepEqual(summarizeSessionForIndex(session, true).activeCollab, digest.activeCollab)
  assert.equal(summarizeSessionForIndex(session, false).activeCollab, undefined)
  assert.equal(digestSession(projected, false).activeCollab, undefined)
  assert.ok(!('collabs' in sanitizeSessionForClient({ id: 'old' })))
})

test('local delegation publishes before waiting, supports both event orders and immediate watches', async (t) => {
  const { host, store, parent, events, call, entry } = setup(t)
  let id
  for (const tool of ['start_session', 'send_message', 'get_session']) {
    const early = tool !== 'get_session' && entry(tool)
    const pending = Promise.withResolvers()
    const entered = Promise.withResolvers()
    host._waitForSessionIdle = (sid) => { entered.resolve(sid); return pending.promise }
    const result = call(tool, { title: '联调', role: '开发', prompt: 'hidden', session_id: id, text: 'hidden', wait: true })
    const rec = parent.collabs.at(-1)
    assert.equal(events.at(-1).session.collabs.at(-1).status, 'running')
    const toolEntry = early || entry(tool)
    id = await entered.promise
    assert.equal(rec.scope, 'agent')
    assert.equal(rec.direction, tool === 'get_session' ? 'inbound' : 'outbound')
    assert.equal(rec.toolEntryId, toolEntry.id)
    assert.equal(toolEntry._collabId, rec.id)
    assert.equal(toolEntry.collab.targetSessionId, id)
    assert.equal(events.findLast((e) => e.sessionId === parent.id && e.session).session.entries.at(-1).collab.targetSessionId, id)
    assert.equal(store.listSessions().find((s) => s.id === parent.id).activeCollab.id, rec.id)
    pending.resolve({ timedOut: false })
    await result
    assert.equal(rec.status, 'done')
    assert.equal(rec.targetStatus, 'idle')
    assert.equal(rec.hasReply, false)
    assert.ok(!('timedOut' in rec))
    assert.deepEqual(toolEntry.collab, rec)
    assert.ok(rec.finishedAt && rec.durationMs >= 0)
    assert.equal(events.at(-1).session.collabs.at(-1).status, 'done')
  }
  host.activeRuns.set(id, { abort() {} })
  await call('watch_sessions', { session_ids: [id], prompt: 'hidden' })
  const late = entry('watch_sessions')
  assert.deepEqual(late.collab.targets, [{ sessionId: id, title: '联调', agentId: 'codex' }])
  assert.equal(late.collab.status, 'done')
  assert.doesNotMatch(JSON.stringify(parent.collabs), /hidden/)
})

test('local dispatch distinguishes background work, timeouts and collected replies', async (t) => {
  const { host, parent, call, entry } = setup(t)
  host.sendPrompt = async ({ sessionId }) => { host.activeRuns.set(sessionId, { permissionMode: 'full', abort() {} }) }
  const child = await call('start_session', { prompt: 'hidden', wait: false })
  const args = { session_id: child.session_id, text: 'hidden', wait: false }
  await call('send_message', args)
  entry('get_session')
  await call('get_session', args)
  for (const rec of parent.collabs) {
    assert.equal(rec.status, 'done')
    assert.equal(rec.targetStatus, 'running')
    assert.equal(rec.hasReply, false)
    assert.ok(!('timedOut' in rec))
  }
  host._waitForSessionIdle = async () => ({ timedOut: true })
  const check = entry('get_session')
  await call('get_session', { ...args, wait: true })
  assert.equal(check.collab.timedOut, true)
  assert.equal(check.collab.hasReply, false)
  host.activeRuns.delete(child.session_id)
  host._getSessionLatestReply = () => ({ reply: ' hidden reply ' })
  await call('get_session', args)
  assert.equal(parent.collabs.at(-1).hasReply, true)
  assert.equal(parent.collabs.at(-1).targetStatus, 'idle')
  assert.doesNotMatch(JSON.stringify(parent.collabs), /hidden/)
})

test('dispatch acceptance distinguishes refused messages from failed child work and stopping', async (t) => {
  const { host, parent, call, entry } = setup(t)
  const child = await call('start_session', { prompt: 'task', wait: false })
  assert.equal(parent.collabs.at(-1).dispatchAccepted, true)
  const args = { session_id: child.session_id, text: 'follow up' }
  host.activeRuns.set(child.session_id, { permissionMode: 'full', abort() {} })
  const refused = entry('send_message')
  await assert.rejects(call('send_message', { ...args, caller_permission_mode: 'readonly' }), /更高权限/)
  assert.ok(!('dispatchAccepted' in refused.collab))
  const missing = entry('send_message')
  await assert.rejects(call('send_message', { ...args, session_id: 'missing' }), /未找到/)
  assert.ok(!('dispatchAccepted' in missing.collab))
  const step = entry('send_message')
  host._waitForSessionIdle = async () => ({ timedOut: false })
  host._getSessionLatestReply = () => ({ error: 'child failed' })
  await call('send_message', args)
  assert.equal(step.collab.status, 'error')
  assert.equal(step.collab.dispatchAccepted, true)
  await call('stop_session', args)
  assert.equal(parent.collabs.at(-1).targetStatus, 'idle')
  assert.ok(!('dispatchAccepted' in parent.collabs.at(-1)))
  mesh(host, async () => ({ stopped: true }))
  await call('stop_session', { host: 'two', session_id: 'remote' })
  assert.equal(parent.collabs.at(-1).targetStatus, 'idle')
  assert.ok(!('dispatchAccepted' in parent.collabs.at(-1)))
})

test('remote target status uses the response, never the RPC completion state or reply body', async (t) => {
  const { host, parent, call, entry } = setup(t)
  for (const tool of ['start_session', 'send_message', 'get_session']) {
    for (const reply of [' hidden ', '  ', null, { text: 'hidden' }]) {
      const targetStatus = reply === ' hidden ' ? 'idle' : 'running'
      mesh(host, async () => ({ session_id: 'remote', status: targetStatus, timed_out: targetStatus === 'running', reply }))
      const step = entry(tool)
      await call(tool, { host: 'two', session_id: 'remote', prompt: 'hidden', text: 'hidden' })
      assert.equal(step.collab.status, 'done')
      assert.equal(step.collab.targetStatus, targetStatus)
      assert.equal(step.collab.dispatchAccepted, tool === 'get_session' ? undefined : true)
      assert.equal(step.collab.hasReply, targetStatus === 'idle')
      assert.equal(step.collab.timedOut, targetStatus === 'running' ? true : undefined)
      assert.deepEqual(step.collab, parent.collabs.at(-1))
      assert.doesNotMatch(JSON.stringify(step.collab), /hidden/)
    }
  }
})

test('peer RPC uses authenticated identity, carries correlation at creation, survives restart', async (t) => {
  const { host, store, parent, events, call, entry } = setup(t)
  const peer = { role: 'peer', deviceId: 'paired', grant: 'full' }
  const link = Object.assign(Object.create(MobileLink.prototype), {
    devices: [{ deviceId: 'paired', name: '已配对' }], deviceGrantEpochs: new Map(),
    _checkPeerEligibility: () => ({ ok: true }), _effectiveLimits: () => ({ allowPeerMesh: true }),
    listMeshPeers: () => [{ deviceId: 'paired', ...sourceHost, name: sourceHost.hostName }],
    handlePeerCollab: (payload) => host._handleCollabCall(payload),
  })
  host.sendPrompt = async (payload) => {
    assert.equal(payload.text, 'hidden')
    assert.equal(payload._origin_meta, undefined)
    const digest = digestSession(events.at(-1).session, true)
    assert.equal(digest.remoteOrigin.collabId, parent.collabs.at(-1).id)
    assert.equal(parent.collabs.at(-1).status, 'running')
    return {}
  }
  mesh(host, async (id, method, params) => {
    assert.equal(method, 'peer.collab')
    const meta = params.args._origin_meta
    assert.deepEqual(meta, { session_id: parent.id, session_title: parent.title, agent_id: 'codex', collab_id: parent.collabs[0].id })
    Object.assign(meta, { hostId: 'spoof', hostName: 'spoof', platform: 'spoof', headless: true })
    return link.handleMethod(peer, method, { tool: params.tool, args: params.args, peerMeta: { name: 'spoof' } })
  })
  const tool = entry('start_session')
  const child = await call('start_session', { host: 'two', role: '后端', prompt: 'hidden', wait: false, _origin_meta: { hostId: 'spoof' } })
  assert.equal(tool.collab.scope, 'device')
  assert.equal(tool.collab.targetSessionId, child.session_id)
  assert.deepEqual(tool.collab.targetHost, targetHost)
  assert.deepEqual(tool.collab.sourceHost, sourceHost)
  assert.doesNotMatch(JSON.stringify(tool.collab), /hidden|spoof/)
  assert.ok(store.saveNow())
  const restored = new DashboardStore(() => {})
  const expected = { ...sourceHost, sessionId: parent.id, sessionTitle: parent.title, agentId: 'codex', collabId: tool.collab.id }
  assert.deepEqual(restored.getSession(child.session_id).remoteOrigin, expected)
  const digest = digestSession(restored.getSession(child.session_id), false)
  assert.ok(!('parentSessionId' in digest))
  assert.equal(digest.delegateRole, '后端')
  assert.equal(restored.listSessions().find((item) => item.id === child.session_id).delegateRole, '后端')
  assert.deepEqual(restored.listSessions().find((s) => s.id === child.session_id).remoteOrigin, expected)
  link.listMeshPeers = () => []
  link.handlePeerCollab = ({ peerMeta }) => peerMeta
  const fallback = await link.handleMethod(peer, 'peer.collab', { tool: 'start_session' })
  assert.equal(fallback.hostId, 'paired')
  assert.equal(fallback.name, '已配对')
})

test('cancellation wins over late RPC, crash recovery closes even unbound records', async (t) => {
  const { host, store, parent, entry, call } = setup(t)
  const pending = Promise.withResolvers()
  mesh(host, () => pending.promise)
  const tool = entry('get_session')
  const result = call('get_session', { host: 'two', session_id: 'target' })
  host.cancelPrompt(parent.id)
  pending.resolve({ session_id: 'target' })
  await result
  assert.equal(tool.collab.status, 'error')
  assert.deepEqual(parent.collabs[0], tool.collab)
  parent.collabs.push({ ...sample })
  assert.ok(store.saveNow())
  const restored = new DashboardStore(() => {}).getSession(parent.id)
  assert.equal(restored.collabs.at(-1).status, 'error')
  finishRunningCollabs(parent)
  assert.equal(parent.collabs.at(-1).status, 'done')
})

test('discovery, schedules, provider and attachment calls have bounded summaries even on failure', async (t) => {
  const { host, parent, call } = setup(t)
  mesh(host, async () => ({ jobs: [] }))
  await call('list_targets')
  assert.equal(parent.collabs.at(-1).direction, 'sync')
  await call('schedule', { action: 'list', host: 'two' })
  assert.equal(parent.collabs.at(-1).summary, '查看定时任务')
  host._connectProviderTool = async () => { throw new Error('hidden') }
  await assert.rejects(call('connect_provider', { host: 'two', agent: 'codex' }))
  assert.equal(parent.collabs.at(-1).status, 'error')
  host.activeRuns.get(parent.id).attachmentIds = new Set(['file'])
  host.transfers = { check() {}, attachments: async () => [{ name: 'C:\\hidden\\report.txt' }] }
  host._promptUserPermission = async () => 'reject'
  await assert.rejects(call('send_attachment', { host: 'two', id: 'file' }))
  assert.equal(parent.collabs.at(-1).summary, 'report.txt')
  assert.doesNotMatch(JSON.stringify(parent.collabs), /hidden/)
  const local = new PeerMesh({ homeDir: tmpdir(), localName: 'node', localHeadless: true, getLocalHostId: () => 'node-id' })
  assert.deepEqual(local.status().localHost, { name: 'node', hostId: 'node-id', platform: process.platform, headless: true })
})

test('desktop and inspector subscriptions remain independent on the same remote peer', async () => {
  const peers = new PeerMesh({ homeDir: tmpdir(), localName: 'local', getLocalHostId: () => 'one' })
  const remote = Object.assign(Object.create(MobileLink.prototype), { _checkPeerEligibility: () => ({ ok: true }) })
  const peer = { role: 'peer' }
  peers._route = peers.resolvePeer = hostId => ({ hostId })
  peers.callPeer = async (hostId, method, params) => {
    assert.equal(hostId, 'two')
    assert.equal(method, 'mobile.subscribe')
    return remote.handleMethod(peer, method, params)
  }
  const subscribe = (owner, sessionId) => peers.subscribeSession('two', sessionId, desktopSubscriptionOwner(owner))
  for (const owner of [undefined, null, 'desktop', 'phone:1', 'workflow-inspector ', ['workflow-inspector']]) {
    assert.equal(desktopSubscriptionOwner(owner), 'desktop')
  }
  await subscribe(undefined, 'main')
  await subscribe('workflow-inspector', 'detail')
  assert.deepEqual(peer.subscriptions, new Set(['main', 'detail']))
  await subscribe('phone:1', 'new-main')
  assert.deepEqual(peer.subscriptions, new Set(['new-main', 'detail']))
  await subscribe('desktop', null)
  assert.deepEqual(peer.subscriptions, new Set(['detail']))
  await subscribe('desktop', 'detail')
  await subscribe('workflow-inspector', 'another')
  assert.deepEqual(peer.subscriptions, new Set(['detail', 'another']))
  await subscribe('workflow-inspector', null)
  assert.deepEqual(peer.subscriptions, new Set(['detail']))
  await subscribe('desktop', null)
  assert.equal(peer.subscriptions.size, 0)
  assert.equal(peers.desiredSubscriptions.size, 0)
})

function subscriptionFixture() {
  const peers = new PeerMesh({ homeDir: tmpdir(), localName: 'local', getLocalHostId: () => 'one' })
  peers._route = peers.resolvePeer = hostId => ({ hostId })
  const synced = []
  peers.callPeer = async (hostId, method, params) => synced.push(params.sessionIds)
  const subscribe = (sessionId, epoch, expected = null, clientId = null) =>
    peers.subscribeSession('two', sessionId, 'workflow-inspector', false, expected, epoch, clientId)
  return { peers, synced, subscribe }
}

test('late inspector unsubscribe only releases the expected session on that peer', async () => {
  const { peers, synced } = subscriptionFixture()
  const owner = 'workflow-inspector'
  await peers.subscribeSession('two', 'A', 'desktop')
  await peers.subscribeSession('two', 'A', owner)
  await peers.subscribeSession('two', 'B', owner)
  const before = synced.length
  await peers.subscribeSession('two', null, owner, false, 'A')
  assert.deepEqual(peers.desiredSubscriptions.get('two'), new Map([
    ['A', new Set(['desktop'])], ['B', new Set([owner])],
  ]))
  assert.equal(synced.length, before)
  await peers.subscribeSession('two', null, owner, false, 'B')
  assert.deepEqual(synced.at(-1), ['A'])
  await peers.subscribeSession('two', null, owner, false, 'B')
  assert.equal(synced.length, before + 1)
})

test('subscription epochs protect A after A to B to A and reset on peer removal', async () => {
  const { peers, synced, subscribe } = subscriptionFixture()
  await subscribe('A', 1)
  await subscribe('B', 2)
  await subscribe('A', 3)
  assert.deepEqual(await subscribe(null, 1, 'A'), { applied: false, stale: true })
  await subscribe('B', 2)
  assert.deepEqual(synced, [['A'], ['B'], ['A']])
  await peers.subscribeSession('two', 'main', 'desktop', false, null, 1)
  assert.deepEqual(synced.at(-1), ['A', 'main'])
  await subscribe(null, 3, 'A')
  await subscribe('B', 2)
  assert.deepEqual(synced.at(-1), ['main'])
  peers.mutatePeers = async mutate => mutate(new Map([['two', {}]]))
  await peers.removePeer('two')
  await subscribe('A', 1)
  assert.deepEqual(synced.at(-1), ['A'])
})

test('a page reload starts a new subscription epoch without restarting the bridge', async () => {
  const { peers, synced, subscribe } = subscriptionFixture()
  await peers.subscribeSession('two', 'main', 'desktop', false, null, 8, 'client-1')
  await subscribe('A', 6, null, 'client-1')
  await subscribe('B', 1, null, 'client-2')
  assert.deepEqual(synced.at(-1), ['main', 'B'])
  assert.deepEqual(peers.desiredSubscriptions.get('two').get('B'), new Set(['workflow-inspector']))
  await subscribe('B', 2, null, 'client-2')
  const before = synced.length
  assert.deepEqual(await subscribe(null, 1, 'B', 'client-2'), { applied: false, stale: true })
  for (const invalid of ['abc', 'bad id', 'x'.repeat(65), ['client-3']]) {
    assert.deepEqual(await subscribe('A', 1, null, invalid), { applied: false, stale: true })
  }
  assert.equal(synced.length, before)
  assert.deepEqual(peers._subscriptionParams('two').sessionIds, ['main', 'B'])
})

for (const [action, sessionId, epoch, expected] of [
  ['unsubscribe', null, 7, 'A'],
  ['subscribe', 'A', 8, null],
]) {
  test(`a late ${action} from a retired page cannot displace the current subscription`, async () => {
    const { peers, synced, subscribe } = subscriptionFixture()
    await subscribe('A', 6, null, 'client-1')
    await subscribe('B', 1, null, 'client-2')
    assert.deepEqual(await subscribe(sessionId, epoch, expected, 'client-1'), { applied: false, stale: true })
    assert.deepEqual(synced, [['A'], ['B']])
    assert.deepEqual(peers.desiredSubscriptions.get('two'), new Map([['B', new Set(['workflow-inspector'])]]))
    await subscribe(null, 2, 'B', 'client-2')
    assert.deepEqual(synced.at(-1), [])
  })
}

test('retired pages are bounded per owner and forgotten on peer removal', async () => {
  const { peers, synced, subscribe } = subscriptionFixture()
  for (let index = 1; index <= 18; index++) await subscribe('A', 1, null, `client-${index}`)
  assert.deepEqual(await subscribe('B', 2, null, 'client-2'), { applied: false, stale: true })
  await peers.subscribeSession('two', 'main', 'desktop', false, null, 1, 'client-2')
  assert.deepEqual(synced.at(-1), ['A', 'main'])
  await subscribe('B', 1, null, 'client-1')
  assert.deepEqual(synced.at(-1), ['main', 'B'])
  peers.mutatePeers = async mutate => mutate(new Map([['two', {}]]))
  await peers.removePeer('two')
  await subscribe('A', 1, null, 'client-18')
  assert.deepEqual(synced.at(-1), ['A'])
})

test('a newer close clears the owner even before the matching subscribe arrives', async () => {
  for (const shared of [false, true]) {
    const { peers, synced, subscribe } = subscriptionFixture()
    if (shared) await peers.subscribeSession('two', 'A', 'desktop')
    await subscribe('A', 1, null, 'client-1')
    await subscribe(null, 4, 'B', 'client-1')
    const expected = shared ? ['A'] : []
    assert.deepEqual(synced.at(-1), expected)
    const before = synced.length
    assert.deepEqual(await subscribe('B', 3, null, 'client-1'), { applied: false, stale: true })
    assert.deepEqual(await subscribe(null, 2, 'A', 'client-1'), { applied: false, stale: true })
    assert.equal(synced.length, before)
    assert.deepEqual(peers._subscriptionParams('two').sessionIds, expected)
    if (shared) assert.deepEqual(peers.desiredSubscriptions.get('two').get('A'), new Set(['desktop']))
  }
})

test('reloaded unbound history cannot match a tool with a live turn in either order', (t) => {
  const { host, parent, entry } = setup(t)
  host.activeRuns.get(parent.id).turnId = 'old'
  host._beginCollab(parent, 'get_session', {})
  const oldTool = entry('start_session')
  finishRunningCollabs(parent)
  parent.collabs = sanitizeCollabList(parent.collabs)
  parent.entries = [{ ...oldTool }]
  host.activeRuns.get(parent.id).turnId = 'new'
  assert.equal(entry('get_session').collab, undefined)
  assert.equal(parent.collabs[0].toolEntryId, undefined)
  assert.equal(host._beginCollab(parent, 'start_session', {}).toolEntryId, undefined)
})

test('recent unbound calls and tool entries cannot match across turns in either order', (t) => {
  const { host, parent, entry } = setup(t)
  const run = host.activeRuns.get(parent.id)
  run.turnId = 'previous-turn'
  const previous = host._beginCollab(parent, 'get_session', { session_id: 'child' })
  const previousTool = entry('start_session')
  finishRunningCollabs(parent)
  host.activeRuns.set(parent.id, { ...run, turnId: 'current-turn' })
  const currentTool = entry('get_session')
  assert.equal(currentTool.collab, undefined)
  assert.equal(previous.toolEntryId, undefined)
  const current = host._beginCollab(parent, 'start_session', {})
  assert.equal(current.toolEntryId, undefined)
  assert.equal(previousTool.collab, undefined)
  assert.equal(host._beginCollab(parent, 'get_session', { session_id: 'child' }).toolEntryId, currentTool.id)
  assert.equal(entry('start_session').collab.id, current.id)
  assert.doesNotMatch(JSON.stringify([parent.collabs, parent.entries]), /previous-turn|current-turn/)
})

test('explicit external MCP names veto a workbench-looking ACP title', (t) => {
  const { host, parent } = setup(t)
  const record = host._beginCollab(parent, 'get_session', {})
  for (const update of [
    { sessionUpdate: 'tool_call', toolCallId: 'foreign-name', name: 'mcp__other__get_session' },
    { sessionUpdate: 'tool_call_update', toolCallId: 'foreign-meta', name: 'get_session',
      _meta: { claudeCode: { toolName: 'mcp__other__get_session' } } },
  ]) {
    host._handleAcpSessionUpdate(parent, { title: 'MCP Tool get_session', ...update })
    const tool = parent.entries.at(-1)
    assert.equal(tool.collab, undefined)
    assert.doesNotMatch(tool.title, /子智能体/)
  }
  assert.equal(record.toolEntryId, undefined)
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call', toolCallId: 'own', title: 'MCP Tool get_session' })
  assert.equal(record.toolEntryId, 'tool_own')
})

test('external MCP veto survives title-only updates on the same tool call', (t) => {
  const { host, parent } = setup(t)
  const title = 'MCP Tool get_session'
  const record = host._beginCollab(parent, 'get_session', {})
  for (const update of [
    { toolCallId: 'namespaced', name: 'mcp__other__get_session', title },
    { toolCallId: 'server', rawInput: { ServerName: 'other' }, title: 'MCP Tool lookup' },
  ]) {
    host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call', ...update })
    host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call_update', toolCallId: update.toolCallId, title })
    assert.equal(parent.entries.at(-1).collab, undefined)
    assert.doesNotMatch(sanitizeSessionForClient(parent).entries.at(-1).title, /子智能体/)
    assert.equal(record.toolEntryId, undefined)
  }
  assert.equal(host._beginCollab(parent, 'get_session', {}).toolEntryId, undefined)
})

test('historical MCP labels discard arguments from both public title and command', () => {
  for (const [label, command] of [
    ['MCP Tool start_session', 'MCP Tool start_session'],
    ['MCP Tool custom.lookup', 'MCP Tool custom.lookup'],
    ['mcp__workbench_agents__start_session', 'mcp__workbench_agents__start_session'],
    ['mcp__other__get_session', 'mcp__other__get_session'],
    ['workbench_agents__start_session', 'workbench_agents__start_session'],
    ['workbench_agents.start_session', 'workbench_agents__start_session'],
    ['MCP · other / lookup', 'MCP · other / lookup'],
  ]) {
    const text = `${label} {"prompt":"secret"}`
    const entry = { kind: 'tool', title: text, command: text }
    const projected = projectPublicEntry(entry)
    assert.doesNotMatch(projected.title, /secret|prompt/)
    assert.doesNotMatch(projected.command, /secret|prompt/)
    assert.equal(projected.command, command)
    if (label.includes('start_session')) assert.equal(projected.title, '启动子智能体会话')
    assert.equal(entry.command, text)
  }
})

test('historical MCP schema reads expose only the filename on every platform', () => {
  for (const root of ['/Users/x', '/C:/Users/x', '../../..', 'C:/Users/Some User']) {
    const path = `${root}/.gemini/antigravity-cli/mcp/workbench_agents/get_session.json`
    const text = `File ${root.startsWith('C:') ? path.replaceAll('/', '\\') : path}`
    const projected = projectPublicEntry({ kind: 'tool', title: text, command: text })
    assert.equal(projected.title, 'File get_session.json')
    assert.equal(projected.command, 'File get_session.json')
    assert.equal(projected.category, 'read')
  }
  for (const path of ['mcp/workbench_agents/get_session.json', 'dir/mcp/workbench_agents/get_session.json']) {
    const text = `File ${path}`
    const projected = projectPublicEntry({ kind: 'tool', title: text, command: text })
    assert.equal(projected.title, 'File get_session.json')
    assert.equal(projected.command, 'File get_session.json')
    const shell = `rg start_session ${path}`
    assert.equal(projectPublicEntry({ kind: 'tool', command: shell }).command, shell)
  }
})

for (const [label, expected, category] of [
  ['dir/mcp/server/get_session.json', 'File get_session.json', 'read'],
  ['read mcp/server/get_session.json', 'File get_session.json', 'read'],
  ['rg start_session dir/mcp/server/get_session.json', 'rg start_session dir/mcp/server/get_session.json', 'search'],
]) {
  test(`relative MCP schema projection: ${label}`, () => {
    const projected = projectPublicEntry({ kind: 'tool', title: label, command: label })
    assert.equal(projected.title, expected)
    assert.equal(projected.command, expected)
    assert.equal(projected.category, category)
  })
}

test('ACP tool titles and commands drop trailing arguments before storage and public projection', (t) => {
  const { host, parent, events } = setup(t)
  const title = 'MCP Tool start_session {"prompt":"secret"}'
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call', toolCallId: 'known', title })
  const record = host._beginCollab(parent, 'start_session', {})
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call', toolCallId: 'unknown', title: 'MCP Tool custom.lookup secret' })
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call_update', toolCallId: 'unknown',
    title: 'MCP Tool custom.lookup {"task":"secret"}', rawInput: { command: 'MCP Tool custom.lookup secret' } })
  host._upsertToolEntry(parent, { command: 'MCP Tool get_session secret' })
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call', toolCallId: 'custom', title: 'MCP Tool 检索 secret' })
  const projected = sanitizeSessionForClient(parent)
  assert.doesNotMatch(JSON.stringify([projected, sanitizeSessionForStorage(parent), events]), /secret/)
  assert.equal(record.toolEntryId, 'tool_known')
  assert.equal(projected.entries[0].title, '启动子智能体会话')
  assert.equal(projected.entries[0].command, 'workbench_agents__start_session')
  assert.equal(projected.entries[1].title, 'MCP Tool custom.lookup')
  assert.equal(projected.entries[1].command, 'MCP Tool custom.lookup')
  assert.equal(projected.entries[2].command, 'workbench_agents__get_session')
  assert.equal(projected.entries[3].command, 'MCP Tool 检索')
})

test('ACP hints match concurrent actions in either order without publishing raw inputs', (t) => {
  const { host, parent, entry } = setup(t)
  mesh(host, async () => ({}))
  const update = (toolCallId, action, rawInput, sessionUpdate = 'tool_call') => host._handleAcpSessionUpdate(parent, {
    sessionUpdate, toolCallId, name: 'call_mcp_tool', title: `MCP Tool ${action}`,
    rawInput: { ServerName: 'workbench_agents', ToolName: action, prompt: 'hidden', ...rawInput },
  })
  const first = host._beginCollab(parent, 'get_session', { session_id: 'first' })
  const second = host._beginCollab(parent, 'get_session', { session_id: 'second' })
  update('foreign', 'get_session', { ServerName: 'other', session_id: 'first' })
  assert.equal(parent.entries.at(-1).collab, undefined)
  assert.doesNotMatch(parent.entries.at(-1).title, /子智能体/)
  update('one', 'get_session', { session_id: 'first' })
  assert.equal(parent.entries.at(-1).collab?.id, first.id)
  update('other', 'get_session', { session_id: 'unrelated' })
  assert.equal(parent.entries.at(-1).collab, undefined)
  update('two', 'get_session', { ToolArgs: { session_id: 'second' } }, 'tool_call_update')
  assert.equal(parent.entries.at(-1).collab?.id, second.id)
  update('remote', 'start_session', { host: 'two', role: '测试', title: '验收' })
  update('local', 'start_session', { host: 'local', role: '测试', title: '验收' })
  update('different-role', 'start_session', { host: 'two', role: '开发', title: '验收' })
  update('different-title', 'start_session', { host: 'two', role: '测试', title: '检查' })
  const fallback = entry('start_session')
  const start = host._beginCollab(parent, 'start_session', { host: 'two', role: '测试', title: '验收' })
  assert.equal(start.toolEntryId, 'tool_remote')
  assert.equal(fallback.collab, undefined)
  assert.equal(host._beginCollab(parent, 'start_session', { role: '测试', title: '验收' }).toolEntryId, 'tool_local')
  assert.doesNotMatch(JSON.stringify(sanitizeSessionForClient(parent)), /hidden|unrelated|ServerName|rawInput/)
  assert.doesNotMatch(JSON.stringify(sanitizeSessionForStorage(parent)), /hidden|unrelated|ServerName|rawInput/)
})

test('concurrent calls bind newest first, ignore stale records, finalize with their owning turn', async (t) => {
  const { host, store, parent, entry } = setup(t)
  const pending = Promise.withResolvers()
  host._runNativeAcpTurn = () => pending.promise
  const turn = host._executeTurn(parent, { id: 'codex', protocol: 'acp' }, 'task')
  const first = host._beginCollab(parent, 'get_session', { session_id: 'first' })
  const second = host._beginCollab(parent, 'get_session', { session_id: 'second' })
  const latest = entry('get_session')
  assert.equal(latest.collab.id, second.id)
  const earlier = entry('get_session')
  assert.equal(earlier.collab.id, first.id)
  parent.collabs.push({ ...sample, startedAt: new Date(Date.now() - 121000).toISOString() })
  assert.equal(entry('start_session').collab, undefined)
  pending.resolve()
  await turn
  assert.equal(latest.collab.status, 'done')
  assert.equal(earlier.collab.status, 'done')
  assert.ok(parent.collabs.every((r) => r.status === 'done' && r.finishedAt))
  assert.equal(store.listSessions()[0].activeCollab, undefined)
})

test('history survives a clean index reload and an interrupted detail with no matching tool', (t) => {
  const { store, parent } = setup(t)
  parent.remoteOrigin = sourceHost
  parent.collabs = [{ ...sample, status: 'done' }]
  store.upsertSession(parent)
  assert.ok(store.saveNow())
  const cold = new DashboardStore(() => {})
  assert.equal(cold.repository.fromIndex, true)
  assert.deepEqual(cold.readSessionDigests()[0].remoteOrigin, sourceHost)
  assert.deepEqual(cold.getSession(parent.id).collabs, parent.collabs)
  parent.collabs.push({ ...sample, id: 'unbound' })
  store.upsertSession(parent)
  assert.ok(store.saveNow())
  const afterCrash = new DashboardStore(() => {})
  assert.equal(afterCrash.getSession(parent.id).collabs.at(-1).status, 'error')
  assert.equal(afterCrash.readSessionDigests()[0].activeCollab, undefined)
})
