import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createLogger, redact } from '../../dist/core/log.js'
import { classifyLiveToolActivity } from '../src/lib/tool-runtime.ts'
import { AcpHost, buildHsocialSystemPreamble, resolveCollabAgentAndModel } from '../bridge/acp-host.mjs'
import { CORE_BOT_TEMPLATES } from '../bridge/bot-manager.mjs'
import { desktopSessionsRpc } from '../bridge/rpc/desktop-sessions.mjs'
import { sessionsRpc } from '../bridge/rpc/sessions.mjs'
import { DashboardStore, sanitizeSessionForStorage, summarizeSessionForIndex } from '../bridge/dashboard-store.mjs'
import { MobileLink } from '../bridge/mobile-link.mjs'
import { PeerMesh, desktopSubscriptionOwner } from '../bridge/peer-mesh.mjs'
import {
  COLLAB_ACTIONS, appendCollab, detectCollabToolAction, finishRunningCollabs, sanitizeCollabList, sanitizeCollabMeta, sanitizeCollabTitle, sanitizeRemoteOrigin,
} from '../bridge/sessions/collab.mjs'
import { digestSession, projectSessionDigest } from '../bridge/sessions/digest.mjs'
import { formatPublicAgentError, projectPublicEntry, sanitizeSessionForClient, sanitizeStoredErrorText, summarizeOpaqueToolStep } from '../bridge/sessions/projection.mjs'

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

test('delegation guidance covers same-agent work and keeps dedicated tools and attachment rules', () => {
  for (const mode of ['readonly', 'confirm_writes', 'full']) {
    const prompt = buildHsocialSystemPreamble(mode, { desktopTools: true, projectName: 'web', projectPath: 'project/'.repeat(18) })
    assert.ok(prompt.length < 1800, `long-path preamble: ${prompt.length}`)
    const line = prompt.split('\n').find((text) => text.includes('多智能体与附件'))
    assert.ok(line.length <= 180)
    for (const term of ['同智能体', '模型', '思考档位', '跨智能体', '跨设备', 'workbench_agents', 'start_session',
      'CLI', '隐藏子代理', 'image-generator', '设备离线禁换机代跑',
      'list_attachments', 'send_attachment', 'attachment_ids', '勿泄露本机路径']) assert.ok(line.includes(term), term)
  }
  const bot = CORE_BOT_TEMPLATES.find((item) => item.id === 'assistant')
  assert.match(bot.roleMarkdown, /安排别的智能体.*同智能体.*模型.*跨智能体.*workbench_agents\.start_session/)
})

