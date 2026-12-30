import { rm } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AcpHost, sanitizeSessionForClient } from '../bridge/acp-host.mjs'
import { DashboardStore } from '../bridge/dashboard-store.mjs'

const until = async (check, what) => {
  for (let i = 0; i < 300; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 20)) }
  assert.fail(`timed out: ${what}`)
}

// The updates claude-agent-acp sends for a background command and for a turn Claude Code starts by itself.
// The prompt text picks what happens after the reply.
const AGENT = `import readline from 'node:readline'
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const update = (u) => send({ method: 'session/update', params: { sessionId: 's', update: u } })
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const state = (asyncTaskId, state) => update({ sessionUpdate: 'async_task_state_update', asyncTaskId, state })
const spawned = (asyncTaskId, taskType, name, canStop) => update({ sessionUpdate: 'async_task_spawned', asyncTaskId, taskType, name, description: name, showInTranscript: false, canStop })
let caps
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'initialize') caps = m.params.clientCapabilities._meta?.jetbrains?.air?.capabilities || []
  if (m.method === 'session/load' && process.argv[3] === 'reject') {
    return send({ id: m.id, error: { code: -32601, message: 'Not supported' } })
  }
  if (process.argv[3] === 'chrome' && ['session/new', 'session/load'].includes(m.method)) {
    const chrome = m.params.mcpServers.find((s) => s.name === 'hsocial-chrome')
    if (chrome?.type !== 'http' || chrome.command || chrome.args) throw Error('missing private Chrome endpoint')
    const res = await fetch(chrome.url, {
      method: 'POST', headers: Object.fromEntries(chrome.headers.map((h) => [h.name, h.value])),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    if (!(await res.json()).result?.tools) throw Error('tools/list failed')
  }
  if (m.method === 'session/prompt') {
    const text = m.params.prompt[0].text
    if (caps.includes('asyncTasks') && !text.includes('QUIET')) { spawned('cmd', 'shell', 'npm run dev', true); spawned('mon', 'monitor', 'watch log', false) }
    say('started')
    send({ id: m.id, result: { stopReason: 'end_turn' } })
    if (text.includes('WAKE')) setTimeout(() => {
      state('cmd', 'completed'); spawned('turn-1', 'turn', 'Claude is working', true); say('it finished')
      if (!text.includes('HANG')) state('turn-1', 'completed')
    }, 150)
    return
  }
  if (m.method === '_session/async_task/stop') { state(m.params.asyncTaskId, 'stopped'); return send({ id: m.id, result: { stopped: true } }) }
  send({ id: m.id, result: { initialize: { protocolVersion: 1, agentCapabilities: { loadSession: process.argv[2] === 'load', mcpCapabilities: { http: process.argv[3] === 'chrome' } } }, 'session/new': { sessionId: 's' } }[m.method] || {} })
})`

