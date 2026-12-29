// Share stateless MCP servers on this machine. Browser state belongs to its agent.
//
// Agents connect to a loopback HTTP endpoint with a token bound to one session.
// The hub keeps the single upstream: a child process or a remote server. Servers
// built into the workbench (Google) answer directly. Questions an upstream asks go
// to the session whose call caused them.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { stdioTransport } from './mcp/probe.mjs'
import { digest, mcpSecrets, redactMcpText } from './mcp/identity.mjs'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ElicitRequestSchema, ListRootsRequestSchema, ResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { chromePathsAllowed, workspaceRoots } from './mcp-workspace.mjs'

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const CLIENT_INFO = { name: 'hsocial', version: '1.0.0' }
const MAX_BODY = 40 * 1024 * 1024 // A mail attachment is at most 25 MB before base64.
const START_MS = 45_000
const CALL_MS = 10 * 60_000
const IDLE_MS = 10 * 60_000
const DISCOVERY_IDLE_MS = 60_000
const DISCOVERY_METHODS = new Set(['initialize', 'tools/list', 'resources/list', 'resources/templates/list', 'prompts/list'])
const TOOLS_MS = 5 * 60_000
// Only the host can attach a lifetime, never a plugin's serialized config.
const AGENT_LIFETIME = Symbol('agentLifetime')
const FORWARDED = new Set([
  'tools/list', 'tools/call', 'resources/list', 'resources/templates/list', 'resources/read', 'prompts/list', 'prompts/get', 'completion/complete',
])

const fail = (message, code) => Object.assign(new Error(message), { code })
const toolError = (text) => ({ content: [{ type: 'text', text }], isError: true })
const CHROME_ERROR = 'Chrome DevTools 连接失败，请检查浏览器连接后重试。'

/** One child process or remote connection, shared by every session. */
class SharedUpstream {
  #client = null
  #transport = null
  #opening = null
  #connecting = null
  #closed = false
  #idle = null
  #discoveryOnly = true
  #calls = new Map() // call -> session ID

  constructor(spec, { elicit, env, idleMs, discoveryIdleMs, authProviderFor }, onIdle) {
    this.spec = spec
    this.elicit = elicit
    this.env = env
    this.idleMs = idleMs
    this.discoveryIdleMs = Math.min(idleMs, discoveryIdleMs)
    this.authProviderFor = authProviderFor
    this.onIdle = onIdle
  }

  get connected() {
    return Boolean(this.#client)
  }

  get pid() {
    const p = this.#transport?.pid
    return Number.isInteger(p) && p > 1 ? p : null
  }

  async #open(transport) {
    if (this.#closed) throw fail('服务已关闭', 'DISPOSED')
    const { roots } = this.spec
    const capabilities = { elicitation: { form: {} } }
    if (roots.length) capabilities.roots = {}
    const client = new Client(CLIENT_INFO, { capabilities })
    if (roots.length) {
      client.setRequestHandler(ListRootsRequestSchema, () => ({ roots: workspaceRoots({ roots }) }))
    }
    this.#connecting = client
    client.setRequestHandler(ElicitRequestSchema, async ({ params }, { signal }) => {
      // An upstream does not say which call its question belongs to. Never show
      // one session's question in another.
      const sessions = new Set(this.#calls.values())
      if (sessions.size !== 1) return { action: 'decline' }
      return this.elicit([...sessions][0], { server: this.spec.displayName || this.spec.name, params }, signal)
    })
    client.onclose = () => {
      if (this.#client === client) {
        this.#closed = true
        clearTimeout(this.#idle)
        this.#client = null
        this.#transport = null
        this.onIdle() // A replacement process needs fresh tool permissions.
      }
    }
    try {
      await client.connect(transport, { timeout: START_MS })
      if (this.#closed) throw fail('服务已关闭', 'DISPOSED')
      this.#transport = transport
      this.#client = client
      this.#discoveryOnly = this.spec.transport === 'stdio' && this.discoveryIdleMs > 0
      return client
    } catch (err) {
      await client.close().catch(() => {})
      throw err
    } finally {
      this.#connecting = null
    }
  }

  async #start() {
    const { spec } = this
    if (spec.transport === 'http' && spec.url) {
      const authProvider = typeof this.authProviderFor === 'function' ? this.authProviderFor(spec) : undefined
      try {
        return await this.#open(new StreamableHTTPClientTransport(new URL(spec.url), {
          fetch: authProvider?.fetch,
          requestInit: { headers: spec.headers || {} },
        }))
      } catch (err) {
        // A server that wants an account: if hsocial OAuth tokens were tried and failed, do not silently shell out.
        if (authProvider || spec.authMode === 'oauth') throw err
        // Legacy fallback when no hsocial OAuth token is present: mcp-remote signs in once for the whole machine.
        if (!spec.command || Object.keys(spec.headers ?? {}).length || !(err?.code === 401 || err?.code === 403)) throw err
      }
    }
    return this.#open(stdioTransport(spec, { ...process.env, ...this.env() }))
  }