test('collaboration tools load eagerly and advertise managed same-agent dispatch', () => {
  const script = fileURLToPath(new URL('../bridge/agent-collab-mcp.mjs', import.meta.url))
  const output = execFileSync(process.execPath, [script], { input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' })
  const { tools } = JSON.parse(output).result
  for (const name of ['list_agents', 'start_session', 'get_session', 'send_message', 'stop_session']) {
    assert.equal(tools.find((tool) => tool.name === name)?._meta?.['anthropic/alwaysLoad'], true, name)
  }
  const { description } = tools.find((tool) => tool.name === 'start_session')
  for (const term of ['same agent', 'model', 'paired host', 'topology']) assert.ok(description.toLowerCase().includes(term), term)
})

const catalog = { agents: [
  { id: 'demo', name: 'Demo', installed: true, binary: 'stub', models: [
    { id: 'hydrogen', name: 'Gemini Hydrogen', efforts: ['low', 'high', 'xhigh'], defaultEffort: 'low' },
    { id: 'neon', name: 'Gemini Neon', efforts: ['medium', 'high', 'default'] },
    { id: 'opus', name: 'Claude Opus 5.6', efforts: ['high', 'max'] },
    { id: 'fixed', name: 'Fixed', efforts: [] },
  ] },
  { id: 'restricted', name: 'Restricted', installed: true, binary: 'stub', fullOnly: true, models: [{ id: 'special' }] },
] }

test('model labels accept effort suffixes without overriding explicit effort or bypassing fullOnly', () => {
  const resolve = (args) => resolveCollabAgentAndModel(catalog, { agentId: 'demo' }, args)
  for (const [model, modelId, effort] of [
    ['Gemini Hydrogen (XHigh)', 'hydrogen', 'xhigh'], ['Gemini Neon (HIGH)', 'neon', 'high'],
    ['Claude Opus 5.6 (Max)', 'opus', 'max'], ['gemini-neon(default)', 'neon', 'default'],
    ['hydro (LOW)', 'hydrogen', 'low'], ['Neon (medium)', 'neon', 'medium'],
    ['hydrogen (max)', 'hydrogen', 'low'], ['fixed (high)', 'fixed', null],
  ]) {
    const result = resolve({ model })
    assert.equal(result.modelId, modelId, model)
    assert.equal(result.effort, effort, model)
  }
  assert.equal(resolve({ agent: 'demo', model: 'hydrogen (xhigh)', effort: 'high' }).effort, 'high')
  assert.equal(resolve({ agent: 'Claude Opus 5.6 (Max)' }).effort, 'max')
  assert.equal(resolve({ model: 'special (high)' }).ok, false)
  assert.equal(resolve({ agent: 'restricted', model: 'special (high)' }).ok, true)
})

test('model shorthands bridge an isolated family version without displacing exact hits', () => {
  const models = ['neon', 'hydrogen'].map((code) => ({ id: `gemini-4-${code}`, name: `Gemini 4 ${code}`, efforts: ['high', 'xhigh'] }))
  const resolve = (model) => resolveCollabAgentAndModel({ agents: [{ ...catalog.agents[0], models }] }, { agentId: 'demo' }, { model })
  for (const name of ['Neon', 'Hydrogen']) {
    const result = resolve(`Gemini ${name} (XHigh)`)
    assert.equal(result.modelId, `gemini-4-${name.toLowerCase()}`)
    assert.equal(result.effort, 'xhigh')
  }
  models.push({ id: 'unversioned', name: 'Gemini Neon' })
  assert.equal(resolve('Gemini Neon (High)').modelId, 'unversioned')
  assert.equal(resolve('Gemini 4 Neon').modelId, 'gemini-4-neon')
  assert.equal(resolve('Gemini 5 Neon').ok, false)
})

test('versioned Gemini queries resolve unversioned catalog names and retain effort', () => {
  const models = ['Neon', 'Hydrogen'].map((name) => ({ id: name.toLowerCase(), name: `Gemini ${name}`, efforts: ['xhigh'] }))
  const agents = [{ ...catalog.agents[0], models }]
  for (const item of models) {
    const result = resolveCollabAgentAndModel({ agents }, { agentId: 'demo' }, { model: `Gemini 4 ${item.id} (XHigh)` })
    assert.equal(result.modelId, item.id)
    assert.equal(result.effort, 'xhigh')
  }
})

test('delegate RPC waits for startup, marks manual children and keeps scheduled ancestry', async (t) => {
  const { host, store, parent } = setup(t)
  const delegate = () => desktopSessionsRpc.methods['acp.delegateSession'].handler(
    { parentSessionId: parent.id, prompt: 'task' }, { acpHost: host, store })
  const pending = Promise.withResolvers()
  host.sendPrompt = () => pending.promise
  const dispatch = delegate()
  assert.equal(await Promise.race([dispatch, Promise.resolve('waiting')]), 'waiting')
  pending.resolve({ ok: true, running: true })
  const result = await dispatch
  assert.equal(result.started, true)
  assert.equal(result.session.origin, 'delegate')
  assert.ok(result.sessions.some((item) => item.id === result.session.id))
  Object.assign(parent, { origin: 'schedule', scheduleId: 'scheduled', scheduleRunId: 'run' })
  const { session: child } = await delegate()
  assert.equal(child.origin, 'schedule')
  assert.equal(child.scheduleRunId, 'run')
})

test('failed delegate startup rejects and rolls back only empty new children', async (t) => {
  const { host, store, parent } = setup(t)
  const delegate = async () => desktopSessionsRpc.methods['acp.delegateSession'].handler(
    { parentSessionId: parent.id, prompt: 'task' }, { acpHost: host, store })
  const failure = new Error('model unavailable')
  delete host.sendPrompt
  host.listAgents = async () => ({ agents: [] })
  await assert.rejects(delegate(), /未安装/)
  assert.deepEqual(store.listSessions().map((session) => session.id), [parent.id])
  for (const kind of ['empty', 'error', 'cancelled', 'user']) {
    host.sendPrompt = async ({ sessionId }) => {
      if (kind === 'cancelled') return { cancelled: true, running: false }
      if (kind !== 'empty') store.getSession(sessionId).entries.push({ kind, text: 'keep existing conversation' })
      throw failure
    }
    await assert.rejects(delegate(), kind === 'cancelled' ? /取消|启动/ : failure)
    assert.equal(store.listSessions().length, kind === 'user' ? 2 : 1)
    assert.ok(store.getSession(parent.id))
  }
})

test('archive_session is reversible and preserves conversation history and event logs across restart', async (t) => {
  const { host, store, call } = setup(t)
  const child = host.createSession({ title: 'archive me' })
  child.entries.push({ id: 'message', kind: 'assistant', text: 'preserved', at: new Date().toISOString() })
  store.upsertSession(child)
  host.eventLog.append(child.id, 'assistant.delta', { text: 'preserved' })
  const before = host.eventLog.readBatch(child.id).events
  assert.ok(before.length)
  const archive = () => call('archive_session', { session_id: child.id })
  assert.equal((await archive()).archived, true)
  assert.equal(store.getSession(child.id)?.archived, true)
  assert.ok(child.archivedAt)
  assert.equal(new DashboardStore(() => {}).getSession(child.id).entries[0].text, 'preserved')
  assert.deepEqual(host.eventLog.readBatch(child.id).events, before)
  await assert.rejects(archive(), /归档/)
  host.updateSessionConfig({ sessionId: child.id, archived: false })
  assert.equal(child.archived, undefined)
  assert.equal(child.entries[0].text, 'preserved')
})

test('archive_session never reports success for missing, pinned, running, pending or bot sessions', async (t) => {
  const { host, store, parent, call } = setup(t)
  const bot = host.createSession({ title: 'renamed bot' })
  host.attachScheduler({ botManager: { bots: [{ mainSessionId: bot.id }] } })
  const archive = (id) => call('archive_session', { session_id: id })
  await assert.rejects(archive('missing'), /未找到|归档/)
  for (const kind of ['pinned', 'running', 'permission', 'question', 'bot', 'origin']) {
    const child = kind === 'bot' ? bot : host.createSession({ title: kind, origin: kind === 'origin' ? 'bot' : 'delegate' })
    if (kind === 'pinned') child.pinned = true
    if (kind === 'running') host.activeRuns.set(child.id, { abort() {} })
    if (['permission', 'question'].includes(kind)) child.entries.push({ kind, status: 'pending' })
    store.upsertSession(child)
    await assert.rejects(archive(child.id), /归档|运行/, kind)
    assert.ok(store.getSession(child.id))
    assert.equal(child.archived, undefined)
    assert.equal(parent.collabs.at(-1).status, 'error')
  }
})

for (const failure of ['false', 'throw']) {
  test(`archive save failure (${failure}) rolls back the entire batch and rejects both RPCs without broadcasting`, async (t) => {
    const { host, store, call, parent } = setup(t)
    const first = host.createSession({ title: 'first' })
    const second = host.createSession({ title: 'second' })
    Object.assign(first, { archived: false, archivedAt: first.createdAt, pinned: false, suggestedReplies: ['继续'] })
    store.upsertSession(first)
    assert.equal(store.saveNow(), true)
    const sessionIds = [first.id, second.id]
    const archive = () => sessionsRpc.methods['acp.archiveSessions'].handler({ sessionIds }, { acpHost: host, store })
    const summaries = () => store.listSessions().filter((item) => sessionIds.includes(item.id))
    const before = structuredClone([first, second])
    const index = structuredClone(summaries())
    const broadcasts = []
    t.mock.method(host, '_broadcastSession', (session) => {
      if (sessionIds.includes(session.id)) broadcasts.push(session.id)
    })
    const save = t.mock.method(store, 'saveNow', () => {
      if (failure === 'throw') throw new Error('private storage details')
      return false
    })
    const expected = { code: 'SESSION_ARCHIVE_FAILED', message: /归档.*保存失败/ }
    try {
      assert.throws(archive, expected)
      assert.deepEqual([first, second], before)
      assert.deepEqual(summaries(), index)
      await assert.rejects(call('archive_session', { session_id: second.id }), expected)
      assert.equal(parent.collabs.at(-1).status, 'error')
      assert.doesNotMatch(JSON.stringify(parent.collabs), /private storage details/)
      assert.deepEqual(sessionIds.map((id) => store.getSession(id)), before)
      assert.deepEqual(summaries(), index)
      assert.deepEqual(broadcasts, [])
    } finally {
      save.mock.restore()
    }
    assert.equal(archive().count, 2)
    assert.deepEqual(broadcasts.sort(), sessionIds.sort())
  })
}

test('collab metadata distinguishes cleared effort from absent effort only with a valid model', () => {
  for (const native of [true, false]) {
    const record = { ...sample, native, targetModelId: 'fixed' }
    assert.equal(sanitizeCollabMeta({ ...record, targetEffort: null }).targetEffort, null)
    assert.ok(!('targetEffort' in sanitizeCollabMeta(record)))
    assert.ok(!('targetEffort' in sanitizeCollabMeta({ ...record, targetModelId: ' ', targetEffort: null })))
  }
})

test('native model updates clear stale effort in records, tool entries and projections', (t) => {
  const { host, parent } = setup(t)
  const send = (fields) => host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call_update', toolCallId: 'model', ...fields })
  send({ sessionUpdate: 'tool_call', name: 'invoke_subagent', rawInput: { Model: 'demo (High)' } })
  send({ status: 'in_progress' })
  assert.equal(parent.collabs[0].targetEffort, 'high')
  send({ input: { model: 'fixed' } })
  for (const session of [parent, sanitizeSessionForClient(parent), sanitizeSessionForStorage(parent)]) {
    for (const record of [session.collabs[0], session.entries.at(-1).collab]) {
      assert.equal(record.targetModelId, 'fixed')
      assert.equal(record.targetEffort, null)
    }
  }
  send({ rawInput: { Model: 'demo (Low)' } })
  assert.equal(parent.collabs[0].targetEffort, 'low')
  send({ rawInput: { Model: 'demo' } })
  assert.equal(parent.collabs[0].targetEffort, null)
})

test('native metadata is bounded, read-only and never carries an actionable session id', () => {
  const safe = sanitizeCollabMeta({ ...sample, native: true, targetSessionId: 'fake', targetEffort: 'a'.repeat(30), prompt: 'hidden' })
  assert.equal(safe.native, true)
  assert.equal(safe.targetSessionId, null)
  assert.equal(safe.targetEffort, undefined)
  assert.equal(sanitizeCollabMeta({ ...sample, targetEffort: 'a'.repeat(30) }).targetEffort.length, 24)
  assert.ok(!('prompt' in safe))
  for (const value of [false, 'true', 1, {}]) assert.ok(!('native' in sanitizeCollabMeta({ ...sample, native: value })))
  for (const value of [' ', null, {}]) assert.ok(!('targetEffort' in sanitizeCollabMeta({ ...sample, targetEffort: value })))
  for (const targetEffort of ['token=hidden', '/tmp/hidden', 'C:\\hidden', '../hidden', '.\\hidden', 'prompt: hidden']) {
    assert.doesNotMatch(JSON.stringify(sanitizeCollabMeta({ ...sample, targetEffort })), /hidden/)
  }
})

test('native fields reject arbitrary labels and derive titles only from safe identifiers', () => {
  const native = (fields) => sanitizeCollabMeta({ ...sample, role: undefined, native: true, targetTitle: 'hidden', ...fields })
  for (const value of ['low', 'medium', 'high', 'xhigh', 'max', 'default']) assert.equal(native({ targetEffort: value }).targetEffort, value)
  for (const value of ['inherit', 'unsupported', 'high\n', 'max value', 'token=hidden', {}]) assert.equal(native({ targetEffort: value }).targetEffort, undefined)
  for (const value of ['src/file', 'src\\file', '../hidden', 'a..b', 'a\nb', 'https://example.org', 'read private files', 'x'.repeat(49),
    ...['ts', 'js', 'mjs', 'tsx', 'json', 'txt', 'md', 'py'].map((ext) => `hidden.${ext}`)]) {
    const record = native({ role: value, targetModelId: value })
    assert.equal(record.role, undefined, value)
    assert.equal(record.targetModelId, undefined, value)
    assert.equal(record.targetTitle, undefined, value)
  }
  assert.equal(native({ role: 'x'.repeat(33) }).role, undefined)
  for (const model of ['gpt-5.4-mini', 'Claude Opus 5.6', 'Gemini 4 Neon']) {
    const record = native({ role: 'image-generator', targetModelId: model })
    assert.equal(record.targetModelId, model)
    assert.equal(record.targetTitle, record.role)
    assert.equal(record.role, 'image-generator')
  }
})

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

test('ACP native calls bind once, scrub labels and finish without creating a managed session', (t) => {
  const { host, parent, store } = setup(t)
  parent.agentId = 'antigravity'
  const send = (update) => host._handleAcpSessionUpdate(parent, { toolCallId: 'image', sessionUpdate: 'tool_call_update', ...update })
  send({ sessionUpdate: 'tool_call', name: 'invoke_subagent', title: 'invoke_subagent: hidden', rawInput: {
    TypeName: 'image-generator', Model: 'Gemini Hydrogen (XHigh)', Prompt: 'hidden', prompt: 'hidden', session_id: 'hidden',
  } })
  const step = parent.entries.at(-1)
  const record = parent.collabs?.[0]
  assert.ok(record?.native)
  assert.deepEqual(record, { id: record.id, startedAt: record.startedAt, sourceHost: record.sourceHost,
    scope: 'agent', action: 'start_session', direction: 'outbound', native: true, dispatchAccepted: true,
    sourceAgentId: parent.agentId, targetAgentId: parent.agentId, targetSessionId: null, toolEntryId: step.id,
    targetModelId: 'Gemini Hydrogen', targetEffort: 'xhigh', role: 'image-generator', targetTitle: 'image-generator',
    status: 'running', targetStatus: 'running' })
  assert.deepEqual(step.collab, record)
  assert.equal(summarizeSessionForIndex(parent, true).activeCollab.id, record.id)
  send({ status: 'in_progress', title: 'hidden' })
  send({ status: 'completed' })
  assert.equal(parent.collabs.length, 1)
  assert.equal(record.status, 'done')
  assert.equal(record.targetStatus, 'idle')
  assert.ok(record.finishedAt && record.durationMs >= 0)
  assert.deepEqual(step.collab, record)
  assert.equal(store.listSessions().length, 1)
  assert.equal(summarizeSessionForIndex(parent, true).activeCollab, undefined)
  for (const snapshot of [sanitizeSessionForStorage(parent), sanitizeSessionForClient(parent)]) {
    assert.deepEqual(snapshot.collabs[0], record)
    assert.deepEqual(snapshot.entries.at(-1).collab, record)
    assert.doesNotMatch(JSON.stringify(snapshot), /hidden/)
  }
})

test('ACP rejects shell, reads, management, unrelated titles and MCP tools even on later updates', (t) => {
  const { host, parent } = setup(t)
  for (const [index, input] of [
    { name: 'manage_subagents' }, { name: 'define_subagent' }, { name: 'wait' }, { name: 'close' },
    { name: 'Agent' }, { name: 'Task' }, { name: 'bash' }, { kind: 'execute' }, { kind: 'read' },
    { rawInput: { CommandLine: 'invoke_subagent' } }, { rawInput: { file_path: '/tmp/invoke_subagent' } },
    { name: 'mcp__other__invoke_subagent' }, { rawInput: { ServerName: 'other', ToolName: 'invoke_subagent' } },
    { name: 'invoke_subagent', title: 'mcp__other__invoke_subagent' }, { kind: 'mcp' },
    { _meta: { claudeCode: { toolName: 'mcp__other__Agent' } } }, { title: 'MCP Tool invoke_subagent' },
    { title: 'rg invoke_subagent' }, { title: 'File /tmp/invoke_subagent' }, { title: 'image-generator' },
  ].entries()) {
    const toolCallId = `negative-${index}`
    host._handleAcpSessionUpdate(parent, { toolCallId, sessionUpdate: 'tool_call', title: 'invoke_subagent', ...input })
    host._handleAcpSessionUpdate(parent, { toolCallId, sessionUpdate: 'tool_call_update', title: 'invoke_subagent', status: 'completed' })
    assert.equal(parent.entries.at(-1).collab, undefined, toolCallId)
  }
  assert.equal(parent.collabs?.length || 0, 0)
})

test('ACP checks both input channels, retracts mistaken native calls, and never reattaches them', (t) => {
  const { host, parent } = setup(t)
  const send = (toolCallId, fields, sessionUpdate = 'tool_call_update') => host._handleAcpSessionUpdate(parent, { toolCallId, sessionUpdate, ...fields })
  for (const [index, veto] of [
    { input: { command: 'echo task' } }, { rawInput: { cmd: 'echo task' } }, { input: { ServerName: 'foreign' } },
    { rawInput: { server: 'other', tool: 'invoke_subagent' } }, { input: { server: 'other', tool: 'invoke_subagent' } },
    { rawInput: { ServerName: 'other' } }, { input: { file_path: 'src/file.ts' } }, { input: { ToolName: 'mcp__other__Agent' } },
    { input: { command: '' }, rawInput: { Role: 'review' } }, { kind: 'execute' }, { name: 'Bash' }, { name: 'Read' },
    { name: 'mcp__other__invoke_subagent' }, { title: 'MCP Tool invoke_subagent' }, { title: 'manage_subagents' },
    { name: 'define_subagent' }, { _meta: { claudeCode: { toolName: 'mcp__other__Agent' } } },
  ].entries()) {
    const id = `veto-${index}`
    send(`${id}-initial`, { title: 'invoke_subagent', ...veto }, 'tool_call')
    assert.equal(parent.entries.at(-1).collab, undefined, id)
    send(id, { title: 'invoke_subagent', input: { TypeName: 'image-generator', Model: 'Gemini Neon (High)', description: 'hidden' } }, 'tool_call')
    const step = parent.entries.at(-1)
    assert.equal(step.collab?.targetEffort, 'high')
    assert.equal(step.collab.targetTitle, 'image-generator')
    send(id, veto)
    assert.equal(step.collab, undefined, id)
    assert.equal(step._collabId, undefined)
    send(id, { name: 'invoke_subagent', rawInput: { Role: 'hidden' }, status: 'completed' })
    assert.equal(step.collab, undefined)
    assert.equal(parent.collabs.length, 0)
  }
  assert.doesNotMatch(JSON.stringify(sanitizeSessionForClient(parent)), /hidden/)
})

test('terminal output cannot attach to a running native step', async (t) => {
  const { host, parent } = setup(t)
  const turnId = 'terminal-turn'
  host.activeRuns.get(parent.id).turnId = turnId
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call', toolCallId: 'native', name: 'invoke_subagent' })
  const native = parent.entries.at(-1)
  const terminals = new Map()
  const { terminalId } = await host._handleAcpTerminalCreate(parent, terminals, { command: process.execPath, args: ['--version'] }, turnId)
  await terminals.get(terminalId).exitPromise
  assert.equal(native.status, 'running')
  assert.equal(native._terminalBound, undefined)
  assert.equal(native.output, '')
  assert.equal(parent.entries.at(-1).category, 'shell')
  assert.match(parent.entries.at(-1).output, /v\d+/)
})

test('reused tool ids start a distinct lifecycle across turns without swallowing shell updates', (t) => {
  const { host, parent } = setup(t)
  const run = host.activeRuns.get(parent.id)
  const send = (sessionUpdate, fields) => host._handleAcpSessionUpdate(parent, { sessionUpdate, toolCallId: 'shared', ...fields })
  run.turnId = 'turn-first'
  send('tool_call', { name: 'invoke_subagent', rawInput: { Role: 'review' } })
  send('tool_call_update', { status: 'completed' })
  const previous = parent.entries.at(-1)
  send('tool_call_update', { status: 'failed' })
  assert.equal(previous.status, 'done')
  run.turnId = 'turn-second'
  send('tool_call', { kind: 'execute', input: { command: 'node --version' } })
  const shell = parent.entries.at(-1)
  assert.notEqual(shell.id, previous.id)
  assert.equal(shell.command, 'node --version')
  assert.equal(shell.collab, undefined)
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call_update', toolCallId: 'shared', status: 'completed' }, 'turn-first')
  assert.equal(shell.status, 'running')
  send('tool_call_update', { status: 'failed' })
  assert.equal(shell.status, 'error')
  run.turnId = 'turn-third'
  send('tool_call', { name: 'invoke_subagent', input: { Role: 'test' } })
  assert.equal(parent.entries.length, 3)
  assert.equal(parent.collabs.length, 2)
  assert.equal(new Set(parent.entries.map((item) => item.id)).size, 3)
  assert.equal(parent.collabs[0].toolEntryId, previous.id)
  assert.equal(parent.collabs[1].toolEntryId, parent.entries.at(-1).id)
  assert.equal(previous.collab.status, 'done')
  assert.equal(parent.entries.at(-1).collab.status, 'running')
})

test('native calls stay separate from concurrent workbench dispatch even when inputs arrive late', async (t) => {
  const { host, parent, entry, call } = setup(t)
  const managed = entry('start_session')
  const pending = call('start_session', { prompt: 'hidden', wait: false })
  const toolCallId = 'native'
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call', toolCallId, name: 'invoke_subagent' })
  const native = parent.entries.at(-1)
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call_update', toolCallId,
    rawInput: { Model: 'Gemini Neon (High)', Role: 'review', description: '检查', Prompt: 'hidden' } })
  const child = await pending
  assert.equal(managed.collab.targetSessionId, child.session_id)
  assert.equal(managed.collab.native, undefined)
  assert.equal(native.collab.targetSessionId, null)
  assert.equal(native.collab.targetEffort, 'high')
  assert.equal(native.collab.targetTitle, 'review')
  assert.equal(native.collab.role, 'review')
  assert.equal(parent.collabs.length, 2)
  finishRunningCollabs(parent)
  assert.equal(native.collab.status, 'done')
  assert.equal(native.collab.targetStatus, 'idle')
  assert.doesNotMatch(JSON.stringify(parent.collabs), /hidden/)
})

