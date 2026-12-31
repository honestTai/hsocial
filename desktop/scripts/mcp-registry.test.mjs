import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { dirname, join } from 'node:path'
import { physicalTmpdir } from './physical-tmpdir.mjs'
import { McpRegistry } from '../bridge/mcp/registry.mjs'
import { normalizeScope } from '../bridge/mcp/policy-store.mjs'
import { mcpInstanceKey, sanitizeArgsForPublic, sanitizeUrlForPublic, mcpEnvironment } from '../bridge/mcp/identity.mjs'
import { codexSuppressionArgs } from '../bridge/mcp/runtime-planner.mjs'
import { sessionTools, describeWorkspace } from '../bridge/execution-context.mjs'
import { createRpcRegistry } from '../bridge/rpc/registry.mjs'
import { mcpRpcModule } from '../bridge/rpc/mcp.mjs'
import { manageSpec, runManage } from '../bridge/remote-manage.mjs'
import { WorkbenchManager } from '../bridge/workbench-manager.mjs'
import { AcpHost } from '../bridge/acp-host.mjs'

function fixture(t, extra = {}) {
  const home = mkdtempSync(join(physicalTmpdir(), 'hsocial-registry-')), homeDir = join(home, 'wb')
  const put = (path, value) => {
    const target = join(home, path)
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 })
  }
  const events = [], revoked = []
  const options = { agentHome: home, homeDir, hostId: 'here', watch: false, codexHome: join(home,'.codex'), agents: ['codex','claude-code','kimi','pi','openclaw'],
    emitEvent: event => events.push(event), onChange: ids => revoked.push(...ids), ...extra }
  const reg = new McpRegistry(options)
  const rpc = target => createRpcRegistry({ target, modules: [mcpRpcModule], context: { mcpRegistry: reg } })
  const external = () => reg.getSnapshot().items.filter(v => v.owner === 'agent')
  const manager = { mcpRegistry: reg, getEnrichedProjects: async () => [] }
  t.after(() => {
    reg.dispose()
    rmSync(home, { recursive: true, force: true })
  })
  return { home, homeDir, put, reg, external, rpc, manager, options, events, revoked }
}
const codexFile = '.codex/config.toml'
const config = (name, spec) => ({ mcpServers: { [name]: spec } })
const server = { command: 'npx', args: ['-y','example-mcp@1','/A'] }

test('live watcher filters unrelated writes, debounces atomic saves and stops on disposal', async t => {
  const { reg, home, homeDir, put, events, external } = fixture(t, { watch: true })
  put('.claude.json', {})
  put('.cursor/mcp.json', {})
  // Sandboxed macOS can return a handle and then reject directory events asynchronously.
  const watch = fs.watch
  const failures = []
  const directoryWatch = t.mock.method(fs, 'watch', (...args) => {
    try {
      return watch(...args).on('error', e => failures.push(e.code))
    } catch (e) {
      failures.push(e.code)
      throw e
    }
  })
  await reg.init()
  if (process.platform === 'darwin' && failures.length === 2 && failures.every(code => code === 'EMFILE')) {
    assert.equal(reg.getRuntimeSnapshot().watchedDirs, 0)
    // Exercise real writes and debounce via file events when FSEvents is denied.
    // This adapter is test-only. Production leaves failed directories unwatched.
    t.diagnostic('Directory watches returned EMFILE. Using native file events for this test.')
    directoryWatch.mock.mockImplementation((dir, opts, listener) =>
      watch(join(dir, dir === home ? '.claude.json' : 'mcp.json'), opts, listener))
    await reg.refresh()
  }
  const revision = reg.revision
  const refresh = t.mock.method(reg, 'refresh')
  assert.equal(reg.getRuntimeSnapshot().watchedDirs, 2)
  put('.cursor/unrelated.json', {})
  await delay(550)
  assert.equal(refresh.mock.callCount(), 0)
  put('.cursor/mcp.json', config('temporary', server))
  put('.cursor/replacement', config('final', server))
  renameSync(join(home, '.cursor/replacement'), join(home, '.cursor/mcp.json'))
  await t.waitFor(() => assert.equal(events.length, 1), { timeout: 5000 })
  assert.deepEqual(events, [{ channel: 'mcp:changed', hostId: 'here', revision: revision + 1 }])
  assert.deepEqual(external().map(v => v.name), ['final'])
  assert.equal(existsSync(homeDir), false)
  assert.equal(refresh.mock.callCount(), 1)
  reg.dispose()
  put('.cursor/mcp.json', {})
  await delay(550)
  assert.equal(refresh.mock.callCount(), 1)
  assert.equal(reg.getRuntimeSnapshot().watcherActive, false)
  assert.equal(reg.getRuntimeSnapshot().watchedDirs, 0)
})

