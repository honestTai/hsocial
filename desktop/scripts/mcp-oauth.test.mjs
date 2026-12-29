import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { McpRegistry } from '../bridge/mcp/registry.mjs'
import { McpHub } from '../bridge/mcp-hub.mjs'
import { createRpcRegistry } from '../bridge/rpc/registry.mjs'
import { mcpRpcModule } from '../bridge/rpc/mcp.mjs'
import { McpOAuthManager, safeOAuthFetch } from '../bridge/mcp/oauth.mjs'
import { manageSpec, runManage } from '../bridge/remote-manage.mjs'
import { existsSync, mkdirSync, renameSync, statSync } from 'node:fs'

/**
 * Minimal real OAuth 2.1 + MCP Streamable HTTP test server implementing:
 * - 401 + WWW-Authenticate resource_metadata
 * - RFC 9728 Protected Resource Metadata
 * - RFC 8414 Authorization Server Metadata
 * - RFC 7591 Dynamic Client Registration
 * - PKCE S256 token exchange & refresh
 * - Streamable HTTP MCP initialize / tools/list / tools/call
 */
async function startMockOAuthMcpServer(t, options = {}) {
  const registeredClients = new Map()
  const authCodes = new Map()
  const activeTokens = new Set()
  const refreshTokens = new Map()
  let lastAuthorizeParams = null
  let tokenCounter = 0

  const server = http.createServer(async (req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`
    const url = new URL(req.url || '/', base)
    const chunks = []
    for await (const c of req) chunks.push(c)
    const rawBody = Buffer.concat(chunks).toString('utf8')
    options.observe?.(url, req.headers)

    const json = (status, body, extraHeaders = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...extraHeaders })
      res.end(JSON.stringify(body))
    }

    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource') {
      return json(200, {
        resource: `${base}/mcp`,
        authorization_servers: [base],
        scopes_supported: ['mcp:read'],
      })
    }

    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
      return json(200, {
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        registration_endpoint: `${base}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      })
    }

    if (req.method === 'POST' && url.pathname === '/oauth/register') {
      const body = JSON.parse(rawBody || '{}')
      const clientId = `dyn_client_${registeredClients.size + 1}`
      const rec = {
        client_id: clientId,
        redirect_uris: body.redirect_uris || [],
        token_endpoint_auth_method: body.token_endpoint_auth_method || 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }
      registeredClients.set(clientId, rec)
      return json(201, rec)
    }

    if (req.method === 'GET' && url.pathname === '/oauth/authorize') {
      const clientId = url.searchParams.get('client_id')
      const redirectUri = url.searchParams.get('redirect_uri')
      const state = url.searchParams.get('state')
      const codeChallenge = url.searchParams.get('code_challenge')
      lastAuthorizeParams = { clientId, redirectUri, state, codeChallenge }
      const code = `auth_code_${++tokenCounter}`
      authCodes.set(code, { clientId, redirectUri, codeChallenge })
      const cb = new URL(redirectUri)
      cb.searchParams.set('code', code)
      if (state) cb.searchParams.set('state', state)
      res.writeHead(302, { location: cb.href })
      return res.end()
    }

    if (req.method === 'POST' && url.pathname === '/oauth/token') {
      const form = new URLSearchParams(rawBody)
      const grantType = form.get('grant_type')
      if (grantType === 'authorization_code') {
        const code = form.get('code')
        const verifier = form.get('code_verifier') || ''
        const saved = authCodes.get(code)
        if (!saved) return json(400, { error: 'invalid_grant', error_description: 'Unknown code' })
        const expected = createHash('sha256').update(verifier).digest('base64url')
        if (expected !== saved.codeChallenge) {
          return json(400, { error: 'invalid_grant', error_description: 'PKCE mismatch' })
        }
        authCodes.delete(code)
        const accessToken = `oauth-secret-access-${++tokenCounter}`
        const refreshToken = `oauth-secret-refresh-${tokenCounter}`
        activeTokens.add(accessToken)
        refreshTokens.set(refreshToken, saved.clientId)
        return json(200, {
          access_token: accessToken,
          refresh_token: refreshToken,
          token_type: 'Bearer',
          expires_in: options.expiresIn ?? 3600,
          scope: 'mcp:read',
        })
      }
      if (grantType === 'refresh_token') {
        options.refreshCount = (options.refreshCount || 0) + 1
        if (options.expired) return json(400, { error: 'invalid_grant' })
        const rt = form.get('refresh_token')
        if (!refreshTokens.has(rt)) return json(400, { error: 'invalid_grant' })
        const accessToken = `oauth-secret-access-${++tokenCounter}`
        activeTokens.add(accessToken)
        refreshTokens.set(`${rt}-rotated`, refreshTokens.get(rt))
        refreshTokens.delete(rt)
        return json(200, {
          access_token: accessToken,
          refresh_token: `${rt}-rotated`,
          token_type: 'Bearer',
          expires_in: 3600,
        })
      }
      return json(400, { error: 'unsupported_grant_type' })
    }

    if (url.pathname === '/mcp') {
      const authHeader = String(req.headers.authorization || '')
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''
      if (!activeTokens.has(token)) {
        if (options.publicInit && rawBody && JSON.parse(rawBody).method === 'initialize') return json(200, { result: { protocolVersion: '2025-06-18' } })
        if (options.publicTools && rawBody && JSON.parse(rawBody).method === 'tools/list') return json(200, { result: { tools: [] } })
        res.writeHead(401, {
          'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource", scope="mcp:read"`,
        })
        return res.end()
      }
      if (req.method === 'DELETE') {
        res.writeHead(200)
        return res.end()
      }
      if (req.method !== 'POST') {
        res.writeHead(405)
        return res.end()
      }
      const msg = rawBody ? JSON.parse(rawBody) : {}
      if (msg.id === undefined || msg.id === null) {
        res.writeHead(202)
        return res.end()
      }
      if (msg.method === 'initialize') {
        return json(200, {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: msg.params?.protocolVersion || '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'mock-oauth-mcp', version: '1.0.0' },
          },
        })
      }
      if (msg.method === 'tools/list') {
        return json(200, {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            tools: [
              { name: 'search_docs', description: 'Search docs over OAuth', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
            ],
          },
        })
      }
      if (msg.method === 'tools/call') {
        return json(200, {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: `oauth-ok:${msg.params?.name}` }],
          },
        })
      }
      return json(200, { jsonrpc: '2.0', id: msg.id, result: {} })
    }

    res.writeHead(404)
    res.end()
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  return {
    base,
    mcpUrl: `${base}/mcp`,
    getLastAuthorizeParams: () => lastAuthorizeParams,
  }
}