test('native errors, crash recovery and cancellation settle both copies and ignore late success', (t) => {
  const { host, parent, store } = setup(t)
  const start = (toolCallId) => host._handleAcpSessionUpdate(parent, { toolCallId, sessionUpdate: 'tool_call',
    title: 'invoke_subagent', rawInput: { Role: 'review /tmp/hidden', Model: 'inherit', description: 'cookie: hidden' } })
  start('failure')
  host._handleAcpSessionUpdate(parent, { toolCallId: 'failure', sessionUpdate: 'tool_call_update', status: 'failed' })
  start('interrupted')
  store.upsertSession(parent)
  assert.ok(store.saveNow())
  const restored = new DashboardStore(() => {}).getSession(parent.id)
  host.cancelPrompt(parent.id)
  host._handleAcpSessionUpdate(parent, { toolCallId: 'interrupted', sessionUpdate: 'tool_call_update', status: 'completed' })
  for (const session of [parent, restored]) {
    assert.equal(session.collabs?.length, 2)
    for (const record of session.collabs) {
      assert.equal(record.status, 'error')
      assert.equal(record.targetStatus, 'idle')
      assert.ok(record.finishedAt && record.durationMs >= 0)
      assert.deepEqual(session.entries.find((item) => item.id === record.toolEntryId).collab, record)
      assert.doesNotMatch(JSON.stringify(record), /hidden|inherit/)
    }
  }
})