test('watch failures are isolated, project removal closes handles and Workbench disposal cancels pending refresh', async t => {
  const { options, home, put, events } = fixture(t)
  put('.claude/settings.json', {})
  put('project/.cursor/mcp.json', {})
  put('custom-codex/config.toml', '')
  if (process.platform !== 'win32') symlinkSync(join(home, 'project'), join(home, '.gemini'))
  const handles = new Map()
  t.mock.method(fs, 'watch', (dir, opts, listener) => {
    if (dir === join(home, '.claude')) throw Object.assign(new Error(), { code: 'ENOSPC' })
    const handle = new EventEmitter().on('change', listener)
    handle.close = () => handles.delete(dir)
    handle.persistent = opts.persistent
    handles.set(dir, handle)
    return handle
  })
  const manager = new WorkbenchManager({ ...options, watch: true, codexHome: join(home, 'custom-codex'), skillRoots: [] })
  t.after(() => manager.dispose())
  await manager.init()
  const reg = manager.mcpRegistry
  assert.deepEqual([...handles.keys()].sort(), [home, join(home, 'custom-codex')].sort())
  assert.ok([...handles.values()].every(h => h.persistent === false))
  const codex = handles.get(join(home, 'custom-codex'))
  const refresh = t.mock.method(reg, 'refresh')
  codex.emit('change', 'change', 'unrelated.toml')
  await delay(550)
  assert.equal(refresh.mock.callCount(), 0)
  put('custom-codex/config.toml', '[mcp_servers.added]\ncommand="node"')
  codex.emit('change', 'rename', 'config.toml')
  codex.emit('change', 'change', 'config.toml')
  await t.waitFor(() => assert.equal(reg.getSnapshot().items.some(i => i.name === 'added'), true), { timeout: 5000 })
  assert.equal(refresh.mock.callCount(), 1)
  assert.deepEqual(events.filter(e => e.channel === 'mcp:changed'), [
    { channel: 'mcp:changed', hostId: 'here', revision: reg.revision },
  ])
  manager.projects = [{ id: 'p', path: join(home, 'project') }]
  await reg.refresh()
  assert.equal(reg.getRuntimeSnapshot().watchedDirs, 4)
  manager.projects = []
  await reg.refresh()
  assert.equal(handles.size, 2)
  handles.get(home).emit('error', new Error('watch failed'))
  assert.equal(reg.getRuntimeSnapshot().watchedDirs, 1)
  const beforeDispose = refresh.mock.callCount()
  codex.emit('change', 'rename', 'config.toml')
  manager.dispose()
  assert.equal(handles.size, 0)
  await delay(550)
  assert.equal(refresh.mock.callCount(), beforeDispose)
  await reg.refresh()
  assert.equal(handles.size, 0)
})

test('mcp.runtime is read-only and returns only aggregate metrics on desktop, daemon and remote', async t => {
  const { reg, manager, put, rpc, events } = fixture(t, { agents: ['codex', 'pi'] })
  put(codexFile, '[mcp_servers.private]\ncommand="/private/bin/demo"\nargs=["--token","fixture-secret"]')
  await reg.init()
  await reg.add({ command: 'private-command', env: { TOKEN: 'private-key' } })
  const acpHost = { mcpHub: { runtimeStats: () => ({
    upstreams: 4, connected: 3, pids: [987651, 987652], command: '/private/bin/demo', env: { SECRET: 'fixture-secret' },
  }) } }
  const expected = {
    schemaVersion: 2, hostId: 'here', revision: reg.revision,
    hub: { upstreams: 4, connected: 3, activeProcesses: 2 }, watcherActive: false, watchedDirs: 0,
    agentStats: [
      { agentId: 'codex', protocol: 'codex', supportsSessionMcp: true, nativeCount: 1, managedCount: 1, disabledCount: 3 },
      { agentId: 'pi', protocol: 'acp', supportsSessionMcp: false, nativeCount: 0, managedCount: 0, disabledCount: 0 },
    ],
  }
  const method = 'mcp.runtime', spec = manageSpec(method)
  assert.equal(spec.grant, 'readonly')
  assert.equal(spec.write, false)
  assert.equal(mcpRpcModule.methods[method].effect, 'read')
  const refresh = t.mock.method(reg, 'refresh')
  const eventCount = events.length
  for (const target of ['desktop', 'daemon']) {
    const bridge = createRpcRegistry({ target, modules: [mcpRpcModule], context: { workbenchManager: manager, acpHost } })
    const remote = (name, args) => bridge.dispatch(name, args, { remote: true })
    const results = [await bridge.dispatch(method), await runManage(spec, method, { expectedHostId: 'here' }, remote)]
    assert.doesNotMatch(JSON.stringify(results), /98765|pids?|private|fixture-secret|command|args|env|token/i)
    for (const result of results) assert.deepEqual(result, expected)
    await assert.rejects(runManage(spec, method, { expectedHostId: 'wrong' }, remote), { code: 'invalid_target' })
  }
  assert.deepEqual((await rpc('desktop').dispatch(method)).hub, { upstreams: 0, connected: 0, activeProcesses: 0 })
  assert.equal(refresh.mock.callCount(), 0)
  assert.equal(events.length, eventCount)
})