function setup(t, { acpIdleMs, acpOtherIdleMs, canLoad = false, rejectLoad = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'hsocial-background-'))
  const saved = { HSOCIAL_HOME: process.env.HSOCIAL_HOME, HSOCIAL_TEST_SKIP_UPDATER: process.env.HSOCIAL_TEST_SKIP_UPDATER }
  Object.assign(process.env, { HSOCIAL_HOME: home, HSOCIAL_TEST_SKIP_UPDATER: '1' })
  const script = join(home, 'agent.mjs')
  writeFileSync(script, AGENT)
  const host = new AcpHost({ store: new DashboardStore(() => {}), emitEvent() {}, acpIdleMs, acpOtherIdleMs })
  const acpArgs = [script, canLoad ? 'load' : 'new', ...(rejectLoad ? ['reject'] : [])]
  host.listAgents = async () => ({ agents: [{ id: 'claude-code', name: 'Claude Code', protocol: 'acp', installed: true, binary: process.execPath, acpCommand: process.execPath, acpArgs, models: [] }] })
  t.after(async () => {
    await host.dispose()
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const send = async (text, extra = {}) => {
    const { sessionId } = await host.sendPrompt({ agentId: 'claude-code', text, permissionMode: 'confirm_writes', ...extra })
    await until(() => !host.activeRuns.has(sessionId), 'the first turn')
    return sessionId
  }
  const view = (id) => sanitizeSessionForClient(host.store.getSession(id))
  return { host, send, view, home }
}

test('HTTP-capable ACP gets a private local Chrome endpoint, revoked on exit and permission change', async (t) => {
  const { host, home } = setup(t)
  const previous = process.env.HSOCIAL_CDP_URL
  process.env.HSOCIAL_CDP_URL = 'http://127.0.0.1:1'
  t.after(() => {
    if (previous === undefined) delete process.env.HSOCIAL_CDP_URL
    else process.env.HSOCIAL_CDP_URL = previous
  })
  const pkg = join(home, 'tools', 'chrome-devtools-mcp', 'node_modules', 'chrome-devtools-mcp')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ bin: 'fake.mjs' }))
  writeFileSync(join(pkg, 'fake.mjs'), `
    import readline from 'node:readline'
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      const m = JSON.parse(line)
      if (m.id === undefined) return
      const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'local', version: '1' } } : { tools: [] }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
    })
  `)
  const agent = { id: 'test-browser', binary: process.execPath, acpArgs: [join(home, 'agent.mjs'), 'load', 'chrome'] }
  const session = host.createSession({ agentId: agent.id, permissionMode: 'full', mcpServerIds: ['chrome-devtools'] })
  const first = await host._ensureLiveAcpConnection(session, agent, home)
  assert.equal(host.mcpHub.runtimeStats().connected, 1)
  first.child.kill('SIGTERM')
  await until(() => !host.liveAcpConnections.has(session.id), 'agent exit')
  assert.equal(host.mcpHub.runtimeStats().upstreams, 0)
  session.lastRemoteAgentId = agent.id
  const second = await host._ensureLiveAcpConnection(session, agent, home)
  assert.equal(second.resumedNatively, true)
  assert.equal(host.mcpHub.runtimeStats().connected, 1)
  host.updateSessionConfig({ sessionId: session.id, permissionMode: 'readonly' })
  assert.equal(host.mcpHub.runtimeStats().upstreams, 0)
  const fallback = await host._resolveSessionMcpServers(session, null, agent.id, { supportsHttpMcp: false })
  assert.equal(fallback.find((s) => s.name === 'hsocial-chrome')?.command, process.execPath)
  const disabled = await host._resolveSessionMcpServers({ ...session, mcpServerIds: [] }, null, agent.id,
    { supportsHttpMcp: true, lifetime: new AbortController().signal })
  assert.equal(disabled.some((s) => s.name === 'hsocial-chrome'), false)
  t.mock.method(host.mcpHub, 'connectManagedChrome', async () => { throw Object.assign(Error('loopback disabled'), { code: 'EPERM' }) })
  const blocked = await host._resolveSessionMcpServers(session, null, agent.id,
    { supportsHttpMcp: true, lifetime: new AbortController().signal })
  assert.equal(blocked.find((s) => s.name === 'hsocial-chrome')?.command, process.execPath)
})

test('Idle ACP releases the process and loads the same session on the next turn', async (t) => {
  const { host, send, view } = setup(t, { acpIdleMs: 200, canLoad: true })
  const id = await send('QUIET')
  const first = host.liveAcpConnections.get(id)
  await until(() => !host.liveAcpConnections.has(id) && !host.agentProcesses.pids().includes(first.child.pid), 'idle process exit')
  assert.equal(await send('QUIET again', { sessionId: id }), id)
  const second = host.liveAcpConnections.get(id)
  assert.notEqual(second.child, first.child)
  assert.equal(second.resumedNatively, true)
  assert.deepEqual(view(id).entries.filter((e) => e.kind === 'user').map((e) => e.text), ['QUIET', 'QUIET again'])
})

test('Only the latest idle conversation stays warm, pending approvals protect older processes', async (t) => {
  const { host, send } = setup(t, { acpIdleMs: 30_000, acpOtherIdleMs: 80, canLoad: true })
  const older = await send('QUIET older')
  const first = host.liveAcpConnections.get(older)
  host.pendingPermissions.set('pending', { sessionId: older })
  const recent = await send('QUIET recent')
  const second = host.liveAcpConnections.get(recent)
  await new Promise((r) => setTimeout(r, 180))
  assert.equal(host.liveAcpConnections.get(older), first)
  host.pendingPermissions.delete('pending')
  await until(() => !host.agentProcesses.pids().includes(first.child.pid), 'older process exit')
  await send('QUIET follow-up', { sessionId: recent })
  assert.equal(host.liveAcpConnections.get(recent), second)
  await send('QUIET return', { sessionId: older })
  assert.equal(host.liveAcpConnections.get(older).resumedNatively, true)
  await until(() => !host.liveAcpConnections.has(recent), 'the new older process to close')
})

test('Idle ACP protects background work, active terminals and a new turn, then retries', async (t) => {
  const { host, send } = setup(t, { acpIdleMs: 80, canLoad: true })
  const id = await send('go')
  const handle = host.liveAcpConnections.get(id)
  const stillLive = async () => {
    await new Promise((r) => setTimeout(r, 180))
    assert.equal(host.liveAcpConnections.get(id), handle)
  }
  await stillLive()
  handle.terminals.set('shell', { done: false })
  for (const asyncTaskId of ['cmd', 'mon']) {
    host._handleAsyncTask(handle, { sessionUpdate: 'async_task_state_update', asyncTaskId, state: 'completed' })
  }
  await stillLive()
  handle.terminals.get('shell').done = true
  host.activeRuns.set(id, { turnId: 'starting' })
  await stillLive()
  host.activeRuns.delete(id)
  await until(() => !host.liveAcpConnections.has(id), 'idle after work completed')
})