async function replayCli(host, parent, agentId, messages) {
  parent.agentId = agentId
  host._ensureCollabServer = async () => null
  host._sharedMcps = async () => ({ servers: [] })
  host._spawnTurnCli = () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
    queueMicrotask(() => {
      for (const message of messages) child.stdout.write(`${JSON.stringify(message)}\n`)
      child.emit('close', 0)
    })
    return child
  }
  const run = agentId === 'codex' ? host._runCodexTurn : host._runClaudeTurn
  await run.call(host, parent, { id: agentId, binary: 'stub', models: [] }, 'task', process.env.HSOCIAL_HOME, () => false, [])
}

test('Claude only observes exact Agent and Task tool_use blocks, not commands or MCP names', async (t) => {
  const { host, parent } = setup(t)
  const blocks = ['Agent', 'Task', 'TaskList', 'mcp__other__Agent', 'Bash', 'Read'].map((name) => ({
    type: 'tool_use', id: name, name, input: { subagent_type: name === 'Agent' ? 'Explore' : 'src/hidden.ts', description: 'hidden',
      model: name === 'Agent' ? 'Claude Opus 5.6 (Max)' : 'inherit', prompt: 'hidden', ...(name === 'Bash' ? { command: 'Agent' } : {}) },
  }))
  await replayCli(host, parent, 'claude-code', [
    { type: 'assistant', message: { content: blocks } },
    { type: 'user', message: { content: blocks.map(({ id }) => ({ type: 'tool_result', tool_use_id: id, is_error: id === 'Task' })) } },
  ])
  assert.equal(parent.collabs?.length, 2)
  const [agent, task] = parent.collabs
  assert.equal(agent.targetEffort, 'max')
  assert.equal(agent.targetModelId, 'Claude Opus 5.6')
  assert.equal(agent.targetTitle, 'Explore')
  assert.equal(agent.role, 'Explore')
  assert.equal(task.targetTitle, undefined)
  assert.equal(task.role, undefined)
  assert.equal(agent.status, 'done')
  assert.equal(task.status, 'error')
  assert.equal(task.targetStatus, 'idle')
  assert.equal(task.targetModelId, undefined)
  assert.doesNotMatch(JSON.stringify(parent.entries), /hidden/)
})