function oauthFixture(t, options = {}) {
  const homeDir = mkdtempSync(join(tmpdir(), 'hsocial-oauth-test-'))
  const manager = new McpOAuthManager({ homeDir, allowLoopbackHttp: true, ...options })
  t.after(() => { manager.dispose(); rmSync(homeDir, { recursive: true, force: true }) })
  return manager
}

async function exchange(manager, mock) {
  const result = await manager.signIn('one', mock.mcpUrl, { force: true })
  const auth = await fetch(result.url, { redirect: 'manual' })
  const params = new URL(auth.headers.get('location')).searchParams
  return manager.finish('one', { ...Object.fromEntries(params), flowId: result.flowId })
}

test('OAuth blocks unsafe endpoints, private networks, userinfo and cross-origin redirects before sending credentials', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return Response.redirect('https://169.254.169.254/latest', 307)
  }
  for (const url of ['http://public.test', 'https://a:b@example.com', 'https://127.1', 'https://[::1]', 'https://[::ffff:192.168.1.2]', 'https://[fe80::1]', 'https://10.0.0.1', 'https://172.16.0.1', 'https://192.168.1.1', 'https://100.64.0.1', 'file:///tmp/example']) {
    await assert.rejects(safeOAuthFetch(url, {}, { fetchImpl }), { code: 'MCP_OAUTH_ERROR' })
  }
  await assert.rejects(safeOAuthFetch('http://127.0.0.1:8080'), { code: 'MCP_OAUTH_ERROR' })
  assert.equal(calls.length, 0)
  await assert.rejects(safeOAuthFetch('https://public.test', { headers: { Cookie: 'sample', Authorization: 'Bearer sample', 'X-Api-Key': 'sample' } }, { fetchImpl }))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.redirect, 'manual')
  assert.equal([...calls[0].init.headers].length, 0)
  for (const url of ['https://8.8.8.8','https://[2606:4700:4700::1111]']) {
    const response = await safeOAuthFetch(url, {}, { fetchImpl: async () => Response.json({ ok: true }) })
    assert.equal(response.ok, true)
  }
})

