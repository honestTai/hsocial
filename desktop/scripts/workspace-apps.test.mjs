import { physicalTmpdir } from './physical-tmpdir.mjs'
import { defer, removeTemp, closeServer, waitForChild, disposeManager } from './test-teardown.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { DashboardStore } from '../bridge/dashboard-store.mjs'
import { MarketplaceManager } from '../bridge/marketplace-manager.mjs'
import { MediaStreamServer } from '../bridge/media-server.mjs'
import { findActivePlatform } from '../bridge/pack-filter.mjs'
import { isCommandWrite, runPlatformCommand } from '../bridge/platform-command.mjs'
import { confirmationFields } from '../bridge/remote-manage.mjs'
import { PeerConnection } from '../bridge/peer-client.mjs'
import { createRpcRegistry } from '../bridge/rpc/registry.mjs'
import { workspaceAppsRpc, WorkspaceMobileLink } from '../bridge/rpc/workspace-apps.mjs'
import { SchedulerService } from '../bridge/scheduler-service.mjs'
import { WorkbenchManager } from '../bridge/workbench-manager.mjs'
import { WorkspaceAppManager } from '../bridge/workspace-app-manager.mjs'
import { buildSdkScript, injectSdkIntoHtml, WorkspaceAppServer } from '../bridge/workspace-app-server.mjs'