test('first launch and repeated refresh are read-only, complete and private', async t => {
  const { reg, external, homeDir, put, rpc } = fixture(t)
  put('.claude.json', { mcpServers: Object.fromEntries(Array.from({ length: 75 }, (_, i) => ['server' + i, { url: `https://example.test/${i}`, headers: { Authorization: 'fixture-secret' } }])) })
  await reg.init()
  const items = external()
  assert.equal(items.length, 75)
  assert.ok(items.every(i => i.policy.mode === 'follow_native' && !i.policy.shareWithOtherAgents && i.policy.isolation === 'session'))
  assert.equal(reg.planner.plan({ agentId: 'codex' }).managedMounts.length, 0)
  const snapshot = await rpc('daemon').dispatch('mcp.refresh')
  assert.doesNotMatch(JSON.stringify(snapshot), /fixture-secret/)
  assert.equal(existsSync(homeDir), false)
})

test('same name, disabled origins and independent credentials never mix', async t => {
  const { reg, external, put } = fixture(t)
  put('.claude.json', config('same', { url: 'https://a.test/A', env: { A: 'first' }, headers: { X: 'first' } }))
  put('.cursor/mcp.json', config('same', { url: 'https://a.test/a', env: { B: 'second' }, headers: { Y: 'second' }, disabled: true }))
  put('.kimi/mcp.json', config('same', { url: 'https://a.test/A', env: { B: 'second' } }))
  await reg.init()
  assert.equal(external().length, 3)
  const a = external().find(i => i.sources[0].agentId === 'claude-code')
  await reg.setShare(a.id, true)
  const [spec] = reg.planner.resolve({ agentId: 'codex' }).servers
  assert.deepEqual(spec.env, { A: 'first' })
  assert.deepEqual(spec.headers, { X: 'first' })
  assert.equal(external().find(i => i.sources[0].agentId === 'cursor').sources[0].status, 'disabled')
})

test('identity preserves command, case, cwd, package version, argument boundaries and account', () => {
  const variants = [server, { ...server, command: '/opt/npx' }, { ...server, cwd: '/A' }, { ...server, env: { T: 'one' } }, { ...server, env: { T: 'two' } },
    ...[['-y','example-mcp@1','/a'], ['-y','example-mcp@2','/A'], ['-y','example-mcp@1 /A']].map(args => ({ ...server, args }))]
  assert.equal(new Set(variants.map(mcpInstanceKey)).size, variants.length)
})

test('exact peers group, selected source is authoritative and missing private state cannot be reused', async t => {
  const { reg, external, put, home, revoked } = fixture(t)
  put('.claude.json', config('one', server))
  put('.cursor/mcp.json', config('two', server))
  await reg.init()
  const [a] = external()
  assert.equal(a.sources.length, 2)
  await reg.updatePolicy(a.id, { preferredSourceId: a.sources[1].id, shareWithOtherAgents: true })
  assert.equal(reg.planner.plan({ agentId: 'kimi' }).managedMounts[0].sourceId, a.sources[1].id)
  rmSync(join(home,'.cursor/mcp.json'))
  await reg.refresh()
  assert.deepEqual(reg.planner.plan({ agentId: 'kimi' }).managedMounts, [])
  put('.claude.json', config('one', { command: 'changed' }))
  await reg.refresh()
  assert.equal(reg.get(a.id).policy.mode, 'disabled')
  assert.ok(revoked.includes(a.id))
  rmSync(join(home,'.claude.json'))
  await reg.refresh()
  assert.equal(external().length, 0)
})

test('catalog, remote preview and add enforce one transport and template boundary', async t => {
  const { reg, rpc } = fixture(t)
  await reg.init()
  const bridge = rpc('daemon')
  const remote = (method, params) => bridge.dispatch(method, params, { remote: true })
  for (const method of ['mcp.previewAdd','mcp.add']) {
    for (const patch of [{ headers: { Cookie: 'not-allowed' } }, { authMode: 'none' }, { env: { MDB_MCP_CONNECTION_STRING: '${HOME}' } }]) {
      await assert.rejects(remote(method, { catalogId: 'com.mongodb/mcp', ...patch }), { code: 'FORBIDDEN' })
    }
    for (const rawInput of ['ftp://invalid.example','npx example','http://example.org/mcp','https://user@example.org']) {
      await assert.rejects(remote(method, { rawInput, expectedTransport: 'http', confirm: true }), { code: 'USAGE' })
    }
  }
  const { categories, catalog } = await remote('mcp.catalog', {})
  assert.deepEqual(categories, reg.getSnapshot().categories)
  assert.ok(categories.every(category => category.order > 0))
  assert.equal(catalog.filter(entry => entry.maintenanceStatus === 'archived').length, 5)
  assert.equal(catalog.filter(entry => entry.requiresCustomClient).length, 2)
  assert.equal(catalog.filter(entry => entry.id.startsWith('com.google/')).length, 6)
  assert.ok(catalog.every(entry => ['readonly','readwrite'].includes(entry.accessMode)))
  const upstash = catalog.find(entry => entry.id === 'com.upstash/mcp')
  assert.equal(upstash.keyUrl, 'https://console.upstash.com/account/api')
  assert.equal(upstash.docsUrl, 'https://github.com/upstash/mcp-server')
  assert.deepEqual(reg.parse({ catalogId: upstash.id }).spec.args, ['-y','@upstash/mcp-server@latest'])
  assert.deepEqual(reg.parse({ catalogId: 'com.mongodb/mcp' }).spec.args, ['-y','mongodb-mcp-server@latest','--readOnly'])
})

