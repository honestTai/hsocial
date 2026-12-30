import { defer, removeTemp } from './test-teardown.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { manageSpec } from '../bridge/remote-manage.mjs'
import { MobileLink } from '../bridge/mobile-link.mjs'
import { PROVIDER_METHODS } from '../bridge/provider-switch.mjs'
import { WorkbenchManager } from '../bridge/workbench-manager.mjs'

const hostId = 'a'.repeat(26)

function makeLink(t, grant, { role = 'mobile', dispatch, ...options } = {}) {
  const calls = []
  const link = new MobileLink({
    dispatch: async (method, params) => { calls.push({ method, params }); return dispatch ? dispatch(method, params) : {} },
    subscribeEvents: () => () => {}, ...options,
  })
  link.identity = { hostId }
  link.mutateDevices = async (fn) => {
    const result = await fn(link.devices)
    if (result.changed) link.devices = result.devices
    return result
  }
  const peer = { role, grant, deviceId: 'phone', stage: 'open' }
  link.devices = [{ role, grant, deviceId: 'phone', name: 'iPhone' }]
  defer(t, () => link.dispose())
  return { link, peer, calls, call: (method, params = {}) => link.handleMethod(peer, method, { expectedHostId: hostId, ...params }) }
}

test('This computer can give a phone full access, and the phone cannot raise itself', async (t) => {
  const { link, call, calls } = makeLink(t, 'confirm_writes')
  await assert.rejects(call('acp.prompt', { text: 'x', permissionMode: 'full' }), { code: 'restricted' })
  await assert.rejects(call('mobile.setGrant', { deviceId: 'phone', grant: 'full' }), { code: 'restricted' })
  await assert.rejects(call('mobile.setRemote', { deviceId: 'phone', enabled: true }), { code: 'restricted' })
  assert.deepEqual(await link.setDeviceGrant('phone', 'full'), { ok: true, grant: 'full' })
  assert.equal(link.getDeviceGrantState('phone').grant, 'full')
  link.devices[0].grant = 'full'
  const { link: next, call: send, calls: sent } = makeLink(t, 'full')
  await send('acp.prompt', { text: 'x', permissionMode: 'full' })
  assert.equal(sent[0].params.permissionMode, 'full')
  assert.equal(sent[0].params.permissionCeiling, 'full')
  // A readonly ceiling from an earlier hop still wins.
  await assert.rejects(send('plugins.toggle', { id: 'x', enabled: true, permissionCeiling: 'readonly' }), { code: 'grant_required' })
  await next.setDeviceGrant('phone', 'readonly')
  await assert.rejects(send('plugins.toggle', { id: 'x', enabled: true }), { code: 'grant_required' })
  assert.equal(calls.length, 0)
})

test('Management follows the grant and never reaches unlisted methods', async (t) => {
  const readonly = makeLink(t, 'readonly')
  await readonly.call('plugins.list')
  await assert.rejects(readonly.call('auth.overview'), { code: 'grant_required' })
  await assert.rejects(readonly.call('config.list'), { code: 'grant_required' })
  const confirm = makeLink(t, 'confirm_writes')
  await confirm.call('mcp.check', { id: 'm' })
  for (const method of ['plugins.toggle', 'mcp.add', 'marketplace.install', 'auth.use', 'auth.logout', 'config.set',
    'projects.add', 'projects.readFile', 'acp.installAgent', 'browser.launchSubAccount', 'workspace.instructions']) {
    await assert.rejects(confirm.call(method, { id: 'x' }), { code: 'grant_required' }, method)
  }
  assert.deepEqual(confirm.calls.map((c) => c.method), ['mcp.check'])
  const full = makeLink(t, 'full')
  for (const method of ['auth.login', 'browser.connect', 'mcp.install', 'relay.save', 'updater.setPrefs', 'command.run', 'cli.exec',
    'mobile.approvePairing', 'updater.install', 'constructor', 'toString']) {
    await assert.rejects(full.call(method), { code: 'restricted' }, method)
  }
  assert.equal(full.calls.length, 0)
})

