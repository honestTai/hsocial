// Native MCP OAuth 2.1 client manager (RFC 9728 + RFC 8414 / OIDC + RFC 7591 DCR + PKCE).
//
// Desktop sign-in opens the system browser and receives the authorization code on a
// temporary loopback listener (http://127.0.0.1:<port>/oauth/callback).
// Tokens and OAuth client registrations are stored per-instance in private 0600 JSON files
// under <homeDir>/mcp/oauth/ and are never returned in snapshots, logs, or error messages.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { dirname, join } from 'node:path'
import {
  discoverOAuthServerInfo, exchangeAuthorization, refreshAuthorization, registerClient, selectResourceURL, startAuthorization,
  extractWWWAuthenticateParams,
  UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js'
import { withFileTransaction, writeFileAtomic } from '../../../dist/core/fsutil.js'
import { ensureSecurePrivateDir, readPrivateJsonStrict } from '../mobile-link.mjs'
import { digest } from './identity.mjs'
import { fail } from './policy-store.mjs'

const SIGN_IN_MS = 10 * 60_000
const PREFLIGHT_MS = 12_000
const CALLBACK_PATH = '/oauth/callback'
const CLIENT_NAME = 'hsocial Workbench'
const CLIENT_URI = 'https://github.com/honestTai/hsocial'

const b64u = (buf) => Buffer.from(buf).toString('base64url')
const same = (a, b) => {
  const x = Buffer.from(String(a ?? ''))
  const y = Buffer.from(String(b ?? ''))
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y)
}

export function normalizeServerUrl(raw) {
  const u = new URL(String(raw || '').trim())
  if (u.username || u.password || !['https:', 'http:'].includes(u.protocol)) {
    throw fail('无效的远程 MCP 地址', 'USAGE')
  }
  u.hash = ''
  return u.href
}

function safeTarget(file) {
  const dir = lstatSync(dirname(file), { throwIfNoEntry: false })
  if (!dir || !dir.isDirectory()) return false
  const target = lstatSync(file, { throwIfNoEntry: false })
  return !target || (target.isFile() && target.nlink === 1)
}

