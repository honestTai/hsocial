// Loopback-only authenticated HTTP/1.1 Byte-Range streaming server for local audio/video previews.
// Avoids base64 JSON-RPC chunking and WKWebView `blob:` URL AVFoundation failures so arbitrary-sized
// videos (e.g. MP4/MOV with `moov` at EOF) start instantly, seek smoothly, and use negligible RAM.
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import http from 'node:http'
import { extname } from 'node:path'

const MAX_GRANTS = 64
const GRANT_TTL_MS = 2 * 60 * 60 * 1000 // 2 hours, refreshed on every range read
const STREAM_HIGH_WATER_MARK = 256 * 1024
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0

const ALLOWED_MEDIA_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov', '.mp3', '.m4a', '.wav'])
const TOKEN_PATH_RE = /^\/media\/([A-Za-z0-9_-]{32,64})(\.[a-z0-9]{2,5})?$/
const LOCAL_WEBVIEW_ORIGIN_RE = /^(?:tauri:\/\/localhost|https?:\/\/tauri\.localhost|https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)$/i

function isLoopbackRemote(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

/**
 * Parses an RFC 9110 single byte-range header.
 * Returns:
 * - `{ kind: 'none' }` when no Range header is present
 * - `{ kind: 'ignore' }` for non-bytes units or multi-range requests (caller falls back to 200 OK)
 * - `{ kind: 'unsatisfiable' }` for malformed or out-of-bounds byte ranges (caller returns 416)
 * - `{ kind: 'range', start, end }` for a valid inclusive [start, end] byte range
 */
export function parseByteRange(header, total) {
  if (!header || typeof header !== 'string') return { kind: 'none' }
  const trimmed = header.trim()
  if (!trimmed.toLowerCase().startsWith('bytes=')) return { kind: 'ignore' }
  const spec = trimmed.slice(6).trim()
  if (!spec || spec.includes(',')) return { kind: 'ignore' }
  const dash = spec.indexOf('-')
  if (dash < 0) return { kind: 'unsatisfiable' }
  if (!Number.isSafeInteger(total) || total <= 0) return { kind: 'unsatisfiable' }

  const startStr = spec.slice(0, dash).trim()
  const endStr = spec.slice(dash + 1).trim()

  if (!startStr) {
    if (!/^\d+$/.test(endStr)) return { kind: 'unsatisfiable' }
    const suffix = Number(endStr)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' }
    return { kind: 'range', start: Math.max(0, total - suffix), end: total - 1 }
  }

  if (!/^\d+$/.test(startStr)) return { kind: 'unsatisfiable' }
  const start = Number(startStr)
  if (!Number.isSafeInteger(start) || start < 0 || start >= total) return { kind: 'unsatisfiable' }

  if (!endStr) return { kind: 'range', start, end: total - 1 }
  if (!/^\d+$/.test(endStr)) return { kind: 'unsatisfiable' }
  const rawEnd = Number(endStr)
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) return { kind: 'unsatisfiable' }
  return { kind: 'range', start, end: Math.min(rawEnd, total - 1) }
}

function sendEmpty(res, status, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, {
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'cross-origin',
    'content-length': '0',
    ...extraHeaders,
  })
  res.end()
}

export class MediaStreamServer {
  constructor({ maxGrants = MAX_GRANTS, ttlMs = GRANT_TTL_MS } = {}) {
    this.maxGrants = maxGrants
    this.ttlMs = ttlMs
    this.grants = new Map()
    this.server = null
    this.port = 0
    this.startPromise = null
    this.sockets = new Set()
    this.disposed = false
  }