test('filesystem rejects links, private trees, roots, files and relative paths at create and edit', async t => {
  const { reg, home, put, homeDir } = fixture(t)
  const catalogId = 'io.github.modelcontextprotocol/filesystem'
  put('valid/nested/test.txt', 'test')
  put('.hsocial/private/test.txt', 'test')
  put('wb/test.txt', 'test')
  symlinkSync(join(home, 'valid'), join(home, 'alias'), 'junction')
  const config = ALLOWED_DIR => ({ catalogId, env: { ALLOWED_DIR } })
  for (const path of ['', 'relative', home, homeDir, join(home,'.hsocial/private'), join(home,'alias/nested'), join(home,'valid/nested/test.txt'), join(home,'absent'), '/', 'C:\\']) {
    await assert.rejects(reg.previewAdd(config(path)), { code: 'USAGE' })
    await assert.rejects(reg.add(config(path)), { code: 'USAGE' })
  }
  const item = await reg.add(config(join(home,'valid')))
  await assert.rejects(reg.setSecret(item.id, { key: 'ALLOWED_DIR', value: home }), { code: 'USAGE' })
  assert.ok(reg.planner.resolve({ agentId: 'codex' }).servers.some(server => server.id === item.id))
})

test('share-all updates a restricted external policy atomically without accepting unrelated edits', async t => {
  const { reg, rpc, external, put } = fixture(t)
  put('.claude.json', config('one', server))
  await reg.init()
  const { id } = external()[0]
  await reg.updatePolicy(id, { agents: ['codex'], disabledTools: ['send'] })
  const item = await rpc('desktop').dispatch('mcp.setShare', { instanceId: id, shareWithAllAgents: true, disabledTools: [], expectedRevision: 1 })
  assert.equal(item.policy.revision, 2)
  assert.deepEqual(item.policy.agents, { mode: 'all' })
  assert.equal(item.policy.shareWithOtherAgents, true)
  assert.deepEqual(item.policy.disabledTools, ['send'])
})

test('peer sync sends empty credential slots, deduplicates, preserves target secrets and rejects inline paths', async t => {
  const source = fixture(t)
  const target = fixture(t, { hostId: 'other' })
  const calls = []
  const daemon = target.rpc('daemon')
  const peerMesh = { callPeer: async (host, method, params) => {
    calls.push({ host, method, params })
    if (host !== 'other') throw new Error('offline')
    const response = await runManage(manageSpec(method), method, params, (name, input) => daemon.dispatch(name, input, { remote: true }))
    calls.push(response)
    return response
  } }
  const bridge = createRpcRegistry({ modules: [mcpRpcModule], context: { mcpRegistry: source.reg, peerMesh } })
  const sync = (instanceId, extra = {}) => bridge.dispatch('mcp.syncToPeers', { instanceId, targetHostIds: ['other'], ...extra })
  const { id } = await source.reg.add({ rawInput: 'https://example.com/mcp', env: { LOCAL_KEY: 'local-test-value' }, headers: { Authorization: 'Bearer private-test-value' }, agents: ['codex'], disabledTools: ['delete'], isolation: 'project' })
  const { results: [first, offline] } = await sync(id, { targetHostIds: ['other','offline'] })
  assert.equal(first.status, 'needs_config')
  assert.equal(offline.status, 'error')
  assert.deepEqual(first.missingKeys.sort(), ['Authorization','LOCAL_KEY'])
  const other = target.reg.get(first.targetInstanceId)
  assert.deepEqual(other.policy.agents.ids, ['codex'])
  assert.equal(other.policy.isolation, 'project')
  assert.deepEqual(other.policy.disabledTools, ['delete'])
  await target.reg.setSecret(other.id, { key: 'LOCAL_KEY', value: 'target-test-value' })
  assert.equal((await sync(id)).results[0].status, 'already_exists')
  await source.reg.updatePolicy(id, { disabledTools: ['write'] })
  assert.equal((await sync(id)).results[0].status, 'updated')
  assert.equal(target.reg.syncSource(other.id).spec.env.LOCAL_KEY, 'target-test-value')
  const catalog = await source.reg.add({ catalogId: 'com.upstash/mcp', env: { UPSTASH_API_KEY: 'private-test-value' } })
  assert.equal((await sync(catalog.id)).results[0].status, 'needs_config')
  const stdio = await source.reg.add({ rawInput: 'npx -y @vendor/mcp@latest', env: { DEMO_KEY: 'private-test-value' } })
  assert.equal((await sync(stdio.id)).results[0].status, 'needs_config')
  const reverse = await sync(other.id, { sourceHostId: 'other', targetHostIds: ['local'] })
  assert.equal(reverse.results[0].targetInstanceId, id)
  const before = calls.length
  for (const rawInput of ['node /Users/example/local.js', 'npx example --token=private-test-value', 'https://example.org/mcp?token=private-test-value']) {
    const item = await source.reg.add({ rawInput })
    assert.equal((await sync(item.id)).results[0].status, 'unsupported')
  }
  assert.equal(calls.length, before)
  assert.doesNotMatch(JSON.stringify(calls), /test-value|Bearer|local\.js/)
})