test('An agent without native session restore stays available for follow-ups', async (t) => {
  const { host, send } = setup(t, { acpIdleMs: 50 })
  const id = await send('QUIET')
  const first = host.liveAcpConnections.get(id)
  await new Promise((r) => setTimeout(r, 150))
  await send('QUIET again', { sessionId: id })
  assert.equal(host.liveAcpConnections.get(id), first)
})

test('An adapter that advertised load but failed it keeps the replacement process and history', async (t) => {
  const { host, send, view } = setup(t, { acpIdleMs: 120, canLoad: true, rejectLoad: true })
  const id = await send('QUIET first')
  await until(() => !host.liveAcpConnections.has(id), 'first idle process exit')
  await send('QUIET second', { sessionId: id })
  const replacement = host.liveAcpConnections.get(id)
  assert.equal(replacement.resumedNatively, false)
  assert.equal(replacement.canRestore, false)
  await new Promise((r) => setTimeout(r, 260))
  await send('QUIET third', { sessionId: id })
  assert.equal(host.liveAcpConnections.get(id), replacement)
  assert.deepEqual(view(id).entries.filter((e) => e.kind === 'user').map((e) => e.text), ['QUIET first', 'QUIET second', 'QUIET third'])
})

test('Background commands and monitors stay listed after the reply, and can be stopped', async (t) => {
  const { host, send, view } = setup(t)
  const id = await send('go')
  assert.deepEqual(view(id).background.map(({ id, kind, title, canStop }) => ({ id, kind, title, canStop })), [
    { id: 'cmd', kind: 'command', title: 'npm run dev', canStop: true },
    { id: 'mon', kind: 'monitor', title: 'watch log', canStop: false },
  ])
  assert.equal(host.isAgentRunning('claude-code'), true, 'an agent update must not end them')
  host.closeIdleConnectionsForAgent('claude-code')
  assert.ok(host.liveAcpConnections.has(id))

  await host.stopBackgroundTask({ sessionId: id, taskId: 'cmd' })
  await until(() => view(id).background.length === 1, 'the stopped command to leave the list')
  await assert.rejects(host.stopBackgroundTask({ sessionId: id, taskId: 'mon' }), /Agent/)
  assert.deepEqual(await host.stopBackgroundTask({ sessionId: id, taskId: 'gone' }), { ok: true })

  host._closeLiveAcp(id)
  assert.equal(view(id).background, undefined, 'they end with the agent process')
})

test('A turn the agent starts by itself is shown, and ends', async (t) => {
  const { host, send, view } = setup(t)
  const id = await send('WAKE')
  await until(() => view(id).entries.some((e) => e.text === 'it finished') && !host.activeRuns.has(id), 'the wake turn')
  assert.deepEqual(view(id).entries.map((e) => [e.kind, e.auto || e.text]), [
    ['user', 'WAKE'], ['assistant', 'started'], ['user', 'background'], ['assistant', 'it finished'],
  ])
  assert.equal(view(id).entries.at(-1).streaming, false)
  // The session keeps working normally afterwards.
  assert.equal(await send('again', { sessionId: id }), id)
  assert.equal(view(id).entries.at(-1).text, 'started')
})

test('A message sent during such a turn waits for it; stopping or losing the agent ends it', async (t) => {
  const { host, send, view } = setup(t)
  const id = await send('WAKE HANG')
  await until(() => host.activeRuns.has(id), 'the wake turn')
  assert.equal((await host.sendPrompt({ sessionId: id, text: 'next' })).queued, true)
  host.liveAcpConnections.get(id).child.kill('SIGKILL')
  await until(() => view(id).entries.some((e) => e.kind === 'user' && e.text === 'next') && !host.activeRuns.has(id), 'the queued message')
  assert.ok(view(id).entries.some((e) => e.kind === 'error'))

  const other = await send('WAKE HANG')
  await until(() => host.activeRuns.has(other), 'the second wake turn')
  host.cancelPrompt(other)
  assert.equal(host.activeRuns.has(other), false)
  assert.equal(host.liveAcpConnections.has(other), false)
})

test('Background work from another device keeps its limits and ends when access is withdrawn', async (t) => {
  const { host, send, view } = setup(t)
  let grant = { valid: true, grant: 'confirm_writes', epoch: 1 }
  host.attachDeviceGrantValidator(() => grant)
  const remote = { sourceDeviceId: 'phone', permissionCeiling: 'confirm_writes' }
  const id = await send('WAKE HANG', remote)
  await until(() => host.activeRuns.has(id), 'the wake turn')
  assert.equal(host.activeRuns.get(id).sourceDeviceId, 'phone')
  assert.equal(host.activeRuns.get(id).permissionMode, 'confirm_writes')
  host.cancelPrompt(id)

  const idle = await send('go', remote)
  assert.equal(view(idle).background.length, 2)
  grant = { valid: false }
  host.revokeSourceDevice('phone')
  assert.equal(view(idle).background, undefined)
  assert.equal(host.liveAcpConnections.has(idle), false)
})