test('Codex observes only spawn actions, omitting prompts from labels and metadata', async (t) => {
  const { host, parent } = setup(t)
  const items = ['spawn', 'spawn_agent', 'agent', 'wait', 'close', 'send_input', 'mcp__other__spawn'].map((tool) => ({
    id: tool, type: 'collab_agent_tool_call', tool, model: 'demo (High)', reasoning_effort: 'low', agent_path: 'review', prompt: 'hidden',
  }))
  items.push({ id: 'command', type: 'command_execution', command: 'spawn_agent' },
    { id: 'other', type: 'mcp_tool_call', server: 'other', tool: 'spawn_agent' },
    { id: 'activity', type: 'sub_agent_activity', kind: 'spawn_agent' })
  await replayCli(host, parent, 'codex', items.flatMap((item) => [
    { type: 'item.started', item }, { type: 'item.completed', item: { ...item, status: item.tool === 'agent' ? 'failed' : 'completed' } },
  ]))
  assert.deepEqual(parent.collabs?.map((record) => record.status), ['done', 'done', 'error'])
  for (const record of parent.collabs) {
    assert.equal(record.targetEffort, 'low')
    assert.equal(record.targetModelId, 'demo')
    assert.equal(record.role, 'review')
    assert.equal(record.targetSessionId, null)
    assert.equal(record.targetStatus, 'idle')
    assert.equal(record.native, true)
  }
  assert.doesNotMatch(JSON.stringify([parent.entries, parent.collabs]), /hidden/)
})

test('Codex rejects unsafe native model, role and effort in live records and tool labels', async (t) => {
  const { host, parent } = setup(t)
  const item = { id: 'unsafe', type: 'collab_agent_tool_call', tool: 'spawn', model: 'src/hidden.ts',
    reasoning_effort: 'hidden', agent_path: 'hidden.py', prompt: 'hidden' }
  await replayCli(host, parent, 'codex', [{ type: 'item.started', item }, { type: 'item.completed', item }])
  assert.ok(parent.collabs[0].native)
  assert.doesNotMatch(JSON.stringify([parent.entries, parent.collabs]), /hidden/)
})

test('managed local and remote responses carry the target effort through dispatch, follow-up and collection', async (t) => {
  const { host, parent, call, entry } = setup(t)
  host.listAgents = async () => catalog
  parent.agentId = 'demo'
  let sessionId
  for (const tool of ['start_session', 'send_message', 'get_session']) {
    const step = entry(tool)
    const result = await call(tool, { session_id: sessionId, model: 'Gemini Hydrogen (XHigh)', prompt: 'task', text: 'next', wait: false })
    sessionId = result.session_id
    assert.equal(result.effort, 'xhigh')
    assert.equal(step.collab.targetEffort, 'xhigh')
    assert.equal(step.collab.native, undefined)
    assert.deepEqual(step.collab, parent.collabs.at(-1))
  }
  for (const tool of ['stop_session', 'archive_session']) {
    const step = entry(tool)
    const result = await call(tool, { session_id: sessionId })
    assert.equal(result.effort, 'xhigh')
    assert.equal(step.collab.targetEffort, 'xhigh')
  }
  mesh(host, async () => ({ session_id: 'remote', status: 'idle', effort: 'max', stopped: true }))
  for (const tool of ['start_session', 'send_message', 'get_session', 'stop_session', 'archive_session']) {
    const step = entry(tool)
    await call(tool, { host: 'two', session_id: 'remote', prompt: 'task', text: 'next', effort: 'low' })
    assert.equal(step.collab.targetEffort, 'max')
  }
})

test('shell commands need an MCP identity to become collaboration steps in the live dock', (t) => {
  const { host, parent } = setup(t)
  for (const command of ['schedule', 'send_message --help', './schedule --dry-run']) {
    const entry = host._upsertToolEntry(parent, { command, category: 'shell', status: 'running' })
    const projected = projectPublicEntry(entry)
    assert.equal(entry.category, 'shell', command)
    assert.equal(entry._collabAction, undefined, command)
    assert.equal(projected.category, 'shell', command)
    const live = classifyLiveToolActivity(projected)
    assert.deepEqual([live?.kind, live?.runtime, live?.label], ['terminal', 'shell', command], command)
  }
  for (const [command, action] of [['workbench_agents__schedule', 'schedule'],
    ['mcp__workbench_agents__send_message', 'send_message'], ['MCP Tool schedule', 'schedule']]) {
    const entry = host._upsertToolEntry(parent, { command, category: 'shell', status: 'running' })
    const projected = projectPublicEntry(entry)
    assert.equal(entry._collabAction, action, command)
    assert.equal(projected.category, 'task', command)
    assert.equal(classifyLiveToolActivity(projected), null, command)
  }
})

test('bare ACP execute names cannot claim a collaboration before or after its record arrives', (t) => {
  const { host, parent } = setup(t)
  const execute = (toolCallId) => {
    host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call', toolCallId, kind: 'execute',
      name: 'send_message', rawInput: { command: 'send_message --help' } })
    return parent.entries.at(-1)
  }
  const first = execute('before')
  const record = host._beginCollab(parent, 'send_message', { session_id: 'child' })
  const second = execute('after')
  for (const entry of [first, second]) {
    assert.equal(entry.category, 'shell')
    assert.equal(entry.collab, undefined)
    assert.equal(classifyLiveToolActivity(projectPublicEntry(entry))?.kind, 'terminal')
  }
  assert.equal(record.toolEntryId, undefined)
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call', toolCallId: 'real', kind: 'execute', title: 'Terminal' })
  host._handleAcpSessionUpdate(parent, { sessionUpdate: 'tool_call_update', toolCallId: 'real', title: 'MCP Tool send_message' })
  assert.equal(record.toolEntryId, 'tool_real')
  assert.equal(classifyLiveToolActivity(projectPublicEntry(parent.entries.at(-1))), null)
})

test('POSIX command -p survives tool capture and projection without exposing subsequent flags', (t) => {
  const { host, parent } = setup(t)
  const marker = 'fixture' + 'Value'
  for (const [command, expected] of [
    ['command -p git status', 'command -p git status'],
    ["bash -lc 'command -p git status'", "bash -lc 'command -p git status'"],
    ['sh -c "command -p git status"', 'sh -c "command -p git status"'],
    ["bash -lc 'command -p git'", "bash -lc 'command -p git'"],
    ['sh -c "command -p git"', 'sh -c "command -p git"'],
    ['command -p git|cat', 'command -p git|cat'],
    [`docker login -u command -p ${marker}`, 'docker login -u command -p ***'],
    ['docker login -u command -p git', 'docker login -u command -p ***'],
    [`command -p ${marker}`, 'command -p ***'],
    [`command -p mysql -p ${marker}`, 'command -p *** -p ***'],
    [`command -p git -p ${marker}`, 'command -p git -p ***'],
  ]) {
    const entry = host._upsertToolEntry(parent, { command, status: 'done', category: 'shell' })
    assert.ok(entry.command === expected, 'captured command should preserve the executable and mask passwords')
    assert.ok(projectPublicEntry(entry).command === expected, 'projected command must stay safe and classifiable')
  }
})