  async ensureStarted() {
    if (this.disposed) throw new Error('媒体流服务已关闭')
    if (this.server && this.port > 0) return this.port
    if (this.startPromise) return this.startPromise

    this.startPromise = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        res.on('error', () => {})
        void this._handleRequest(req, res).catch(() => {
          sendEmpty(res, 500)
        })
      })
      server.keepAliveTimeout = 15_000
      server.headersTimeout = 10_000
      server.on('connection', (socket) => {
        socket.setNoDelay(true)
        this.sockets.add(socket)
        socket.on('close', () => this.sockets.delete(socket))
        socket.on('error', () => {})
      })
      server.once('error', (err) => {
        this.startPromise = null
        reject(err)
      })
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        if (this.disposed || !port) {
          server.close()
          this.startPromise = null
          reject(new Error('媒体流服务启动失败'))
          return
        }
        this.server = server
        this.port = port
        this.startPromise = null
        resolve(port)
      })
    })

    return this.startPromise
  }

  _pruneExpired(now = Date.now()) {
    for (const [token, grant] of this.grants) {
      if (grant.expiresAt <= now) this.grants.delete(token)
    }
  }

  /**
   * Mints a loopback Range-streaming URL for an already-authorized local audio/video file.
   * Callers MUST authorize `item` (via `resolvePreviewTarget`, `resolveAgentFile`, or
   * `transfers.previewItem`) before invoking this method.
   */
  async grant(item, liveStat = null) {
    if (!item?.realPath) throw new Error('无效的媒体文件路径')
    const st = liveStat ?? (await lstat(item.realPath))
    if (!st.isFile() || st.isSymbolicLink()) throw new Error('媒体文件不可读取')
    const canonical = await realpath(item.realPath)
    const rawExt = extname(item.name || canonical).toLowerCase()
    const safeExt = ALLOWED_MEDIA_EXTS.has(rawExt) ? rawExt : ''
    const mime = typeof item.mime === 'string' && /^(?:video|audio)\/[a-z0-9.+-]+$/i.test(item.mime)
      ? item.mime
      : 'application/octet-stream'
    const rejectHardlinks = Boolean(item.relPath?.startsWith('project-exports/'))

    const port = await this.ensureStarted()
    const now = Date.now()
    this._pruneExpired(now)

    // Reuse an active grant for the exact same immutable file version to avoid churn.
    for (const [token, existing] of this.grants) {
      if (
        existing.realPath === canonical &&
        existing.dev === st.dev &&
        existing.ino === st.ino &&
        existing.size === st.size &&
        existing.mtimeMs === st.mtimeMs &&
        existing.mime === mime &&
        existing.ext === safeExt
      ) {
        existing.expiresAt = now + this.ttlMs
        this.grants.delete(token)
        this.grants.set(token, existing)
        return `http://127.0.0.1:${port}/media/${token}${safeExt}`
      }
    }

    const token = randomBytes(32).toString('base64url')
    this.grants.set(token, {
      realPath: canonical,
      mime,
      ext: safeExt,
      dev: st.dev,
      ino: st.ino,
      size: st.size,
      mtimeMs: st.mtimeMs,
      rejectHardlinks,
      expiresAt: now + this.ttlMs,
    })

    while (this.grants.size > this.maxGrants) {
      const oldest = this.grants.keys().next().value
      if (!oldest) break
      this.grants.delete(oldest)
    }

    return `http://127.0.0.1:${port}/media/${token}${safeExt}`
  }

  async _handleRequest(req, res) {
    if (this.disposed || !isLoopbackRemote(req.socket?.remoteAddress)) {
      sendEmpty(res, 403)
      return
    }
    const host = String(req.headers.host || '')
    if (host !== `127.0.0.1:${this.port}`) {
      sendEmpty(res, 403)
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendEmpty(res, 405, { allow: 'GET, HEAD' })
      return
    }

    const rawUrl = String(req.url || '')
    const pathOnly = rawUrl.split('?', 1)[0]
    const matched = TOKEN_PATH_RE.exec(pathOnly)
    if (!matched) {
      sendEmpty(res, 404)
      return
    }
    const token = matched[1]
    const reqExt = matched[2] || ''
    const grant = this.grants.get(token)
    const now = Date.now()
    if (!grant || grant.expiresAt <= now || grant.ext !== reqExt) {
      if (grant && grant.expiresAt <= now) this.grants.delete(token)
      sendEmpty(res, 404)
      return
    }

    // Refresh LRU order & sliding TTL while playback is active.
    grant.expiresAt = now + this.ttlMs
    this.grants.delete(token)
    this.grants.set(token, grant)

    const origin = typeof req.headers.origin === 'string' && LOCAL_WEBVIEW_ORIGIN_RE.test(req.headers.origin)
      ? req.headers.origin
      : null
    const commonHeaders = {
      'content-type': grant.mime,
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'cross-origin',
      ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}),
    }

    let handle
    try {
      handle = await open(grant.realPath, constants.O_RDONLY | NO_FOLLOW)
    } catch {
      sendEmpty(res, 404)
      return
    }

    let transferred = false
    try {
      const stat = await handle.stat()
      const currentReal = await realpath(grant.realPath).catch(() => null)
      if (
        !stat.isFile() ||
        currentReal !== grant.realPath ||
        (grant.rejectHardlinks && stat.nlink > 1) ||
        stat.dev !== grant.dev ||
        stat.ino !== grant.ino ||
        stat.size !== grant.size ||
        stat.mtimeMs !== grant.mtimeMs
      ) {
        this.grants.delete(token)
        sendEmpty(res, 404)
        return
      }

      const total = stat.size
      const range = parseByteRange(req.headers.range, total)
      if (range.kind === 'unsatisfiable') {
        sendEmpty(res, 416, {
          ...commonHeaders,
          'content-range': `bytes */${total}`,
        })
        return
      }

      if (total === 0) {
        res.writeHead(200, { ...commonHeaders, 'content-length': '0' })
        res.end()
        return
      }

      let status = 200
      let start = 0
      let end = total - 1
      const headers = { ...commonHeaders }
      if (range.kind === 'range') {
        status = 206
        start = range.start
        end = range.end
        headers['content-range'] = `bytes ${start}-${end}/${total}`
      }
      headers['content-length'] = String(end - start + 1)

      res.writeHead(status, headers)
      if (req.method === 'HEAD') {
        res.end()
        return
      }

      const stream = handle.createReadStream({
        start,
        end,
        autoClose: true,
        highWaterMark: STREAM_HIGH_WATER_MARK,
      })
      transferred = true

      const cleanup = () => {
        if (!stream.destroyed) stream.destroy()
      }
      res.once('close', cleanup)
      req.once('aborted', cleanup)
      stream.once('error', () => {
        if (!res.writableEnded && !res.destroyed) res.destroy()
      })
      stream.pipe(res)
    } finally {
      if (!transferred) {
        await handle.close().catch(() => {})
      }
    }
  }

  dispose() {
    this.disposed = true
    this.grants.clear()
    for (const socket of this.sockets) {
      try { socket.destroy() } catch {}
    }
    this.sockets.clear()
    if (this.server) {
      try { this.server.close() } catch {}
      this.server = null
      this.port = 0
    }
  }
}
