import { randomBytes } from 'node:crypto'
import { constants, lstatSync, realpathSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, relative } from 'node:path'

export const MIME_TYPES = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
}))
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http://127.0.0.1:*; media-src 'self' blob: http://127.0.0.1:*; connect-src 'none'; frame-ancestors 'self' tauri://localhost http://tauri.localhost https://tauri.localhost http://127.0.0.1:* http://localhost:*;"
export const SDK = '__hsocial_sdk__.js'

// Resolve every component, including in-tree links. The root is supplied by the host.
export function checkedAppPath(root, rel, directory = false) {
  if (typeof rel !== 'string' || !rel || /[\\:\0]/.test(rel) || rel.includes('..') || !lstatSync(root).isDirectory()) {
    throw new Error('Invalid workspace app path')
  }
  const base = realpathSync(root)
  let path = base
  for (const segment of rel.split('/')) {
    if (!segment || segment === '.') throw new Error('Invalid workspace app path')
    path = join(path, segment)
    if (lstatSync(path).isSymbolicLink()) throw new Error('Workspace app symlink rejected')
  }
  const st = lstatSync(path)
  if ((directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) || relative(path, realpathSync(path)) !== '') {
    throw new Error('Invalid workspace app file')
  }
  return path
}

// Re-resolve the whole path after opening, including every parent directory.
export async function readAppFile(root, rel, maxBytes) {
  const file = checkedAppPath(root, rel)
  const before = lstatSync(file)
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const live = await handle.stat()
    const expected = lstatSync(checkedAppPath(root, rel))
    if (!live.isFile() || live.nlink !== 1 || [before, expected].some(st => st.dev !== live.dev || st.ino !== live.ino)) {
      throw new Error('Workspace app file changed')
    }
    if (maxBytes === undefined) return await handle.readFile()
    if (live.size > maxBytes) throw new Error('Workspace app file too large')
    // Bound the actual read even if a file grows after stat().
    const buf = Buffer.alloc(live.size + 1)
    let offset = 0
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const final = lstatSync(checkedAppPath(root, rel))
    if (offset !== live.size || final.size !== offset || final.dev !== live.dev || final.ino !== live.ino) {
      throw new Error('Workspace app file changed')
    }
    return buf.subarray(0, offset)
  } finally { await handle.close() }
}

export const MAX_UI_BYTES = 4 * 1024 * 1024

export function validAssetPath(rel) {
  return !/[?#\\:\x00-\x1f\x7f-\x9f]|%[0-9a-f]{2}|\.\./i.test(rel) &&
    rel.split('/').every(part => part && part !== '.' && !/[. ]$/.test(part))
}

export function publicAsset(rel, { platformsDir, skillsDir, mcp, service } = {}) {
  const lower = rel.toLowerCase()
  return !['manifest.json', mcp?.entry, service?.entry].some(file => file?.toLowerCase() === lower) &&
    ![platformsDir, skillsDir].some(dir => dir && lower.startsWith(`${dir.toLowerCase()}/`))
}

export function injectSdkIntoHtml(html, sdkSrc) {
  // Mask comments without shifting offsets in the original document.
  const visible = html.replace(/<!--[\s\S]*?(?:-->|$)/g, comment => ' '.repeat(comment.length))
  if (/<script\b[^>]*\ssrc\s*=\s*["']?[^"'\s>]*__hsocial_sdk__\.js\b/i.test(visible)) return html
  const opening = /<head\b[^>]*>/i.exec(visible) ?? /<!doctype\b[^>]*>/i.exec(visible)
  const offset = opening ? opening.index + opening[0].length : 0
  return `${html.slice(0, offset)}<script src="${sdkSrc}"></script>${html.slice(offset)}`
}

export function buildSdkScript() {
  return `(${installSdk.toString()})();`
}

// Serialized as a standalone classic script. Keep all dependencies browser-local.
function installSdk() {
  const pending = new Map()
  const listeners = new Map()
  const localReads = new Set(['plugin.getRuntime', 'platforms.list', 'datasets.query', 'schedules.list', 'storage.get'])
  // A late reply from a previous document must not match a new iframe's first request.
  const prefix = crypto.getRandomValues(new Uint32Array(2)).join('-')
  let sequence = 0
  let ready = false
  function send(id, request) {
    const message = request.message
    request.message = null
    try {
      if (typeof window.__hsocialNativePost === 'function') window.__hsocialNativePost(JSON.stringify(message))
      else window.parent.postMessage(message, '*')
    } catch (err) { clearTimeout(request.timer); pending.delete(id); request.reject(err) }
  }
  function start() {
    if (ready) return
    ready = true
    clearTimeout(fallback)
    for (const [id, request] of pending) send(id, request)
  }
  // Older hosts only send theme updates. Also avoid waiting for iframe load
  // when a module awaits an SDK call during its own initialization.
  const fallback = setTimeout(start, 500)
  function invoke(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = prefix + '-' + ++sequence
      const local = localReads.has(method) || (method === 'platforms.health' && params?.verifyOnline !== true)
      const message = { jsonrpc: '2.0', id, method, params }
      // Preserve postMessage's call-time snapshot while waiting for host readiness.
      const payload = ready ? message : structuredClone(message)
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(Object.assign(new Error('Host request timed out: ' + method), { code: 'HOST_TIMEOUT' }))
      }, local ? 12000 : 120000)
      const request = { resolve, reject, timer, message: payload }
      pending.set(id, request)
      if (ready) send(id, request)
    })
  }
  function on(name, cb) {
    if (!listeners.has(name)) listeners.set(name, new Set())
    const set = listeners.get(name)
    set.add(cb)
    return () => set.delete(cb)
  }
  function handleIncoming(data) {
    if (data?.jsonrpc !== '2.0') return
    if (data.id == null && typeof data.method === 'string') {
      if (data.method === 'host:ready' || (data.method === 'host:theme' && data.params?.ready === true)) start()
      for (const cb of listeners.get(data.method) || []) cb(data.params)
      return
    }
    const request = pending.get(data.id)
    if (!request || request.message || (!('result' in data) && !data.error)) return
    pending.delete(data.id)
    clearTimeout(request.timer)
    if (data.error) request.reject(Object.assign(new Error(data.error.message), data.error))
    else request.resolve(data.result)
  }
  window.addEventListener('message', ({ source, data }) => {
    if (source !== window.parent) return
    handleIncoming(data)
  })
  if (typeof window.__hsocialNativePost === 'function') {
    Object.defineProperty(window, '__hsocialHostReceive', { value: (raw) => {
      if (typeof raw === 'string') {
        try { raw = JSON.parse(raw) } catch { return }
      }
      handleIncoming(raw)
    } })
  }
  const api = { invoke, on }
  for (const [ns, methods] of Object.entries({
    plugin: ['getRuntime'], ui: ['setBadge', 'toast'], platforms: ['list', 'health', 'invoke', 'capture'],
    schedules: ['list', 'upsert', 'toggle', 'runNow', 'openInHost'], datasets: ['query', 'score', 'append'],
    agents: ['launchSession'], media: ['grantStreamUrl'], storage: ['get', 'set', 'delete'], service: ['call'],
  })) {
    api[ns] = Object.freeze(Object.fromEntries(methods.map((method) => [method, (params, value) => {
      if (ns === 'storage' && typeof params === 'string') params = { key: params, value }
      if (ns === 'service' && typeof params === 'string') params = { method: params, params: value }
      if (method === 'setBadge' && (typeof params === 'number' || params === null)) params = { value: params }
      return invoke(ns + '.' + method, params)
    }])))
  }
  api.theme = Object.freeze({ on: (cb) => on('host:theme', cb), onChange: (cb) => on('host:theme', cb) })
  Object.defineProperty(window, 'hsocial', { value: Object.freeze(api) })
}