async function checkSessionTitleChain(t, cases) {
  const { host, store, call, entry } = setup(t)
  for (const [title, check] of cases) {
    check(sanitizeCollabTitle(title))
    const child = host.createSession({ title })
    check(child.title)
    child.title = title // Pre-upgrade detail and peer results may still hold the original title.
    store.markSessionDirty(child.id)
    for (const project of [sanitizeSessionForStorage, summarizeSessionForIndex, sanitizeSessionForClient]) {
      check(project(child).title)
    }
    const legacy = { session_id: child.id, title, status: 'idle' }
    mesh(host, async (_id, _method, { tool }) => tool === 'list_sessions' ? { sessions: [legacy] } : legacy)
    for (const args of [{}, { host: 'two' }]) {
      for (const tool of ['send_message', 'get_session']) {
        const step = entry(tool)
        check((await call(tool, { ...args, session_id: child.id, text: '继续', wait: false })).title)
        check(step.collab.targetTitle)
      }
      const { sessions } = await call('list_sessions', args)
      check(sessions.find((s) => s.session_id === child.id).title)
    }
  }
}

test('ordinary session titles survive creation, legacy storage, local and remote calls verbatim', async (t) => {
  const titles = ['Basic UI', 'Basic setup', 'Basic setup: overview', 'Basic settings', 'Basic authentication flow', 'Basic navigation',
    'Fix token refresh in dashboard', 'Add cookie banner', 'Fix password reset flow']
  await checkSessionTitleChain(t, titles.map((title) => [title, (actual) => assert.equal(actual, title)]))
})

test('Basic credentials of all padding lengths and literal pairs are masked at every session title boundary', async (t) => {
  const candidates = [3, 4, 5, 6, 12].map(size => Buffer.from('a:' + 'b'.repeat(size - 2)).toString('base64'))
  candidates.push('user:' + 'pass')
  const check = (actual) => assert.ok(actual === 'Basic ***', 'Basic credential must be fully masked')
  await checkSessionTitleChain(t, candidates.map(candidate => [`Basic ${candidate}`, check]))
})

test('Basic masks UTF-8 pairs and preserves adjacent prose punctuation at every title boundary', async (t) => {
  const encode = name => Buffer.from(`${name}:b`).toString('base64')
  const cases = [
    [encode('é'), ''], [encode('中文'), ''], [encode('a'), '.'], [encode('a'), ')'],
    [encode('é'), ']'], [encode('中文'), '。'], [encode('中文'), '）。继续'],
  ]
  await checkSessionTitleChain(t, cases.map(([candidate, suffix]) => [
    `Basic ${candidate}${suffix}`,
    actual => assert.ok(actual === `Basic ***${suffix}`, 'mask the entire credential and retain punctuation'),
  ]))
  for (const suffix of ['}', '!', '?', '）', '"', "'", '”', '’']) {
    assert.ok(sanitizeCollabTitle(`Basic ${encode('a')}${suffix}`) === `Basic ***${suffix}`, 'preserve closing punctuation')
  }
})

test('Base64 Basic credentials retain Markdown and punctuation in commands, session titles and cards', async (t) => {
  const candidates = ['a', 'é', '中文'].map(name => Buffer.from(`${name}:b`).toString('base64'))
  assert.ok(sanitizeCollabTitle(`Basic\n${candidates[0]}`) === 'Basic ***', 'flattened titles must stay masked')
  const cases = candidates.flatMap(candidate => ['`', '**', ':', '：', '…', '.', ')'].map(suffix => {
    const prefix = ['`', '**'].includes(suffix) ? suffix : ''
    const title = `${prefix}Basic ${candidate}${suffix}`
    const check = actual => {
      assert.ok(actual === `${prefix}Basic ***${suffix}`, 'mask the credential without consuming its delimiters')
    }
    check(projectPublicEntry({ kind: 'tool', category: 'shell', command: title }).command)
    check(sanitizeCollabMeta({ ...sample, role: title }).role)
    return [title, check]
  }))
  await checkSessionTitleChain(t, cases)
})

test('plaintext Basic masks punctuation inside passwords and preserves only paired wrappers', async (t) => {
  const plain = 'Basic user:'
  const cases = []
  for (const char of "*[](){},;\"'`.:：…!&") {
    for (const password of [char + 'fixture', `pa${char}ss`, 'fixture' + char]) {
      cases.push([plain + password, 'Basic ***'])
    }
  }
  cases.push([plain + 'a*b' + '(c,d;e', 'Basic ***'], [plain + 'fixture!)', 'Basic ***'])
  for (const [open, close] of [['`', '`'], ['**', '**'], ['"', '"'], ["'", "'"], ['(', ')'], ['[', ']'], ['{', '}']]) {
    cases.push([`${open}${plain}p*ss${close}`, `${open}Basic ***${close}`])
  }
  const checks = cases.map(([title, expected]) => {
    const check = actual => assert.ok(actual === expected, 'plaintext password must be fully masked')
    check(projectPublicEntry({ kind: 'tool', category: 'shell', command: title }).command)
    check(sanitizeCollabMeta({ ...sample, role: title }).role)
    return [title, check]
  })
  await checkSessionTitleChain(t, checks)
})

test('Basic titles cannot expose adjacent JSON credentials in logs or projected commands', (t) => {
  const authorization = 'Bearer ' + 'fixtureMarker'
  const logger = createLogger()
  const stderr = t.mock.method(process.stderr, 'write', () => true)
  const check = (input, expected) => {
    assert.ok(redact(input) === expected, 'core redaction must isolate fields')
    const entry = projectPublicEntry({ kind: 'tool', category: 'shell', command: input })
    assert.ok(entry.command === expected, 'projected command must isolate fields')
    logger.info(input)
    assert.ok(stderr.mock.calls.at(-1).arguments[0] === `[hsocial] ${expected}\n`, 'log must isolate fields')
  }
  for (const title of ['Basic UI', 'Basic user:' + 'pass', 'Basic user:' + '*[a(b,c;d']) {
    const safeTitle = title === 'Basic UI' ? title : 'Basic ***'
    check(JSON.stringify({ title, authorization }), JSON.stringify({ title: safeTitle, authorization: '***' }))
    check(`{"title":"${title}","authorization":"${authorization}`, `{"title":"${safeTitle}","authorization":"***`)
  }
  for (const password of ['*' + 'fixture', '[' + 'fixture', 'a*b' + '(c,d;e']) check('Basic user:' + password, 'Basic ***')
})

test('Basic candidates must be canonical Base64 with a printable decoded pair', () => {
  const encode = (text) => Buffer.from(text).toString('base64')
  const padded = encode('a:bb')
  const nonCanonical = padded.slice(0, -3) + 'h==' // Same decoded bytes with nonzero padding bits.
  const invalidUtf8 = Buffer.from([0x61, 0x3a, 0xff]).toString('base64')
  for (const candidate of [encode('abcdef'), encode('a:\nb'), encode('a:\u0085b'), encode('a:'), encode('é:'),
    invalidUtf8, nonCanonical, padded.slice(0, -1)]) {
    const title = `Basic ${candidate}`
    assert.ok(sanitizeCollabTitle(title) === title, 'non-credential should remain unchanged')
  }
})

test('credential-shaped session titles are masked through creation, storage, local and remote calls', async (t) => {
  const marker = 'Fixture'.repeat(3)
  const encoded = Buffer.from(`fixture:${marker}`).toString('base64')
  const titles = [`Basic ${encoded}`, `Basic fixtureuser:${marker}`, `Authorization: Basic ${encoded}`,
    `ghp_${marker}`, `glpat-${marker}`, `AIza${marker}${'x'.repeat(14)}`, `sk-${marker}`, `Bearer ${marker}`,
    `token: ${marker}`, `password=${marker}`, `api key：${marker}`]
  const check = (actual) => assert.ok(actual?.includes('***') && !actual.includes(marker) && !actual.includes(encoded),
    'a session title must mask credentials without dropping the field')
  await checkSessionTitleChain(t, titles.map((title) => [title, check]))
})

