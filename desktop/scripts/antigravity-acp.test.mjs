import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AcpHost, sanitizeSessionForClient } from '../bridge/acp-host.mjs'
import { DashboardStore } from '../bridge/dashboard-store.mjs'

// Each real stdio process keeps its initial catalogue for its entire lifetime, like agy.
const fixture = `
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const [log, scenario] = process.argv.slice(2)
const { attempt, restore, info, failure, chunks } = JSON.parse(scenario)
const send = msg => console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }))
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  appendFileSync(log, JSON.stringify([attempt, method, params.sessionId]) + '\\n')
  const reply = result => send({ id, result })
  if (method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: {
    loadSession: restore === 'load', sessionCapabilities: restore === 'resume' ? { resume: {} } : {},
  } })
  if (method === 'session/new') return reply({ sessionId: 'new-' + attempt, ...info })
  if (method === 'session/resume' || method === 'session/load') return reply(info)
  if (method === 'session/set_config_option' && failure) return send({ id, error: { code: -32602, message: failure } })
  if (method === 'session/prompt') {
    for (const text of chunks) send({ method: 'session/update', params: { sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
    return reply({ stopReason: 'end_turn' })
  }
  reply({})
})`

const empty = { configOptions: [{ id: 'mode', type: 'select', name: 'Mode', currentValue: 'plan', options: [] }] }
const model = { id: 'model', type: 'select', name: 'Model', currentValue: 'one', options: [{ name: 'Two', value: 'two' }] }
const ready = { configOptions: [model] }
const legacy = { models: { currentModelId: 'one', availableModels: [{ modelId: 'one', name: 'One' }] } }