test('an open initialize alone is insufficient and explicit OAuth remains available on public servers', async t => {
  const options = { publicInit: true }
  const mock = await startMockOAuthMcpServer(t, options)
  const manager = oauthFixture(t)
  const first = await manager.signIn('one', mock.mcpUrl)
  assert.equal(first.status, 'redirect')
  options.publicTools = true
  assert.equal((await manager.signIn('one', mock.mcpUrl)).status, 'no_auth_required')
  const next = await manager.signIn('one', mock.mcpUrl, { authMode: 'oauth' })
  assert.equal(next.status, 'redirect')
  assert.notEqual(first.flowId, next.flowId)
  assert.notEqual(new URL(first.url).searchParams.get('code_challenge'), new URL(next.url).searchParams.get('code_challenge'))
  assert.throws(() => manager.cancelSignIn('one', { flowId: first.flowId }), { code: 'REVISION_CONFLICT' })
})

test('removal cancels preflight immediately and cleanup failure keeps the instance available for retry', async t => {
  const home = mkdtempSync(join(tmpdir(), 'hsocial-oauth-delete-'))
  const started = Promise.withResolvers(), gate = Promise.withResolvers()
  const reg = new McpRegistry({ homeDir: join(home,'wb'), agentHome: home, watch: false, fetchImpl: async (_, init) => {
    started.resolve(init.signal)
    await gate.promise
    return new Response(null, { status: 401 })
  } })
  t.after(() => { reg.dispose(); rmSync(home, { recursive: true, force: true }) })
  const item = await reg.add({ rawInput: 'https://example.org/mcp', authMode: 'oauth' })
  const pending = reg.oauthStart(item.id)
  const signal = await started.promise
  assert.equal(reg.get(item.id).oauth.state, 'signing_in')
  const signOut = t.mock.method(reg.oauth, 'signOut', async () => { throw Object.assign(new Error('cleanup failed'), { code: 'MCP_OAUTH_CLEANUP_FAILED' }) })
  await assert.rejects(reg.remove(item.id), { code: 'MCP_OAUTH_CLEANUP_FAILED' })
  assert.equal(reg.get(item.id).id, item.id)
  signOut.mock.restore()
  await reg.remove(item.id)
  assert.equal(signal.aborted, true)
  gate.resolve()
  await assert.rejects(pending)
  assert.equal(readdirSync(reg.oauth.dir).some(name => name.endsWith('.json')), false)
  assert.throws(() => reg.get(item.id), { code: 'NOT_FOUND' })
})

test('the resolved runtime URL owns the grant and changing the source invalidates an old flow', async t => {
  const mock = await startMockOAuthMcpServer(t)
  const home = mkdtempSync(join(tmpdir(), 'hsocial-oauth-runtime-'))
  const reg = new McpRegistry({ homeDir: join(home, 'wb'), agentHome: home, allowLoopbackHttp: true, watch: false })
  t.after(async () => { reg.dispose(); await reg.queue; rmSync(home, { recursive: true, force: true }) })
  const item = await reg.add({ rawInput: mock.base + '/${RESOURCE}', authMode: 'oauth', env: { RESOURCE: 'mcp' } })
  const first = await reg.oauthStart(item.id)
  const auth = await fetch(first.url, { redirect: 'manual' })
  const params = Object.fromEntries(new URL(auth.headers.get('location')).searchParams)
  await reg.oauthFinish(item.id, { ...params, flowId: first.flowId })
  assert.equal(reg.get(item.id).oauth.state, 'connected')
  assert.equal(reg.oauth.hasTokens(item.id, mock.mcpUrl), true)
  const second = await reg.oauthStart(item.id, { force: true })
  await reg.setSecret(item.id, { key: 'RESOURCE', value: 'other' })
  await assert.rejects(reg.oauthFinish(item.id, { ...params, flowId: second.flowId }), { code: 'REVISION_CONFLICT' })
  assert.equal(reg.get(item.id).oauth.state, 'needs_auth')
  assert.equal(readdirSync(reg.oauth.dir).some(name => name.endsWith('.json')), false)
})

