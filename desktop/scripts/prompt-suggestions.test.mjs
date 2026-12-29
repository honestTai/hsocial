import assert from 'node:assert/strict'
import { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { AcpHost, sanitizeSessionForClient } from '../bridge/acp-host.mjs'
import { AgentManager } from '../bridge/agent-manager.mjs'
import { DashboardStore } from '../bridge/dashboard-store.mjs'
import { sessionTools } from '../bridge/execution-context.mjs'
import { remoteSessionResult } from '../bridge/mobile-link.mjs'
import { nextReply, predictionPrompt } from '../bridge/sessions/suggestions.mjs'

function setup(t, protocol = 'acp') {
  const root = mkdtempSync(join(tmpdir(), 'hsocial-tab-'))
  const saved = { HSOCIAL_HOME: process.env.HSOCIAL_HOME, CODEX_HOME: process.env.CODEX_HOME }
  Object.assign(process.env, { HSOCIAL_HOME: root, CODEX_HOME: root })
  const events = []
  const emitEvent = (event) => events.push(event)
  const manager = new AgentManager({ emitEvent, skipAutoSchedule: true })
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent })
  host.attachAgentManager(manager)
  host.workbenchManager = { isPluginEnabled: () => false }
  const agent = {
    id: { acp: 'antigravity', codex: 'codex', claude: 'claude-code' }[protocol],
    protocol, binary: process.execPath, installed: true, defaultModel: 'other',
    models: [{ id: 'other', efforts: ['low'] }, { id: 'active', efforts: ['high', 'minimal', 'low'], defaultEffort: 'high' }],
  }
  host.listAgents = async () => ({ agents: [agent] })
  t.after(async () => {
    if (!host.disposed) await host.dispose()
    manager.dispose()
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const enable = (enabled = true) => manager.updateSettings({ promptSuggestionsEnabled: enabled })
  const send = async (extra = {}) => {
    const { sessionId, turnId } = await host.sendPrompt({ agentId: agent.id, modelId: 'active', text: 'Check this', ...extra })
    await host._waitForSessionIdle(sessionId, { turnId, timeoutMs: 5000 })
    await tick()
    assert.equal(host.activeRuns.has(sessionId), false)
    return store.getSession(sessionId)
  }
  const answer = (session) => host._setOrReplaceEntry(session, `a${session.entries.length}`, 'assistant', 'I found a bug.')
  return { host, store, manager, events, agent, send, enable, answer, root }
}

function pendingPredictions(host) {
  const calls = []
  host.runEphemeralPrompt = (options) => new Promise((resolve) => {
    calls.push({ ...options, finish: (text) => resolve({ ok: true, text }) })
  })
  return calls
}

// Replace only the external executable. Exercise real stdin/stdout framing, flags and turn finalization.
function fakeCli(t, events) {
  const calls = []
  const spawn = ChildProcess.prototype.spawn
  t.mock.method(ChildProcess.prototype, 'spawn', function (options) {
    if (options.file !== process.execPath || !['exec', '-p'].includes(options.args[1])) return spawn.call(this, options)
    calls.push({ args: options.args, cwd: options.cwd })
    const stdout = events.map((e) => JSON.stringify(e)).join('\n')
    const script = `process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(stdout)}))`
    return spawn.call(this, { ...options, file: process.execPath, args: [process.execPath, '-e', script] })
  })
  return calls
}

test('opt-in defaults off, survives reloads, emits only saved settings and rolls back failed opt-in', (t) => {
  const { manager, events, enable } = setup(t)
  const reload = () => {
    const fresh = new AgentManager({ skipAutoSchedule: true })
    try { return fresh.getPublicSettings().promptSuggestionsEnabled } finally { fresh.dispose() }
  }
  assert.equal(manager.getPublicSettings().promptSuggestionsEnabled, false)
  assert.ok(manager._saveState())
  writeFileSync(manager._statePath(), JSON.stringify({ autoUpdateEnabled: false }))
  assert.equal(reload(), false)
  writeFileSync(manager._statePath(), JSON.stringify({ promptSuggestionsEnabled: 'false' }))
  assert.equal(reload(), false)
  for (const enabled of [true, false]) {
    const settings = enable(enabled)
    assert.equal(settings.promptSuggestionsEnabled, enabled)
    assert.equal(reload(), enabled)
    assert.deepEqual(events.at(-1), { channel: 'agent:lifecycle', reason: 'settings_updated', settings })
  }
  t.mock.method(manager, '_saveState', () => false)
  const previous = structuredClone(manager.state)
  assert.throws(() => manager.updateSettings({ autoUpdateEnabled: true, promptSuggestionsEnabled: true, checkIntervalHours: 3, agentId: 'codex', prefs: { modelId: 'active' } }))
  assert.deepEqual(manager.state, previous)
  assert.equal(manager.getPublicSettings().promptSuggestionsEnabled, false)
  assert.equal(events.length, 2)
})

test('client, remote and disk snapshots share strict single-line filtering and length/count caps', (t) => {
  const { host, store } = setup(t)
  const session = host.createSession()
  const invalid = [null, {}, 123, '   ', 'a\nb', 'a\rb', 'a\u2028b', 'NONE', 'Cookie: sid=fixture', 'api_key=fixture',
    '密码：fixture', 'Bearer fixture', 'accessToken: fixture', 'https://user:fixture@example.invalid', 'sk-test-fixture',
    '-----BEGIN PRIVATE KEY-----', 'password=fixture', 'ghp_fixture', 'secret: fixture', 'Authorization: ***',
    'pwd: fixture', '登录态为fixture', '授权码：fixture', 'api\u200bKey: fixture']
  session.suggestedReplies = invalid
  assert.ok(!('suggestedReplies' in sanitizeSessionForClient(session)))
  session.suggestedReplies = [...invalid, '1. **建议：** “继续”', '- `Run tests`', '长'.repeat(200), 'fourth']
  const expected = ['继续', 'Run tests', '长'.repeat(160)]
  const projected = host.getSanitizedSession(session.id)
  assert.deepEqual(projected.suggestedReplies, expected)
  assert.deepEqual(remoteSessionResult({ session: projected }).session.suggestedReplies, expected)
  store.upsertSession(session)
  assert.deepEqual(store.getSession(session.id).suggestedReplies, expected)
  assert.ok(store.saveNow())
  const disk = readFileSync(join(store.sessionsDir, `${session.id}.json`), 'utf8')
  assert.ok(!disk.includes('fixture'))
  assert.deepEqual(JSON.parse(disk).suggestedReplies, expected)
  const reloaded = new DashboardStore(() => {})
  assert.deepEqual(reloaded.getSession(session.id).suggestedReplies, expected)
})

test('disabling clears evicted suggestions without loading unrelated history or changing its order', async (t) => {
  const { host, store, enable, manager } = setup(t)
  enable()
  const first = host.createSession()
  first.suggestedReplies = ['Run tests']
  store.upsertSession(first)
  const other = host.createSession()
  store.saveNow()
  const cold = new DashboardStore(() => {})
  const restored = new AcpHost({ store: cold, emitEvent() {} })
  restored.attachAgentManager(manager)
  assert.equal(cold.liveSessions().length, 0)
  enable(false)
  assert.deepEqual(cold.liveSessions().map((s) => s.id), [first.id])
  assert.equal(cold.getSession(first.id).suggestedReplies, undefined)
  assert.equal(cold.getSession(first.id).updatedAt, first.updatedAt)
  assert.ok(cold.saveNow())
  enable()
  assert.equal(new DashboardStore(() => {}).getSession(first.id).suggestedReplies, undefined)
  assert.ok(cold.getSession(other.id))
  await restored.dispose()
})

test('prompt uses only the latest two turns, redacts credentials, and output rejects echoes, labels and multiline', () => {
  const entries = ['old', 'old', 'check', 'password=fixture', 'Continue?', 'ready'].map((text, i) => ({ kind: i % 2 ? 'assistant' : 'user', text }))
  for (const kind of ['thought', 'tool', 'question']) entries.push({ kind, text: 'private fixture' })
  const prompt = predictionPrompt(entries)
  assert.ok(!/fixture|old/.test(prompt))
  assert.match(prompt, /check[\s\S]*Continue\?[\s\S]*ready/)
  assert.ok(predictionPrompt([...entries, { kind: 'assistant', text: '长'.repeat(9000) }]).length < 3500)
  for (const text of ['Next: NONE', '用户：继续\n然后', 'User: `continue`', '   ', 'Bearer fixture']) {
    assert.equal(nextReply(text, { entries }), null)
  }
  assert.equal(nextReply('`建议：再跑一遍`', { entries }), '再跑一遍')
})

test('Claude native switch, fields, echo filtering and single prediction per successful turn', async (t) => {
  const { host, events, enable, send, agent } = setup(t, 'claude')
  const lines = [{ type: 'result', subtype: 'success', result: 'ready' }, { type: 'prompt_suggestion', suggestion: 'Next: "Run tests"' }]
  const calls = fakeCli(t, lines)
  const fallback = pendingPredictions(host)
  assert.equal((await send()).suggestedReplies, undefined)
  assert.ok(!calls[0].args.includes('--prompt-suggestions'))
  enable()
  for (const key of ['suggestion', 'text', 'prompt']) {
    lines[1] = { type: 'prompt_suggestion', [key]: 'Next: "Run tests"' }
    const s = await send()
    assert.ok(calls.at(-1).args.includes('--prompt-suggestions'))
    assert.deepEqual(s.suggestedReplies, ['Run tests'])
    assert.ok(!events.some((e) => e.sessionId === s.id && e.running && e.session?.suggestedReplies?.length))
    assert.ok(events.some((e) => e.sessionId === s.id && !e.running && e.session?.suggestedReplies?.length))
  }
  assert.equal(fallback.length, 0)
  for (const origin of ['schedule', 'bot', 'delegate']) {
    assert.equal((await send({ origin })).suggestedReplies, undefined)
    assert.ok(!calls.at(-1).args.includes('--prompt-suggestions'))
  }
  assert.equal(fallback.length, 0)
  for (const suggestion of ['NONE', 'Check this', 'Cookie: fixture', 'one\ntwo']) {
    lines[1] = { type: 'prompt_suggestion', suggestion }
    assert.equal((await send()).suggestedReplies, undefined)
  }
  assert.equal(fallback.length, 0)
  agent.supportsPromptSuggestions = false
  await send()
  assert.ok(!calls.at(-1).args.includes('--prompt-suggestions'))
  assert.equal(fallback.length, 1)
  fallback[0].finish('NONE')
  assert.ok(!JSON.stringify(events).includes('fixture'))
})

for (const protocol of ['codex', 'acp']) {
  test(`${protocol} predicts on the active agent and model at minimum effort, clears on send and disable`, async (t) => {
    const { host, agent, events, enable, send, answer, store } = setup(t, protocol)
    host[protocol === 'codex' ? '_runCodexTurn' : '_runNativeAcpTurn'] = answer
    const calls = pendingPredictions(host)
    await send()
    assert.equal(calls.length, 0)
    enable()
    for (const origin of ['schedule', 'bot', 'delegate']) await send({ origin })
    assert.equal(calls.length, 0)
    const session = await send({ origin: 'user', permissionMode: 'full' })
    const sessionId = session.id
    const first = calls[0]
    assert.equal(first.agentId, agent.id)
    assert.equal(first.modelId, 'active')
    assert.equal(first.noTools, true)
    assert.equal(first.permissionMode, 'readonly')
    assert.equal(first.strictAgent, true)
    assert.ok(first.timeoutMs > 0 && first.timeoutMs <= 20_000)
    assert.equal(first.effort, 'minimal')
    assert.equal(first.title, 'Tab 下一步回复预测')
    assert.match(first.promptText, /Check this[\s\S]*I found a bug/)
    first.finish('User: `Fix it`')
    await tick()
    assert.deepEqual(session.suggestedReplies, ['Fix it'])
    assert.deepEqual(events.at(-1).session.suggestedReplies, ['Fix it'])
    assert.equal(events.at(-1).running, false)
    store.saveNow()
    assert.deepEqual(new DashboardStore(() => {}).getSession(sessionId).suggestedReplies, ['Fix it'])
    agent.models[1].efforts = ['high', 'low', 'none']
    const second = send({ sessionId })
    assert.equal(session.suggestedReplies, undefined)
    await second
    assert.equal(calls[1].effort, 'none')
    calls[1].finish('Now rerun it')
    await tick()
    agent.models[1].efforts = ['high']
    await send()
    assert.equal(calls[2].effort, null)
    enable(false)
    assert.ok(calls[2].signal.aborted)
    assert.equal(host._suggestionRuns.size, 0)
    assert.equal(session.suggestedReplies, undefined)
    assert.equal(events.findLast((e) => e.sessionId === sessionId).session.suggestedReplies, undefined)
    enable()
    calls[2].finish('stale')
    await tick()
    assert.ok(!JSON.stringify(events).includes('stale'))
  })
}

test('superseded runs cannot overwrite or unregister their successor, changed tail is discarded', async (t) => {
  const { host, enable, send, answer } = setup(t)
  host._runNativeAcpTurn = answer
  const calls = pendingPredictions(host)
  enable()
  const s = await send()
  await send({ sessionId: s.id })
  assert.equal(calls.length, 1)
  assert.ok(calls[0].signal.aborted)
  calls[0].finish('stale')
  await tick()
  assert.equal(host._suggestionRuns.get(s.id).controller.signal, calls[1].signal)
  assert.equal(s.suggestedReplies, undefined)
  s.entries.push({ id: 'changed', kind: 'assistant', text: 'additional details' })
  calls[1].finish('wrong tail')
  await tick()
  assert.equal(s.suggestedReplies, undefined)
  assert.equal(host._suggestionRuns.size, 0)
})

test('prediction failures, invalid results and model changes leave no events or persisted replies', async (t) => {
  const { host, enable, send, answer, store, events, agent } = setup(t)
  enable()
  host._runNativeAcpTurn = answer
  agent.models[1].efforts = ['high', 'low']
  for (const text of ['NONE', 'check this!', 'multi\nline', 'secret: fixture', '', null]) {
    host.runEphemeralPrompt = async () => {
      if (text === null) throw Error('private fixture')
      return { ok: true, text }
    }
    const s = await send()
    assert.equal(s.suggestedReplies, undefined)
    assert.equal(s.entries.at(-1).kind, 'assistant')
    assert.equal(host._suggestionRuns.size, 0)
  }
  const calls = pendingPredictions(host)
  const s = await send()
  assert.equal(calls[0].effort, 'low')
  host.updateSessionConfig({ sessionId: s.id, modelId: 'other' })
  assert.ok(calls[0].signal.aborted)
  calls[0].finish('wrong model')
  await tick()
  assert.ok(!JSON.stringify(events).includes('fixture'))
  assert.deepEqual(store.suggestedSessionIds(), [])
})

test('cancel, compact, delete and dispose abort predictions and clear cached replies', async (t) => {
  const { host, enable, send, answer, store } = setup(t)
  host._runNativeAcpTurn = answer
  const calls = pendingPredictions(host)
  enable()
  for (const action of ['cancelPrompt', 'compactSession', 'deleteSession', 'dispose']) {
    const s = await send()
    s.suggestedReplies = ['old']
    const call = calls.at(-1)
    await host[action](s.id)
    assert.ok(call.signal.aborted)
    call.finish('stale')
    await tick()
    assert.equal(s.suggestedReplies, undefined)
    if (action === 'deleteSession') assert.equal(store.getSession(s.id), null)
  }
})

test('failed, empty, pending-input and queued turns are skipped', async (t) => {
  const { host, enable, send, answer, agent } = setup(t)
  const calls = pendingPredictions(host)
  enable()
  for (const kind of ['permission', 'question', 'empty', 'failure']) {
    host._runNativeAcpTurn = async (s) => {
      if (kind === 'empty') return
      if (kind !== 'failure') s.entries.push({ id: kind, kind, status: 'pending' })
      answer(s)
      if (kind === 'failure') throw Error('failed')
    }
    await send()
  }
  assert.equal(calls.length, 0)
  let finish
  host._runNativeAcpTurn = async (s) => {
    if (!finish) await new Promise((resolve) => { finish = resolve })
    answer(s)
  }
  const { sessionId } = await host.sendPrompt({ agentId: agent.id, text: 'first' })
  await host.sendPrompt({ sessionId, text: 'second', followUpMode: 'queue' })
  finish()
  await tick()
  assert.equal(calls.length, 1)
  assert.match(calls[0].promptText, /second/)
  calls[0].finish('NONE')
})

for (const protocol of ['claude', 'codex']) {
  test(`${protocol} noTools is isolated, non-persistent, read-only and does not resolve workbench MCPs`, async (t) => {
    const { host, agent, enable, root } = setup(t, protocol)
    enable()
    agent.appServer = true
    writeFileSync(join(root, 'config.toml'), '[mcp_servers.example]\ncommand="unused"\n')
    const calls = fakeCli(t, protocol === 'claude' ? [{ type: 'result', subtype: 'success', result: 'OK' }] :
      [{ type: 'item.completed', item: { type: 'agent_message', text: 'OK' } }])
    host.workbenchManager.resolveRuntimeMcpServers = () => assert.fail('resolved MCPs')
    host._sharedMcps = () => assert.fail('shared MCPs')
    host._ensureCollabServer = () => assert.fail('collaboration MCP')
    const result = await host.runEphemeralPrompt({ agentId: agent.id, modelId: 'active', effort: 'minimal', noTools: true, permissionMode: 'full', promptText: 'predict' })
    assert.equal(result.text, 'OK')
    const { args, cwd } = calls[0]
    assert.ok(cwd.startsWith(join(root, 'dashboard', 'spool')))
    assert.ok(!args.some((arg) => /workbench_agents|hsocial-chrome|--mcp-config|--prompt-suggestions|dangerously/.test(arg)))
    if (protocol === 'claude') {
      assert.ok(args.includes('--no-session-persistence') && args.includes('--strict-mcp-config'))
      assert.equal(args[args.indexOf('--tools') + 1], '')
      assert.equal(args[args.indexOf('--permission-mode') + 1], 'plan')
    } else {
      for (const arg of ['exec', '--ephemeral', 'read-only', 'approval_policy="never"', 'model_reasoning_effort="minimal"', 'mcp_servers.example.enabled=false']) assert.ok(args.includes(arg))
      assert.equal(args[args.indexOf('-m') + 1], 'active')
    }
  })
}

test('ACP noTools offers no client tools, MCPs, project or personal preamble and keeps the selected model', async (t) => {
  const { host, agent, store } = setup(t)
  const blocked = { _noTools: true, _ephemeral: true }
  host.workbenchManager.resolveRuntimeMcpServers = () => assert.fail('resolved MCPs')
  assert.deepEqual(sessionTools(host.workbenchManager, blocked), { chrome: false, servers: [] })
  assert.deepEqual(await host._resolveSessionMcpServers(blocked), [])
  agent.binary = process.execPath
  agent.acpArgs = ['-e', `
    const send = obj => console.log(JSON.stringify({ jsonrpc: '2.0', ...obj }))
    const seen = []
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line)
      if (method === 'initialize') {
        seen.push(Object.keys(params.clientCapabilities).length)
        return send({id,result:{protocolVersion:1,agentCapabilities:{_meta:{antigravity:{systemPrompt:{append:true}}}}}})
      }
      if (method === 'session/new') {
        seen.push(params.mcpServers.length, params._meta?.claudeCode?.options ?? Boolean(params._meta))
        return send({id,result:{sessionId:'test',configOptions:[
          {id:'model',type:'select',name:'Model',currentValue:'default',options:[{value:'active',name:'Active'}]}
        ]}})
      }
      if (method === 'session/set_config_option') seen.push(params.value)
      if (method === 'session/prompt') {
        seen.push(params.prompt[0].text)
        send({method:'session/update',params:{sessionId:'test',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify(seen)}}}})
        return send({id,result:{stopReason:'end_turn'}})
      }
      send({id,result:{}})
    })`]
  const result = await host.runEphemeralPrompt({ agentId: agent.id, modelId: 'active', effort: 'minimal', permissionMode: 'full', noTools: true, promptText: 'predict', timeoutMs: 5000 })
  assert.equal(result.ok, true)
  assert.deepEqual(JSON.parse(result.text), [0, 0, false, 'active', 'minimal', 'predict'])
  agent.id = 'claude-code'
  const claude = await host.runEphemeralPrompt({ agentId: agent.id, modelId: 'active', noTools: true, promptText: 'predict', timeoutMs: 5000 })
  assert.equal(claude.ok, true)
  assert.deepEqual(JSON.parse(claude.text), [0, 0, {
    tools: [], strictMcpConfig: true, persistSession: false, settings: { disableAllHooks: true },
  }, 'plan', 'active', 'predict'])
  assert.equal(store.sessionCount, 0)
})

test('prediction excerpts bound scanning and keep both UTF-16 boundaries intact', () => {
  for (const length of [719, 1199]) {
    const text = 'password=old ' + '前'.repeat(5000) + '😀' + '文'.repeat(length)
    const prompt = predictionPrompt([{ kind: 'user', text }])
    assert.ok(prompt.endsWith('文'.repeat(Math.min(720, length))))
    assert.doesNotMatch(prompt, /[\uD800-\uDFFF]/u)
  }
})

test('unverified agents skip fallback and noTools execution', async t => {
  const { host, enable, send, answer, agent } = setup(t)
  agent.id = 'gemini'
  enable()
  host._runNativeAcpTurn = answer
  const run = t.mock.method(host, 'runEphemeralPrompt')
  await send()
  assert.equal(run.mock.callCount(), 0)
  assert.equal((await host.runEphemeralPrompt({ agentId: agent.id, noTools: true, promptText: 'predict' })).ok, false)
})

test('two prediction slots include cancelled children until they settle, bulk archive drops all suggestions', async t => {
  const { host, enable, send, answer, store, agent } = setup(t)
  host._runNativeAcpTurn = answer
  const calls = pendingPredictions(host)
  enable()
  const first = await send()
  const second = await send()
  await send()
  assert.equal(calls.length, 2)
  first.suggestedReplies = ['old']
  store.upsertSession(first)
  assert.equal(host.archiveSessions({ sessionIds: [first.id] }).count, 1)
  assert.equal(first.suggestedReplies, undefined)
  assert.equal(host._canSuggest(first), false)
  assert.ok(calls[0].signal.aborted)
  const epoch = host._suggestionEpoch
  host.onAgentConfigChanged(agent.id)
  assert.ok(host._suggestionEpoch > epoch)
  assert.ok(calls[1].signal.aborted)
  await send()
  assert.equal(calls.length, 2)
  for (const call of calls) call.finish('stale')
  await tick()
  assert.equal(first.suggestedReplies, undefined)
  assert.equal(second.suggestedReplies, undefined)
  await send()
  assert.equal(calls.length, 3)
  calls.at(-1).finish('NONE')
})

test('the prediction deadline includes agent discovery', async t => {
  const { host, enable, agent } = setup(t)
  enable()
  const session = host.createSession({ agentId: agent.id, modelId: 'active' })
  session.entries.push({ kind: 'user', text: 'Check this' }, { id: 'a', kind: 'assistant', text: 'Done' })
  host.listAgents = () => new Promise(() => {})
  const calls = pendingPredictions(host)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const scheduled = host._scheduleNextReplyPrediction(session, { turnId: 't', lastAssistantEntryId: 'a', modelId: 'active' })
  assert.equal(host._suggestionRuns.size, 1)
  t.mock.timers.tick(20_000)
  await scheduled
  assert.equal(host._suggestionRuns.size, 0)
  assert.equal(calls.length, 0)
})

test('ephemeral cleanup covers failed context writes, old spools and live owners', async t => {
  const { host, store, events, agent } = setup(t)
  const ensure = host._ensureSessionSpoolDir.bind(host)
  host._ensureSessionSpoolDir = (session, ...rest) => {
    mkdirSync(join(host.spoolRoot, session.id, 'context.json'), { recursive: true })
    return ensure(session, ...rest)
  }
  const result = await host.runEphemeralPrompt({ agentId: agent.id, noTools: true, promptText: 'predict' })
  assert.equal(result.ok, false)
  assert.deepEqual(readdirSync(host.spoolRoot), [])
  assert.ok(!events.some(e => e.reason === 'persist_warning'))
  const old = new Date(Date.now() - 3601_000)
  for (const name of ['ephem_stale', 'ephem_live', 'ephem_new', 'ordinary']) {
    const path = join(host.spoolRoot, name)
    mkdirSync(path)
    if (name === 'ephem_live') writeFileSync(join(path, 'context.json'), JSON.stringify({ ownerPid: process.pid }))
    if (name !== 'ephem_new') utimesSync(path, old, old)
  }
  const fresh = new AcpHost({ store, emitEvent() {} })
  assert.ok(!existsSync(join(host.spoolRoot, 'ephem_stale')))
  assert.deepEqual(readdirSync(host.spoolRoot).sort(), ['ephem_live', 'ephem_new', 'ordinary'])
  await fresh.dispose()
})