  async #connect() {
    if (this.#client) return this.#client
    this.#opening ??= this.#start().finally(() => { this.#opening = null })
    return this.#opening
  }

  async #use(sessionId, method, run) {
    const call = Symbol('call')
    this.#calls.set(call, sessionId)
    clearTimeout(this.#idle)
    try {
      const client = await this.#connect()
      if (!DISCOVERY_METHODS.has(method)) this.#discoveryOnly = false
      return await run(client)
    } finally {
      this.#calls.delete(call)
      // A browser call may select a tab or start a recording. After first use
      // only the owning agent may retire this process, even during a long pause.
      if (!this.#closed && !this.#calls.size && (this.#discoveryOnly || !this.spec[AGENT_LIFETIME])) {
        // Agents enumerate every server up front. Keep the longer window once
        // a real call may have created state, even if another agent lists tools.
        const delay = this.#discoveryOnly ? this.discoveryIdleMs : this.idleMs
        this.#idle = setTimeout(() => {
          if (this.#calls.size) return
          this.onIdle()
          void this.close()
        }, delay)
        this.#idle.unref()
      }
    }
  }

  info(sessionId) {
    return this.#use(sessionId, 'initialize', async (client) => ({
      capabilities: client.getServerCapabilities() ?? {}, serverInfo: client.getServerVersion(), instructions: client.getInstructions(),
    }))
  }

  request(sessionId, method, params, signal) {
    return this.#use(sessionId, method, (client) => client.request({ method, params }, ResultSchema, { signal, timeout: CALL_MS, maxTotalTimeout: CALL_MS }))
  }

  async close() {
    this.#closed = true
    clearTimeout(this.#idle)
    // A session can close while its child is still negotiating initialize.
    const client = this.#client ?? this.#connecting
    this.#client = null
    this.#transport = null
    await client?.close().catch(() => {})
  }
}

export class McpHub {
  #server = null
  #starting = null
  #pending = new Map()
  #scopes = new Map() // session or private browser ID -> { id, sessionId, token, servers }
  #upstreams = new Map() // key -> upstream
  #tools = new Map() // key -> { at, tools }
  #running = new Map() // `${session}:${server}:${request ID}` -> AbortController

  /**
   * `elicit(sessionId, { server, params }, signal)` shows a question and resolves to an MCP elicitation result.
   * `mode(sessionId)` is the session's current permission. `local` maps a server ID to an object with
   * info(), listTools() and callTool(sessionId, params, signal, { readonly }).
   */
  constructor({ local = {}, elicit = async () => ({ action: 'decline' }), mode = () => 'confirm_writes', env = () => ({}), authProviderFor = null, idleMs = IDLE_MS, discoveryIdleMs = DISCOVERY_IDLE_MS } = {}) {
    Object.assign(this, { local, elicit, mode, env, authProviderFor, idleMs, discoveryIdleMs })
    this.disposed = false
  }