export class WorkspaceAppServer {
  constructor() {
    this.grants = new Map()
    this.disposed = false
  }

  async grant(pluginId, uiRootDir, entryRelPath, app = null) {
    const prefix = app?.ui?.entry.slice(0, -entryRelPath.length) ?? ''
    const provides = app?.provides ?? {}
    const policy = JSON.stringify([prefix, provides])
    if (this.disposed || extname(entryRelPath) !== '.html') throw new Error('Invalid UI grant')
    checkedAppPath(uiRootDir, entryRelPath)
    const root = realpathSync(uiRootDir)
    if (!this.ready) {
      this.server = createServer((req, res) => {
        res.on('error', () => {})
        this.serve(req, res).catch(() => {
          if (!res.headersSent) res.writeHead(404)
          res.end()
        })
      })
      this.ready = new Promise((resolve, reject) => {
        this.server.once('error', reject)
        this.server.listen(0, '127.0.0.1', () => {
          if (this.disposed) {
            this.server.close()
            reject(new Error('UI server closed'))
          } else resolve(`http://127.0.0.1:${this.server.address().port}`)
        })
      })
    }
    const origin = await this.ready
    if (this.disposed) throw new Error('UI server closed')
    const old = this.grants.get(pluginId)
    const stat = lstatSync(root)
    if (old && old.policy === policy && old.root === root && old.entry === entryRelPath && old.stat.ino === stat.ino && old.stat.dev === stat.dev) return { ...old.access }
    const token = randomBytes(24).toString('base64url')
    const access = { url: `${origin}/app/${token}/${entryRelPath}`, origin, token }
    this.grants.set(pluginId, { pluginId, access, root, entry: entryRelPath, stat, prefix, provides, policy })
    return { ...access }
  }

  async serve(req, res) {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', CSP)
    // Sandboxed iframes have an opaque origin, including for module scripts and fonts.
    if (req.headers.origin === 'null') res.setHeader('Access-Control-Allow-Origin', 'null')
    if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== `127.0.0.1:${req.socket.localPort}`) return res.writeHead(403).end()
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
    const match = /^\/app\/([\w-]{32})\/(.+)$/.exec(req.url.split('?')[0])
    const grant = match && [...this.grants.values()].find((g) => g.access.token === match[1])
    if (!grant) return res.writeHead(404).end()
    const rel = decodeURIComponent(match[2])
    const type = MIME_TYPES.get(extname(rel))
    if (!type || !validAssetPath(rel) || !publicAsset(grant.prefix + rel, grant.provides)) return res.writeHead(404).end()
    let body
    if (rel === SDK) {
      body = buildSdkScript()
    } else {
      const { root, stat, entry } = grant
      const current = lstatSync(root)
      if (stat.dev !== current.dev || stat.ino !== current.ino || realpathSync(root) !== root) return res.writeHead(404).end()
      body = await readAppFile(root, rel, MAX_UI_BYTES)
      if (rel === entry) body = injectSdkIntoHtml(body.toString('utf8'), `/app/${grant.access.token}/${SDK}`)
    }
    if (Buffer.byteLength(body) > MAX_UI_BYTES || this.grants.get(grant.pluginId) !== grant) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) })
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  revoke(pluginId) { this.grants.delete(pluginId) }

  dispose() {
    this.disposed = true
    this.grants.clear()
    this.server?.close()
    this.server?.closeAllConnections()
  }
}
