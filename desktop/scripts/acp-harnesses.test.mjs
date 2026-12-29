import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, posix, win32 } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { ACP_HARNESSES, CLI_DEFAULT_MODEL } from '../bridge/acp-harnesses.mjs'
import { AcpHost, agentCapabilities, resolveAgentBinary, resolveCollabAgentAndModel, selectAutomaticAgent } from '../bridge/acp-host.mjs'
import { AgentManager, getAgentLifecycleSpec } from '../bridge/agent-manager.mjs'
import { AgentLogin, readPrompt } from '../bridge/agent-login.mjs'
import { DashboardStore } from '../bridge/dashboard-store.mjs'
import { VPS_DEPLOYABLE_AGENTS } from '../bridge/vps-deployer.mjs'

// Compare the command lines independently of the runtime catalog. A missing [] would start `acp` twice.
const commands = {
  copilot: 'copilot --acp', cursor: 'cursor-agent acp', pi: 'pi-acp', cline: 'cline --acp',
  kilo: 'kilo acp', kiro: 'kiro-cli acp', goose: 'goose acp', droid: 'droid exec --output-format acp-daemon',
  auggie: 'auggie --acp', vibe: 'vibe-acp', grok: 'grok agent stdio', codebuddy: 'codebuddy --acp',
  qoder: 'qodercli --acp', minimax: 'code-acp acp', devin: 'devin acp', junie: 'junie --acp=true',
  'gitlab-duo': 'duo acp', bob: 'bob acp', amp: 'amp-acp', hermes: 'hermes acp', openclaw: 'openclaw acp', dsh: 'dsh acp',
}

test('ACP commands and package allowlist agree across desktop, Linux nodes and Windows shims', () => {
  assert.deepEqual(Object.keys(ACP_HARNESSES).sort(), Object.keys(commands).sort())
  for (const [id, command] of Object.entries(commands)) {
    const spec = getAgentLifecycleSpec(id)
    const [bin, ...args] = command.split(' ')
    assert.equal(spec.binaryNames[0], bin)
    assert.deepEqual(spec.acpArgs, args)
    assert.equal(spec.supportsAutoInstall, Boolean(spec.npmPackage))
    assert.ok(Object.isFrozen(spec) && Object.isFrozen(spec.acpArgs))
    const vps = VPS_DEPLOYABLE_AGENTS.find((a) => a.id === id)
    assert.equal(vps?.npmPackage, spec.npmPackage)
    for (const platform of ['win32', 'linux', 'darwin']) {
      const windows = platform === 'win32'
      const base = windows ? 'C:\\User Files\\bin' : '/home/Example User/bin'
      const file = (name) => (windows ? win32 : posix).join(base, name + (windows ? '.cmd' : ''))
      const files = new Set([file(bin)])
      const opts = { platform, home: base, env: { PATH: base }, skipManaged: true, exists: (p) => files.has(p) }
      if (spec.requiresBinary) {
        assert.equal(resolveAgentBinary(id, spec.binaryNames, opts).binary, null)
        files.add(file(spec.requiresBinary))
      }
      assert.equal(resolveAgentBinary(id, spec.binaryNames, opts).binary, file(bin))
    }
  }
  assert.equal(getAgentLifecycleSpec('untrusted-package'), null)
  assert.equal(getAgentLifecycleSpec('__proto__'), null)
  assert.equal(getAgentLifecycleSpec('copilot').npmPackage, '@github/copilot')
  assert.equal(getAgentLifecycleSpec('codebuddy').npmPackage, '@tencent-ai/codebuddy-code')
})

test('a missing Pi cannot fuzzy match Copilot and a missing adapter cannot launch plain pi', () => {
  const agents = [{ id: 'copilot', name: 'GitHub Copilot CLI', installed: true, binary: 'copilot', models: [] },
    { id: 'pi', name: 'Pi', installed: false, models: [] }]
  assert.equal(resolveCollabAgentAndModel({ agents }, {}, { agent: 'Pi' }).ok, false)
  assert.equal(resolveCollabAgentAndModel({ agents }, {}, { agent: 'copilot' }).agent.id, 'copilot')
  assert.equal(resolveAgentBinary('pi', ['pi-acp'], { skipManaged: true, exists: (p) => basename(p) === 'pi' }).binary, null)
})