test('empty lists are explicit denial, include/exclude and stale revisions are enforced', async t => {
  const { reg, manager } = fixture(t)
  assert.deepEqual(normalizeScope([]), { mode: 'none' })
  assert.deepEqual(normalizeScope(null), { mode: 'all' })
  const { id } = await reg.add({ rawInput: 'node app.js' })
  const item = await reg.updatePolicy(id, { agents: [], projects: [] }, { expectedRevision: 1 })
  assert.deepEqual(item.policy.agents, { mode: 'none' })
  assert.deepEqual(item.policy.projects, { mode: 'none' })
  await assert.rejects(reg.setEnabled(id, true, { expectedRevision: 1 }), { code: 'REVISION_CONFLICT' })
  await reg.updatePolicy(id, { agents: { mode: 'exclude', ids: ['kimi'] }, projects: ['p'] })
  const tools = (agentId, mcpServerIds) => sessionTools(manager, { agentId, projectId: 'p', mcpServerIds }).servers.length
  assert.equal(tools('kimi'), 0)
  assert.equal(tools('codex', null), 1)
  assert.equal(tools('codex', []), 0)
  assert.equal(tools('codex', [id]), 1)
})

test('strict Claude sees native plus shared sources, Codex suppresses bare keys only', async t => {
  const { reg, put, external } = fixture(t)
  put('.claude.json', { mcpServers: { native: server, off: { command: 'off', disabled: true } } })
  put(codexFile, `[mcp_servers.demo]\ncommand = "node"\nargs = [\n  "a.js",\n  "b",\n]\n[mcp_servers."dot.name"]\ncommand = "other"\n`)
  await reg.init()
  const item = external().find(i => i.name === 'demo')
  await reg.setShare(item.id, true)
  const strict = reg.planner.resolve({ agentId: 'claude-code', protocol: 'claude-cli' })
  assert.deepEqual(strict.servers.map(s => s.displayName).sort(), ['demo','native'])
  assert.deepEqual(strict.servers.find(s => s.id === item.id).args, ['a.js','b'])
  assert.equal(strict.plan.nativePassThrough.length, 0)
  assert.equal(reg.planner.plan({ agentId: 'claude-code', protocol: 'claude-acp' }).nativePassThrough.length, 1)
  for (const mode of ['managed','disabled']) {
    await reg.updatePolicy(item.id, { mode })
    const plan = reg.planner.plan({ agentId: 'codex' })
    assert.deepEqual(codexSuppressionArgs(plan), ['-c','mcp_servers.demo.enabled=false'])
    assert.equal(plan.managedMounts.length, mode === 'managed' ? 1 : 0)
  }
  const special = await reg.setEnabled(external().find(i => i.name === 'dot.name').id, false)
  assert.equal(special.bindings.find(b => b.agentId === 'codex').enforcement, 'external')
})

test('noSessionMcp harnesses expose no selectable or system services', async t => {
  const { reg, manager } = fixture(t)
  await reg.add({ rawInput: 'node demo' })
  for (const agentId of ['pi','openclaw']) {
    assert.deepEqual((await describeWorkspace(manager, { agentId })).mcpServers, [])
    const plan = reg.planner.plan({ agentId })
    assert.equal(plan.capabilities.supportsSessionMcp, false)
    assert.deepEqual(plan.systemServices, [])
  }
})

test('an explicit native Chrome endpoint prevents provisioning in every adapter', async t => {
  const { reg, put, manager } = fixture(t)
  const chrome = { command: 'npx', args: ['chrome-devtools-mcp','--browserUrl=http://localhost:9333'] }
  put('.claude.json', config('dev', chrome))
  put(codexFile, `[mcp_servers.dev]\ncommand="npx"\nargs=${JSON.stringify(chrome.args)}`)
  await reg.init()
  await reg.setEnabled('chrome-devtools', true)
  for (const [agentId,protocol] of [['codex','codex'],['claude-code','claude-cli'],['claude-code','claude-acp']]) {
    assert.equal(sessionTools(manager, { agentId, protocol }).chrome, false)
  }
})

test('empty Hub selections explicitly replace session authorization and env is allowlisted', async () => {
  const calls = []
  await AcpHost.prototype._sharedMcps.call({ mcpHub: { connect: (...args) => calls.push(args) } }, { id: 's' }, [{ missingTarget: 'gone' }])
  assert.deepEqual(calls, [['s', []]])
  assert.deepEqual(mcpEnvironment({ EXPLICIT: 'ok' }, { PATH: 'bin', HOME: 'home', HSOCIAL_KEY: 'no', OTHER: 'no' }), { PATH: 'bin', HOME: 'home', EXPLICIT: 'ok' })
})