test('legacy Basic credentials are hidden from local and forwarded session labels, cards, indexes and clients', async (t) => {
  const { host, store, call, entry } = setup(t)
  const marker = Buffer.from('fixture:' + 'example'.repeat(2)).toString('base64')
  const role = `审查 Basic ${marker}`
  const title = `${role} · Codex`
  const child = host.createSession({ title: '审查' })
  Object.assign(child, { title, delegateRole: role })
  store.markSessionDirty(child.id)
  const check = (value, label) => {
    assert.ok(!JSON.stringify(value).includes(marker.slice(0, 12)), `${label} exposed a Basic credential`)
    assert.ok((value.role ?? value.delegateRole)?.includes('***'), `${label} must mask the role`)
    assert.ok((value.title ?? value.targetTitle)?.includes('***'), `${label} must mask the title`)
  }
  for (const project of [sanitizeSessionForStorage, summarizeSessionForIndex, sanitizeSessionForClient]) {
    check(project(child), project.name)
  }
  const legacy = { session_id: child.id, title, role, status: 'idle' }
  mesh(host, async (_id, _method, { tool }) => tool === 'list_sessions' ? { sessions: [legacy] } : legacy)
  for (const args of [{}, { host: 'two' }]) {
    for (const tool of ['send_message', 'get_session']) {
      for (const wait of [false, true]) {
        const step = entry(tool)
        check(await call(tool, { ...args, session_id: child.id, text: '继续', wait }), tool)
        check(step.collab, `${tool} card`)
      }
    }
    const { sessions } = await call('list_sessions', args)
    check(sessions.find((s) => s.session_id === child.id), 'list_sessions')
  }
})

test('legacy role-derived titles and roles are safe in session storage, indexes and client projections', () => {
  const marker = 'Test_Only-'.repeat(2)
  for (const prefix of ['glpat-', 'AIza', 'ghp_', 'github_pat_', 'sk-', 'sk-ant-', 'Bearer ']) {
    const credential = prefix + marker + (prefix === 'AIza' ? 'x'.repeat(15) : '')
    const delegateRole = `审查 ${credential}`
    const title = `${delegateRole} · Codex`
    const session = { id: 'acp_legacy', title, delegateRole, entries: [], createdAt: sample.startedAt, updatedAt: sample.startedAt }
    if (['glpat-', 'AIza', 'Bearer '].includes(prefix)) {
      assert.ok(!redact(title).includes(marker), 'core redaction must cover unlabelled credentials')
    }
    const card = sanitizeCollabMeta({ ...sample, role: delegateRole, targetTitle: title })
    for (const label of [card.targetTitle, card.role]) {
      assert.ok(label.includes('***') && !label.includes(marker), 'provider credential must be masked')
    }
    for (const project of [sanitizeSessionForStorage, summarizeSessionForIndex, sanitizeSessionForClient]) {
      const result = project(session)
      assert.ok(!JSON.stringify(result).includes(marker), `${project.name} leaked a session label`)
      assert.ok(result.title.includes('***') && result.delegateRole.includes('***'))
    }
  }
  const title = 'review task-implementation / UI'
  assert.equal(sanitizeSessionForClient({ title }).title, title)
})

test('local and legacy peer session tools redact titles before truncation, forwarding and MCP output', async (t) => {
  const { host, call, entry } = setup(t)
  const marker = 'Test_Only-'.repeat(2)
  const role = `审查 glpat-${marker}`
  const title = `${role} · Codex`
  const child = host.createSession({ title: '审查' })
  Object.assign(child, { title, delegateRole: role })
  host.store.markSessionDirty(child.id) // Refresh the cached summary from the simulated legacy detail.
  const legacy = { session_id: child.id, status: 'idle', title, role }
  const explicit = 'A'.repeat(48) + ' AIza' + marker + 'x'.repeat(15)
  mesh(host, async (_id, _method, { tool, args }) => {
    assert.ok(!JSON.stringify(args).includes('Test_Only'), 'outgoing session labels must be masked')
    return tool === 'list_sessions' ? { sessions: [legacy] } : legacy
  })
  for (const remote of [false, true]) {
    const args = remote ? { host: 'two' } : {}
    for (const tool of ['start_session', 'send_message', 'get_session']) {
      for (const wait of [false, true]) {
        const step = entry(tool)
        const result = await call(tool, { ...args, wait, ...(tool === 'start_session'
          ? { role, title: explicit, prompt: '检查' } : { session_id: child.id, text: '继续' }) })
        assert.ok(!JSON.stringify([result, step.collab]).includes('Test_Only'), `${tool} leaked a session label`)
        assert.ok(result.title.includes('***') && result.role.includes('***'))
      }
    }
    const { sessions } = await call('list_sessions', args)
    assert.ok(!JSON.stringify(sessions).includes('Test_Only'), 'list_sessions leaked a session label')
    assert.ok(sessions.some((s) => s.session_id === child.id && s.title.includes('***') && s.role.includes('***')))
  }
})

test('roles are redacted before local and legacy peer results reach MCP, tool cards and storage', async (t) => {
  const { host, parent, call, entry } = setup(t)
  const marker = 'fixture' + 'Credential'.repeat(2)
  const unsafe = `审查\u0001组 sk-${marker}`
  const expected = sanitizeCollabMeta({ ...sample, role: unsafe }).role
  assert.ok(expected.includes('***') && !expected.includes(marker) && !expected.includes('\u0001'))
  const child = host.createSession({ title: '目标' })
  child.delegateRole = unsafe // Simulate a pre-upgrade session loaded from disk.
  mesh(host, async (_id, _method, { tool }) => tool === 'list_sessions'
    ? { sessions: [{ session_id: child.id, role: unsafe }] }
    : { session_id: child.id, status: 'idle', role: unsafe })
  for (const remote of [false, true]) {
    const args = remote ? { host: 'two' } : {}
    for (const tool of ['start_session', 'send_message', 'get_session']) {
      for (const wait of [false, true]) {
        const step = entry(tool)
        const result = await call(tool, { ...args, wait, ...(tool === 'start_session'
          ? { role: unsafe, prompt: '检查' } : { session_id: child.id, text: '继续' }) })
        const stored = sanitizeSessionForClient(sanitizeSessionForStorage(parent))
        for (const value of [result, step.collab, parent.collabs.at(-1), stored.collabs.at(-1), stored.entries.at(-1).collab]) {
          assert.ok(!JSON.stringify(value).includes(marker), `${tool} must not expose role credentials`)
          assert.ok(value.role === expected, `${tool} must use the same role sanitizer`)
        }
      }
    }
    assert.ok(!JSON.stringify(await call('list_sessions', args)).includes(marker))
  }
})