test('Only named parameters reach this computer', async (t) => {
  const { call, calls } = makeLink(t, 'full')
  await call('marketplace.install', { id: 'weibo', packageUrl: 'https://example.invalid/a.tgz', packagePath: '/tmp/a.tgz' })
  assert.deepEqual(calls.at(-1).params, { id: 'weibo' })
  await assert.rejects(call('marketplace.install', { packageUrl: 'https://example.invalid/a.tgz' }), { code: 'invalid_params' })
  await call('auth.use', { platform: 'x', account: 'main', cookie: 'c' })
  assert.deepEqual(calls.at(-1).params, { platform: 'x', account: 'main', confirm: true })
  await assert.rejects(call('auth.logout', { platform: 'x' }), { code: 'invalid_params' })
  await call('browser.captureOneClick', { platform: 'x', cdpUrl: 'http://127.0.0.1:1', profile: 'p', overwrite: true })
  assert.deepEqual(calls.at(-1).params, { platform: 'x', openLoginIfNeeded: false, accountMode: 'auto', confirm: true })
  await assert.rejects(call('browser.close', { sessionId: 'default' }), { code: 'restricted' })
  await call('files.readAgent', { target: 'project-files/p/a', projectId: 'p', remote: false, extra: true })
  assert.equal(calls.at(-1).params.remote, true)
  assert.equal(calls.at(-1).params.projectId, 'p')
  assert.ok(!('extra' in calls.at(-1).params))
  await assert.rejects(call('plugins.list', { expectedHostId: 'b'.repeat(26) }), { code: 'invalid_target' })
})

test('Lists leave out commands, paths, secrets and cookie details', async (t) => {
  const results = {
    'plugins.list': {
      plugins: [], projects: [{ path: '/private/p' }],
      customPlugins: [{ id: 'm', name: 'M', command: 'private-cmd', args: ['private-arg'], url: 'https://private', envKeys: ['TOKEN'], envRefs: { TOKEN: '$PRIVATE' }, enabled: true, lastCheck: { status: 'connected', stderrTail: 'private', tools: [{ name: 'a' }] } }],
      discoveredMcps: [{ id: 'd', name: 'D', command: 'private', sources: [{ agentName: 'Codex', configPath: '/private' }] }],
      mcpCatalog: [{ id: 'c', name: 'C', command: 'private' }], skills: [{ id: 's', name: 'S', path: '/private/s' }],
    },
    'auth.overview': { summary: {}, isolatedProfiles: ['private'], platforms: [{ platformId: 'x', name: 'X', accounts: [{ platform: 'x', account: 'main', status: 'healthy', browser_profile: 'private', cookie_count: 3, key_cookies: { present: ['private'] }, fingerprint: { ua: 'private' }, user: { id: '1', name: 'N', avatar: 'private' } }] }] },
    'marketplace.list': { catalog: [{ id: 'w', downloadUrl: 'https://private', mcpSpec: { env: 'private' } }], platforms: [] },
  }
  const { call } = makeLink(t, 'full', { dispatch: (method) => results[method] })
  for (const method of Object.keys(results)) assert.doesNotMatch(JSON.stringify(await call(method)), /private/i, method)
  const tools = await call('plugins.list')
  assert.deepEqual(tools.customPlugins[0].envKeys, ['TOKEN'])
  assert.deepEqual(tools.customPlugins[0].lastCheck.tools.map((x) => x.name), ['a'])
  assert.equal((await call('auth.overview')).platforms[0].accounts[0].user.name, 'N')
})

test('Providers on another computer: viewing needs write access, changing needs full, and extras are dropped', async (t) => {
  const readonly = makeLink(t, 'readonly')
  await assert.rejects(readonly.call('providers.list'), { code: 'grant_required' })
  const confirm = makeLink(t, 'confirm_writes')
  await confirm.call('providers.list')
  for (const method of PROVIDER_METHODS.filter((m) => m !== 'providers.list')) await assert.rejects(confirm.call(method, { agentId: 'codex', id: 'x' }), { code: 'grant_required' }, method)
  assert.equal(confirm.calls.length, 1)
  const full = makeLink(t, 'full')
  for (const method of PROVIDER_METHODS) await full.call(method, { agentId: 'codex', id: 'x' })
  await full.call('providers.save', { agentId: 'codex', provider: { name: 'P', key: 'k', extra: { ref: 'other' } } })
  assert.deepEqual(full.calls.at(-1).params, { agentId: 'codex', provider: { name: 'P', key: 'k' } })
})