test('preview, exact dedup and forceNew never launch commands, refresh does not persist', async t => {
  const { reg, home, homeDir } = fixture(t)
  const marker = join(home,'unexpected')
  const input = { rawInput: JSON.stringify({ command: process.execPath, args: ['-e',`require('fs').writeFileSync(${JSON.stringify(marker)}, 'started')`] }) }
  assert.equal((await reg.previewAdd(input)).matchKind, 'none')
  assert.equal(existsSync(homeDir), false)
  const item = await reg.add(input)
  assert.equal((await reg.previewAdd(input)).matchKind, 'exact')
  assert.equal((await reg.add(input)).id, item.id)
  assert.notEqual((await reg.add({ ...input, forceNew: true })).id, item.id)
  const dir = join(homeDir,'mcp')
  const times = () => readdirSync(dir).map(n => statSync(join(dir,n)).mtimeMs)
  const before = times()
  await reg.refresh()
  assert.deepEqual(times(), before)
  assert.equal(existsSync(marker), false)
})

test('application source ownership survives and deletion is forbidden', async t => {
  const { reg } = fixture(t, { apps: [{ id: 'service', sourcePlugin: 'app', name: 'service', transport: 'stdio', ...server }] })
  await reg.init()
  const app = reg.get('service')
  assert.equal(app.owner, 'workspace_app')
  assert.equal(app.pluginId, 'app')
  assert.ok(app.actions.canManageApp && !app.actions.canRemove)
  await assert.rejects(reg.remove(app.id), { code: 'FORBIDDEN' })
})

test('v3 migration is idempotent, keeps only references for imports and preserves unresolved decisions', async t => {
  const { reg, options, put, homeDir, manager } = fixture(t)
  const spec = { name: 'demo', command: 'node', args: ['app.js'], env: { ACCOUNT: 'external-private' } }
  put('.claude.json', config('demo', spec))
  put('wb/workbench.json', { v: 3, customPlugins: [
    { id: 'old', ...spec, sourceAgents: ['claude-code'], enabled: true },
    { id: 'manual', ...server, name: 'manual', disabledTools: ['write'], projects: [], env: { SECRET: 'my-private' } },
    { id: 'absent', name: 'gone', command: 'gone', sourceAgents: ['kimi'] },
    { id: 'drift', ...spec, args: ['changed'], sourceAgents: ['claude-code'] },
  ], builtinScopes: { 'chrome-devtools': { agents: [] } }, pluginStates: { 'chrome-devtools': true } })
  await reg.init()
  const file = name => readFileSync(join(homeDir,'mcp',name + '.json'),'utf8')
  assert.doesNotMatch(file('managed') + file('policies') + file('migration'), /external-private/)
  assert.match(file('managed'), /my-private/)
  assert.deepEqual(reg.get('manual').policy.projects, { mode: 'none' })
  assert.deepEqual(reg.get('manual').policy.disabledTools, ['write'])
  assert.deepEqual(reg.get('chrome-devtools').policy.agents, { mode: 'none' })
  assert.deepEqual(reg.migration.pending.map(d => d.migrationState), ['matched','orphaned','drifted'])
  const previous = file('migration')
  await new McpRegistry(options).init()
  assert.equal(file('migration'), previous)
  assert.equal(sessionTools(manager, { agentId: 'kimi', mcpServerIds: ['old'] }).servers.length, 0)
  await assert.rejects(reg.confirmMigration({ legacyId: 'old', decision: 'share', expectedRevision: 999 }), { code: 'REVISION_CONFLICT' })
  await assert.rejects(reg.confirmMigration({ legacyId: 'old', decision: 'dismiss', expectedRevision: 999 }), { code: 'REVISION_CONFLICT' })
  await reg.confirmMigration({ legacyId: 'old', decision: 'share' })
  assert.equal(sessionTools(manager, { agentId: 'kimi', mcpServerIds: ['old'] }).servers[0].id, reg.get('old').id)
  assert.deepEqual(reg.get('old').legacyIds, ['old'])
})

test('project sources stay local to their project and parse failures are visible without raw content', async t => {
  const { reg, put, home, external } = fixture(t)
  reg.projects = [{ id: 'p', path: join(home,'p') }]
  put('p/.mcp.json', config('test', server))
  put('p/.cursor/mcp.json', config('test2', server))
  put(codexFile, 'secret-invalid = [')
  put('.kimi/mcp.json', '{invalid-secret')
  await reg.init()
  assert.equal(reg.sourceErrors.length, 2)
  assert.equal(external()[0].sources.length, 2)
  assert.doesNotMatch(JSON.stringify(reg.getSnapshot()), /invalid-secret|secret-invalid/)
  const plan = projectId => reg.planner.plan({ agentId: 'claude-code', protocol: 'claude-cli', projectId })
  assert.equal(plan('p').managedMounts.length, 1)
  assert.equal(plan('other').managedMounts.length, 0)
})