test('early refresh is single-flight, rotates tokens and invalid_grant fails closed without browser or hub revocation', async t => {
  const options = { publicInit: true }
  const mock = await startMockOAuthMcpServer(t, options)
  let now = Date.now(), revoked = 0
  const manager = oauthFixture(t, { now: () => now, onRevoke: () => revoked++ })
  assert.equal((await exchange(manager, mock)).ok, true)
  const provider = manager.createTransportAuthProvider('one', mock.mcpUrl)
  const first = await provider.tokens()
  now += 3550_000
  const requests = Array.from({ length: 8 }, () => provider.tokens())
  assert.equal(manager.status('one').state, 'refreshing')
  const replies = await Promise.all(requests)
  assert.equal(options.refreshCount, 1)
  assert.ok(replies.every(reply => reply.refresh_token !== first.refresh_token && reply.access_token === replies[0].access_token))
  now += 3601_000
  assert.equal(manager.status('one').state, 'expired')
  await provider.tokens()
  assert.equal(options.refreshCount, 2)
  options.expired = true
  now += 3601_000
  await assert.rejects(provider.tokens())
  assert.equal(manager.status('one').state, 'needs_auth')
  assert.equal(manager.url('one').url, null)
  assert.equal(revoked, 0)
})

test('nonpositive expiry is never connected and schedules real background renewal', async t => {
  for (const expiresIn of [0, -5]) {
    const options = { expiresIn }
    const mock = await startMockOAuthMcpServer(t, options)
    const manager = oauthFixture(t)
    const result = await exchange(manager, mock)
    assert.equal(result.oauth.state, 'expired')
    await t.waitFor(() => assert.equal(manager.status('one').state, 'connected'))
    assert.equal(options.refreshCount, 1)
  }
})

test('late code exchanges and refresh results cannot resurrect deleted credentials', async t => {
  const mock = await startMockOAuthMcpServer(t)
  for (const grant of ['authorization_code','refresh_token']) {
    let now = Date.now()
    const gate = Promise.withResolvers(), started = Promise.withResolvers()
    const manager = oauthFixture(t, { now: () => now, fetchImpl: async (url, init) => {
      const response = await fetch(url, init)
      if (init.body?.get?.('grant_type') === grant) {
        started.resolve()
        await gate.promise
      }
      return response
    } })
    if (grant === 'refresh_token') { await exchange(manager, mock); now += 3601_000 }
    const pending = grant === 'refresh_token' ? manager.createTransportAuthProvider('one', mock.mcpUrl).tokens() : exchange(manager, mock)
    await started.promise
    await manager.signOut('one')
    gate.resolve()
    await assert.rejects(pending)
    assert.equal(manager.hasTokens('one', mock.mcpUrl), false)
    assert.equal(readdirSync(manager.dir).filter(name => name.endsWith('.json')).length, 0)
  }
})