test('usage.sessions is readonly, strips extra params and sanitizes session rows', async (t) => {
  const readonly = makeLink(t, 'readonly', {
    dispatch: (_method, params) => ({
      items: [{
        sessionKey: 's1', agentId: 'codex', model: 'gpt-5', models: ['gpt-5'],
        project: 'demo', sourceKind: 'codex', day: '2026-12-25',
        startedAt: '2026-12-25T01:00:00Z', lastAt: '2026-12-25T02:00:00Z',
        inputTokens: 100, outputTokens: 50, cacheReadTokens: 20, cacheWriteTokens: 0, totalTokens: 170, requests: 2, cacheHitRate: 17,
        secretPath: '/Users/private/secret',
      }],
      total: 1, page: 1, pageSize: 10, totalPages: 1, scannedAt: '2026-12-25T02:00:00Z',
      echoed: params,
    }),
  })
  const res = await readonly.call('usage.sessions', { range: '7d', page: 1, pageSize: 10, injected: 'bad' })
  assert.equal(res.total, 1)
  assert.equal(res.items[0].project, 'demo')
  assert.ok(!JSON.stringify(res).includes('secretPath'))
  assert.equal(readonly.calls[0].params.injected, undefined)
})

test('A forwarded change needs full access on both computers', async (t) => {
  const target = 'b'.repeat(26)
  const cloud = makeLink(t, 'full', { role: 'peer' })
  cloud.link.identity = { hostId: target }
  const setup = (grant) => makeLink(t, grant, {
    callMeshPeer: (id, method, params) => { assert.equal(id, target); return cloud.link.handleMethod(cloud.peer, method, params) },
  })
  const toggle = (hub) => hub.call('mobile.peers.call', { hostId: target, method: 'plugins.toggle', params: { id: 'x', enabled: false, permissionCeiling: 'full' } })
  await assert.rejects(toggle(setup('confirm_writes')), { code: 'grant_required' })
  assert.equal(cloud.calls.length, 0)
  const hub = setup('full')
  await toggle(hub)
  assert.deepEqual(cloud.calls.at(-1), { method: 'plugins.toggle', params: { id: 'x', enabled: false } })
  cloud.link.devices[0].grant = 'confirm_writes'
  await assert.rejects(toggle(hub), { code: 'grant_required' })
  await assert.rejects(hub.call('mobile.peers.call', { hostId: target, method: 'auth.login' }), { code: 'restricted' })
})

test('A read is dropped when the grant changes while it runs', async (t) => {
  let release
  const { link, call } = makeLink(t, 'full', { dispatch: () => new Promise((r) => { release = r }) })
  const pending = call('projects.readFile', { projectId: 'p', relPath: 'a' })
  await new Promise((r) => setImmediate(r))
  await link.setDeviceGrant('phone', 'confirm_writes')
  release({ text: 'secret' })
  await assert.rejects(pending, { code: 'restricted' })
})

test('Devices are told to re-read agents, without the job details', (t) => {
  const { link, peer } = makeLink(t, 'readonly')
  const sent = []
  link.peers.add(peer)
  link.sendSecure = (_peer, message) => sent.push(message.event)
  link.forwardEvent({ channel: 'agent:lifecycle', reason: 'job_progress', job: {} })
  link.forwardEvent({ channel: 'agent:lifecycle', reason: 'job_completed', job: { message: 'private' } })
  assert.deepEqual(sent, [{ channel: 'agents:changed' }])
  link.peers.clear()
})

test('The marketplace page can add a catalog server and a pasted configuration', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hsocial-manage-'))
  defer(t, () => removeTemp(dir))
  const manager = new WorkbenchManager({ homeDir: dir, skillRoots: [] })
  defer(t, async () => {
    try { await manager.saveChain } finally { await manager.dispose() }
  })
  assert.equal((await manager.addMcpServer({ catalogId: 'io.github.modelcontextprotocol/memory' })).name, 'Memory Graph')
  assert.equal((await manager.addMcpServer({ rawInput: 'npx -y demo-mcp', name: 'demo' })).command.includes('npx'), true)
})