test('send_message returns the current role and binds it to local and forwarded cards in both wait modes', async (t) => {
  const { host, parent, call, entry } = setup(t)
  const child = host.createSession({ title: '目标', delegateRole: '后端审查' })
  host._waitForSessionIdle = async () => {
    child.delegateRole = '回归验证'
    return { timedOut: false }
  }
  mesh(host, async (_id, _method, { tool, args }) =>
    host._handleCollabCall({ tool, args, peerDeviceId: 'one', permissionCeiling: 'full' }))
  for (const remote of [false, true]) {
    for (const wait of [false, true]) {
      child.delegateRole = '后端审查'
      const step = entry('send_message')
      const result = await call('send_message', { host: remote ? 'two' : undefined, session_id: child.id, text: '继续', wait })
      const expected = wait ? '回归验证' : '后端审查'
      assert.equal(result.role, expected)
      assert.equal(step.collab.role, expected)
      assert.equal(parent.collabs.at(-1).role, expected)
      assert.equal(step.collab.scope, remote ? 'device' : 'agent')
      assert.equal(sanitizeCollabMeta(step.collab).role, expected)
    }
  }
  host._waitForSessionIdle = async () => {
    child.delegateRole = null
    return { timedOut: false }
  }
  for (const remote of [false, true]) {
    child.delegateRole = '回归验证'
    const cleared = entry('send_message')
    const result = await call('send_message', { host: remote ? 'two' : undefined, session_id: child.id, text: '继续' })
    assert.equal(result.role, null)
    assert.equal(cleared.collab.role, null)
    assert.equal(parent.collabs.at(-1).role, null)
    assert.equal(sanitizeCollabList(parent.collabs).at(-1).role, null)
    const stored = sanitizeSessionForClient(sanitizeSessionForStorage(parent))
    assert.equal(stored.entries.at(-1).collab.role, null)
    assert.equal(stored.collabs.at(-1).role, null)
  }
  assert.equal((await call('send_message', { session_id: child.id, text: '继续', wait: false })).role, null)
  mesh(host, async () => ({ session_id: 'old-peer', status: 'idle' }))
  const legacy = entry('get_session')
  assert.equal((await call('get_session', { host: 'two', session_id: 'old-peer' })).role, undefined)
  assert.ok(!Object.hasOwn(legacy.collab, 'role'))
})

test('remote session results forward explicit effort resets alongside the model', async (t) => {
  const { host, call, entry } = setup(t)
  mesh(host, async () => ({ session_id: 'remote', status: 'idle', model: 'fixed', effort: null }))
  const step = entry('get_session')
  await call('get_session', { host: 'two', session_id: 'remote' })
  assert.equal(step.collab.targetModelId, 'fixed')
  assert.equal(step.collab.targetEffort, null)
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

test('collab transport errors retain safe short and spaced peer names across projection', () => {
  for (const agentName of ['A', 'Lab PC 2', '工作站', 'x'.repeat(32)]) {
    for (const error of ['EPIPE', 'broken pipe', 'ERR_STREAM_DESTROYED', 'stream closed', 'connection closed',
      'peer disconnected', 'peer offline', 'peer rpc', '管道已关闭', '中继连接已断开', '目标主机已断开连接', '目标节点当前离线']) {
      const message = formatPublicAgentError(new Error(error), { agentName })
      assert.equal(message, `${agentName} 网络连接异常，请检查网络或代理设置后重试`)
      assert.equal(sanitizeStoredErrorText(message), message)
    }
  }
})

test('collab RPC failures identify the target for throws and returned errors', async (t) => {
  const { host, parent, call, entry } = setup(t)
  for (const tool of ['get_session', 'send_message', 'start_session']) {
    const step = entry(tool)
    mesh(host, async () => { throw Object.assign(new Error('hidden'), { code: 'EPIPE' }) })
    await assert.rejects(call(tool, { host: 'two', session_id: 'child', prompt: 'test', text: 'test' }), { code: 'EPIPE' })
    assert.equal(step.collab.error, '服务器 网络连接异常，请检查网络或代理设置后重试')
  }
  mesh(host, async () => ({ error: 'timeout' }))
  await call('get_session', { host: 'two', session_id: 'child' })
  assert.equal(parent.collabs.at(-1).error, '服务器 响应超时，请稍后重试')
  host._dispatchCollabCall = async () => ({ error: 'broken pipe' })
  await call('get_session', { session_id: 'child' })
  assert.match(parent.collabs.at(-1).error, /^子智能体 网络连接异常/)
  host.peerMesh.status().peers[0].name = 'bad/path'
  await call('get_session', { host: 'two', session_id: 'child' })
  assert.match(parent.collabs.at(-1).error, /^远端设备 网络连接异常/)
})

test('remote dispatch rejection survives RPC and timeout wording without becoming a network error', async (t) => {
  const { host, call, entry } = setup(t)
  for (const tool of ['send_message', 'start_session']) {
    const args = { host: 'two', session_id: 'child', text: 'test', prompt: 'test' }
    const refused = entry(tool)
    mesh(host, async () => { throw Object.assign(new Error('peer RPC failed'), { code: 'restricted' }) })
    await assert.rejects(call(tool, args), { code: 'restricted' })
    assert.match(refused.collab.error, /权限/)
    assert.equal(refused.collab.dispatchAccepted, undefined)
    const invalid = entry(tool)
    mesh(host, async () => ({ session_id: 'child', error: 'peer RPC invalid params: timeout' }))
    await call(tool, args)
    assert.match(invalid.collab.error, /参数/)
    assert.doesNotMatch(invalid.collab.error, /网络连接异常|超时|peer RPC/)
    assert.equal(invalid.collab.dispatchAccepted, undefined)
  }
})

test('remote poll keeps the target status only when a session response reached the bridge', async (t) => {
  const { host, call, entry } = setup(t)
  const args = { host: 'two', session_id: 'child' }
  const business = entry('get_session')
  mesh(host, async () => ({ session_id: 'child', status: 'idle', error: 'AI 代理执行超时，请缩小任务范围或重试' }))
  await call('get_session', args)
  assert.equal(business.collab.status, 'error')
  assert.equal(business.collab.targetStatus, 'idle')
  const transport = entry('get_session')
  mesh(host, async () => { throw new Error('peer RPC timeout') })
  await assert.rejects(call('get_session', args), /timeout/)
  assert.equal(transport.collab.status, 'error')
  assert.equal(transport.collab.targetStatus, undefined)
  assert.equal(transport.collab.error, business.collab.error)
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

test('Antigravity nested hints disambiguate concurrent workbench calls in both event orders', (t) => {
  const { host, parent } = setup(t)
  mesh(host, async () => ({}))
  const update = (toolCallId, action, rawInput) => host._handleAcpSessionUpdate(parent, {
    sessionUpdate: 'tool_call', toolCallId, kind: 'execute', name: 'call_mcp_tool', title: `MCP Tool ${action}`,
    rawInput: { ServerName: 'workbench_agents', ToolName: action, ...rawInput },
  })
  for (const action of ['get_session', 'send_message']) {
    const first = host._beginCollab(parent, action, { session_id: 'first' })
    host._beginCollab(parent, action, { session_id: 'second' })
    update(action, action, { Arguments: { session_id: 'first', text: 'hidden' } })
    assert.equal(parent.entries.at(-1).collab?.id, first.id)
  }
  update('right', 'start_session', { host: 'two', arguments: { role: 'dev', title: 'test' } })
  update('wronghost', 'start_session', { host: 'local', arguments: { role: 'dev', title: 'test' } })
  update('wrongrole', 'start_session', { host: 'two', arguments: { role: 'qa', title: 'test' } })
  assert.equal(host._beginCollab(parent, 'start_session', { host: 'two', role: 'dev', title: 'test' }).toolEntryId, 'tool_right')
  assert.doesNotMatch(JSON.stringify(parent.entries), /hidden|Arguments|ServerName/)
})

test('Antigravity execute kind preserves MCP categories on initial and incremental updates', (t) => {
  const { host, parent } = setup(t)
  for (const [title, expected] of [['MCP Tool get_session', 'analyze'], ['MCP Tool list_agents', 'verify'],
    ['MCP Tool start_session', 'task'], ['mcp__other__read', 'mcp'], ['MCP Tool custom', 'mcp'], ['git status', 'shell']]) {
    const update = { toolCallId: title, kind: 'execute' }
    host._handleAcpSessionUpdate(parent, { ...update, sessionUpdate: 'tool_call', title })
    assert.equal(parent.entries.at(-1).category, expected, title)
    host._handleAcpSessionUpdate(parent, { ...update, sessionUpdate: 'tool_call_update', status: 'completed' })
    assert.equal(parent.entries.at(-1).category, expected, title)
  }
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