test('paired desktop handles only the callback; target binds flow, revision, PKCE, headers and private storage', async t => {
  const requests = []
  const mock = await startMockOAuthMcpServer(t, { observe: (url, headers) => requests.push({ path: url.pathname, headers }) })
  const home = mkdtempSync(join(tmpdir(), 'hsocial-peer-oauth-'))
  const create = hostId => new McpRegistry({ agentHome: home, homeDir: join(home, hostId), hostId, watch: false, allowLoopbackHttp: true })
  const source = create('laptop'), target = create('server')
  t.after(async () => { source.dispose(); target.dispose(); await target.queue; rmSync(home, { recursive: true, force: true }) })
  const daemon = createRpcRegistry({ target: 'daemon', modules: [mcpRpcModule], context: { mcpRegistry: target } })
  const calls = []
  const peerMesh = { callPeer: async (host, method, params) => {
    assert.equal(host, 'server')
    calls.push({ method, params })
    const result = await runManage(manageSpec(method), method, params, (name, input) => daemon.dispatch(name, input, { remote: true }))
    calls.push(result)
    return result
  } }
  const bridge = createRpcRegistry({ modules: [mcpRpcModule], context: { mcpRegistry: source, peerMesh } })
  const { id } = await target.add({ rawInput: mock.mcpUrl, authMode: 'oauth', headers: { 'X-Api-Key': 'only-resource', Cookie: 'only-resource' } })
  const params = { hostId: 'server', instanceId: id, expectedRevision: 1 }
  for (const redirectUri of ['http://localhost:8000/oauth/callback','http://127.0.0.1:99999/oauth/callback','http://127.0.0.1:8000/oauth/callback?extra']) {
    await assert.rejects(daemon.dispatch('mcp.oauthBegin', { ...params, redirectUri }, { remote: true }), { code: 'USAGE' })
  }
  await assert.rejects(bridge.dispatch('mcp.oauthUrl', params, { remote: true }), { code: 'FORBIDDEN' })
  await assert.rejects(bridge.dispatch('mcp.oauthStart', { ...params, expectedRevision: 0 }), { code: 'REVISION_CONFLICT' })
  const started = await bridge.dispatch('mcp.oauthStart', params)
  assert.deepEqual(await bridge.dispatch('mcp.oauthUrl', params), { url: started.url, flowId: started.flowId })
  assert.doesNotMatch(JSON.stringify(target.getSnapshot()), /signingInUrl|code_challenge|codeVerifier/)
  await assert.rejects(target.oauthCancel(id, { flowId: 'stale' }), { code: 'REVISION_CONFLICT' })
  await assert.rejects(target.oauthSignOut(id, { expectedRevision: 0 }), { code: 'REVISION_CONFLICT' })
  const response = await fetch(started.url)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-frame-options'), 'DENY')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/)
  assert.equal(target.get(id).oauth.state, 'connected')
  assert.equal(existsSync(source.oauth.dir), false)
  assert.doesNotMatch(JSON.stringify(calls), /oauth-secret|only-resource|codeVerifier/)
  await target.check(id)
  assert.ok(requests.some(entry => entry.path === '/mcp' && entry.headers.cookie))
  assert.ok(requests.filter(entry => entry.path !== '/mcp').every(entry => !entry.headers.cookie && !entry.headers['x-api-key']))
  const file = join(target.oauth.dir, readdirSync(target.oauth.dir).find(name => name.endsWith('.json')))
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  const hold = file + '.moved'
  renameSync(file, hold)
  mkdirSync(file)
  await assert.rejects(target.oauth.signOut(id), { code: 'MCP_OAUTH_CLEANUP_FAILED' })
  assert.equal(target.oauth.status(id).state, 'connected')
  rmSync(file, { recursive: true })
  renameSync(hold, file)
  await target.remove(id)
  assert.equal(existsSync(file), false)
})