test('MCP v2 preserves scope, host and revision while filtering private fields on every hop', async t => {
  const params = { instanceId: 'demo', expectedHostId: hostId, expectedRevision: 3, clientRequestId: 'request-123',
    projects: [], disabledTools: ['write'], mode: 'managed', shareWithOtherAgents: false }
  const { call, calls } = makeLink(t, 'full', { dispatch: () => ({ id: 'demo', displayTarget: '/private/bin', command: 'secret-cmd',
    args: ['secret-arg'], sources: [{ path: '/private/mcp', env: { SECRET: 'hidden' } }], health: { error: 'secret-error' }, policy: { projects: { mode: 'none' } } }) })
  const result = await call('mcp.updatePolicy', { ...params, other: 'ignored' })
  assert.deepEqual(calls.at(-1).params, params)
  assert.doesNotMatch(JSON.stringify(result), /private|secret|hidden/)
  assert.equal(result.policy.projects.mode, 'none')
  await assert.rejects(call('mcp.add', { rawInput: 'node demo.js' }), { code: 'CONFIRM_REQUIRED' })
  await assert.rejects(makeLink(t, 'readonly').call('mcp.setShare', params), { code: 'grant_required' })
})

test('OAuth begin is the only paired MCP response with a URL; Google selection and sync strip unrelated inputs', async t => {
  const { call, calls } = makeLink(t, 'full', { dispatch: method => method === 'mcp.oauthBegin'
    ? { status: 'redirect', flowId: 'test-flow', url: 'https://auth.example/authorize?state=sample', oauth: { state: 'signing_in', signingInUrl: 'private' }, access_token: 'private' }
    : { ok: true, docsUrl: 'http://example.org/unsafe', keyUrl: 'https://example.org/keys?token=private', url: 'private', headers: { Cookie: 'private' } } })
  const params = { instanceId: 'demo', expectedRevision: 1, flowId: 'test-flow', state: 'sample', code: 'example', extra: 'private' }
  const result = await call('mcp.oauthBegin', { ...params, redirectUri: 'http://127.0.0.1:3456/oauth/callback' })
  assert.match(result.url, /^https:\/\/auth.example/)
  assert.doesNotMatch(JSON.stringify(result), /private/)
  const finished = await call('mcp.oauthFinish', params)
  assert.equal(finished.url, undefined)
  assert.equal(finished.ok, true)
  assert.equal(calls.at(-1).params.flowId, 'test-flow')
  assert.equal(calls.at(-1).params.extra, undefined)
  const item = await call('mcp.get', params)
  assert.equal(item.docsUrl, null)
  assert.equal(item.keyUrl, 'https://example.org/keys')
  await assert.rejects(call('mcp.oauthUrl', params))
  await assert.rejects(call('mcp.syncToPeers', params))
  await assert.rejects(makeLink(t, 'readonly').call('mcp.oauthBegin', params), { code: 'grant_required' })
  await call('google.setServices', { serviceIds: ['forms'], client: 'private' })
  assert.deepEqual(calls.at(-1).params, { serviceIds: ['forms'] })
  await call('google.begin', { serviceIds: ['youtube'], tokens: 'private' })
  assert.deepEqual(calls.at(-1).params, { serviceIds: ['youtube'] })
  const google = makeLink(t, 'full', { dispatch: () => ({ google: { enabledServiceIds: ['forms'], refreshToken: 'private', services: [{ id: 'forms', enabled: true, accessToken: 'private' }] } }) })
  assert.deepEqual(await google.call('google.status'), { google: { enabledServiceIds: ['forms'], services: [{ id: 'forms', enabled: true }] } })
})

test('a second hop filters MCP arguments, snapshots and events even from an older host', async t => {
  const target = 'c'.repeat(26)
  let forwarded
  const { link, peer, call } = makeLink(t, 'full', { callMeshPeer: async (_, method, params) => {
    forwarded = params
    return { id: 'demo', command: 'private-cmd', name: 'file=/private/work', args: ['private-args'], policy: { projects: { mode: 'none' } } }
  } })
  const result = await call('mobile.peers.call', { hostId: target, method: 'mcp.updatePolicy', params: {
    instanceId: 'demo', expectedRevision: 3, patch: { projects: [], disabledTools: ['write'], env: { KEY: 'private' } }, command: 'private' } })
  assert.equal(forwarded.expectedHostId, target)
  assert.equal(forwarded.expectedRevision, 3)
  assert.deepEqual(forwarded.patch, { projects: [], disabledTools: ['write'] })
  assert.doesNotMatch(JSON.stringify([result, forwarded]), /private/)
  const sent = []
  link.peers.add(peer)
  link.sendSecure = (_, message) => sent.push(message.event)
  link.forwardEvent({ channel: 'peer:event', hostId: target, event: { channel: 'mcp:changed', revision: 6, command: 'private' } })
  assert.deepEqual(sent, [{ channel: 'peer:event', hostId: target, event: { channel: 'mcp:changed', hostId: target, revision: 6 } }])
  link.peers.clear()
})