const job = {
  id: 'sch_' + 'a'.repeat(48), name: 'Collect', permission: 'readonly', defaultEnabled: true,
  trigger: { kind: 'interval', everyMinutes: 120 }, executor: { kind: 'shell_command', command: 'echo done' },
}
const manifest = {
  id: 'suite', kind: 'workspace-app', protocolVersion: '1', version: '1.0.0', name: 'Suite',
  sidebar: { label: 'Suite', icon: 'radio' }, ui: { entry: 'ui/index.html' },
  provides: { platformsDir: 'adapters', skillsDir: 'skills', mcp: { id: 'suite-tools', entry: 'tools.mjs' }, service: { entry: 'worker.mjs' } },
  permissions: ['platforms.read', 'platforms.write_confirm', 'schedules.manage', 'storage.private', 'datasets.read', 'datasets.write', 'service.spawn', 'media.stream'],
  schedules: [job],
}
function put(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
}
function bundle(dir, patch = {}) {
  put(join(dir, 'manifest.json'), { ...manifest, ...patch })
  put(join(dir, 'ui/index.html'), '<!doctype html><html><head><title>Suite</title></head><body></body></html>')
  put(join(dir, 'ui/main.mjs'), 'export default 1')
  put(join(dir, 'ui/private.txt'), 'hidden')
  put(join(dir, 'skills/report/SKILL.md'), '---\nname: Report\ndescription: Summarize\n---\nBody')
  put(join(dir, 'adapters/example/manifest.json'), { id: 'example', kind: 'plugin' })
  put(join(dir, 'adapters/example/index.cjs'), `module.exports = {
    id:'example', name:'Example', aliases:[], defaultEndpoint:'web', endpoints:{ web:{commands:new Map([
      ['item get', {key:'item get', resource:'item', action:'get', status:'implemented'}]
    ])} }
  }`)
  put(join(dir, 'tools.mjs'), 'export default 1')
  put(join(dir, 'worker.mjs'), `import { createInterface } from 'node:readline'
    for await (const line of createInterface({ input: process.stdin })) {
      const {id, method, params} = JSON.parse(line)
      if (method === 'crash') process.exit(1)
      if (method === 'never') continue
      console.log(JSON.stringify({jsonrpc:'2.0', id, result: {method, params, pid:process.pid}}))
    }`)
}
function fixture(t) {
  const home = mkdtempSync(join(physicalTmpdir(), 'hsocial-app-'))
  const root = join(home, 'plugins')
  const dir = join(root, 'suite')
  const oldHome = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = home
  defer(t, () => removeTemp(home))
  defer(t, () => {
    if (oldHome === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = oldHome
  })
  return { home, root, dir }
}
function manager(t, opts = {}) {
  const app = new WorkspaceAppManager(opts)
  defer(t, () => disposeManager(app))
  return app
}
const denied = { code: 'FORBIDDEN' }

function installStandalone(root) {
  put(join(root, 'example/manifest.json'), { id: 'example', kind: 'plugin' })
  put(join(root, 'example/index.cjs'), `module.exports = {
    id:'example', name:'Development', aliases:[], defaultEndpoint:'web', endpoints:{ web:{commands:new Map()} }
  }`)
}

test('standalone execution does not remove bundled membership across marketplace changes', async (t) => {
  const { home, root } = fixture(t)
  installStandalone(root)
  bundle(join(root, 'alpha'), { id: 'alpha', schedules: [] })
  bundle(join(root, 'zulu'), { id: 'zulu', schedules: [] })
  const market = new MarketplaceManager({
    homeDir: join(home, 'wb'), pluginsDir: root, autoSync: false,
    onWorkspaceAppsChanged: (summary, id) => host.sync(summary, id),
  })
  defer(t, () => market.dispose())
  const host = manager(t, { pluginsDir: root, marketplaceManager: market })
  await host.sync(await market.initLocal())
  async function check(id, name) {
    const app = market.getSnapshot().workspaceApps.find((app) => app.id === id)
    assert.deepEqual(app.provides.platformIds, ['example'])
    assert.deepEqual(host.getApp(id).provides.platformIds, ['example'])
    const { platforms } = await host.callPluginMethod(id, 'plugin.getRuntime')
    assert.deepEqual(platforms.map((p) => [p.id, p.name]), [['example', name]])
    assert.equal(findActivePlatform('example').name, name)
  }
  await check('alpha', 'Development')
  await check('zulu', 'Development')
  await market.togglePlatform('example', false)
  await check('alpha', 'Example')
  await market.togglePlatform('example', true)
  await market.togglePlatform('alpha', false)
  assert.deepEqual(host.getApp('alpha').provides.platformIds, [])
  await assert.rejects(host.callPluginMethod('alpha', 'plugin.getRuntime'), denied)
  await check('zulu', 'Development')
  await market.uninstallPlugin('zulu')
  assert.equal(host.getApp('zulu'), null)
  assert.equal(findActivePlatform('example').name, 'Development')
})

test('v1 scan rejects invalid manifests, links and out-of-root entries before loading any code', async (t) => {
  const { root, dir } = fixture(t)
  bundle(dir)
  const cases = [
    { protocolVersion: 1 }, { version: 'latest' }, { name: '' }, { extra: 1 }, { sidebar: undefined },
    { permissions: ['invented'] }, { permissions: ['platforms.read', 'platforms.read'] },
    { ui: { entry: '../ui/index.html' } }, { ui: { entry: '/index.html' } }, { ui: { entry: 'tools.mjs' } },
    { provides: { skillsDir: 'C:/bad' } }, { provides: { service: { entry: 'missing.js' } } },
    { schedules: [{ ...job, permission: 'full' }] }, { schedules: [job, job] },
    { schedules: [{ ...job, trigger: { kind: 'cron', expr: '99 9 * * *' } }] },
    { schedules: [{ ...job, executor: { kind: 'shell_command', command: '' } }] },
  ]
  for (const [i, patch] of cases.entries()) {
    const id = `bad${i}`
    bundle(join(root, id), { ...patch, id })
    put(join(root, id, 'adapters/example/index.cjs'), `globalThis.__badAppImported = true`)
  }
  bundle(join(root, 'linked'), { id: 'linked' })
  symlinkSync(dir, join(root, 'linked/ui/link'), 'junction')
  const host = manager(t, { pluginsDir: root, uiEnabled: false })
  const { apps, loadErrors } = await host.sync()
  assert.deepEqual(apps.map((a) => a.id), ['suite'])
  assert.equal(loadErrors.length, cases.length + 1)
  assert.equal(globalThis.__badAppImported, undefined)
  assert.deepEqual(apps[0].provides.platformIds, ['example'])
  assert.equal(apps[0].sidebar.order, 100)
  assert.equal(apps[0].ui.retention, 'unmount')
  assert.equal(apps[0].provides.mcp.transport, 'stdio')
  await assert.rejects(host.getUiUrl('suite'), { code: 'UNSUPPORTED' })
})

test('native jobs persist ownership, retain customizations, and share lifecycle with MCP, Skills and the worker', async (t) => {
  const { home, root, dir } = fixture(t)
  bundle(dir)
  const schedulerOptions = { homeDir: join(home, 'schedules'), autoStart: false }
  const scheduler = new SchedulerService(schedulerOptions)
  await scheduler.init()
  const wb = new WorkbenchManager({ homeDir: join(home, 'wb'), skillRoots: [] })
  defer(t, () => scheduler.dispose())
  defer(t, () => wb.dispose())
  const events = []
  const host = manager(t, { pluginsDir: root, workbenchManager: wb, schedulerService: scheduler, emitEvent: (event) => events.push(event) })
  const call = (method, params) => host.callPluginMethod('suite', method, params)
  await Promise.all([host.sync(), host.sync()])
  const runtime = await call('plugin.getRuntime')
  assert.equal(runtime.platforms[0].capabilities.detail, true)
  assert.deepEqual(runtime.mcpIds, ['suite-tools'])
  assert.equal(runtime.skills.length, 1)
  assert.equal((await wb.readSkillContent(runtime.skills[0])).sourceLabel, 'Suite')
  const tools = () => wb.resolveRuntimeMcpServers({ agentId: 'codex' }).filter((s) => s.sourcePlugin === 'suite')
  assert.equal(tools()[0].command, process.execPath)
  assert.ok(tools()[0].args[0].endsWith('tools.mjs'))
  assert.equal(wb.customPlugins.length, 0)
  assert.equal(scheduler.getSnapshot().jobs.length, 1)
  assert.equal(scheduler.getJob(job.id).sourcePlugin, 'suite')
  await scheduler.saveJob({ id: job.id, name: 'Custom', trigger: { kind: 'interval', everyMinutes: 45 } })
  await host.sync()
  assert.equal(scheduler.getJob(job.id).trigger.everyMinutes, 45)
  const restored = new SchedulerService(schedulerOptions)
  await restored.init()
  assert.equal(restored.listJobs()[0].sourcePlugin, 'suite')
  await restored.dispose()
  await scheduler.saveJob({ ...job, id: 'sch_user', sourcePlugin: '../suite' })
  await scheduler.saveJob({ ...job, id: 'sch_other', sourcePlugin: 'other' })
  assert.equal(scheduler.getJob('sch_user').sourcePlugin, null)
  for (const id of ['sch_user', 'sch_other']) {
    for (const method of ['upsert', 'toggle', 'runNow']) await assert.rejects(call(`schedules.${method}`, { id, enabled: true }), denied)
  }
  const created = await call('schedules.upsert', { job: { ...job, id: 'sch_mine', permissionMode: 'full', sourcePlugin: 'other' } })
  assert.equal(created.permissionMode, 'confirm_writes')
  assert.equal(created.sourcePlugin, 'suite')
  assert.equal((await call('schedules.list')).length, 2)
  assert.equal((await call('schedules.toggle', { id: created.id, enabled: false })).enabled, false)
  const first = await call('service.call', { method: 'echo', params: { ok: true } })
  assert.equal(first.params.ok, true)
  assert.equal((await call('service.call', { method: 'pid' })).pid, first.pid)
  await assert.rejects(call('service.call', { method: 'crash' }))
  assert.notEqual((await call('service.call', { method: 'pid' })).pid, first.pid)
  const pending = assert.rejects(call('service.call', { method: 'never' }))
  const { url } = await host.getUiUrl('suite')
  await host.setEnabled('suite', false)
  await pending
  assert.equal((await fetch(url)).status, 404)
  assert.equal(tools().length, 0)
  assert.equal(wb.skills.length, 0)
  assert.equal(findActivePlatform('example'), undefined)
  assert.equal(scheduler.getJob(job.id).enabled, false)
  assert.equal(scheduler.getJob('sch_user').enabled, true)
  await assert.rejects(call('plugin.getRuntime'), denied)
  await host.setEnabled('suite', true)
  assert.equal(scheduler.getJob(job.id).name, 'Custom')
  assert.equal(scheduler.getJob(created.id).enabled, false)
  assert.equal(tools().length, 1)
  rmSync(dir, { recursive: true })
  await host.sync()
  assert.equal(events.at(-1).channel, 'workspaceApps:changed')
  assert.deepEqual(events.at(-1).apps, [])
  assert.deepEqual(tools(), [])
})

test('loopback UI grants, relative assets, CSP, SDK events, JSON-RPC and revocation', async (t) => {
  const { dir } = fixture(t)
  bundle(dir)
  const server = new WorkspaceAppServer()
  defer(t, () => disposeManager(server))
  const root = join(dir, 'ui')
  const { url, origin, token } = await server.grant('suite', root, 'index.html')
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.match(token, /^[\w-]{32,48}$/)
  const page = await fetch(url)
  assert.equal(page.headers.get('cache-control'), 'private, no-store')
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff')
  assert.match(page.headers.get('content-security-policy'), /connect-src 'none'; frame-ancestors 'self' tauri:\/\/localhost/)
  assert.match(page.headers.get('content-security-policy'), /http:\/\/tauri\.localhost https:\/\/tauri\.localhost/)
  const base = `${origin}/app/${token}/`
  const html = await page.text()
  assert.ok(html.includes(`<head><script src="/app/${token}/__hsocial_sdk__.js"></script>`))
  put(join(root, 'index.html'), '<script src="./__hsocial_sdk__.js"></script>')
  assert.equal((await (await fetch(url)).text()).match(/__hsocial_sdk__/g).length, 1)
  assert.equal((await fetch(base + 'main.mjs')).status, 200)
  assert.equal((await fetch(url, { method: 'POST' })).status, 405)
  symlinkSync(dir, join(root, 'link'), 'junction')
  for (const rel of ['private.txt', 'link/manifest.json', '..%2Fmanifest.json', '%00main.mjs', 'bad%zz.js']) {
    assert.equal((await fetch(base + rel)).status, 404)
  }
  const sdk = await fetch(base + '__hsocial_sdk__.js', { headers: { Origin: 'null' } })
  assert.equal(sdk.headers.get('access-control-allow-origin'), 'null')
  const js = await sdk.text()
  let sent, receive, theme
  const parent = { postMessage(message) { sent = message } }
  const window = { parent, addEventListener(_, handler) { receive = handler } }
  runInNewContext(js, { window, crypto, structuredClone, setTimeout, clearTimeout })
  assert.equal(window.__hsocialHostReceive, undefined)
  const api = window.hsocial
  assert.ok(Object.isFrozen(api))
  const answer = api.storage.get('foo')
  const ready = (source) => receive({ source, data: { jsonrpc: '2.0', method: 'host:ready' } })
  ready({})
  assert.equal(sent, undefined)
  ready(parent)
  assert.equal(sent.jsonrpc, '2.0')
  assert.equal(sent.method, 'storage.get')
  assert.equal(sent.params.key, 'foo')
  const respond = (source, result) => receive({ source, data: { jsonrpc: '2.0', id: sent.id, result } })
  respond({}, 'ignored')
  respond(parent, 'value')
  assert.equal(await answer, 'value')
  const off = api.on('host:theme', (next) => { theme = next })
  const update = (params) => receive({ source: parent, data: { jsonrpc: '2.0', method: 'host:theme', params } })
  update('dark')
  off()
  update('light')
  assert.equal(theme, 'dark')
  server.revoke('suite')
  assert.equal((await fetch(url)).status, 404)
})

test('SDK waits for readiness, falls back for old hosts and bounds local reads without replaying writes', async (t) => {
  const { dir } = fixture(t)
  bundle(dir)
  const server = new WorkspaceAppServer()
  defer(t, () => disposeManager(server))
  const { url } = await server.grant('suite', join(dir, 'ui'), 'index.html')
  const js = await (await fetch(new URL('__hsocial_sdk__.js', url))).text()
  const messages = []
  const timers = new Map()
  const parent = { postMessage: (m) => messages.push(m) }
  let receive
  const window = { parent, addEventListener(_, handler) { receive = handler } }
  runInNewContext(js, {
    window, crypto, structuredClone,
    setTimeout(cb, ms) { timers.set(cb, ms); return cb },
    clearTimeout(cb) { timers.delete(cb) },
  })
  const api = window.hsocial
  const push = (data) => receive({ source: parent, data: { jsonrpc: '2.0', ...data } })
  const opts = { key: 'sample', value: 1 }
  const write = api.storage.set(opts)
  opts.value = 2
  const read = api.platforms.health({ verifyOnline: false })
  push({ method: 'host:theme', params: { theme: 'dark' } })
  assert.equal(messages.length, 0)
  const fire = (ms) => {
    const timer = [...timers].find(([, delay]) => delay === ms)?.[0]
    assert.ok(timer)
    timers.delete(timer)
    timer()
  }
  fire(500)
  push({ method: 'host:ready' })
  push({ method: 'host:theme', params: { ready: true } })
  assert.equal(messages.length, 2)
  assert.equal(messages[0].params.value, 1)
  fire(12000)
  await assert.rejects(read, { code: 'HOST_TIMEOUT' })
  push({ id: messages[1].id, result: 'late' })
  push({ id: messages[0].id, result: null })
  assert.equal(await write, null)
  assert.equal(timers.size, 0)
})

test('WebView SDK accepts native JSON and objects, scopes replies and dispatches host events', async () => {
  const outgoing = []
  let listen
  const window = {
    parent: { postMessage: () => assert.fail('unexpected iframe transport') },
    addEventListener(_, cb) { listen = cb },
    __hsocialNativePost(raw) { outgoing.push(JSON.parse(raw)) },
  }
  runInNewContext(buildSdkScript(), { window, crypto, structuredClone, setTimeout, clearTimeout })
  const receive = window.__hsocialHostReceive
  assert.equal(Reflect.set(window, '__hsocialHostReceive', null), false)
  assert.equal(Reflect.deleteProperty(window, '__hsocialHostReceive'), false)
  const events = ['host:ready', 'host:theme', 'host:platformsChanged', 'host:schedulesChanged', 'host:datasetUpdated']
  const seen = []
  for (const event of events) window.hsocial.on(event, p => seen.push(p.name))
  const read = window.hsocial.plugin.getRuntime()
  receive('{')
  receive({ method: 'host:ready' })
  listen({ source: {}, data: { jsonrpc: '2.0', method: 'host:ready' } })
  assert.equal(outgoing.length, 0)
  for (const method of events) receive(JSON.stringify({ jsonrpc: '2.0', method, params: { name: method } }))
  assert.deepEqual(seen, events)
  assert.equal(outgoing.length, 1)
  const { id } = outgoing[0]
  assert.deepEqual(outgoing[0], { jsonrpc: '2.0', method: 'plugin.getRuntime', params: {}, id })
  listen({ source: {}, data: { jsonrpc: '2.0', id, result: 'forged' } })
  receive({ jsonrpc: '2.0', id, result: 'ok' })
  const write = window.hsocial.storage.set('example', 1)
  receive(JSON.stringify({ jsonrpc: '2.0', id: outgoing[1].id, error: { code: 'FORBIDDEN', message: 'denied' } }))
  await assert.rejects(write, denied)
  assert.equal(await read, 'ok')
})

test('headless asset RPC returns the exact injected bytes, nested relative SDK and only safe UI files', async (t) => {
  const { root, dir } = fixture(t)
  bundle(dir)
  const ui = join(dir, 'ui')
  const host = manager(t, { pluginsDir: root, uiEnabled: false })
  await host.sync()
  const asset = path => host.readUiAsset('suite', path)
  const decoded = a => Buffer.from(a.base64, 'base64')
  const html = await asset()
  const bytes = decoded(html)
  assert.match(bytes.toString(), /<head><script src="\.\/__hsocial_sdk__\.js"><\/script>/)
  assert.deepEqual(html, {
    pluginId: 'suite', version: '1.0.0', entry: 'ui/index.html', path: 'ui/index.html',
    mimeType: 'text/html; charset=utf-8', base64: bytes.toString('base64'), byteLength: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  })
  assert.deepEqual(await asset(''), html)
  assert.deepEqual(await asset('/ui/index.html'), html)
  for (const path of ['__hsocial_sdk__.js', 'ui/__hsocial_sdk__.js', '/ui/nested/__hsocial_sdk__.js']) {
    const sdk = await asset(path)
    assert.equal(decoded(sdk).toString(), buildSdkScript())
    assert.equal(sdk.mimeType, 'text/javascript; charset=utf-8')
  }
  put(join(ui, 'index.html'), '<p>Hello</p>')
  assert.match(decoded(await asset()).toString(), /^<script src="\.\/__hsocial_sdk__\.js"><\/script><p>/)
  put(join(ui, 'index.html'), bytes.toString())
  assert.deepEqual(await asset(), html)
  put(join(ui, 'other.html'), '<p>Other</p>')
  assert.equal(decoded(await asset('ui/other.html')).toString(), '<p>Other</p>')
  const image = Buffer.from([0, 220, 255])
  writeFileSync(join(ui, 'image.png'), image)
  assert.deepEqual(decoded(await asset('ui/image.png')), image)
  assert.equal(decoded(await asset('ui/main.mjs')).toString(), 'export default 1')
  for (const path of ['/', 'ui//main.mjs', './ui/main.mjs', 'ui/../worker.mjs', 'ui\\main.mjs', 'ui/%2e%2e/main.mjs',
    'ui/a#b.js', 'ui/a?b.js', 'ui/a\nb.js', '../__hsocial_sdk__.js', 'ui/x:main.js', 1]) {
    await assert.rejects(asset(path), { code: 'USAGE' })
  }
  symlinkSync(dir, join(ui, 'link'), 'junction')
  linkSync(join(dir, 'worker.mjs'), join(ui, 'hard.js'))
  for (const path of ['manifest.json', 'worker.mjs', 'ui/private.txt', 'ui/missing.js', 'ui/link/tools.mjs', 'ui/hard.js']) {
    await assert.rejects(asset(path), denied)
  }
  writeFileSync(join(ui, 'big.js'), Buffer.alloc(4 * 1024 * 1024 + 1))
  await assert.rejects(asset('ui/big.js'), denied)
  writeFileSync(join(ui, 'index.html'), Buffer.alloc(4 * 1024 * 1024))
  await assert.rejects(asset(), denied)
  const pending = asset('ui/main.mjs')
  renameSync(join(ui, 'main.mjs'), join(ui, 'old.mjs'))
  put(join(ui, 'main.mjs'), 'replacement')
  await assert.rejects(pending, denied)
  const revoked = asset('ui/main.mjs')
  await Promise.all([disposeManager(host), assert.rejects(revoked, denied)])
  await assert.rejects(asset('__hsocial_sdk__.js'), denied)
})

test('a root-level entry does not publish its manifest, workers or bundled adapters', async (t) => {
  const { root, dir } = fixture(t)
  bundle(dir, { ui: { entry: 'index.html' } })
  put(join(dir, 'index.html'), '<head></head>')
  put(join(dir, 'styles.css'), 'body {}')
  const host = manager(t, { pluginsDir: root })
  await host.sync()
  assert.equal((await host.readUiAsset('suite')).entry, 'index.html')
  assert.equal((await host.readUiAsset('suite', 'styles.css')).mimeType, 'text/css; charset=utf-8')
  const { url } = await host.getUiUrl('suite')
  put(join(dir, 'skills/report/hidden.js'), 'private')
  writeFileSync(join(dir, 'big.js'), Buffer.alloc(4 * 1024 * 1024 + 1))
  assert.equal((await fetch(new URL('styles.css', url))).status, 200)
  for (const path of ['manifest.json', 'worker.mjs', 'tools.mjs', 'adapters/example/manifest.json', 'skills/report/hidden.js', 'big.js']) {
    assert.equal((await fetch(new URL(path, url))).status, 404)
    await assert.rejects(host.readUiAsset('suite', path), denied)
  }
})

test('paired calls, local-only launch, exact permissions and safe confirmation details', async (t) => {
  const { root, dir } = fixture(t)
  bundle(dir)
  put(join(root, 'limited/manifest.json'), { id: 'limited', kind: 'workspace-app', name: 'Basic', protocolVersion: '1', version: '1.0.0', permissions: [] })
  const calls = []
  const host = manager(t, {
    pluginsDir: root,
    runCommand: async (p) => { calls.push(p); return { ok: true, data: { authorization: 'sensitive' } } },
    inspectAuthHealth: async () => ({ summary: { total: 1 }, accounts: [{ platform: 'example', status: 'healthy', cookies: ['sensitive'], extra: 'sensitive' }] }),
  })
  const registry = (target) => createRpcRegistry({ target, modules: [workspaceAppsRpc], context: { workspaceAppManager: host } })
  const desktop = registry('desktop')
  const daemon = registry('daemon')
  const remote = { remote: true }
  await daemon.dispatch('workspaceApps.sync', {}, remote)
  assert.equal((await daemon.dispatch('workspaceApps.list', {}, remote)).apps.length, 2)
  assert.equal(daemon.has('workspaceApps.getUiUrl'), false)
  await assert.rejects(desktop.dispatch('workspaceApps.getUiUrl', { pluginId: 'suite' }, remote), denied)
  for (const target of [desktop, daemon]) {
    assert.equal((await target.dispatch('workspaceApps.readAsset', { id: 'suite' }, remote)).path, 'ui/index.html')
    await assert.rejects(target.dispatch('workspaceApps.readAsset', { id: 'limited' }, remote), { code: 'UNSUPPORTED' })
    assert.equal((await target.dispatch('workspaceApps.call', { id: 'suite', method: 'plugin.getRuntime' }, remote)).pluginId, 'suite')
    await assert.rejects(target.dispatch('workspaceApps.call', { id: 'suite', method: 'media.grantStreamUrl' }, remote),
      { code: 'UNSUPPORTED', message: '媒体流地址仅限本机访问' })
  }
  const call = (method, params, pluginId = 'suite') => desktop.dispatch('workspaceApps.call', { method, params, pluginId })
  for (const method of ['storage.get', 'platforms.list', 'platforms.invoke', 'schedules.list', 'datasets.query', 'service.call', 'media.grantStreamUrl']) {
    await assert.rejects(call(method, { confirm: true }, 'limited'), denied)
  }
  assert.equal((await call('plugin.getRuntime', {}, 'limited')).pluginId, 'limited')
  assert.equal((await call('platforms.list'))[0].id, 'example')
  assert.ok(!JSON.stringify(await call('platforms.health')).includes('sensitive'))
  const command = { platform: 'example', resource: 'item', action: 'get' }
  assert.ok(!JSON.stringify(await call('platforms.invoke', command)).includes('sensitive'))
  const challenge = async params => {
    let token
    await assert.rejects(call('platforms.invoke', params), err => {
      assert.equal(err.code, 'CONFIRM_REQUIRED')
      const { confirmToken, ...detail } = err.detail
      assert.match(confirmToken, /^hct_[\w-]{32}$/)
      token = confirmToken
      assert.deepEqual(detail, { ...command, action: params.action, summary: `example item ${params.action}` })
      return true
    })
    return token
  }
  const write = { ...command, action: 'publish', confirm: true, args: ['private'], options: { b: 1, a: 2 } }
  await assert.rejects(call('platforms.invoke', write), { code: 'CONFIRM_REQUIRED' })
  for (const action of ['publish', 'read', 'download', 'listen', 'unknown']) await challenge({ ...write, action, confirm: 'true' })
  const confirmToken = await challenge(write)
  for (const patch of [{ args: [] }, { options: {} }, { account: 'other' }, { endpoint: 'other' }, { limit: 2 }, { action: 'delete' }]) {
    await challenge({ ...write, confirmToken, ...patch })
  }
  assert.equal(calls.length, 1)
  const approved = { ...write, options: { a: 2, b: 1 }, confirmToken: await challenge(write) }
  await call('platforms.invoke', approved)
  assert.equal(calls.length, 2)
  assert.ok(!('confirmToken' in calls.at(-1)))
  await challenge(approved)
  const oldVersion = await challenge(write)
  bundle(dir, { version: '1.0.1' })
  await host.sync()
  await challenge({ ...write, confirmToken: oldVersion })
  assert.equal(calls.length, 2)
  await daemon.dispatch('workspaceApps.setEnabled', { id: 'suite', enabled: false }, remote)
  await assert.rejects(call('plugin.getRuntime'), denied)
  await assert.rejects(host.readUiAsset('suite'), denied)
})

test('private KV is atomic, bounded and link-safe, datasets are projected and media uses authorized roots', async (t) => {
  const { home, dir } = fixture(t)
  bundle(dir)
  const store = new DashboardStore(() => {})
  const media = new MediaStreamServer()
  defer(t, () => disposeManager(media))
  const host = manager(t, { homeDir: home, dashboardStore: store, mediaServer: media })
  await host.sync()
  const call = (method, params) => host.callPluginMethod('suite', method, params)
  const set = (key, value) => call('storage.set', { key, value })
  await Promise.all([set('a', 1), set('b', { color: 'red' })])
  assert.equal(await call('storage.get', { key: 'a' }), 1)
  assert.deepEqual(await call('storage.get', { key: 'b' }), { color: 'red' })
  await call('storage.delete', { key: 'b' })
  assert.equal(await call('storage.get', { key: 'b' }), null)
  await assert.rejects(set('cookie', 2))
  await assert.rejects(set('x', { secret: 'sensitive' }))
  await assert.rejects(set('huge', 'x'.repeat(4 * 1024 * 1024)))
  const data = join(home, 'plugin-data/suite')
  const file = join(data, 'kv.json')
  if (process.platform !== 'win32') {
    assert.equal(statSync(data).mode & 0o777, 0o700)
    assert.equal(statSync(file).mode & 0o777, 0o600)
  }
  rmSync(file)
  symlinkSync(dir, file, 'junction')
  await assert.rejects(set('k', 42))
  const items = [{ title: 'Test', id: 'first', likes: 50, cookie: 'sensitive' }]
  const ds = await call('datasets.append', { platform: 'example', title: 'stats', items })
  assert.ok(!JSON.stringify(ds).includes('sensitive'))
  assert.equal((await call('datasets.score', { items }))[0].id, 'first')
  store.state.hotSnapshots = { example: { platformId: 'example', keywords: [] }, other: { platformId: 'other', keywords: [] } }
  const result = await call('datasets.query', { platform: 'example', limit: 1 })
  assert.deepEqual(Object.keys(result.hotSnapshots), ['example'])
  assert.equal(result.datasets[0].id, ds.id)
  assert.deepEqual((await call('datasets.query', { platform: 'other' })).datasets, [])
  const grant = (path) => call('media.grantStreamUrl', { path })
  put(join(data, 'clip.mp4'), 'video')
  put(join(home, 'workspace/exports/song.mp3'), 'audio')
  put(join(home, 'private.mp4'), 'private')
  for (const path of ['clip.mp4', 'workspace/exports/song.mp3']) {
    const { url } = await grant(path)
    const res = await fetch(url, { headers: { range: 'bytes=0-1' } })
    assert.equal(res.status, 206)
    assert.equal((await res.text()).length, 2)
  }
  for (const path of ['kv.json', '../private.mp4', join(home, 'private.mp4')]) await assert.rejects(grant(path), denied)
})

test('marketplace catalog aliases, SHA, local/URL updates, suspended state, rollback and removal', async (t) => {
  const { home, root } = fixture(t)
  const stage = join(home, 'stage')
  const archive = join(home, 'suite.tgz')
  const pack = (version, broken = false) => {
    bundle(stage, { version })
    if (broken) put(join(stage, 'adapters/example/index.cjs'), 'module.exports = {}')
    execFileSync('tar', ['-czf', archive, '-C', stage, '.'])
    const bytes = readFileSync(archive)
    return { version, bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  let pkg = pack('1.0.0')
  const server = createServer((req, res) => {
    if (req.url === '/suite.tgz') return res.end(pkg.bytes)
    res.end(JSON.stringify({ items: [
      { kind: 'workspace_app', id: 'suite', downloadUrl: '/suite.tgz', version: pkg.version, sha256: pkg.sha256 },
      { kind: 'app', id: 'other' },
    ] }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  defer(t, () => closeServer(server))
  const url = `http://127.0.0.1:${server.address().port}`
  let rejectLoad = false
  const market = new MarketplaceManager({
    pluginsDir: root, homeDir: join(home, 'wb'), officialUrl: url, autoUpdate: false,
    onWorkspaceAppsChanged: async (summary) => {
      if (rejectLoad) { rejectLoad = false; throw new Error('reject') }
      return host.sync(summary)
    },
  })
  const host = manager(t, { pluginsDir: root, marketplaceManager: market })
  defer(t, () => market.dispose())
  await market.init()
  assert.equal(market.getSnapshot().workspaceApps.length, 2)
  assert.deepEqual(market.getSnapshot().platforms, [])
  await assert.rejects(market.installPlugin({ packagePath: archive, expectedSha256: '0'.repeat(64) }), /SHA-256/)
  const { snapshot } = await market.installPlugin({ id: 'suite' })
  assert.equal(snapshot.catalog[0].kind, 'workspace-app')
  assert.equal(snapshot.workspaceApps[0].installed, true)
  assert.equal(snapshot.workspaceApps[0].ui.entry, 'ui/index.html')
  assert.equal(findActivePlatform('example').id, 'example')
  pkg = pack('1.1.0')
  assert.equal((await market.refreshRegistry()).workspaceApps[0].updateAvailable, true)
  await market.installPlugin({ packageUrl: `${url}/suite.tgz`, expectedSha256: pkg.sha256 })
  await host.setEnabled('suite', false)
  assert.equal(findActivePlatform('example'), undefined)
  pkg = pack('1.2.0')
  await market.installPlugin({ packagePath: archive })
  assert.equal(host.getApp('suite').enabled, false)
  await market.togglePlatform('suite', true)
  for (const broken of [true, false]) {
    pkg = pack('1.3.0', broken)
    rejectLoad = !broken
    await assert.rejects(market.installPlugin({ packagePath: archive }), /回滚/)
    assert.equal(host.getApp('suite').version, '1.2.0')
    assert.equal(findActivePlatform('example').id, 'example')
  }
  if (process.platform === 'win32') {
    // Windows tar follows junctions when creating archives. Supply an actual
    // POSIX symlink entry so the same unsafe package reaches the installer.
    pkg = pack('1.4.0')
    const tar = gunzipSync(pkg.bytes)
    const header = Buffer.from(tar.subarray(0, 512))
    header.fill(0, 0, 100).write('link')
    header.fill(0x20, 148, 156)
    header.write('2', 156)
    header.fill(0, 157, 257).write('ui', 157)
    header.write(header.reduce((n, b) => n + b, 0).toString(8).padStart(6, '0') + '\0 ', 148)
    writeFileSync(archive, gzipSync(Buffer.concat([header, tar])))
  } else {
    symlinkSync(join(stage, 'ui'), join(stage, 'link'), 'junction')
    pkg = pack('1.4.0')
  }
  await assert.rejects(market.installPlugin({ packagePath: archive }), /符号链接/)
  await market.uninstallPlugin('suite')
  assert.equal(findActivePlatform('example'), undefined)
  assert.equal(host.getApp('suite'), null)
  assert.equal(market.getSnapshot().workspaceApps[0].installed, false)
})


test('MobileLink checks live paired grants, device scope and host before forwarding workspace management', async (t) => {
  const { home } = fixture(t)
  const calls = []
  const link = new WorkspaceMobileLink({
    homeDir: join(home, 'mobile'), subscribeEvents: () => () => {},
    dispatch: (method, params) => calls.push({ method, params }),
  })
  defer(t, () => link.dispose())
  link.identity = { hostId: 'target' }
  const peer = { deviceId: 'paired', role: 'peer', grant: 'full' }
  link.devices = [{ ...peer, grant: 'readonly' }]
  await link.handleMethod(peer, 'workspaceApps.list', { expectedHostId: 'target' })
  for (const method of ['workspaceApps.setEnabled', 'workspaceApps.sync']) {
    await assert.rejects(link.handleMethod(peer, method, {}), { code: 'grant_required' })
  }
  link.devices[0].grant = 'full'
  await assert.rejects(link.handleMethod(peer, 'workspaceApps.sync', { permissionCeiling: 'readonly' }), { code: 'grant_required' })
  await assert.rejects(link.handleMethod(peer, 'workspaceApps.sync', { expectedHostId: 'other' }), { code: 'invalid_target' })
  await assert.rejects(link.handleMethod({ ...peer, screenOnly: true }, 'workspaceApps.list'), denied)
  for (const method of ['workspaceApps.call', 'workspaceApps.getUiUrl']) await assert.rejects(link.handleMethod(peer, method, {}), denied)
  await link.handleMethod(peer, 'workspaceApps.setEnabled', { id: 'suite', enabled: true, extra: true })
  await link.handleMethod(peer, 'workspaceApps.sync')
  link.devices = []
  await assert.rejects(link.handleMethod(peer, 'workspaceApps.list'))
  assert.deepEqual(calls, [
    { method: 'workspaceApps.list', params: {} },
    { method: 'workspaceApps.setEnabled', params: { pluginId: 'suite', enabled: true } },
    { method: 'workspaceApps.sync', params: {} },
  ])
})

function pairedLink(t, grant, options = {}) {
  const link = new WorkspaceMobileLink({ subscribeEvents: () => () => {}, ...options })
  defer(t, () => link.dispose())
  link.identity = { hostId: 'a'.repeat(26) }
  const peer = { deviceId: 'paired', role: 'mobile', grant, inflight: 0 }
  link.devices = [{ ...peer }]
  return { link, peer, call: (method, params) => link.handleMethod(peer, method, params) }
}

test('paired SDK grants use the core action allowlist, filter fields and recheck live reads', async (t) => {
  const calls = []
  const { link, peer, call } = pairedLink(t, 'readonly', {
    dispatch: (method, params) => { calls.push({ method, params }) },
  })
  const request = { id: 'suite', expectedHostId: link.identity.hostId, extra: true }
  await call('workspaceApps.readAsset', { ...request, path: 'ui/main.mjs' })
  assert.deepEqual(calls.pop().params, { pluginId: 'suite', path: 'ui/main.mjs' })
  await assert.rejects(call('workspaceApps.readAsset', { ...request, path: 1 }), { code: 'invalid_params' })
  const invoke = (method, params, extra) => call('workspaceApps.call', { ...request, method, params, ...extra })
  for (const method of ['plugin.getRuntime', 'platforms.list', 'platforms.health', 'schedules.list', 'datasets.query', 'datasets.score', 'storage.get']) {
    await invoke(method, ['discard'])
    assert.deepEqual(calls.pop(), { method: 'workspaceApps.call', params: { pluginId: 'suite', method, params: {} } })
  }
  await invoke('platforms.invoke', { action: 'stats' })
  assert.deepEqual(calls.pop().params.params, { action: 'stats' })
  const needsWrite = { code: 'grant_required' }
  const writes = ['schedules.upsert', 'schedules.toggle', 'schedules.runNow', 'datasets.append', 'storage.set',
    'storage.delete', 'service.call', 'media.grantStreamUrl']
  for (const method of writes) await assert.rejects(invoke(method), needsWrite)
  for (const action of ['read', 'publish', 'listen', 'other']) {
    await assert.rejects(invoke('platforms.invoke', { action, confirm: true }), needsWrite)
  }
  assert.equal(calls.length, 0)
  peer.grant = link.devices[0].grant = 'confirm_writes'
  for (const method of writes) await invoke(method)
  await invoke('platforms.invoke', { action: 'publish' })
  assert.equal(calls.length, writes.length + 1)
  await assert.rejects(invoke('storage.set', {}, { permissionCeiling: 'readonly' }), needsWrite)
  await assert.rejects(call('workspaceApps.sync'), needsWrite)
  peer.grant = link.devices[0].grant = 'full'
  for (const method of ['ui.toast', 'agents.launchSession', 'platforms.capture', 'schedules.openInHost', 'constructor', 'unknown']) {
    await assert.rejects(invoke(method), denied)
  }
  for (const method of ['workspaceApps.call', 'workspaceApps.readAsset']) {
    const params = { ...request, method: 'plugin.getRuntime' }
    await assert.rejects(call(method, { ...params, expectedHostId: 'other' }), { code: 'invalid_target' })
    await assert.rejects(link.handleMethod({ ...peer, screenOnly: true }, method, params), denied)
    await assert.rejects(link.handleMethod({}, method, params), denied)
    const pending = call(method, params)
    link.deviceGrantEpochs.set(peer.deviceId, (link.deviceGrantEpochs.get(peer.deviceId) || 1) + 1)
    await assert.rejects(pending, { code: 'restricted' })
  }
  link.getEntitlements = () => null
  await assert.rejects(invoke('plugin.getRuntime'), denied)
})

test('phone via PeerMesh enforces both grants, binds the host and preserves only public confirmation fields', async (t) => {
  const { dir, root } = fixture(t)
  bundle(dir)
  const executed = []
  const host = manager(t, { pluginsDir: root, runCommand: p => { executed.push(p); return { ok: true } } })
  await host.sync()
  const registry = createRpcRegistry({ modules: [workspaceAppsRpc], context: { workspaceAppManager: host } })
  const target = pairedLink(t, 'full', { dispatch: (m, p) => registry.dispatch(m, p, { remote: true }) })
  const hostId = target.link.identity.hostId = 'b'.repeat(26)
  const hops = []
  const hub = pairedLink(t, 'readonly', { callMeshPeer: (id, method, params, timeout) => {
    hops.push({ id, method, params, timeout })
    return target.call(method, params)
  } })
  const route = (method, params) => hub.call('mobile.peers.call', { hostId, method, params })
  const pluginId = 'suite'
  const command = { platform: 'example', resource: 'item', action: 'publish' }
  const params = { pluginId, method: 'platforms.invoke', params: { ...command, args: ['private'] }, extra: true }
  const invoke = () => route('workspaceApps.call', params)
  await assert.rejects(invoke(), { code: 'grant_required' })
  await assert.rejects(route('workspaceApps.getUiUrl', { pluginId }), denied)
  await assert.rejects(route('workspaceApps.call', { ...params, method: 'unknown' }), denied)
  await assert.rejects(route('workspaceApps.readAsset', { pluginId, expectedHostId: 'wrong' }), { code: 'invalid_target' })
  assert.equal(hops.length, 0)
  assert.equal((await route('workspaceApps.readAsset', { pluginId, extra: true })).entry, 'ui/index.html')
  assert.deepEqual(hops[0].params, { pluginId, permissionCeiling: 'readonly', expectedHostId: hostId })
  hub.peer.grant = hub.link.devices[0].grant = 'confirm_writes'
  target.link.devices[0].grant = 'readonly'
  await assert.rejects(invoke(), { code: 'grant_required' })
  assert.equal(hops.at(-1).timeout, 90_000)
  target.link.devices[0].grant = 'full'
  let frame
  hub.link.sendSecure = (_, msg) => { frame = msg }
  await hub.link.onRequest(hub.peer, { id: 1, method: 'mobile.peers.call', params: { hostId, method: 'workspaceApps.call', params } })
  const confirmToken = frame.error.detail.confirmToken
  assert.match(confirmToken, /^hct_[\w-]{32}$/)
  const detail = { ...command, summary: 'example item publish', confirmToken }
  assert.equal(frame.error.code, 'CONFIRM_REQUIRED')
  assert.deepEqual(frame.error.detail, detail)
  assert.equal(executed.length, 0)
  params.params.confirm = true
  params.params.confirmToken = confirmToken
  assert.deepEqual(await invoke(), { ok: true })
  assert.equal(executed.length, 1)
  const unsafe = { ...frame.error, detail: { ...detail, extra: 'private', summary: '/private/path' } }
  const connection = new PeerConnection({ host: { hostId, hostStatic: Buffer.alloc(32) },
    onReverseRequest: async () => { throw unsafe } })
  const outbound = new Promise((resolve, reject) => connection.pendingRpc.set(1, { resolve, reject }))
  connection._onChannelMessage({ ...frame, error: unsafe }, connection.generation)
  await assert.rejects(outbound, { code: 'CONFIRM_REQUIRED', detail })
  const reverse = new Promise(resolve => { connection._sendJson = resolve })
  connection._onChannelMessage({ type: 'rev_request', id: 1, method: 'workspaceApps.call', params }, connection.generation)
  const reply = await reverse
  assert.equal(reply.type, 'rev_error')
  assert.deepEqual(reply.error.detail, detail)
  const inbound = new Promise((resolve, reject) => { hub.peer.pendingRevRpc = new Map([[1, { resolve, reject }]]) })
  hub.link.onReverseError(hub.peer, { ...reply, error: unsafe })
  await assert.rejects(inbound, { code: 'CONFIRM_REQUIRED', detail })
})

test('paired marketplace.status omits workspace distribution details', async (t) => {
  const { call } = pairedLink(t, 'readonly', { dispatch: () => ({
    workspaceApps: [{ id: 'suite', downloadUrl: 'private', sha256: 'private', mcpSpec: { command: 'private' } }],
  }) })
  assert.deepEqual((await call('marketplace.status')).workspaceApps, [{ id: 'suite' }])
})

function stdioBridge(t, home) {
  const catalog = join(home, 'index.json')
  put(catalog, { items: [] })
  const guard = new URL('./block-production-portal.mjs', import.meta.url).href
  const child = spawn(process.execPath, ['--import', guard, fileURLToPath(new URL('../bridge/server.mjs', import.meta.url)), '--stdio'], {
    env: { ...process.env, HOME: home, USERPROFILE: home, HSOCIAL_HOME: home, HSOCIAL_MARKETPLACE_URL: catalog, HSOCIAL_TEST_SKIP_UPDATER: '1' },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  defer(t, async () => {
    const closed = waitForChild(child)
    child.stdin.end()
    child.kill()
    await closed
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let seq = 0
  const events = []
  async function batch(requests) {
    const frames = requests.map(([method, params = {}]) => ({ id: String(++seq), method, params }))
    const replies = new Map()
    child.stdin.write(frames.map((frame) => JSON.stringify(frame) + '\n').join(''))
    while (replies.size < frames.length) {
      const { done, value } = await lines.next()
      assert.equal(done, false, 'Bridge stopped before returning RPC result')
      const message = JSON.parse(value)
      if (frames.some(({ id }) => id === message.id)) replies.set(message.id, message)
      if (message.channel === 'workspaceApps:changed') events.push(message.apps.length)
    }
    return frames.map(({ id }) => replies.get(id))
  }
  const rpc = async (method, params) => (await batch([[method, params]]))[0]
  return { rpc, batch, events }
}

test('stdio hot install boots all five SDK reads concurrently without restarting the Bridge', { timeout: 30000 }, async (t) => {
  const { home, root } = fixture(t)
  installStandalone(root)
  const stage = join(home, 'stage')
  const archive = join(home, 'suite.tgz')
  bundle(stage, { schedules: [{ ...job, defaultEnabled: false }] })
  execFileSync('tar', ['-czf', archive, '-C', stage, '.'])
  const { rpc, batch } = stdioBridge(t, home)
  const installed = await rpc('marketplace.install', { packagePath: archive })
  assert.equal(installed.ok, true)
  assert.deepEqual(installed.result.snapshot.workspaceApps[0].provides.platformIds, ['example'])
  const launch = await rpc('workspaceApps.getUiUrl', { pluginId: 'suite' })
  assert.deepEqual(launch.result.app.provides.platformIds, ['example'])
  const js = await (await fetch(new URL('__hsocial_sdk__.js', launch.result.url))).text()
  const outbound = []
  const parent = { postMessage: (msg) => outbound.push(msg) }
  let receive
  const window = { parent, addEventListener(_, cb) { receive = cb } }
  runInNewContext(js, { window, crypto, structuredClone, setTimeout, clearTimeout })
  const sdk = window.hsocial
  const results = Promise.all([
    sdk.plugin.getRuntime(), sdk.platforms.health({ verifyOnline: false }),
    sdk.datasets.query({ limit: 80 }), sdk.schedules.list(), sdk.storage.get('synced_items_v1'),
  ])
  const push = (data) => receive({ source: parent, data: { jsonrpc: '2.0', ...data } })
  assert.equal(outbound.length, 0)
  push({ method: 'host:theme', params: { ready: true } })
  push({ method: 'host:ready' })
  assert.equal(outbound.length, 5)
  const replies = await batch(outbound.map(({ method, params }) => ['workspaceApps.call', { pluginId: 'suite', method, params }]))
  for (let i = replies.length - 1; i >= 0; --i) {
    assert.equal(replies[i].ok, true, outbound[i].method)
    push({ id: outbound[i].id, result: replies[i].result })
  }
  const [runtime, health, data, schedules, cache] = await results
  assert.deepEqual(runtime.platforms.map((p) => p.name), ['Development'])
  assert.equal(health.summary.total, 0)
  assert.deepEqual(data.datasets, [])
  assert.deepEqual(schedules.map((s) => s.id), [job.id])
  assert.equal(cache, null)
})

function installGuestAdapter(dir) {
  put(join(dir, 'adapters/example/index.cjs'), `
    const { definePlatform } = globalThis[Symbol.for('hsocial.pluginSdk')].registry
    module.exports = definePlatform({
      id: 'example', name: 'Example', aliases: [], item: 'Item', endpoints: {
        web: { guest: true, login: {methods: ['cookie'], default: 'cookie'}, commands: {
          'item get': { coverage: 'full', handler: async () => async (ctx) => ({ id: ctx.args.item, title: ctx.readOnly === true ? 'From adapter' : 'Missing read-only flag' }) },
        } }, app: 'planned', pc: 'planned',
      },
    })`)
}

test('desktop stdio handles a cold-start list, native commands, safe confirmation and live removal', { timeout: 30000 }, async (t) => {
  const { home, dir } = fixture(t)
  bundle(dir, { schedules: [] })
  installGuestAdapter(dir)
  const { rpc, events } = stdioBridge(t, home)
  const { result } = await rpc('workspaceApps.list')
  assert.equal(result.apps[0].id, 'suite')
  const invoke = (action) => rpc('workspaceApps.call', { pluginId: 'suite', method: 'platforms.invoke', params: { platform: 'example', resource: 'item', action, args: ['42'] } })
  assert.equal((await invoke('get')).result.data.title, 'From adapter')
  const refusal = await invoke('publish')
  assert.equal(refusal.error.code, 'CONFIRM_REQUIRED')
  assert.equal(refusal.error.detail.summary, 'example item publish')
  assert.ok(/^hct_[\w-]{32}$/.test(refusal.error.detail.confirmToken))
  assert.equal((await rpc('workspaceApps.getUiUrl', { pluginId: 'suite' })).ok, true)
  for (const method of ['workspaceApps.readAsset', 'workspaceApps.call', 'workspaceApps.getUiUrl']) {
    const response = await rpc('peers.rpc', { hostId: 'a'.repeat(26), method, params: { pluginId: 'suite' } })
    assert.equal(response.ok, false)
    assert.equal(response.error.code === 'FORBIDDEN', method === 'workspaceApps.getUiUrl')
  }
  const mismatch = await rpc('peers.rpc', { hostId: 'a'.repeat(26), method: 'workspaceApps.call', params: { expectedHostId: 'other' } })
  assert.equal(mismatch.error.code, 'invalid_target')
  rmSync(dir, { recursive: true })
  assert.equal((await rpc('workspaceApps.sync')).result.apps.length, 0)
  assert.deepEqual(events, [1, 0])
})

test('headless daemon loads a local app and jobs without exposing desktop routes', { timeout: 30000 }, async (t) => {
  const { home, dir } = fixture(t)
  bundle(dir)
  installGuestAdapter(dir)
  const { createHeadlessDaemon } = await import('../bridge/daemon.mjs')
  const registry = t.mock.method(MarketplaceManager.prototype, 'startRegistry', async () => {})
  const init = WorkspaceMobileLink.prototype.init
  let coldList
  t.mock.method(WorkspaceMobileLink.prototype, 'init', async function (...args) {
    await init.apply(this, args)
    coldList = this.dispatch('workspaceApps.list').catch(() => null)
  })
  const daemon = await createHeadlessDaemon({
    homeRoot: home, hostName: 'test', lanHost: '127.0.0.1', lanPort: 0, relayUrl: 'off',
    advertiseLan: false, importAgentTools: false, autoSyncMarketplace: true, quiet: true,
  })
  try {
    assert.equal((await coldList)?.apps[0].id, 'suite')
    assert.equal(registry.mock.callCount(), 0)
    const link = daemon.mobileLink
    const peer = { deviceId: 'phone', role: 'mobile', grant: 'readonly', inflight: 0 }
    link.devices = [{ ...peer }]
    const call = (method, params = {}) => link.handleMethod(peer, method, { pluginId: 'suite', ...params })
    assert.equal((await call('workspaceApps.list')).apps[0].id, 'suite')
    assert.equal(daemon.schedulerService.getJob(job.id).sourcePlugin, 'suite')
    await assert.rejects(daemon.dispatch('workspaceApps.getUiUrl', { id: 'suite' }), denied)
    await assert.rejects(call('workspaceApps.getUiUrl'), denied)
    assert.equal((await call('workspaceApps.readAsset')).path, 'ui/index.html')
    const params = { platform: 'example', resource: 'item', action: 'get', args: ['42'] }
    const invoke = () => call('workspaceApps.call', { method: 'platforms.invoke', params })
    assert.equal((await invoke()).data.title, 'From adapter')
    params.action = 'publish'
    await assert.rejects(invoke(), { code: 'grant_required' })
    peer.grant = link.devices[0].grant = 'confirm_writes'
    await assert.rejects(invoke(), e => e.code === 'CONFIRM_REQUIRED' &&
      e.detail?.summary === 'example item publish' && /^hct_[\w-]{32}$/.test(e.detail.confirmToken))
    peer.grant = link.devices[0].grant = 'full'
    await call('workspaceApps.sync')
    await call('workspaceApps.setEnabled', { enabled: false })
    await assert.rejects(call('workspaceApps.readAsset'), denied)
    assert.equal(daemon.schedulerService.getJob(job.id).enabled, false)
  } finally { await daemon.dispose() }
})

test('commented SDK tags do not suppress early injection or displace the doctype', () => {
  const comment = '<!--<head><script src="__hsocial_sdk__.js"></script>-->'
  const src = '<script src="./__hsocial_sdk__.js"></script>'
  for (const prefix of ['<!doctype html>', `${comment}<head lang="en">`]) {
    const body = `${comment}<script>start()</script>`
    assert.equal(injectSdkIntoHtml(prefix + body, './__hsocial_sdk__.js'), prefix + src + body)
  }
})

test('paired plugin jobs enforce live and forwarded ceilings, redact private fields and reject foreign sessions', async t => {
  const { home, dir, root } = fixture(t)
  bundle(dir)
  const scheduler = new SchedulerService({ homeDir: join(home, 'schedules'), autoStart: false })
  await scheduler.init()
  defer(t, () => scheduler.dispose())
  const host = manager(t, { pluginsDir: root, schedulerService: scheduler,
    inspectAuthHealth: async () => ({ summary: { total: 1, extra: 'private' }, accounts: [{ account: 'private' }] }) })
  await host.sync()
  const registry = createRpcRegistry({ modules: [workspaceAppsRpc], context: { workspaceAppManager: host } })
  const { call, link, peer } = pairedLink(t, 'full', { dispatch: (m, p) => registry.dispatch(m, p, { remote: true }) })
  const invoke = (method, params = {}, permissionCeiling = 'full') => call('workspaceApps.call', {
    pluginId: 'suite', method, params: { ...params, permissionCeiling: 'full' }, permissionCeiling, remote: false, deviceId: 'other',
  })
  await assert.rejects(host.callPluginMethod('suite', 'schedules.list', {}, { remote: true }), denied)
  const listed = await call('workspaceApps.list', { permissionCeiling: 'readonly' })
  assert.deepEqual(listed.apps[0].schedules[0].executor, { kind: 'shell_command' })
  assert.deepEqual(await invoke('platforms.health', {}, 'readonly'), { summary: { total: 1 } })
  assert.deepEqual((await invoke('schedules.list', {}, 'readonly'))[0].executor, { kind: 'shell_command' })
  for (const ceiling of ['confirm_writes', 'full']) {
    if (ceiling === 'full') peer.grant = link.devices[0].grant = 'confirm_writes'
    await assert.rejects(invoke('schedules.upsert', { ...job, id: 'sch_other' }, ceiling), denied)
    await assert.rejects(invoke('schedules.toggle', { id: job.id, enabled: true }, ceiling), denied)
    await assert.rejects(invoke('schedules.runNow', { id: job.id }, ceiling), denied)
  }
  assert.equal(scheduler.listJobs().length, 1)
  const executor = { kind: 'agent_session', prompt: 'private', sessionPolicy: 'reuse_dedicated' }
  const mine = { ...job, id: 'sch_mine', executor }
  await invoke('schedules.upsert', mine)
  await assert.rejects(invoke('schedules.upsert', { ...mine, executor: { ...executor, dedicatedSessionId: 'other' } }), denied)
  // A startup wait must not preserve an authorization that was revoked during the wait.
  link.dispatch = async (method, input) => {
    link.deviceGrantEpochs.set(peer.deviceId, 2)
    return registry.dispatch(method, input, { remote: true })
  }
  await assert.rejects(invoke('schedules.toggle', { id: mine.id, enabled: false }), { code: 'restricted' })
  assert.equal(scheduler.getJob(mine.id).enabled, true)
})

test('dynamic confirmations bind device and epoch, expire, evict, and never authorize streams', async t => {
  const { root, dir } = fixture(t)
  bundle(dir)
  const calls = []
  const host = manager(t, { pluginsDir: root, runCommand: p => { calls.push(p); return true } })
  await host.sync()
  const commands = findActivePlatform('example').endpoints.web.commands
  const command = commands.get('item get')
  command.confirm = given => given.limit === 5
  const ctx = { remote: true, deviceId: 'a', grantEpoch: 3, permissionCeiling: 'confirm_writes' }
  const params = { platform: 'example', resource: 'item', action: 'get', limit: 5 }
  const invoke = (p = {}, context = ctx) => host.callPluginMethod('suite', 'platforms.invoke', { ...params, ...p }, context)
  const token = async () => {
    let value
    await assert.rejects(invoke(), error => {
      value = error.detail?.confirmToken
      return error.code === 'CONFIRM_REQUIRED' && /^hct_[\w-]{32}$/.test(value)
    })
    return value
  }
  const required = { code: 'CONFIRM_REQUIRED' }
  const confirmed = { confirm: true, confirmToken: await token() }
  for (const patch of [{ deviceId: 'b' }, { grantEpoch: 4 }, { remote: false }]) {
    await assert.rejects(invoke(confirmed, { ...ctx, ...patch }), required)
  }
  await assert.rejects(invoke({ ...confirmed, limit: 4 }), denied)
  await assert.rejects(invoke(confirmed, { ...ctx, permissionCeiling: 'readonly' }), denied)
  assert.equal(calls.length, 0)
  assert.equal(await invoke(confirmed), true)
  assert.equal(calls[0].confirm, true)
  await assert.rejects(invoke(confirmed), required)
  const evicted = await token()
  for (let i = 0; i < 128; i++) await token()
  await assert.rejects(invoke({ confirm: true, confirmToken: evicted }), required)
  const expired = await token()
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 120_000)
  await assert.rejects(invoke({ confirm: true, confirmToken: expired }), required)
  command.stream = true
  assert.equal(isCommandWrite(command), true)
  await assert.rejects(invoke(), { code: 'UNSUPPORTED' })
  for (const endpoint of ['__proto__', 'constructor', 'missing']) {
    await assert.rejects(runPlatformCommand({ ...params, endpoint }, {}), { code: 'USAGE' })
  }
  assert.equal(calls.length, 1)
  const filtered = confirmationFields({ code: 'CONFIRM_REQUIRED', detail: { ...params, confirmToken: 'hct_invalid', extra: 'private' } })
  assert.deepEqual(filtered.detail, { platform: 'example', resource: 'item', action: 'get', summary: 'example item get' })
  command.stream = false
  for (const code of ['AUTH_EXPIRED', 'RISK_CONTROL', 'RATE_LIMITED', 'NETWORK', 'PRIVATE']) {
    host.invoke = () => { throw Object.assign(new Error('sensitive'), { code }) }
    await assert.rejects(invoke({ limit: 1 }), { code: code === 'PRIVATE' ? 'ERROR' : code, message: '平台命令执行失败' })
  }
})

test('one timed-out service request leaves healthy in-flight calls on the same worker', async t => {
  const { root, dir } = fixture(t)
  bundle(dir)
  const host = manager(t, { pluginsDir: root })
  await host.sync()
  const service = method => host.callPluginMethod('suite', 'service.call', { method })
  const { pid } = await service('hello')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const timeout = assert.rejects(service('never'), { code: 'UNSUPPORTED' })
  t.mock.timers.tick(10_000)
  const healthy = service('echo')
  t.mock.timers.tick(50_000)
  await timeout
  assert.equal((await healthy).pid, pid)
  assert.equal((await service('hello')).pid, pid)
})

test('scheduler only reuses a plugin session it created for the same job', async t => {
  const { home, root, dir } = fixture(t)
  bundle(dir, { schedules: [] })
  const sessions = new Map()
  const sent = []
  const acpHost = {
    store: { getSession: id => sessions.get(id) },
    createSession: params => {
      const session = { ...params, id: `session_${sessions.size}` }
      sessions.set(session.id, session)
      return session
    },
    sendPrompt: async ({ sessionId }) => { sent.push(sessionId) },
  }
  const scheduler = new SchedulerService({ homeDir: join(home, 'schedules'), autoStart: false, acpHost })
  await scheduler.init()
  defer(t, () => scheduler.dispose())
  const host = manager(t, { pluginsDir: root, schedulerService: scheduler })
  await host.sync()
  const executor = { kind: 'agent_session', sessionPolicy: 'reuse_dedicated', prompt: 'inspect', agentId: 'codex' }
  const save = ex => host.callPluginMethod('suite', 'schedules.upsert', { ...job, executor: ex })
  await save(executor)
  const run = runId => scheduler._executeAgentJob(scheduler.getJob(job.id), { runId, startedAtMs: Date.now() })
  await run('one')
  const original = sent[0]
  await save({ ...executor, dedicatedSessionId: original })
  await run('two')
  assert.equal(sent[1], original)
  sessions.get(original).scheduleId = 'sch_other'
  await assert.rejects(save({ ...executor, dedicatedSessionId: original }), denied)
  await run('three')
  assert.notEqual(sent[2], original)
})

test('hot-updating, rolling back, and uninstalling a workspace app succeeds while its ServiceWorker is active', async (t) => {
  const { home, root } = fixture(t)
  const stage = join(home, 'stage')
  const archive = join(home, 'suite.tgz')
  const pack = (version, broken = false) => {
    rmSync(stage, { recursive: true, force: true })
    bundle(stage, { version, schedules: [] })
    if (broken) put(join(stage, 'adapters/example/index.cjs'), 'throw new Error("broken update")')
    execFileSync('tar', ['-czf', archive, '-C', stage, '.'])
    const bytes = readFileSync(archive)
    return { version, bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
  }

  let pkg = pack('1.0.0')
  const server = createServer((req, res) => {
    if (req.url === '/suite.tgz') return res.end(pkg.bytes)
    res.end(JSON.stringify({
      items: [{ kind: 'workspace-app', id: 'suite', downloadUrl: '/suite.tgz', version: pkg.version, sha256: pkg.sha256 }],
    }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  defer(t, () => closeServer(server))
  const url = `http://127.0.0.1:${server.address().port}`

  const market = new MarketplaceManager({
    pluginsDir: root,
    homeDir: join(home, 'wb'),
    officialUrl: url,
    autoUpdate: false,
    onBeforeWorkspaceAppReplace: (id) => host.prepareForReplace(id),
    onWorkspaceAppsChanged: (summary, id) => host.sync(summary, id),
  })
  const host = manager(t, { pluginsDir: root, marketplaceManager: market })
  defer(t, () => market.dispose())
  await market.init()

  // 1. Install v1.0.0 and wake up its ServiceWorker
  await market.installPlugin({ id: 'suite' })
  const first = await host.callPluginMethod('suite', 'service.call', { method: 'hello' })
  assert.ok(Number.isInteger(first.pid))

  // Keep an in-flight call open while triggering hot update to v1.1.0
  const inflight = assert.rejects(host.callPluginMethod('suite', 'service.call', { method: 'never' }), { code: 'UNSUPPORTED' })
  pkg = pack('1.1.0')
  await market.refreshRegistry()
  const updated = await market.installPlugin({ id: 'suite' })
  await inflight
  assert.equal(updated.updated, true)
  assert.equal(updated.manifest.version, '1.1.0')
  assert.equal(host.getApp('suite')?.version, '1.1.0')

  // 2. New v1.1.0 worker respawns cleanly with a new PID
  const second = await host.callPluginMethod('suite', 'service.call', { method: 'hello' })
  assert.ok(Number.isInteger(second.pid))
  assert.notEqual(second.pid, first.pid)

  // 3. Broken v1.2.0 update while worker is running rolls back cleanly to v1.1.0 and worker remains usable
  pkg = pack('1.2.0', true)
  await market.refreshRegistry()
  await assert.rejects(market.installPlugin({ id: 'suite' }), /已回滚至旧版本/)
  assert.equal(host.getApp('suite')?.version, '1.1.0')
  const afterRollback = await host.callPluginMethod('suite', 'service.call', { method: 'hello' })
  assert.notEqual(afterRollback.pid, second.pid)

  // 4. Concurrent service.call while prepareForReplace lock is held must not respawn the worker
  const release = await host.prepareForReplace('suite')
  try {
    await assert.rejects(host.callPluginMethod('suite', 'service.call', { method: 'hello' }), { code: 'UNSUPPORTED' })
  } finally {
    release()
  }
  const respawned = await host.callPluginMethod('suite', 'service.call', { method: 'hello' })
  assert.notEqual(respawned.pid, afterRollback.pid)

  // 5. Uninstalling while ServiceWorker is actively running succeeds cleanly
  await market.uninstallPlugin('suite')
  assert.equal(host.getApp('suite'), null)
  assert.equal(market.getSnapshot().workspaceApps[0].installed, false)
})