test('setup, automatic selection and model shorthands never choose the gateway implicitly', () => {
  const gateway = { ...ACP_HARNESSES.openclaw, installed: true, binary: 'openclaw', models: [{ id: 'remote-only' }] }
  const local = { id: 'cline', installed: true, binary: 'cline', models: [] }
  const agents = [gateway, local, { id: 'codex', installed: false }]
  assert.equal(selectAutomaticAgent([gateway], ['codex', 'claude-code']), null)
  assert.equal(selectAutomaticAgent(agents, ['codex', 'claude-code']), local)
  assert.equal(selectAutomaticAgent(agents, ['openclaw']), local)
  const delegate = (agent) => resolveCollabAgentAndModel({ agents }, { agentId: 'cline' }, { agent })
  assert.equal(delegate('claw').ok, false)
  assert.equal(delegate('remote-only').ok, false)
  assert.equal(delegate('OpenClaw').agent, gateway)
})

test('Copilot device sign-in accepts only GitHub’s device page and discards URLs and codes on exit', async () => {
  const page = 'https://github.com/login/device'
  for (const url of [`${page}.example`, 'https://github.com.example/login/device', 'https://github.com/other', 'https://claude.ai/']) {
    assert.deepEqual(readPrompt(`${url} ABCD-EFGH`, 'copilot'), { url: null, code: null })
  }
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
  const login = new AgentLogin({
    resolveBinary: async () => 'copilot',
    spawn: (binary, args) => {
      assert.deepEqual([binary, ...args], ['copilot', 'login', '--device-code'])
      child.stderr.write(`Visit ${page}?from=cli\nABCD-EFGH\n`)
      return child
    },
  })
  const start = await login.start('copilot', { remote: true })
  assert.equal(start.url, page)
  assert.equal(start.code, 'ABCD-EFGH')
  child.emit('close', 0)
  await new Promise((done) => setImmediate(done))
  const end = await login.status('copilot')
  assert.equal(end.state, 'done')
  assert.equal(end.code, null)
  assert.equal(end.url, null)
  login.dispose()
})

const fixture = `
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const [log,kind]=process.argv.slice(2)
const send = (obj) => console.log(JSON.stringify({ jsonrpc: '2.0', ...obj }))
const cfg = [{ id: 'provider/model', category: 'model', type: 'select', name:'Model', currentValue: 'one',
  options: [{ group: 'local', name: 'Local', options: [{ value: 'one', name: 'One' }, { value: 'two', name: 'Two' }] }] }]
createInterface({ input:process.stdin }).on('line', line => {
  const {id, method, params} = JSON.parse(line)
  if (!method) return
  appendFileSync(log, JSON.stringify([kind,method,params?.configId,params?.value || params?.modelId,params?.mcpServers?.length])+'\\n')
  if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  if (method === 'session/new') {
    if (kind==='cursor-agent') return send({ id,error:{code:-32000,message:'private diagnostic'} })
    const sessionId = 'fixture'
    if (kind==='copilot') return send({ id, result: { sessionId, configOptions: cfg } })
    if (kind==='cline') return send({ id, result: { sessionId, models: {currentModelId:'one',availableModels:[{modelId:'one'},{modelId:'two'}]} } })
    return send({ id, result:{sessionId} })
  }
  if (method === 'session/prompt') {
    for (const text of ['hello ', 'workbench']) send({method:'session/update', params:{sessionId:'fixture',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
    return send({id,result:{stopReason:'end_turn'}})
  }
  send({ id, result: {} })
})`

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'hsocial-harness-'))
  const bin = join(home, 'bin')
  const script = join(home, 'fixture.mjs')
  const log = join(home, 'events')
  mkdirSync(bin)
  writeFileSync(script, fixture)
  const files = ['copilot','cline','pi','pi-acp','cursor-agent','openclaw','droid','vibe-acp']
  for (const name of files) writeFileSync(join(bin, name + (process.platform === 'win32' ? '.cmd' : '')), '', { mode: 0o700 })
  const env = { HSOCIAL_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, PATH: bin }
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
  Object.assign(process.env, env)
  const manager = new AgentManager({ skipAutoSchedule: true, probeVersionFn: () => { throw new Error('unexpected version probe') } })
  const host = new AcpHost({ store: new DashboardStore(() => {}), emitEvent() {} })
  host.attachAgentManager(manager)
  t.after(async () => {
    await host.dispose()
    manager.dispose()
    for (const [key,value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, {recursive:true, force:true, maxRetries:5})
  })
  const launches = []
  const start = host.agentProcesses.start.bind(host.agentProcesses)
  host.agentProcesses.start = (spawn, binary, args, options) => {
    // Avoid launching any real local CLIs. Exercise the actual process manager and ACP SDK.
    const name = basename(binary).replace(/\.cmd$/, '')
    if (dirname(binary) !== bin) return start(spawn, process.execPath, ['-e', 'process.exit(1)'], options)
    launches.push([name,...args].join(' '))
    return start(spawn, process.execPath, [script, log, name], options)
  }
  const events = () => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const run = (agentId, modelId, permissionMode = 'readonly') => host.runEphemeralPrompt({ agentId, modelId, permissionMode, promptText:'test', timeoutMs:8000 })
  return { host, manager, launches, events, run }
}