test('paired Wiki strips local paths and Git isolation requires full access, including first prompts', async t => {
  const vaults = [{ id: 'global', path: '/local/wiki', kind: 'global', exists: true }]
  const reader = makeLink(t, 'readonly', { dispatch: () => ({ vaults }) })
  assert.deepEqual((await reader.call('wiki.listVaults')).vaults, [{ id: 'global', kind: 'global', exists: true }])
  await assert.rejects(reader.call('wiki.savePage', { body: 'text' }), { code: 'grant_required' })
  const writer = makeLink(t, 'confirm_writes')
  await writer.call('wiki.ingestRaw', { name: 'ok', content: 'text', sourcePath: '/private' })
  assert.deepEqual(writer.calls[0].params, { name: 'ok', content: 'text' })
  for (const method of ['acp.prompt', 'acp.createSession']) {
    await assert.rejects(writer.call(method, { useWorktree: true, projectId: 'x' }), { code: 'restricted' })
  }
  await assert.rejects(writer.call('projects.createWorktree', { projectId: 'x' }), { code: 'grant_required' })
  const full = makeLink(t, 'full')
  await full.call('projects.gitCommit', { projectId: 'x', message: 'ok', confirm: true })
  assert.deepEqual(full.calls[0].params, { projectId: 'x', message: 'ok' })
  for (const method of ['projects.gitCommit', 'projects.gitPush', 'projects.gitCreatePr']) {
    const approved = { projectId: 'x', worktreePath: '/tree', confirmed: true, expectedBranch: 'topic', expectedHead: 'head' }
    await full.call(method, { ...approved, force: true, env: {} })
    assert.deepEqual(full.calls.at(-1).params, approved)
    if (method !== 'projects.gitCommit') assert.equal(manageSpec(method).timeoutMs, 180_000)
  }
  await reader.call('wiki.readRaw', { name: 'note.md', sourcePath: '/private' })
  assert.deepEqual(reader.calls.at(-1).params, { name: 'note.md' })
  await assert.rejects(full.call('wiki.mountVault', { path: '/private' }), { code: 'restricted' })
  await assert.rejects(full.call('sessions.scanExternal'), { code: 'restricted' })
})

test('Git push and PR keep their full time budget through a paired hub', async t => {
  const target = 'b'.repeat(26)
  const deadlines = []
  const hub = makeLink(t, 'full', {
    callMeshPeer(id, method, params, timeout) {
      assert.equal(id, target)
      assert.equal(params.confirmed, true)
      deadlines.push(timeout)
      return {}
    },
  })
  for (const method of ['projects.gitPush', 'projects.gitCreatePr']) {
    await hub.call('mobile.peers.call', { hostId: target, method, params: { projectId: 'x', confirmed: true } })
  }
  assert.deepEqual(deadlines, [180_000, 180_000])
})

test('transfers.openExport allows project scope while preserving authenticated transfer routing', async t => {
  const { link, call, calls } = makeLink(t, 'readonly')
  link.transfers = { dispatch: (method, params) => ({ method, params }), dispose() {} }
  const scope = { projectId: 'prj_demo', sessionId: 'acp_demo', worktreePath: '/tree', target: 'project-exports/prj_demo/a.html' }
  const { method, params } = await call('transfers.openExport', { ...scope, remote: false, sourceDeviceId: 'fake', extra: 'drop' })
  assert.equal(method, 'transfers.openExport')
  assert.equal(calls.length, 0)
  assert.equal(params.sourceDeviceId, 'phone')
  assert.equal(params.permissionCeiling, 'readonly')
  for (const [key, value] of Object.entries(scope)) assert.equal(params[key], value)
  assert.ok(!('extra' in params) && !('remote' in params))
})