function setup(t, { restore, responses = [ready], failure, chunks = ['ok'], agentId = 'antigravity' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'hsocial-agy-'))
  const env = { HSOCIAL_HOME: home, HSOCIAL_DISABLE_ANTIGRAVITY_MCP_WAIT: '1' }
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  const script = join(home, 'agy.mjs')
  const log = join(home, 'requests')
  writeFileSync(script, fixture)
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent() {}, antigravityRetryDelayMs: 0 })
  t.after(async () => {
    await host.dispose()
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const agent = { id: agentId, name: 'Antigravity', protocol: 'acp', binary: process.execPath, acpArgs: [script, log] }
  const session = host.createSession({ agentId, modelId: 'one' })
  if (restore) Object.assign(session, { remoteSessionId: 'original', lastRemoteAgentId: agentId })
  const starts = [], dirty = [], exits = []
  t.mock.method(store, 'markSessionDirty', () => dirty.push(session.remoteSessionId))
  host._resolveSessionMcpServers = async () => []
  const start = host.agentProcesses.start.bind(host.agentProcesses)
  host.agentProcesses.start = (spawn, binary, args, options) => {
    starts.push(session.remoteSessionId)
    const attempt = starts.length
    const info = responses[attempt - 1] ?? responses.at(-1)
    const child = start(spawn, binary, [...args, JSON.stringify({ attempt, restore, info, failure, chunks })], options)
    exits.push(once(child, 'exit'))
    return child
  }
  const requests = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(([, m]) => m !== 'initialize')
  const run = () => host._executeTurn(session, agent, 'hello')
  return { host, session, agent, home, starts, dirty, exits, requests, run }
}

test('Antigravity discards a mode-only new session before saving its ID, then switches models on a fresh process', async t => {
  const { host, session, starts, dirty, exits, requests, run } = setup(t, { responses: [empty, ready] })
  session.modelId = 'two'
  await run()
  assert.deepEqual(starts, [null, null])
  assert.ok(!dirty.includes('new-1'))
  assert.equal(session.remoteSessionId, 'new-2')
  assert.equal(host.liveAcpConnections.get(session.id)?.appliedModelId, 'two')
  assert.equal(session.entries.at(-1).text, 'ok')
  assert.deepEqual(requests(), [[1, 'session/new', null], [2, 'session/new', null],
    [2, 'session/set_config_option', 'new-2'], [2, 'session/prompt', 'new-2']])
  await exits[0]
})

for (const restore of ['resume', 'load']) {
  test('Antigravity retries session/' + restore + ' on a fresh process with the original ID', async t => {
    const { host, session, starts, exits, requests, run } = setup(t, { restore, responses: [empty, legacy] })
    await run()
    assert.deepEqual(starts, ['original', 'original'])
    assert.equal(session.remoteSessionId, 'original')
    assert.equal(host.liveAcpConnections.get(session.id)?.resumedNatively, true)
    assert.deepEqual(requests(), [[1, 'session/' + restore, 'original'], [2, 'session/' + restore, 'original'], [2, 'session/prompt', 'original']])
    assert.equal(session.entries.at(-1).text, 'ok')
    await exits[0]
  })
}

for (const prediction of [false, true]) {
  test('Antigravity bounds missing catalogue attempts for ' + (prediction ? 'prediction' : 'chat'), async t => {
    const { host, session, agent, home, starts, dirty, exits, requests } = setup(t, {
      responses: [empty, {}, { models: { availableModels: [] } }],
    })
    if (prediction) Object.assign(session, { _ephemeral: true, _noTools: true })
    await assert.rejects(host._ensureLiveAcpConnection(session, agent, home), {
      _publicBusinessError: true, code: 'MODEL_UNAVAILABLE', message: /Antigravity.*模型配置.*网络或代理/,
    })
    assert.equal(starts.length, prediction ? 1 : 3)
    assert.ok(requests().every(([, m]) => m === 'session/new'))
    assert.equal(session.remoteSessionId, null)
    assert.deepEqual(dirty, [])
    assert.equal(host.liveAcpConnections.size, 0)
    await Promise.all(exits)
  })
}

for (const change of ['cancel', 'permission']) {
  test('Antigravity rechecks ' + change + ' before restarting', async t => {
    const { host, session, agent, home, starts } = setup(t, { responses: [empty] })
    let cancelled = false
    host._resolveSessionMcpServers = async (_session, _perm, _agent, { lifetime }) => {
      lifetime.addEventListener('abort', () => queueMicrotask(() => {
        if (change === 'cancel') cancelled = true
        else session._permVersion = 1
      }))
      return []
    }
    const pending = host._ensureLiveAcpConnection(session, agent, home, () => cancelled)
    if (change === 'cancel') assert.equal(await pending, null)
    else await assert.rejects(pending, { code: 'PERMISSION_CHANGED' })
    assert.deepEqual(starts, [null])
    assert.equal(host.liveAcpConnections.size, 0)
  })
}

for (const failure of ['Unknown model ID: two', 'configuration rejected']) {
  test('Antigravity never prompts after an unsafe model switch failure: ' + failure, async t => {
    const info = failure.startsWith('Unknown') ? ready : { configOptions: [{ ...model, currentValue: '' }] }
    const { host, session, requests, run, exits } = setup(t, { responses: [info], failure })
    session.modelId = 'two'
    await run()
    assert.deepEqual(requests().map(([, m]) => m), ['session/new', 'session/set_config_option'])
    assert.equal(host.liveAcpConnections.size, 0)
    assert.match(sanitizeSessionForClient(session).entries.at(-1).text, /Antigravity.*模型/)
    await exits[0]
  })
}

const warning = '\n⚠ failed to construct executor: '
for (const reason of ['plan model not specified; you must specify a valid model', 'unknown model key MODEL_PLACEHOLDER_1: model not found']) {
  test('Antigravity retires the handle despite end_turn for ' + reason, async t => {
    const { host, session, exits, run } = setup(t, { chunks: [warning.slice(0, 12), warning.slice(12) + reason + '\n'] })
    const close = host._closeLiveAcp.bind(host)
    let retired
    host._closeLiveAcp = id => {
      retired = host.liveAcpConnections.get(id)
      close(id)
    }
    await run()
    assert.equal(retired?.tainted, true)
    assert.equal(host.liveAcpConnections.size, 0)
    const last = sanitizeSessionForClient(session).entries.at(-1)
    assert.equal(last.kind, 'error')
    assert.match(last.text, /Antigravity.*模型配置.*网络或代理/)
    await exits[0]
  })
}

test('Antigravity keeps a working connection when a normal reply discusses an executor warning', async t => {
  const { host, session, starts, run } = setup(t, { chunks: ['The error was:', warning, 'plan model not specified'] })
  await run()
  await run()
  assert.deepEqual(starts, [null])
  assert.equal(host.liveAcpConnections.get(session.id)?.tainted, false)
  assert.equal(session.entries.at(-1).kind, 'assistant')
})

test('Other adapters can still omit models and quote executor warnings', async t => {
  const { host, session, run } = setup(t, { agentId: 'gemini', responses: [{}], failure: 'Unknown model ID: one',
    chunks: [warning + 'plan model not specified'] })
  await run()
  assert.equal(host.liveAcpConnections.get(session.id)?.tainted, false)
  assert.equal(session.entries.at(-1).kind, 'assistant')
})