function callbackHtml(title, text, ok = true) {
  const escape = value => String(value).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)
  title = escape(title)
  text = escape(text)
  const accent = ok ? '#15803d' : '#b45309'
  const badge = ok ? '✓' : '!'
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · hsocial</title>
<style>
  body{font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#fafafc;color:#161618;text-align:center;padding:24px}
  @media (prefers-color-scheme:dark){body{background:#131316;color:#ececef}.card{background:#1c1c21;border-color:rgba(255,255,255,.1)}.sub{color:#a6a6ae}}
  .card{max-width:400px;width:100%;background:#fff;border:1px solid rgba(0,0,0,.09);border-radius:16px;padding:32px 28px;box-shadow:0 8px 30px rgba(0,0,0,.06)}
  .mark{width:40px;height:40px;margin:0 auto 14px;border-radius:999px;display:grid;place-items:center;font-weight:700;font-size:18px;color:#fff;background:${accent}}
  h1{font-size:18px;font-weight:600;margin:0 0 6px}
  .sub{font-size:13.5px;color:#52525b;margin:0}
</style>
<div class="card">
  <div class="mark">${badge}</div>
  <h1>${title}</h1>
  <p class="sub">${text}</p>
</div>
</html>`
}

const blocked = { 4: new BlockList(), 6: new BlockList() }
for (const cidr of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3','::/3','4000::/2','8000::/1','2001::/23','2001:db8::/32','2002::/16']) {
  const [address, bits] = cidr.split('/')
  blocked[isIP(address)].addSubnet(address, Number(bits), isIP(address) === 6 ? 'ipv6' : 'ipv4')
}
const denied = () => fail('OAuth 地址不安全或重定向不受信任', 'MCP_OAUTH_ERROR')
async function destination(url, { fetchImpl, allowLoopbackHttp = fetchImpl && fetchImpl !== globalThis.fetch } = {}) {
  const host = url.hostname.replace(/^\[|\]$|\.$/g, '').toLowerCase()
  const local = ['localhost','127.0.0.1','::1'].includes(host)
  if (url.username || url.password || !host) throw denied()
  if (allowLoopbackHttp && local && url.protocol === 'http:') return [{ address: host === 'localhost' ? '127.0.0.1' : host, family: host === '::1' ? 6 : 4 }]
  if (url.protocol !== 'https:' || local || /\.(localhost|local|internal)$/.test(host)) throw denied()
  if (!isIP(host) && fetchImpl && fetchImpl !== globalThis.fetch) return
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true })
  if (!addresses.length || addresses.some(({ address }) => blocked[isIP(address)].check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4'))) throw denied()
  return addresses
}

function pinnedFetch(url, init, addresses) {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:'
    const proxy = secure && (process.env.https_proxy || process.env.HTTPS_PROXY)
    const endpoint = proxy ? {
      hostname: (addresses.find(entry => entry.family === 4) || addresses[0]).address,
      servername: isIP(url.hostname.replace(/^\[|\]$/g, '')) ? '' : url.hostname,
      agent: new https.Agent({ proxyEnv: process.env }),
    } : {
      agent: false,
      autoSelectFamily: true,
      lookup: (_host, opts, done) => opts.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family),
    }
    const request = (secure ? https : http).request(url, {
      ...endpoint, method: init.method, headers: { ...Object.fromEntries(init.headers), host: url.host }, signal: init.signal,
    }, response => {
      const status = response.statusCode
      const noBody = [204,205,304].includes(status)
      if (noBody) response.resume()
      try { resolve(new Response(noBody ? null : response, { status, headers: response.headers })) }
      catch { response.destroy(); reject(denied()) }
    })
    request.on('error', reject)
    request.end(init.body == null ? undefined : String(init.body))
  })
}

export async function safeOAuthFetch(input, init = {}, options = {}) {
  let url = new URL(input)
  const headers = new Headers()
  for (const [key, value] of new Headers(init.headers)) {
    if (['accept','content-type','mcp-protocol-version','mcp-session-id'].includes(key) ||
        (key === 'authorization' && /^Basic /i.test(value) && init.body instanceof URLSearchParams && init.body.has('grant_type'))) headers.set(key, value)
  }
  const signal = AbortSignal.any([init.signal, options.signal, AbortSignal.timeout(PREFLIGHT_MS)].filter(Boolean))
  const request = { method: init.method || 'GET', body: init.body, headers, signal, redirect: 'manual', credentials: 'omit' }
  for (let hop = 0; hop <= 4; hop++) {
    const addresses = await destination(url, options)
    signal.throwIfAborted()
    const response = options.fetchImpl && options.fetchImpl !== globalThis.fetch
      ? await options.fetchImpl(url.href, request) : await pinnedFetch(url, request, addresses)
    if (![301,302,303,307,308].includes(response.status)) return response
    void response.body?.cancel().catch(() => {})
    const location = response.headers.get('location')
    if (!location) throw denied()
    const next = new URL(location, url)
    if (next.origin !== url.origin || (request.method !== 'GET' && ![307,308].includes(response.status))) throw denied()
    url = next
  }
  throw denied()
}

export function validateRedirect(uri) {
  const match = typeof uri === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/oauth\/callback$/.exec(uri)
  if (!match || Number(match[1]) > 65535) throw fail('回调必须使用本机回环地址')
  return uri
}

export async function listenOAuthCallback(finish) {
  const receiver = http.createServer(async (req, res) => {
    const answer = (status, title, text) => {
      res.writeHead(status, {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', connection: 'close',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
      })
      res.end(callbackHtml(title, text, status === 200))
    }
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (req.method !== 'GET' || url.origin !== 'http://127.0.0.1' || url.pathname !== CALLBACK_PATH) return answer(404, '页面不存在', '请回到 hsocial。')
      const result = await finish(url.searchParams.get('state'), url.searchParams.get('code'))
      if (result?.ok) return answer(200, '授权成功', '登录态已保存在目标设备，可以关闭此页面。')
    } catch {}
    answer(400, '授权未完成', '回调无效或授权已取消，请回到 hsocial 重试。')
  })
  await new Promise((resolve, reject) => {
    receiver.once('error', reject)
    receiver.listen(0, '127.0.0.1', resolve)
  })
  receiver.unref()
  return { redirectUri: `http://127.0.0.1:${receiver.address().port}${CALLBACK_PATH}`, close: () => receiver.close() }
}

export class McpOAuthManager {
  #flows = new Map()
  #cache = new Map()
  #generations = new Map()
  #refreshes = new Map()
  #timers = new Map()
  #deleting = new Set()

  constructor({ homeDir, fetchImpl, allowLoopbackHttp, now = Date.now, onStatusChange = () => {}, onRevoke = () => {}, onAuthorized = () => {} } = {}) {
    Object.assign(this, { homeDir, now, onStatusChange, onRevoke, onAuthorized })
    this.dir = join(homeDir, 'mcp', 'oauth')
    this.network = { fetchImpl, allowLoopbackHttp }
  }

  #fileFor(id) {
    const key = digest(['oauth_v1', String(id || '')]).slice(0, 32)
    return { file: join(this.dir, `${key}.json`), lock: join(this.dir, `${key}.lock`) }
  }

  #generation(id) { return this.#generations.get(id) || 0 }
  #valid(job) {
    return !this.disposed && !job.controller.signal.aborted && job.generation === this.#generation(job.id) && !this.#deleting.has(job.id)
  }
  #assert(job) {
    if (!this.#valid(job)) throw fail('授权流程已失效，请重新操作', 'REVISION_CONFLICT')
  }
  #job(id, serverUrl) {
    const controller = new AbortController()
    const job = { id, serverUrl, controller, generation: this.#generation(id) }
    job.fetchFn = (url, init) => safeOAuthFetch(url, init, { ...this.network, signal: controller.signal })
    this.#assert(job)
    return job
  }
  #invalidate(id) {
    this.#generations.set(id, this.#generation(id) + 1)
    const flow = this.#flows.get(id)
    this.#flows.delete(id)
    clearTimeout(flow?.timer)
    flow?.controller.abort()
    flow?.receiver?.close()
    this.#refreshes.get(id)?.controller.abort()
    this.#refreshes.delete(id)
    clearTimeout(this.#timers.get(id))
    this.#timers.delete(id)
  }
  assertFlow(id, flowId) {
    if (flowId != null && this.#flows.get(id)?.flowId !== flowId) throw fail('授权流程已改变', 'REVISION_CONFLICT')
  }
  url(id, flowId) {
    this.assertFlow(id, flowId)
    const flow = this.#flows.get(id)
    return { url: flow?.url || null, flowId: flow?.flowId || null }
  }
  #notify(id) {
    if (!this.disposed) this.onStatusChange(id)
  }
  async #transaction(id, run) {
    for (const dir of [this.homeDir, join(this.homeDir, 'mcp'), this.dir]) await ensureSecurePrivateDir(dir)
    const { file, lock } = this.#fileFor(id)
    return withFileTransaction(lock, async () => {
      if (!safeTarget(file)) throw fail('拒绝访问不安全的 OAuth 文件', 'UNSAFE_PATH')
      return run(file)
    })
  }
  async #edit(job, update) {
    return this.#transaction(job.id, async file => {
      const saved = await readPrivateJsonStrict(file, { requireObject: true })
      this.#assert(job)
      const current = saved?.serverUrl === job.serverUrl ? saved : null
      if (job.version !== undefined && (current?.version || null) !== job.version) throw fail('登录态已改变', 'REVISION_CONFLICT')
      const next = update(current || { v: 1, serverUrl: job.serverUrl })
      delete next.codeVerifier
      delete next.discoveryState
      next.version = b64u(randomBytes(16))
      next.updatedAt = new Date(this.now()).toISOString()
      await writeFileAtomic(file, JSON.stringify(next) + '\n', { shouldPublish: () => this.#valid(job) && safeTarget(file) })
      this.#assert(job)
      job.version = next.version
      this.#cache.set(job.id, next)
      return next
    })
  }
  async hydrate(ids = []) {
    await Promise.all(ids.map(async id => {
      const generation = this.#generation(id)
      const prior = this.#cache.get(id)
      const { file } = this.#fileFor(id)
      if (lstatSync(file, { throwIfNoEntry: false }) && !safeTarget(file)) throw fail('OAuth 文件不安全', 'UNSAFE_PATH')
      const saved = await readPrivateJsonStrict(file, { requireObject: true })
      if (generation !== this.#generation(id) || this.#deleting.has(id) || prior !== this.#cache.get(id)) return
      if (saved) this.#cache.set(id, saved)
      else this.#cache.delete(id)
    }))
  }
  async bind(id, url, changed = false, sourceId) {
    const saved = this.#cache.get(id)
    const flow = this.#flows.get(id)
    const normalized = url ? normalizeServerUrl(url) : ''
    if (changed || (saved?.sourceId && saved.sourceId !== sourceId) || (saved && saved.serverUrl !== normalized) || (flow && flow.serverUrl !== normalized)) {
      if (saved || flow || this.#refreshes.has(id)) await this.signOut(id)
    } else if (saved) this.#schedule(id)
  }
  status(id, { serverUrl, authMode, hasStaticHeaders, healthStatus } = {}) {
    let normalized = ''
    try { normalized = normalizeServerUrl(serverUrl) } catch {}
    const flow = this.#flows.get(id)
    const saved = this.#cache.get(id)
    const record = saved && (!serverUrl || saved.serverUrl === normalized) ? saved : null
    const hasRefreshToken = !!record?.tokens?.refresh_token
    const required = authMode === 'oauth' || healthStatus === 'needs_auth' || record?.needsAuth
    const supported = !!normalized && !!(required || record || flow || (!hasStaticHeaders && authMode !== 'api_key'))
    let state = required ? 'needs_auth' : 'none'
    if (flow && (!serverUrl || flow.serverUrl === normalized)) state = 'signing_in'
    else if (record && this.#refreshes.has(id)) state = 'refreshing'
    else if (record?.tokens?.access_token) state = record.expiresAt && Date.parse(record.expiresAt) <= this.now() ? 'expired' : 'connected'
    return { supported, state, flowId: state === 'signing_in' ? flow.flowId : null, expiresAt: record?.expiresAt ?? null,
      hasCustomClient: !!record?.customClient?.client_id, hasRefreshToken }
  }
  hasTokens(id, serverUrl) {
    const status = this.status(id, { serverUrl })
    return status.state === 'connected' || (['expired','refreshing'].includes(status.state) && status.hasRefreshToken)
  }
  #due(record) {
    const lifetime = Number(record.tokens.expires_in ?? 0) * 1000
    return Date.parse(record.expiresAt) - Math.min(60_000, Math.max(0, lifetime * 0.2))
  }
  #schedule(id) {
    clearTimeout(this.#timers.get(id))
    const record = this.#cache.get(id)
    if (this.disposed || this.#flows.has(id) || this.#refreshes.has(id) || !record?.expiresAt || !record.tokens?.refresh_token) return
    const delay = this.#due(record) - this.now()
    if (!Number.isFinite(delay)) return
    this.#timers.set(id, setTimeout(() => {
      if (delay > 2_147_000_000) this.#schedule(id)
      else void this.#refresh(id, record).catch(() => {})
    }, Math.max(0, Math.min(delay, 2_147_000_000))).unref())
  }
  #saveTokens(job, tokens, info, client, custom) {
    const lifetime = Number(tokens.expires_in)
    const expiresAt = Number.isFinite(lifetime) ? new Date(this.now() + lifetime * 1000).toISOString() : null
    return this.#edit(job, current => ({ ...current, tokens, expiresAt, needsAuth: false,
      issuer: info.authorizationServerUrl, tokenEndpoint: info.authorizationServerMetadata?.token_endpoint || null,
      resourceMetadataUrl: job.resourceMetadataUrl, customClient: custom || null, clientInformation: custom ? null : client }))
  }
  async #discover(job) {
    const info = await discoverOAuthServerInfo(job.serverUrl, { resourceMetadataUrl: job.resourceMetadataUrl && new URL(job.resourceMetadataUrl), fetchFn: job.fetchFn })
    this.#assert(job)
    await destination(new URL(info.authorizationServerUrl), this.network)
    info.resource = await selectResourceURL(job.serverUrl, {}, info.resourceMetadata)
    return info
  }
  async #refresh(id, record) {
    if (this.#refreshes.has(id)) return this.#refreshes.get(id).promise
    if (this.#flows.has(id) || !record?.tokens?.refresh_token) throw new UnauthorizedError()
    const job = this.#job(id, record.serverUrl)
    job.version = record.version || null
    job.resourceMetadataUrl = record.resourceMetadataUrl
    this.#refreshes.set(id, job)
    job.promise = (async () => {
      try {
        const info = await this.#discover(job)
        const metadata = info.authorizationServerMetadata
        if (record.issuer && (record.issuer !== info.authorizationServerUrl || record.tokenEndpoint !== (metadata?.token_endpoint || null))) throw denied()
        const client = record.customClient || record.clientInformation
        const tokens = await refreshAuthorization(info.authorizationServerUrl, { metadata, clientInformation: client,
          refreshToken: record.tokens.refresh_token, resource: info.resource, fetchFn: job.fetchFn })
        if (Number(tokens.expires_in) <= 0) throw new UnauthorizedError()
        tokens.refresh_token ||= record.tokens.refresh_token
        await this.#saveTokens(job, tokens, info, client, record.customClient)
        return tokens
      } catch {
        if (this.#valid(job)) {
          try { await this.#edit(job, current => ({ ...current, tokens: null, expiresAt: null, needsAuth: true })) }
          catch { if (this.#valid(job)) this.#cache.delete(id) }
        }
        throw new UnauthorizedError('需要重新授权')
      } finally {
        if (this.#refreshes.get(id) === job) {
          this.#refreshes.delete(id)
          this.#schedule(id)
          this.#notify(id)
        }
      }
    })()
    this.#notify(id)
    return job.promise
  }
  createTransportAuthProvider(id, serverUrl) {
    const normalized = normalizeServerUrl(serverUrl)
    const tokens = async () => {
      const record = this.#cache.get(id)
      if (!record?.tokens || record.serverUrl !== normalized || this.#deleting.has(id) || this.disposed) throw new UnauthorizedError()
      if (record.tokens.refresh_token && record.expiresAt && this.#due(record) <= this.now()) return this.#refresh(id, record)
      if (record.expiresAt && Date.parse(record.expiresAt) <= this.now()) throw new UnauthorizedError()
      return record.tokens
    }
    return { tokens, fetch: async (input, init) => {
      if (normalizeServerUrl(input) !== normalized) throw denied()
      const headers = new Headers(init?.headers)
      headers.set('authorization', `Bearer ${(await tokens()).access_token}`)
      return fetch(input, { ...init, headers, redirect: 'error' })
    } }
  }
  async signIn(id, url, options = {}) {
    const { clientId, clientSecret, clearCustomClient, force, redirectUri } = options
    const serverUrl = normalizeServerUrl(url)
    this.assertFlow(id, options.flowId)
    this.#invalidate(id)
    const flow = this.#job(id, serverUrl)
    flow.flowId = b64u(randomBytes(24))
    flow.state = b64u(randomBytes(32))
    flow.timer = setTimeout(() => { if (this.#flows.get(id) === flow) this.cancelSignIn(id, flow) }, SIGN_IN_MS).unref()
    this.#flows.set(id, flow)
    this.#notify(id)
    const status = () => this.status(id, { serverUrl, authMode: 'oauth' })
    try {
      if (redirectUri !== undefined) validateRedirect(redirectUri)
      await destination(new URL(serverUrl), this.network)
      await this.hydrate([id])
      this.#assert(flow)
      const saved = this.#cache.get(id)
      const record = saved?.serverUrl === serverUrl ? saved : null
      if (!force && !clientId && !clearCustomClient && record?.tokens?.access_token && (!record.expiresAt || Date.parse(record.expiresAt) > this.now())) {
        this.cancelSignIn(id, flow)
        return { status: 'authorized', url: null, flowId: null, oauth: status() }
      }
      const preflight = await flow.fetchFn(serverUrl, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: CLIENT_NAME, version: '2' } } }) })
      let challenge = preflight
      if (preflight.ok && options.authMode !== 'oauth' && !force && !clientId) {
        const initialized = await preflight.json().catch(() => null)
        if (initialized?.result?.protocolVersion) {
          const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': initialized.result.protocolVersion }
          const session = preflight.headers.get('mcp-session-id')
          if (session) headers['mcp-session-id'] = session
          const send = message => flow.fetchFn(serverUrl, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', ...message }) })
          const notice = await send({ method: 'notifications/initialized' })
          void notice.body?.cancel().catch(() => {})
          challenge = await send({ method: 'tools/list', id: 2, params: {} })
          if (challenge.ok && Array.isArray((await challenge.json().catch(() => null))?.result?.tools)) {
            this.#assert(flow)
            this.cancelSignIn(id, flow)
            return { status: 'no_auth_required', url: null, flowId: null, oauth: this.status(id, { serverUrl }) }
          }
        }
      }
      void challenge.body?.cancel().catch(() => {})
      const hints = extractWWWAuthenticateParams(challenge)
      flow.resourceMetadataUrl = hints.resourceMetadataUrl?.href
      const info = await this.#discover(flow)
      const metadata = info.authorizationServerMetadata
      if (!metadata) throw fail('服务未提供 OAuth 发现信息，请先检查服务', 'MCP_OAUTH_UNSUPPORTED')
      await destination(new URL(metadata.authorization_endpoint), this.network)
      await destination(new URL(metadata.token_endpoint), this.network)
      this.#assert(flow)
      if (!redirectUri) {
        flow.receiver = await listenOAuthCallback((state, code) => this.finish(id, { flowId: flow.flowId, state, code }))
        if (!this.#valid(flow)) flow.receiver.close()
        this.#assert(flow)
      }
      flow.redirectUri = redirectUri || flow.receiver.redirectUri
      flow.info = info
      const scope = hints.scope || info.resourceMetadata?.scopes_supported?.join(' ')
      const sameIssuer = !record?.issuer || record.issuer === info.authorizationServerUrl
      flow.custom = clientId?.trim() ? { client_id: clientId.trim(), ...(clientSecret && { client_secret: clientSecret }) }
        : !clearCustomClient && sameIssuer ? record?.customClient : null
      if (!flow.custom && !metadata.registration_endpoint) throw fail('该服务需要自定义 OAuth Client', 'MCP_OAUTH_DCR_REQUIRED')
      flow.client = flow.custom || await registerClient(info.authorizationServerUrl, { metadata, scope, fetchFn: flow.fetchFn,
        clientMetadata: { client_name: CLIENT_NAME, client_uri: CLIENT_URI, redirect_uris: [flow.redirectUri],
          grant_types: ['authorization_code','refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' } })
      const { authorizationUrl, codeVerifier } = await startAuthorization(info.authorizationServerUrl, {
        metadata, scope, clientInformation: flow.client, redirectUrl: flow.redirectUri, state: flow.state, resource: info.resource })
      flow.version = record?.version || null
      await this.#edit(flow, current => ({ ...current, sourceId: options.sourceId, needsAuth: true, tokens: null, expiresAt: null, customClient: flow.custom || null, clientInformation: null }))
      this.#assert(flow)
      flow.codeVerifier = codeVerifier
      flow.url = authorizationUrl.href
      this.#notify(id)
      return { status: 'redirect', url: flow.url, flowId: flow.flowId, oauth: status() }
    } catch (error) {
      if (this.#flows.get(id) === flow) this.cancelSignIn(id, flow)
      if (['MCP_OAUTH_DCR_REQUIRED','MCP_OAUTH_UNSUPPORTED','REVISION_CONFLICT','USAGE'].includes(error.code)) throw error
      throw fail('发起 OAuth 授权失败，请检查服务地址与网络', 'MCP_OAUTH_ERROR')
    }
  }
  async finish(id, { flowId, state, code }) {
    const flow = this.#flows.get(id)
    if (!flow?.url || flow.flowId !== flowId || flow.busy || !same(flow.state, state)) throw fail('授权回调无效', 'REVISION_CONFLICT')
    flow.busy = true
    try {
      if (!code || typeof code !== 'string') throw denied()
      const { info, client, redirectUri, codeVerifier, fetchFn } = flow
      const tokens = await exchangeAuthorization(info.authorizationServerUrl, { metadata: info.authorizationServerMetadata,
        clientInformation: client, authorizationCode: code, redirectUri, codeVerifier, resource: info.resource, fetchFn })
      await this.#saveTokens(flow, tokens, info, client, flow.custom)
      this.#assert(flow)
    } catch {
      throw fail('授权已失效或换取令牌失败', 'MCP_OAUTH_ERROR')
    } finally {
      if (this.#flows.get(id) === flow) this.cancelSignIn(id, flow)
    }
    const oauth = this.status(id, { serverUrl: flow.serverUrl, authMode: 'oauth' })
    if (oauth.state === 'connected') void Promise.resolve(this.onAuthorized(id)).catch(() => {})
    return { ok: oauth.state === 'connected', oauth }
  }
  cancelSignIn(id, { flowId, silent = false } = {}) {
    this.assertFlow(id, flowId)
    const active = this.#flows.has(id)
    this.#invalidate(id)
    this.#schedule(id)
    if (!silent) this.#notify(id)
    return active
  }
  async signOut(id, { flowId } = {}) {
    this.assertFlow(id, flowId)
    if (this.#deleting.has(id)) throw fail('正在退出授权', 'REVISION_CONFLICT')
    this.#deleting.add(id)
    this.#invalidate(id)
    try {
      await this.#transaction(id, async file => {
        try { await unlink(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
        if (lstatSync(file, { throwIfNoEntry: false })) throw denied()
        this.#cache.delete(id)
      })
    } catch {
      throw fail('未能安全删除 OAuth 凭据，请检查目录权限后重试', 'MCP_OAUTH_CLEANUP_FAILED')
    } finally { this.#deleting.delete(id) }
    this.onRevoke(id)
    this.#notify(id)
    return this.status(id, { authMode: 'oauth' })
  }
  dispose() {
    this.disposed = true
    for (const id of new Set([...this.#flows.keys(), ...this.#refreshes.keys(), ...this.#timers.keys()])) this.#invalidate(id)
  }
}