test('MCP OAuth 2.1 end-to-end: start, loopback callback, probe, McpHub call, secret redaction, sign-out & remote guard', async (t) => {
  const mock = await startMockOAuthMcpServer(t)
  const home = mkdtempSync(join(tmpdir(), 'hsocial-mcp-oauth-'))
  const homeDir = join(home, 'wb')
  const reg = new McpRegistry({
    agentHome: home,
    homeDir,
    hostId: 'local-host',
    allowLoopbackHttp: true,
    watch: false,
    agents: ['claude-code', 'codex', 'antigravity'],
  })
  const hub = new McpHub({
    authProviderFor: (spec) => reg.oauthAuthProvider(spec),
  })
  const desktopRpc = createRpcRegistry({
    target: 'desktop',
    modules: [mcpRpcModule],
    context: { mcpRegistry: reg },
  })
  t.after(async () => {
    await hub.dispose()
    reg.dispose()
    rmSync(home, { recursive: true, force: true })
  })

  await reg.init()

  // 1. Add remote HTTP MCP with explicit authMode: 'oauth' -> honestly starts as needs_auth
  const added = await desktopRpc.dispatch('mcp.add', {
    rawInput: mock.mcpUrl,
    name: 'MockOAuth',
    authMode: 'oauth',
    confirm: true,
  })
  const id = added.item.id
  assert.equal(added.item.authMode, 'oauth')
  assert.equal(added.item.actions.canOAuth, true)
  assert.equal(added.item.oauth.state, 'needs_auth')
  assert.equal(added.item.health.status, 'needs_auth')

  // Remote paired device cannot initiate local loopback OAuth directly
  await assert.rejects(
    desktopRpc.dispatch('mcp.oauthStart', { instanceId: id }, { remote: true }),
    { code: 'FORBIDDEN' },
  )

  // 2. Start interactive OAuth -> receives authorization URL and moves to signing_in
  const started = await desktopRpc.dispatch('mcp.oauthStart', { instanceId: id })
  assert.equal(started.status, 'redirect')
  assert.ok(started.url && started.url.startsWith(`${mock.base}/oauth/authorize?`))
  assert.equal(reg.get(id).oauth.state, 'signing_in')

  // 3. CSRF guard: tampered state is rejected by loopback callback
  const authUrl = new URL(started.url)
  const redirectUri = authUrl.searchParams.get('redirect_uri')
  assert.ok(redirectUri && redirectUri.startsWith('http://127.0.0.1:'))
  const badCb = await fetch(`${redirectUri}?code=fake&state=wrong-state`)
  assert.equal(badCb.status, 400)
  assert.equal(reg.get(id).oauth.state, 'signing_in')

  // 4. Complete real browser redirect -> mock server issues code -> loopback finishes PKCE token exchange
  const authResp = await fetch(started.url, { redirect: 'manual' })
  assert.equal(authResp.status, 302)
  const callbackLoc = authResp.headers.get('location')
  assert.ok(callbackLoc && callbackLoc.startsWith(redirectUri))
  const cbResp = await fetch(callbackLoc)
  assert.equal(cbResp.status, 200)
  assert.match(await cbResp.text(), /授权成功/)

  // 5. Public snapshot reflects connected OAuth state and NEVER leaks tokens
  const snap = await desktopRpc.dispatch('mcp.list', {})
  const remoteSnap = await desktopRpc.dispatch('mcp.list', {}, { remote: true })
  assert.doesNotMatch(JSON.stringify([snap, remoteSnap]), /oauth-secret-access|oauth-secret-refresh/)
  const item = snap.items.find((x) => x.id === id)
  assert.equal(item.oauth.state, 'connected')
  assert.equal(item.oauth.hasRefreshToken, true)

  // Tokens are persisted on disk under <homeDir>/mcp/oauth/
  const oauthFiles = readdirSync(join(homeDir, 'mcp', 'oauth')).filter((f) => f.endsWith('.json'))
  assert.equal(oauthFiles.length, 1)
  assert.match(readFileSync(join(homeDir, 'mcp', 'oauth', oauthFiles[0]), 'utf8'), /oauth-secret-access/)

  // 6. Probe succeeds using stored OAuth token and discovers tools
  const health = await desktopRpc.dispatch('mcp.check', { instanceId: id })
  assert.equal(health.status, 'connected')
  assert.deepEqual(health.tools.map((tool) => tool.name), ['search_docs'])

  // 7. McpHub transparently injects OAuth token for any agent session (e.g. Codex / Claude / Antigravity)
  const resolved = reg.planner.resolve({ agentId: 'codex' })
  const targetSpec = resolved.servers.find((s) => s.id === id)
  assert.ok(targetSpec, 'OAuth MCP should be planned for Codex')
  const { token, servers } = await hub.connect('sess_oauth', [targetSpec])
  const callRes = await fetch(servers[0].url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_docs', arguments: {} } }),
  })
  const callJson = await callRes.json()
  assert.equal(callJson.result.content[0].text, 'oauth-ok:search_docs')

  // 8. Sign out removes tokens and resets state to needs_auth
  await desktopRpc.dispatch('mcp.oauthSignOut', { instanceId: id })
  assert.equal(reg.get(id).oauth.state, 'needs_auth')
  assert.equal(readdirSync(join(homeDir, 'mcp', 'oauth')).filter((f) => f.endsWith('.json')).length, 0)

  // 9. Starting & cancelling sign-in cleans up cleanly
  const restarted = await desktopRpc.dispatch('mcp.oauthStart', { instanceId: id })
  assert.equal(restarted.status, 'redirect')
  assert.equal(reg.get(id).oauth.state, 'signing_in')
  await desktopRpc.dispatch('mcp.oauthCancel', { instanceId: id })
  assert.equal(reg.get(id).oauth.state, 'needs_auth')
})