test('redaction covers all sensitive flags, inline credentials and public projections', async t => {
  const { reg, put } = fixture(t)
  const url = 'https://user:fixture@foo.test/Case?token=fixture&q=ok&api_key=fixture'
  const args = ['--token','fixture','--api-key=fixture','--secret','fixture','--password=fixture','--auth','fixture','--header','Authorization: Bearer fixture','-H','X: fixture','--url=' + url]
  assert.equal(sanitizeUrlForPublic(url), 'https://foo.test/Case?q=ok')
  assert.doesNotMatch(JSON.stringify(sanitizeArgsForPublic(args)), /fixture/)
  put('.claude.json', config('demo', { command: 'node', args }))
  await reg.init()
  const snapshot = reg.getSnapshot()
  assert.doesNotMatch(JSON.stringify([snapshot, reg.legacy(snapshot.items[0].id)]), /fixture/)
})

test('daemon and desktop share v2, guard targets, redact secrets and replay a mutation only once', async t => {
  const { rpc, reg, events } = fixture(t)
  await reg.init()
  const desktop = rpc('desktop'), daemon = rpc('daemon')
  for (const name of Object.keys(mcpRpcModule.methods)) assert.ok(desktop.has(name) && daemon.has(name))
  await assert.rejects(daemon.dispatch('mcp.add', { rawInput: 'evil' }, { remote: true }), { code: 'CONFIRM_REQUIRED' })
  await assert.rejects(desktop.dispatch('mcp.list', { expectedHostId: 'elsewhere' }), { code: 'invalid_target' })
  const args = { catalogId: 'com.cloudflare/mcp', forceNew: true, clientRequestId: 'request-1234' }
  const a = await daemon.dispatch('mcp.add', args, { remote: true })
  assert.equal((await daemon.dispatch('mcp.add', args, { remote: true })).item.id, a.item.id)
  const item = await desktop.dispatch('mcp.setSecret', { instanceId: a.item.id, key: 'CLOUDFLARE_API_TOKEN', value: 'fixture-token' })
  assert.equal(item.health.status, 'untested')
  assert.doesNotMatch(JSON.stringify([item, await daemon.dispatch('mcp.list', {}, { remote: true })]), /fixture-token/)
  assert.doesNotMatch(JSON.stringify(a), /"command"|"args"|"url"/)
  assert.equal(events.at(-1).channel, 'mcp:changed')
})

test('symlinked private files and external configs fail closed', async t => {
  const { reg, home, homeDir, put } = fixture(t)
  if (process.platform === 'win32') {
    put('target/mcp.json', {})
    put('target/managed.json', {})
    symlinkSync(join(home, 'target'), join(home, '.cursor'), 'junction')
    await reg.init()
    assert.equal(reg.sourceErrors[0].status, 'unreadable')
    mkdirSync(homeDir, { recursive: true })
    symlinkSync(join(home, 'target'), join(homeDir, 'mcp'), 'junction')
    await assert.rejects(reg.add({ rawInput: 'node app' }))
    assert.equal(readFileSync(join(home,'target/managed.json'),'utf8'), '{}')
    return
  }
  put('target', {})
  symlinkSync(join(home, 'target'), join(home, '.claude.json'))
  await reg.init()
  assert.equal(reg.sourceErrors[0].status, 'unreadable')
  mkdirSync(join(homeDir,'mcp'), { recursive: true })
  symlinkSync(join(home,'target'), join(homeDir,'mcp/managed.json'))
  await assert.rejects(reg.add({ rawInput: 'node app' }))
  assert.equal(readFileSync(join(home,'target'),'utf8'), '{}')
})

test('CLI launch arguments cover Codex exec, resume, app-server and private strict Claude file', async t => {
  const { home, put, manager, external, reg } = fixture(t)
  const old = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = home
  t.after(() => { if (old === undefined) delete process.env.HSOCIAL_HOME; else process.env.HSOCIAL_HOME = old })
  put(codexFile, '[mcp_servers.first]\ncommand="test"')
  put('.claude.json', { mcpServers: { enabled: { ...server, env: { T: 'external-fixture' } }, disabled: { command: 'off', enabled: false } } })
  await reg.init()
  await reg.setEnabled(external().find(v => v.name === 'first').id, false)
  await reg.add({ rawInput: 'node test.mjs', name: 'shared' })
  const captured = []
  const host = { workbenchManager: manager, activeRuns: new Map(), _canSuggest: () => false, _extraChildEnv: () => ({}),
    _resolveSessionCwd: () => home, _effectiveTurnPermission: () => 'readonly', _ensureCollabServer: () => ({ url: 'http://localhost', token: 'mock' }),
    _sharedMcps: async (_, specs) => ({ token: 'mock', servers: specs.map(({ name }) => ({ name, url: 'http://localhost/' + name })) }),
    _spawnTurnCli: (_, binary, args) => { captured.push(args); throw new Error('captured') } }
  for (const kind of ['exec','resume','app-server']) {
    const session = { id: 'session', remoteSessionId: kind === 'resume' ? 'previous' : undefined }
    await assert.rejects(AcpHost.prototype._runCodexTurn.call(host, session, { id: 'codex', appServer: kind === 'app-server' }, 'test', home, () => false, []), /captured/)
    const args = captured.pop()
    assert.ok(args.includes(kind))
    assert.equal(args[args.indexOf('mcp_servers.first.enabled=false') - 1], '-c')
  }
  await assert.rejects(AcpHost.prototype._runClaudeTurn.call(host, { id: 'session' }, { id: 'claude-code' }, 'test', home, () => false, []), /captured/)
  const args = captured.pop()
  assert.ok(args.includes('--strict-mcp-config'))
  const path = args[args.indexOf('--mcp-config') + 1]
  const text = readFileSync(path, 'utf8')
  assert.doesNotMatch(text, /external-fixture/)
  assert.deepEqual(Object.keys(JSON.parse(text).mcpServers).sort(), ['plugin_enabled','plugin_shared','workbench_agents'])
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)
})