test('discovery is scoped, cached and read-only, then a real stdio turn selects the requested ACP model', {timeout: 25000}, async (t) => {
  const { host, launches, events, run } = setup(t)
  const list = await host.listPublicAgents({ refresh: true })
  const copilot = list.agents.find((a) => a.id === 'copilot')
  assert.ok(copilot.installed && copilot.modelsDeferred && copilot.supportsAutoInstall)
  assert.equal(copilot.defaultModel, CLI_DEFAULT_MODEL)
  for (const key of ['binary','npmPackage','acpArgs','env']) assert.equal(key in copilot, false)
  assert.deepEqual(launches, [])
  const discover = (id) => host.listPublicAgents({ discoverModels:id })
  await Promise.all([discover('copilot'),discover('copilot'),discover('cline')])
  assert.deepEqual(launches, ['copilot --acp','cline --acp'])
  assert.equal(events().some(([,method]) => method.startsWith('session/set_')), false)
  const catalog = await host.listAgents({refresh:true})
  for (const id of ['copilot','cline']) {
    assert.deepEqual(catalog.agents.find((a) => a.id === id).models.map((m) => m.id), ['one','two'])
    assert.equal((await run(id,'two')).text,'hello workbench')
  }
  assert.deepEqual(events().filter(([,m]) => m.startsWith('session/set_')).map((e) => e.slice(0,4)), [
    ['copilot','session/set_config_option','provider/model','two'], ['cline','session/set_model',null,'two'],
  ])
  for (const id of ['vibe','droid']) assert.equal((await run(id)).ok,true)
  assert.deepEqual(launches.slice(-2),['vibe-acp','droid exec --output-format acp-daemon'])
  assert.ok(!JSON.stringify(events()).includes(CLI_DEFAULT_MODEL))
})

test('adapters without session MCP never receive tools, lower permissions fail before spawn, auth errors stay private', {timeout:20000}, async (t) => {
  const { host, manager, launches, events, run } = setup(t)
  await assert.rejects(manager.installOrUpdateAgent('cursor'), {code:'UNSUPPORTED'})
  await assert.rejects(manager.installOrUpdateAgent('arbitrary'), {code:'USAGE'})
  manager.updateSettings({agentId:'pi', prefs:{ modelId:'test' }})
  assert.equal(manager.agentPrefs('pi').modelId,'test')
  await host.listAgents({discoverModels:'openclaw'})
  for (const id of ['pi','openclaw']) {
    assert.equal(agentCapabilities({id,installed:true,protocol:'acp'}).mcp,'unavailable')
    const before = launches.length
    assert.match((await run(id)).error,/完全访问/)
    assert.equal(launches.length,before)
    host._resolveSessionMcpServers = async () => { throw new Error('unexpected MCP connection') }
    assert.equal((await run(id,undefined,'full')).ok,true)
    assert.equal(events().filter(([,m]) => m==='session/new').at(-1)[4],0)
  }
  assert.deepEqual(launches,['pi-acp','openclaw acp'])
  host._resolveSessionMcpServers = async () => []
  const signedOut = await run('cursor')
  assert.match(signedOut.error,/登录/)
  assert.doesNotMatch(signedOut.error,/private diagnostic/)
})