  async #listen() {
    if (this.#server) return this.#server.address().port
    this.#starting ??= (async () => {
      const server = http.createServer((req, res) => void this.#serve(req, res).catch(() => res.destroy()))
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
      })
      server.unref()
      this.#server = server
      return server.address().port
    })().finally(() => { this.#starting = null })
    return this.#starting
  }

  /** Endpoints for one session. The same session keeps its token; its set of servers is replaced. */
  async connect(sessionId, specs) {
    if (!specs.length) {
      this.#pending.delete(sessionId)
      const previous = this.#scopes.get(sessionId)
      this.#scopes.delete(sessionId)
      if (previous) for (const id of previous.servers.keys()) this.#abort(sessionId, id)
      this.#prune()
      return { token: null, servers: [] }
    }
    const result = await this.#register(sessionId, sessionId, specs.map((s) => ({ ...s, roots: workspaceRoots(s) })))
    this.#prune()
    return result
  }

  #prune() {
    const referenced = new Set()
    for (const scope of this.#scopes.values()) for (const spec of scope.servers.values()) referenced.add(this.#key(spec, scope.sessionId))
    for (const [key, upstream] of this.#upstreams) if (!referenced.has(key) && !upstream.spec[AGENT_LIFETIME]) this.#dropUpstream(key)
  }

  #abort(sessionId, id) {
    for (const [runId, run] of this.#running) if (runId.startsWith(`${sessionId}:${id}:`)) run.abort()
  }

  revokeInstance(id) { this.syncPolicy((_sessionId, spec) => spec.id !== id && !(id === 'chrome-devtools' && spec[AGENT_LIFETIME])) }

  syncPolicy(allowed) {
    for (const [key, pending] of this.#pending) {
      if (pending.specs.some(spec => !allowed(pending.sessionId, spec))) this.#pending.delete(key)
    }
    for (const [key, scope] of this.#scopes) {
      for (const [id, spec] of scope.servers) {
        if (allowed(scope.sessionId, spec)) continue
        scope.servers.delete(id)
        if (spec[AGENT_LIFETIME]) this.#dropUpstream(this.#key(spec, scope.sessionId))
        this.#abort(scope.sessionId, id)
      }
      if (!scope.servers.size) this.#scopes.delete(key)
    }
    this.#prune()
  }

  async #register(scopeId, sessionId, specs) {
    if (this.disposed) throw fail('服务已关闭', 'DISPOSED')
    const pending = { sessionId, specs }
    this.#pending.set(scopeId, pending)
    let port
    try {
      port = await this.#listen()
      if (this.#pending.get(scopeId) !== pending) throw fail('服务授权已变更', 'REVOKED')
    } finally {
      if (this.#pending.get(scopeId) === pending) this.#pending.delete(scopeId)
    }
    if (this.disposed) throw fail('服务已关闭', 'DISPOSED')
    const token = this.#scopes.get(scopeId)?.token ?? randomBytes(32).toString('hex')
    this.#scopes.set(scopeId, { id: scopeId, sessionId, token, servers: new Map(specs.map((s) => [s.id, s])) })
    return { token, servers: specs.map((s) => ({ id: s.id, name: s.name, url: `http://127.0.0.1:${port}/mcp/${encodeURIComponent(s.id)}` })) }
  }

  #chromeSpec({ command, args, cwd, readonly }, lifetime) {
    lifetime.throwIfAborted()
    const id = `@chrome-${randomBytes(16).toString('hex')}`
    return { id, name: 'hsocial-chrome', transport: 'stdio', command, args, cwd, roots: workspaceRoots({ cwd }), readonly, [AGENT_LIFETIME]: lifetime }
  }

  /** The stdio adapter owns one private upstream. No loopback listener or agent-supplied roots. */
  async managedChromeTools(chrome, lifetime) {
    const spec = this.#chromeSpec(chrome, lifetime)
    const info = await this.#upstream(spec, spec.id).info(spec.id)
    const request = async (message, { signal }) => {
      try {
        return await this.#answer(spec.id, spec, message, signal)
      } catch {
        if (message.method === 'tools/call') return toolError(CHROME_ERROR)
        throw new Error(CHROME_ERROR)
      }
    }
    return { info, request }
  }

  /** Separate credentials and state per agent process, including replacements in the same session. */
  async connectManagedChrome(sessionId, chrome, lifetime) {
    const spec = this.#chromeSpec(chrome, lifetime)
    const { id } = spec
    const { token, servers } = await this.#register(id, sessionId, [spec])
    const release = () => {
      if (!this.#scopes.delete(id)) return
      for (const [key, run] of this.#running) if (key.startsWith(`${sessionId}:${id}:`)) run.abort()
      this.#dropUpstream(this.#key(spec, sessionId))
    }
    if (lifetime.aborted) {
      release()
      lifetime.throwIfAborted()
    }
    lifetime.addEventListener('abort', release, { once: true })
    return { url: servers[0].url, token }
  }

  hasPendingRequests(sessionId) {
    for (const key of this.#running.keys()) if (key.startsWith(`${sessionId}:`)) return true
    return false
  }

  release(sessionId) {
    for (const [id, pending] of this.#pending) if (pending.sessionId === sessionId) this.#pending.delete(id)
    for (const [id, scope] of this.#scopes) if (scope.sessionId === sessionId) this.#scopes.delete(id)
    for (const [key, run] of this.#running) if (key.startsWith(`${sessionId}:`)) run.abort()
    for (const key of this.#upstreams.keys()) if (JSON.parse(key)[0] === sessionId) this.#dropUpstream(key)
    this.#prune()
  }

  #dropUpstream(key) {
    const upstream = this.#upstreams.get(key)
    this.#upstreams.delete(key)
    this.#tools.delete(key)
    void upstream?.close()
  }

  /** Browsers and simulators hold a page or device: two conversations must not steer the same one. */
  #key(spec, sessionId) {
    if (spec[AGENT_LIFETIME]) return JSON.stringify([sessionId, spec.id])
    const scope = spec.isolation === 'shared' ? null : spec.isolation === 'project' && spec.projectId ? ['project', spec.projectId] : sessionId
    return JSON.stringify([scope, spec.id, digest([spec.url, spec.authMode, spec.command, spec.args, spec.env, spec.headers, spec.cwd, spec.roots])])
  }

  #upstream(spec, sessionId) {
    if (this.disposed || spec[AGENT_LIFETIME]?.aborted) throw fail('服务已关闭', 'DISPOSED')
    const key = this.#key(spec, sessionId)
    let upstream = this.#upstreams.get(key)
    if (!upstream) {
      upstream = new SharedUpstream(spec, this, () => {
        // Drop the old tool annotations along with their process. A new
        // connection must check read-only permissions against its own list.
        if (this.#upstreams.get(key) !== upstream) return
        this.#upstreams.delete(key)
        this.#tools.delete(key)
      })
      this.#upstreams.set(key, upstream)
    }
    return upstream
  }

  async #toolList(sessionId, spec, signal) {
    if (this.local[spec.id]) return this.local[spec.id].listTools()
    const key = this.#key(spec, sessionId)
    const held = this.#tools.get(key)
    if (held && Date.now() - held.at < TOOLS_MS) return held.tools
    const upstream = this.#upstream(spec, sessionId)
    const tools = []
    let cursor
    do {
      const page = await upstream.request(sessionId, 'tools/list', cursor ? { cursor } : {}, signal)
      tools.push(...(page.tools ?? []))
      cursor = page.nextCursor
    } while (cursor && tools.length < 2000)
    if (this.#upstreams.get(key) === upstream) this.#tools.set(key, { at: Date.now(), tools })
    return tools
  }

  async #callTool(sessionId, spec, params, signal) {
    if (spec.disabledTools?.includes(params?.name) || (spec.enabledTools && !spec.enabledTools.includes(params?.name))) return toolError('这个工具已停用。')
    const readonly = this.mode(sessionId) === 'readonly' || Boolean(spec[AGENT_LIFETIME] && spec.readonly)
    if (this.local[spec.id]) return this.local[spec.id].callTool(sessionId, params, signal, { readonly })
    if (readonly) {
      const tool = (await this.#toolList(sessionId, spec, signal)).find((t) => t.name === params?.name)
      if (tool?.annotations?.readOnlyHint !== true || tool?.annotations?.destructiveHint === true) return toolError('当前会话是只读模式，不能执行这个操作。')
    }
    signal.throwIfAborted()
    if (spec[AGENT_LIFETIME] && !chromePathsAllowed(params, spec.roots)) return toolError('只允许访问当前工作区内的文件，不能使用链接。')
    const result = await this.#upstream(spec, sessionId).request(sessionId, 'tools/call', params, signal)
    if (!result.isError) return result
    if (!spec[AGENT_LIFETIME]) return toolError('第三方 MCP 调用失败，请检查服务配置和授权。')
    // Chrome can return a connection error as a successful MCP response,
    // including the private DevTools WebSocket path in its diagnostic.
    const text = result.content?.map((item) => item.text).filter(Boolean).join('\n')
    if (!text) return toolError(CHROME_ERROR)
    const endpoint = spec.args?.find((arg) => /^--(?:browserUrl|wsEndpoint)=/.test(arg))?.replace(/^[^=]+=/, '')
    return toolError(redactMcpText((endpoint ? text.replaceAll(endpoint, '***') : text).replace(/wss?:\/\/\S+/gi, '***'), mcpSecrets(spec)))
  }

  async #answer(sessionId, spec, { method, params }, signal) {
    if (method === 'initialize') {
      const info = await (this.local[spec.id] ?? this.#upstream(spec, sessionId)).info(sessionId)
      const { tools, resources, prompts, completions } = info.capabilities
      return {
        protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[1],
        // Responses are plain JSON: there is no channel for change notices.
        capabilities: { ...(tools && { tools: {} }), ...(resources && { resources: {} }), ...(prompts && { prompts: {} }), ...(completions && { completions: {} }) },
        serverInfo: info.serverInfo ?? { name: spec.name, version: '1' },
        ...(info.instructions && { instructions: info.instructions }),
      }
    }
    if (method === 'ping') return {}
    if (method === 'tools/list') {
      const tools = await this.#toolList(sessionId, spec, signal)
      return { tools: tools.filter((t) => !spec.disabledTools?.includes(t.name) && (!spec.enabledTools || spec.enabledTools.includes(t.name))) }
    }
    if (method === 'tools/call') return this.#callTool(sessionId, spec, params, signal)
    if (FORWARDED.has(method) && !this.local[spec.id]) return this.#upstream(spec, sessionId).request(sessionId, method, params ?? {}, signal)
    throw fail(`Method not found: ${method}`, -32601)
  }

  #scope(req) {
    const got = Buffer.from(String(req.headers.authorization || ''))
    for (const scope of this.#scopes.values()) {
      const want = Buffer.from(`Bearer ${scope.token}`)
      if (got.length === want.length && timingSafeEqual(got, want)) return scope
    }
    return null
  }

  async #serve(req, res) {
    const end = (status, data) => {
      res.writeHead(status, data === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' })
      res.end(data === undefined ? undefined : JSON.stringify(data))
    }
    // A web page can reach loopback addresses but always sends its origin.
    if (req.headers.origin) return end(403)
    const scope = this.#scope(req)
    if (!scope) return end(401)
    const { sessionId } = scope
    const id = decodeURIComponent(/^\/mcp\/([^/?]+)$/.exec(req.url)?.[1] ?? '')
    const spec = scope.servers.get(id)
    if (!spec) return end(404)
    if (req.method !== 'POST') return end(405)

    const chunks = []
    let size = 0
    for await (const chunk of req) {
      if ((size += chunk.length) > MAX_BODY) return end(413)
      chunks.push(chunk)
    }
    // The agent can exit while a slow POST is still being read.
    if (this.#scopes.get(scope.id)?.servers.get(id) !== spec) return end(401)
    let message
    try { message = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return end(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) }
    if (!message || typeof message.method !== 'string') return end(202)
    const runKey = (requestId) => `${sessionId}:${id}:${JSON.stringify(requestId)}`
    if (message.id === undefined || message.id === null) {
      if (message.method === 'notifications/cancelled') this.#running.get(runKey(message.params?.requestId))?.abort()
      return end(202)
    }

    const run = new AbortController()
    const key = runKey(message.id)
    this.#running.set(key, run)
    res.on('close', () => { if (!res.writableFinished) run.abort() })
    try {
      const result = await this.#answer(sessionId, spec, message, run.signal)
      end(200, { jsonrpc: '2.0', id: message.id, result })
    } catch (err) {
      if (res.destroyed) return
      const text = spec[AGENT_LIFETIME] ? CHROME_ERROR
        : err?.code === 'ENOENT' ? '没有找到启动命令' : 'MCP 服务请求失败，请检查配置与授权。'
      // A failed call is an answer the agent can read. Anything else is a protocol error.
      if (message.method === 'tools/call') return end(200, { jsonrpc: '2.0', id: message.id, result: toolError(text) })
      end(200, { jsonrpc: '2.0', id: message.id, error: { code: Number.isInteger(err?.code) ? err.code : -32603, message: text } })
    } finally {
      if (this.#running.get(key) === run) this.#running.delete(key)
    }
  }

  runtimeStats() {
    const pids = []
    let connected = 0
    for (const u of this.#upstreams.values()) {
      if (u.connected) connected += 1
      if (u.pid) pids.push(u.pid)
    }
    return {
      upstreams: this.#upstreams.size,
      connected,
      pids,
    }
  }

  async dispose() {
    this.disposed = true
    for (const run of this.#running.values()) run.abort()
    this.#pending.clear()
    this.#scopes.clear()
    await this.#starting?.catch(() => {})
    this.#server?.close()
    this.#server?.closeAllConnections?.()
    this.#server = null
    await Promise.all([...this.#upstreams.values()].map((u) => u.close()))
    this.#upstreams.clear()
    this.#tools.clear()
  }
}