test('a new source cannot inherit consent from unrelated vanished sources', async t => {
  const { reg, put, home, external } = fixture(t)
  put('.claude.json', config('first', server))
  put('.cursor/mcp.json', config('second', server))
  await reg.init()
  const [item] = external()
  await reg.setShare(item.id, true)
  rmSync(join(home, '.claude.json'))
  await reg.refresh()
  assert.equal(reg.get(item.id).policy.shareWithOtherAgents, true)
  rmSync(join(home, '.cursor/mcp.json'))
  put('.kimi/mcp.json', config('unrelated', server))
  await reg.refresh()
  assert.notEqual(external()[0].id, item.id)
  assert.equal(external()[0].policy.shareWithOtherAgents, false)
})

test('plugins.refresh and legacy fallback respect explicit denial and do not probe or save', async t => {
  const { options, put, homeDir } = fixture(t)
  put('.claude.json', config('test', server))
  const manager = new WorkbenchManager({ ...options, skillRoots: [] })
  manager.refreshProbes = manager._persist = manager.getEnrichedProjects = () => assert.fail('unexpected side effect')
  await manager.init()
  const before = readdirSync(homeDir).map(f => [f, statSync(join(homeDir, f)).mtimeMs])
  assert.equal((await manager.refreshPlugins()).discoveredMcps.length, 1)
  assert.deepEqual(readdirSync(homeDir).map(f => [f, statSync(join(homeDir, f)).mtimeMs]), before)
  assert.equal(sessionTools(undefined, {}).chrome, false)
  assert.equal(sessionTools({ builtinScopes: { 'chrome-devtools': { agents: [] } }, isPluginEnabled: () => true }, { agentId: 'codex' }).chrome, false)
  manager.dispose()
})

test('untrusted marketplace command is not in any template projection or remotely installable', async t => {
  const market = [{ kind: 'mcp', id: 'third', name: 'third', origin: 'hsocial', mcpSpec: { command: 'private-cmd', args: ['private-args'] } }]
  const { reg, rpc } = fixture(t, { market })
  const snap = await reg.init()
  const entry = snap.catalog.find(v => v.id === 'third')
  assert.equal(entry.trusted, false)
  assert.equal(entry.origin, 'community')
  assert.doesNotMatch(JSON.stringify(entry), /private/)
  await assert.rejects(rpc('daemon').dispatch('mcp.add', { catalogId: entry.id, confirm: true }, { remote: true }), { code: 'FORBIDDEN' })
})

test('two writers compare policy revisions under the transaction and hidden sources remain recoverable', async t => {
  const { reg, options, put, external, rpc } = fixture(t)
  put('.claude.json', config('native', server))
  const peer = new McpRegistry(options)
  await Promise.all([reg.init(), peer.init()])
  const [item] = external()
  const writes = await Promise.allSettled([reg, peer].map(r => r.forget(item.id, { expectedRevision: 0 })))
  assert.equal(writes.filter(w => w.status === 'fulfilled').length, 1)
  assert.equal(writes.find(w => w.status === 'rejected').reason.code, 'REVISION_CONFLICT')
  await reg.refresh()
  assert.equal(external().length, 0)
  const bridge = rpc('desktop')
  const hidden = (await bridge.dispatch('mcp.list', { includeHidden: true })).items.find(v => v.id === item.id)
  assert.equal(hidden.policy.hidden, true)
  await bridge.dispatch('mcp.unhide', { instanceId: item.id, expectedRevision: hidden.policy.revision })
  assert.equal(external().length, 1)
  await assert.rejects(reg.setSecret(item.id, { key: 'TOKEN', value: 'secret' }), { code: 'FORBIDDEN' })
  await assert.rejects(reg.remove(item.id), { code: 'FORBIDDEN' })
})

test('an unsuppressible native Chrome endpoint still prevents provisioning with an explicit selection', async t => {
  const { reg, put } = fixture(t)
  put('.claude.json', config('browser', { command: 'npx', args: ['chrome-devtools-mcp', '--browserUrl=http://localhost:9333'] }))
  await reg.init()
  await reg.setEnabled('chrome-devtools', true)
  const plan = reg.planner.plan({ agentId: 'claude-code', protocol: 'claude-acp', mcpServerIds: ['chrome-devtools'] })
  assert.deepEqual(plan.chromeDecision, { inject: false, reasonCode: 'explicit_endpoint' })
})
