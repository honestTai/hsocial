// 免登录中继目录、私有中继、本机使用里程碑与更新偏好。
// 安全边界：
// - 持久化私有配置使用 0700 目录 / 0600 文件和原子写入，官方票据仅在内存中使用；
// - 任何 RPC 返回值、日志或报错均绝不输出明文 accessKey。
import { createHash, randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { withFileTransaction, writeFileAtomic } from '../../dist/core/fsutil.js'
import { hsocialHome } from '../../dist/core/paths.js'
import { ensureSecurePrivateDir, parseRelaySetting, readPrivateJsonStrict } from './mobile-link.mjs'
import { clientRelayOrigin, relayOrigin } from './mobile-noise.mjs'
import { probeRelay } from './peer-client.mjs'
import { officialRelayOptions } from './relay-policy.mjs'
import { isTestPortal, PROD_PORTAL_SERVER_URL } from './portal-traffic.mjs'

const CACHE_MS = 6 * 3600_000
const RELAY_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const utcDay = () => new Date().toISOString().slice(0, 10)
const fresh = (at) => Date.now() - Date.parse(at) < CACHE_MS
const ACCESS_KEY_RE = /^hrk_[A-Za-z0-9_-]{8,128}$/

function normalizeOriginUrl(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) throw new Error('地址不能为空')
  if (/[\s\x00-\x1f]/.test(trimmed)) throw new Error('地址包含非法空白或控制字符')
  let u
  try {
    u = new URL(trimmed)
  } catch {
    throw new Error('请输入有效的 http:// 或 https:// 地址')
  }
  if (u.username || u.password) throw new Error('地址中不得包含明文账密')
  if (!['https:', 'http:'].includes(u.protocol)) throw new Error('仅支持 https:// 或 http:// 协议')
  return clientRelayOrigin(u.href)
}

export function splitRelayUrlAndKey(rawUrl, explicitKey = '') {
  const text = String(rawUrl || '').trim()
  if (!text) throw new Error('请输入中继服务器地址')
  let basePart = text
  let hashKey = ''
  const hashIdx = text.indexOf('#')
  if (hashIdx >= 0) {
    basePart = text.slice(0, hashIdx)
    const params = new URLSearchParams(text.slice(hashIdx + 1))
    hashKey = (params.get('key') || '').trim()
  }
  const origin = normalizeOriginUrl(basePart)
  const key = String(explicitKey || hashKey || '').trim()
  if (key && key.length > 256) throw new Error('访问密钥长度超出限制')
  return { origin, accessKey: key || null }
}

export function maskSecretHint(secret) {
  if (!secret || typeof secret !== 'string') return null
  return '••••••••'
}

function profileTarget(profile) {
  return parseRelaySetting(profile.accessKey ? `${profile.url}#key=${encodeURIComponent(profile.accessKey)}` : profile.url)
}

function publicOrigin(raw) {
  try { return normalizeOriginUrl(raw) } catch { return '' }
}

// Only public display fields may cross the catalog -> disk / RPC boundary.
function catalogProfiles(rows) {
  const profiles = []
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !RELAY_ID.test(row.id) || !['active', 'draining'].includes(row.status)) continue
    let url
    try {
      url = normalizeOriginUrl(row.url)
      if (!url.startsWith('https://') || !/^https:\/\/[^/?#]+\/?$/i.test(row.url)) continue
    } catch { continue }
    if (profiles.some(item => item.url === url || item.id === row.id)) continue
    const text = key => typeof row[key] === 'string' ? row[key].slice(0, 512) : ''
    let providerUrl = ''
    try {
      const provider = new URL(row.providerUrl)
      if (provider.protocol === 'https:' && !provider.username && !provider.password) providerUrl = provider.href
    } catch {}
    profiles.push({
      id: row.id, url, name: text('name') || row.id, enName: text('enName'), region: text('region'),
      providerName: text('providerName'), providerUrl, note: text('note'), enNote: text('enNote'),
      status: row.status, isDefault: row.isDefault !== false, authMode: row.authMode === 'open' ? 'open' : 'ticket',
      ...officialRelayOptions(row),
      healthStatus: ['online', 'degraded', 'offline'].includes(row.healthStatus) ? row.healthStatus : 'unknown',
      priority: Number.isFinite(row.priority) ? row.priority : 100,
      loadPercent: Math.min(100, Math.max(0, Number(row.loadPercent) || 0)),
      loadLevel: ['low', 'medium', 'high'].includes(row.loadLevel) ? row.loadLevel : 'unknown',
    })
  }
  return profiles
}

function relayMode(status) {
  if (!status?.enabled) return 'off'
  const routes = status.relays?.length ? status.relays : status.relayUrl ? [status] : []
  const custom = routes.some(r => !r.isOfficial)
  return routes.some(r => r.isOfficial) ? custom ? 'mixed' : 'official' : custom ? 'custom' : 'lan'
}

export function selectRelayTargets(saved, configured, live = [], removed = '', official = null) {
  const known = new Set([...(official?.knownOrigins ?? []), ...(official?.cachedCatalog ?? []).map(r => publicOrigin(r.url)),
    ...configured.filter(r => r.isOfficial).map(r => publicOrigin(r.origin))])
  const profiles = new Map(saved.filter(r => !known.has(publicOrigin(r.url))).map(item => [item.url, item]))
  const extra = configured.filter(({ origin, isOfficial }, index) => !isOfficial && !known.has(publicOrigin(origin)) && !profiles.has(origin) && origin !== removed &&
    configured.findIndex((item) => item.origin === origin) === index)
  const current = new Map(live.map((item) => [item.url, item]))
  const candidates = []
  for (const profile of profiles.values()) {
    let target
    try { target = profileTarget(profile) } catch { continue }
    if (!target) continue
    const status = current.get(profile.url)
    const ok = status?.connection === 'online' || (status?.connection !== 'error' && profile.lastStatus === 'ok')
    candidates.push({
      target, ok,
      latency: status?.latencyMs ?? profile.lastLatencyMs ?? Infinity,
      checked: Date.parse(profile.lastCheckedAt) || 0,
    })
  }
  candidates.sort((left, right) => Number(right.ok) - Number(left.ok) || left.latency - right.latency || right.checked - left.checked)
  // Preserve explicitly configured self-hosted routes (including daemon CLI overrides).
  const targets = [...extra, ...candidates.map(entry => entry.target)].slice(0, 4)
  if (!official?.enabled || targets.length >= 4) return targets
  const latency = r => current.get(r.url)?.latencyMs ?? official.latencyById?.[r.id] ?? Infinity
  const limit = targets.length ? Math.min(4, targets.length + 1) : 2
  const available = official.cachedCatalog.filter(r => r.id === official.preferredId ||
    (r.status === 'active' && r.isDefault !== false && r.healthStatus !== 'offline'))
  available.sort((a, b) => Number(b.id === official.preferredId) - Number(a.id === official.preferredId) ||
    latency(a) - latency(b) || a.priority - b.priority)
  for (const r of available) {
    if (targets.some(t => t.origin === r.url)) continue
    targets.push({ origin: r.url, accessKey: null, isOfficial: true, relayId: r.id, authMode: r.authMode, ...officialRelayOptions(r) })
    if (targets.length === limit) break
  }
  return targets
}

function defaultState(saved = {}) {
  return {
    v: 3,
    installId: UUID_V4.test(saved.installId) ? saved.installId : randomUUID(),
    officialRelays: { enabled: true, preferredId: null, cachedCatalog: [], fetchedAt: null, latencyById: {} },
    starPrompt: {
      state: 'pending', firstSeenDay: utcDay(), activeDays: [], completedTurns: 0, pairedDeviceEver: false,
      updatedAt: null, cachedStarCount: null, starCountFetchedAt: null,
    },
    relays: [], // [{ id, name, url, accessKey, region, createdAt, updatedAt, lastLatencyMs, lastCheckedAt, lastStatus, lastError }]
    updatePrefs: {
      channel: 'stable', // 'stable' | 'beta'
      autoCheck: true,
      feedNote: '',
    },
  }
}

const readPrivateJson = file => readPrivateJsonStrict(file, { requireObject: true })

function loadState(saved = {}) {
  const base = defaultState(saved)
  const official = saved.officialRelays
  const star = saved.starPrompt
  return {
    ...base,
    relays: Array.isArray(saved.relays) ? saved.relays : [],
    updatePrefs: { ...base.updatePrefs, ...saved.updatePrefs },
    officialRelays: {
      ...base.officialRelays, ...official,
      knownOrigins: Array.isArray(official?.knownOrigins) ? official.knownOrigins.map(publicOrigin).filter(Boolean) : [],
      cachedCatalog: Array.isArray(official?.cachedCatalog) ? catalogProfiles(official.cachedCatalog) : [],
      latencyById: official?.latencyById ?? {},
    },
    starPrompt: { ...base.starPrompt, ...star, activeDays: Array.isArray(star?.activeDays) ? star.activeDays.slice(-10) : [] },
  }
}

export class AccountAndRelayStore {
  constructor({ homeDir = null, fetchImpl = globalThis.fetch, portalUrl = PROD_PORTAL_SERVER_URL } = {}) {
    this.dir = homeDir || hsocialHome()
    this.filePath = join(this.dir, 'workspace-account.json')
    this.lockPath = `${this.filePath}.lock`
    this.fetchImpl = fetchImpl
    this.portalUrl = portalUrl.replace(/\/+$/, '')
    this.testPortal = isTestPortal(this.portalUrl, this.dir, fetchImpl)
    this.state = defaultState()
    this.ticketCache = new Map()
    this.ticketRequests = new Map()
    this.ticketBackoff = new Map()
  }

  async _ensureLoaded() {
    const parent = await lstat(this.dir).catch(err => {
      if (err.code !== 'ENOENT') throw err
    })
    if (parent && (!parent.isDirectory() || parent.isSymbolicLink())) throw new Error('配置目录禁止符号链接')
    const saved = parent && await readPrivateJson(this.filePath)
    // Serialize first use and v2 migration with all other writers, including the daemon.
    if (saved?.v !== 3 || !UUID_V4.test(saved.installId)) return this._mutate(state => state)
    this.state = loadState(saved)
    return this.state
  }

  async _mutate(fn) {
    await ensureSecurePrivateDir(this.dir)
    return withFileTransaction(this.lockPath, async () => {
      const state = loadState(await readPrivateJson(this.filePath) ?? {})
      const result = await fn(state)
      await writeFileAtomic(this.filePath, `${JSON.stringify(state, null, 2)}\n`)
      this.state = state
      return result
    })
  }

  async getClientTelemetryHeaders(mobileStatus = null, appVersion = '') {
    const { installId } = await this._ensureLoaded()
    const mode = relayMode(mobileStatus)
    const official = mobileStatus?.enabled ? mobileStatus.relays?.filter(r => r.isOfficial && RELAY_ID.test(r.relayId || '')) ?? [] : []
    const primary = official.find(r => r.url === mobileStatus?.relayUrl) ?? official.find(r => r.connection === 'online') ?? official[0]
    return {
      'X-Hsocial-Install': createHash('sha256').update(installId).digest('hex').slice(0, 24),
      'X-Hsocial-Platform': ({ darwin: 'macos', win32: 'windows' })[process.platform] ?? process.platform,
      'X-Hsocial-Arch': process.arch,
      'X-Hsocial-Version': appVersion,
      'X-Hsocial-Relay-Mode': !mobileStatus ? 'none' : ({ lan: 'lan_only', custom: 'self_hosted' })[mode] ?? mode,
      'X-Hsocial-Relay-Id': primary?.relayId ?? '',
    }
  }

  async _portal(path, options = {}) {
    const response = await this.fetchImpl(this.portalUrl + path, {
      method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(6000), ...options,
      ...(this.testPortal && { headers: { ...options.headers, 'X-Hsocial-Test': '1' } }),
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      if (path === '/api/relays/ticket' && [403, 429, 503].includes(response.status)) {
        const blocked = response.status === 403
        const limited = response.status === 429
        const retry = response.headers?.get('retry-after')
        const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
        const base = blocked ? 3600_000 : delay > 0 ? delay : limited ? 60_000 : 30_000
        const retryAfterMs = Math.min(2_147_483_647, base + 1 + Math.floor(Math.random() * 5000))
        const message = blocked ? '此主机已被官方中继封禁，已暂停自动重试' : limited ? '官方中继签票过于频繁，稍后重试' : '官方中继签票服务暂不可用，稍后重试'
        throw Object.assign(new Error(message), { status: response.status, retryAfterMs,
          code: blocked ? 'host_blocked' : limited ? 'rate_limited' : 'ticket_unavailable' })
      }
      return null
    }
    const body = await response.json()
    return body?.ok === false ? null : body?.data ?? body
  }

  async fetchOfficialRelayCatalog({ force = false, mobileStatus = null, appVersion = '' } = {}) {
    let cached = this.state.officialRelays.cachedCatalog
    try {
      const { officialRelays } = await this._ensureLoaded()
      cached = officialRelays.cachedCatalog
      if (!officialRelays.enabled || process.env.HSOCIAL_OFFLINE_TEST === '1') return cached
      if (!force && (this.testPortal || fresh(officialRelays.fetchedAt))) return cached
      const headers = await this.getClientTelemetryHeaders(mobileStatus, appVersion)
      if (!this.state.officialRelays.enabled || process.env.HSOCIAL_OFFLINE_TEST === '1') return cached
      const data = await this._portal('/api/relays/catalog', { headers })
      const rows = Array.isArray(data) ? data : data?.relays
      if (!Array.isArray(rows)) return cached
      const catalog = catalogProfiles(rows)
      if (rows.length && !catalog.length && !rows.every(row => row?.status === 'disabled')) return cached
      return await this._mutate(({ officialRelays: pool }) => {
        pool.knownOrigins = [...new Set([...pool.knownOrigins, ...pool.cachedCatalog.map(r => r.url), ...catalog.map(r => r.url)])]
        pool.cachedCatalog = catalog
        pool.fetchedAt = new Date().toISOString()
        pool.latencyById = Object.fromEntries(catalog.filter(r => Number.isFinite(pool.latencyById[r.id])).map(r => [r.id, pool.latencyById[r.id]]))
        return catalog
      })
    } catch { return cached }
  }

  async requestOfficialRelayTicket({ hostId, relayIds = [], mobileStatus = null, appVersion = '' }) {
    if (process.env.HSOCIAL_OFFLINE_TEST === '1' || !this.state.officialRelays.enabled) return null
    const scope = JSON.stringify([hostId, ...[...new Set(relayIds)].sort()])
    const now = Date.now()
    const backoff = this.ticketBackoff.get(hostId)
    if (backoff?.until > now) throw Object.assign(new Error(backoff.message), { ...backoff, retryAfterMs: backoff.until - now })
    this.ticketBackoff.delete(hostId)
    const cached = this.ticketCache.get(scope)
    if (cached?.grant.expiresAt * 1000 > now + CACHE_MS) return cached.grant
    this.ticketCache.delete(scope)
    if (this.ticketRequests.has(scope)) return this.ticketRequests.get(scope)
    const request = this._issueTicket({ hostId, relayIds, mobileStatus, appVersion }).then(grant => {
      if (grant?.ticket && grant.expiresAt * 1000 > Date.now() + CACHE_MS) this.ticketCache.set(scope, { hostId, grant })
      return grant
    }).catch(error => {
      if (!error?.retryAfterMs) return null
      const { message, code, status, retryAfterMs } = error
      this.ticketBackoff.set(hostId, { message, code, status, until: Date.now() + retryAfterMs })
      if (code === 'host_blocked') {
        for (const [key, cached] of this.ticketCache) if (cached.hostId === hostId) this.ticketCache.delete(key)
      }
      throw error
    }).finally(() => this.ticketRequests.delete(scope))
    this.ticketRequests.set(scope, request)
    return request
  }

  async _issueTicket({ hostId, relayIds, mobileStatus, appVersion }) {
    const headers = await this.getClientTelemetryHeaders(mobileStatus, appVersion)
    if (!this.state.officialRelays.enabled) return null
    const data = await this._portal('/api/relays/ticket', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId, relayIds, installHash: headers['X-Hsocial-Install'], platform: headers['X-Hsocial-Platform'],
        arch: process.arch, appVersion, relayMode: headers['X-Hsocial-Relay-Mode'] }),
    })
    if (data?.ticketEnabled === false) return { ticket: null, expiresAt: null, ttlSec: 0, ticketEnabled: false }
    if (!data?.ticket || typeof data.ticket !== 'string') return null
    return { ticket: data.ticket, expiresAt: data.expiresAt, ttlSec: data.ttlSec, ticketEnabled: true }
  }

  // ==================== Custom Self-Hosted Relay Management ====================

  async listRelays(mobileStatus = null) {
    const { relays, officialRelays: pool } = await this._ensureLoaded()
    const activeUrl = publicOrigin(mobileStatus?.relayUrl)
    const defaultUrl = publicOrigin(mobileStatus?.defaultRelayUrl)
    const relayConn = mobileStatus?.relayConnection || mobileStatus?.connection || 'off'
    const enabled = Boolean(mobileStatus?.enabled)
    const states = new Map((mobileStatus?.relays ?? [{ url: activeUrl, connection: relayConn }]).map((entry) => [entry.url, entry]))

    const items = relays.filter(r => !this.isOfficialRelay(r.url)).map((r) => {
      const state = states.get(r.url)
      let connection = enabled ? state?.connection ?? 'off' : 'off'
      let error = state?.error ?? null
      if (enabled && !state) {
        try { profileTarget(r) } catch {
          connection = 'error'
          error = '中继地址或访问密钥格式不受支持，请检查 HTTPS 和密钥配置'
        }
      }
      const profile = this._sanitizeRelay(r)
      return {
        ...profile, connection, error,
        online: connection === 'online',
        isActive: connection === 'online',
        lastLatencyMs: state?.latencyMs ?? profile.lastLatencyMs,
        lastError: error ?? profile.lastError,
      }
    })

    const officialRelays = pool.cachedCatalog.map(r => {
      const live = states.get(r.url)
      const isActive = enabled && pool.enabled && !!live
      const connection = isActive ? live.connection : 'off'
      const error = isActive ? live.error ?? null : null
      return {
        ...r, isOfficial: true, isPreferred: r.id === pool.preferredId, isActive,
        isConnected: connection === 'online', connection, error, lastError: error,
        lastLatencyMs: (isActive ? live.latencyMs : null) ?? pool.latencyById[r.id] ?? null,
      }
    })
    return {
      activeMode: relayMode(mobileStatus),
      activeRelayUrl: this.isOfficialRelay(activeUrl) ? '' : activeUrl,
      defaultRelayUrl: this.isOfficialRelay(defaultUrl) ? '' : defaultUrl,
      relayConnection: relayConn,
      relays: items,
      officialEnabled: pool.enabled,
      preferredOfficialId: pool.preferredId,
      catalogFetchedAt: pool.fetchedAt,
      officialRelays,
    }
  }

  async syncMobileRelays(mobileLink, { removed, extra, enable = false } = {}) {
    const { relays, officialRelays } = await this._ensureLoaded()
    const configured = [...mobileLink.settings.relays]
    if (extra) {
      const target = parseRelaySetting(extra)
      if (target && !this.isOfficialRelay(target.origin)) {
        target.accessKey ||= configured.find((entry) => entry.origin === target.origin)?.accessKey || null
        configured.unshift(target)
      }
    }
    const targets = selectRelayTargets(relays, configured, mobileLink.status().relays, removed, officialRelays)
    const unchanged = mobileLink.officialEnabled === officialRelays.enabled && mobileLink.preferredOfficialId === officialRelays.preferredId &&
      JSON.stringify(mobileLink.settings.relays) === JSON.stringify(targets)
    mobileLink.officialEnabled = officialRelays.enabled
    mobileLink.preferredOfficialId = officialRelays.preferredId
    const status = unchanged ? mobileLink.status() : await mobileLink.setRelays(targets)
    return enable && !status.enabled ? mobileLink.setEnabled({ enabled: true }) : status
  }

  async _syncList(mobileLink) {
    return this.listRelays(mobileLink ? await this.syncMobileRelays(mobileLink) : null)
  }

  async setOfficialRelaysEnabled(enabled, mobileLink) {
    if (typeof enabled !== 'boolean') throw new Error('中继开关无效')
    await this._mutate(({ officialRelays }) => { officialRelays.enabled = enabled })
    return this._syncList(mobileLink)
  }

  async setOfficialRelayPreferred(id, mobileLink) {
    await this._mutate(({ officialRelays }) => {
      if (id != null && !officialRelays.cachedCatalog.some(r => r.id === id)) throw new Error('未找到官方中继')
      officialRelays.preferredId = id ?? null
    })
    return this._syncList(mobileLink)
  }

  async probeAllRelays(mobileLink) {
    const { relays, officialRelays } = await this._ensureLoaded()
    const measurements = new Map()
    await Promise.all([...new Set([...relays, ...officialRelays.cachedCatalog].map(r => r.url))].map(async url => {
      if (typeof mobileLink?.probeConnectedRelay === 'function') {
        try {
          const latency = await mobileLink.probeConnectedRelay(url)
          if (Number.isFinite(latency) && latency > 0) return measurements.set(url, latency)
        } catch {}
      }
      let ms = null
      try {
        const origin = normalizeOriginUrl(url)
        const start = performance.now()
        const response = await this.fetchImpl(`${origin}/healthz`, {
          method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(5500),
        })
        if (response.ok) ms = Math.max(1, Math.round(performance.now() - start))
        await response.body?.cancel()
        if (ms != null && this.fetchImpl === globalThis.fetch) {
          // Let fetch return the health check connection to its pool before reusing it.
          await setImmediate()
          ms = await probeRelay(origin, this.fetchImpl) ?? ms
        }
      } catch {}
      measurements.set(url, ms)
    }))
    await this._mutate(state => {
      for (const r of state.relays) {
        if (!measurements.has(r.url)) continue
        r.lastCheckedAt = new Date().toISOString()
        r.lastLatencyMs = measurements.get(r.url)
        r.lastStatus = r.lastLatencyMs ? 'ok' : 'error'
        r.lastError = r.lastLatencyMs ? null : '无法连接中继'
      }
      for (const r of state.officialRelays.cachedCatalog) {
        if (measurements.has(r.url)) state.officialRelays.latencyById[r.id] = measurements.get(r.url)
      }
    })
    return this._syncList(mobileLink)
  }

  async recordStarMilestone(action) {
    if (!['turn_completed', 'device_paired', 'open_star', 'mark_starred', 'dismiss', 'touch_day'].includes(action)) {
      throw new Error('无效的 Star 操作')
    }
    const star = await this._mutate(({ starPrompt: s }) => {
      const today = utcDay()
      if (!s.activeDays.includes(today)) s.activeDays = [...s.activeDays, today].slice(-10)
      if (action === 'turn_completed') s.completedTurns++
      if (action === 'device_paired') s.pairedDeviceEver = true
      if (action === 'open_star' || action === 'mark_starred') s.state = 'starred'
      if (action === 'dismiss' && s.state !== 'starred') s.state = 'dismissed'
      if (s.state === 'pending' && (s.completedTurns >= 5 || s.pairedDeviceEver || s.activeDays.length >= 2)) s.state = 'eligible'
      s.updatedAt = new Date().toISOString()
      return s
    })
    return this._starStatus(star)
  }

  _starStatus(s) {
    return {
      state: s.state, eligible: s.state === 'eligible', starCount: s.cachedStarCount,
      repoUrl: 'https://github.com/honestTai/hsocial', completedTurns: s.completedTurns,
      activeDaysCount: s.activeDays.length, pairedDeviceEver: s.pairedDeviceEver,
    }
  }

  async getStarStatus({ fetchCount = true } = {}) {
    let { starPrompt } = await this._ensureLoaded()
    if (fetchCount && !fresh(starPrompt.starCountFetchedAt)) {
      try {
        const data = await this._portal('/api/public/github')
        const count = data?.stars ?? data?.starCount
        if (Number.isSafeInteger(count) && count >= 0) {
          starPrompt = await this._mutate(({ starPrompt: s }) => {
            s.cachedStarCount = count
            s.starCountFetchedAt = new Date().toISOString()
            return s
          })
        }
      } catch {}
    }
    return this._starStatus(starPrompt)
  }

  observeSessionEvent(event) {
    if (event?.channel === 'acp:event' && event.event?.type === 'turn.end' && event.event.payload?.status === 'completed') {
      void this.recordStarMilestone('turn_completed').catch(() => {})
    }
  }

  startRelayRefresh(mobileLink, appVersion, { sync = true } = {}) {
    void this.recordStarMilestone('touch_day').catch(() => {})
    // Both the desktop bridge and the headless daemon start this loop.
    if (this.testPortal) return () => {}
    let stopped = false
    const refresh = async (force) => {
      await this.fetchOfficialRelayCatalog({ force, mobileStatus: mobileLink.status(), appVersion })
      if (!stopped && sync && mobileLink.settings.enabled) await this.syncMobileRelays(mobileLink)
    }
    void refresh(false).catch(() => {})
    const timer = setInterval(() => refresh(true).catch(() => {}), CACHE_MS)
    timer.unref?.()
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }

  relayPolicy(origin) {
    try { origin = relayOrigin(origin) } catch { return null }
    const pool = this.state.officialRelays
    const row = pool.cachedCatalog.find(r => r.url === origin)
    if (row || pool.knownOrigins?.includes(origin)) return { isOfficial: true, ...officialRelayOptions(row ?? {}) }
    return this.state.relays.some(r => publicOrigin(r.url) === origin) ? { isOfficial: false } : null
  }

  isOfficialRelay(origin) {
    return this.relayPolicy(origin)?.isOfficial === true
  }

  async saveRelay({ id = '', name = '', url = '', accessKey = '', clearAccessKey = false, region = '' } = {}, mobileLink) {
    const { origin, accessKey: parsedKey } = splitRelayUrlAndKey(url, accessKey)
    const cleanName = String(name || '').trim().slice(0, 48) || new URL(origin).hostname
    const cleanRegion = String(region || '').trim().slice(0, 32)
    const nowIso = new Date().toISOString()

    let removed
    const saved = await this._mutate((st) => {
      if (st.officialRelays.cachedCatalog.some(r => r.url === origin) || st.officialRelays.knownOrigins.includes(origin) ||
          this.isOfficialRelay(origin) || mobileLink?.relayPolicy?.(origin)?.isOfficial) {
        throw new Error('该地址属于官方免费中继，不能保存为自建私有中继')
      }
      const existingIdx = id ? st.relays.findIndex((r) => r.id === id) : -1
      if (existingIdx >= 0) {
        const cur = st.relays[existingIdx]
        if (cur.url !== origin) {
          if (st.relays.some((entry) => entry.url === origin)) throw new Error('该中继地址已存在')
          removed = cur.url
        }
        const nextKey = clearAccessKey ? null : parsedKey || (!removed && cur.accessKey) || null
        st.relays[existingIdx] = {
          ...cur,
          name: cleanName,
          url: origin,
          region: cleanRegion,
          accessKey: nextKey,
          ...(removed && { lastCheckedAt: null, lastLatencyMs: null, lastStatus: 'untested', lastError: null }),
          updatedAt: nowIso,
        }
        return this._sanitizeRelay(st.relays[existingIdx])
      }
      const dupIdx = st.relays.findIndex((r) => r.url === origin)
      if (dupIdx >= 0) {
        const cur = st.relays[dupIdx]
        st.relays[dupIdx] = {
          ...cur,
          name: cleanName,
          region: cleanRegion || cur.region || '',
          accessKey: clearAccessKey ? null : parsedKey || cur.accessKey || null,
          updatedAt: nowIso,
        }
        return this._sanitizeRelay(st.relays[dupIdx])
      }
      if (st.relays.length >= 20) throw new Error('最多保存 20 个自定义中继服务器')
      const created = {
        id: `relay_${randomUUID().slice(0, 10)}`,
        name: cleanName,
        url: origin,
        region: cleanRegion,
        accessKey: parsedKey,
        lastLatencyMs: null,
        lastCheckedAt: null,
        lastStatus: 'untested',
        lastError: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      }
      st.relays.unshift(created)
      return this._sanitizeRelay(created)
    })
    if (mobileLink) await this.syncMobileRelays(mobileLink, { removed })
    return saved
  }

  async deleteRelay(id, mobileLink) {
    const targetId = String(id || '').trim()
    if (!targetId) throw new Error('缺少中继 ID')
    let removed
    const result = await this._mutate((st) => {
      removed = st.relays.find((entry) => entry.id === targetId)?.url
      const before = st.relays.length
      st.relays = st.relays.filter((r) => r.id !== targetId)
      return { ok: st.relays.length < before, id: targetId }
    })
    if (mobileLink) await this.syncMobileRelays(mobileLink, { removed })
    return result
  }

  /** Bridge-internal helper: returns `origin#key=...` for mobileLink.setEnabled, NEVER returned via RPC. */
  async resolveRelayActivationTarget(id) {
    await this._ensureLoaded()
    const item = this.state.relays.find((r) => r.id === id)
    if (!item) throw new Error('未找到指定的中继服务器配置')
    if (this.isOfficialRelay(item.url)) throw new Error('官方免费中继不能作为自建私有中继启用')
    if (item.accessKey && ACCESS_KEY_RE.test(item.accessKey)) {
      return `${item.url}#key=${item.accessKey}`
    }
    return item.accessKey ? `${item.url}#key=${encodeURIComponent(item.accessKey)}` : item.url
  }

  async testRelay({ id = '', url = '' } = {}) {
    await this._ensureLoaded()
    let targetOrigin = ''
    if (id) {
      const found = this.state.relays.find((r) => r.id === id)
      if (!found) throw new Error('未找到中继配置')
      targetOrigin = found.url
    } else {
      targetOrigin = splitRelayUrlAndKey(url).origin
    }

    const checkedAt = new Date().toISOString()
    const start = Date.now()
    let reachable = false
    let statusCode = null
    let latencyMs = null
    let version = null
    let error = null

    const probeUrls = [`${targetOrigin}/healthz`, `${targetOrigin}/health`, `${targetOrigin}/v1/ping`, targetOrigin]
    for (const probeUrl of probeUrls) {
      try {
        const res = await this.fetchImpl(probeUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(5500),
          headers: { Accept: 'application/json, text/plain, */*' },
        })
        latencyMs = Math.max(1, Date.now() - start)
        statusCode = res.status
        if ((res.status >= 200 && res.status < 400) || res.status === 401 || res.status === 403 || res.status === 426) {
          reachable = true
          try {
            const reader = res.body?.getReader()
            const first = await reader?.read()
            void reader?.cancel().catch(() => {})
            if (first?.value?.length <= 4096) {
              const data = JSON.parse(new TextDecoder().decode(first.value))
              if (typeof data?.version === 'string' && /^\d+\.\d+\.\d+$/.test(data.version)) version = data.version
            }
          } catch {}
          error = null
          break
        }
        error = `HTTP ${res.status}`
        void res.body?.cancel().catch(() => {})
      } catch (err) {
        error = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? '连接超时 (5.5s)' : '无法连接中继'
      }
    }

    if (id) {
      await this._mutate((st) => {
        const found = st.relays.find((r) => r.id === id)
        if (found) {
          found.lastLatencyMs = latencyMs
          found.lastCheckedAt = checkedAt
          found.lastStatus = reachable ? 'ok' : 'error'
          found.lastError = reachable ? null : error
        }
      })
    }

    return {
      ok: reachable,
      reachable,
      url: targetOrigin,
      latencyMs,
      statusCode,
      version,
      checkedAt,
      error: reachable ? null : error,
    }
  }

  _sanitizeRelay(r) {
    const safeText = (value) => String(value || '').replace(/hrk_[A-Za-z0-9_-]+/g, '••••••••')
    return {
      id: r.id,
      name: safeText(r.name),
      url: normalizeOriginUrl(r.url),
      region: safeText(r.region),
      hasAccessKey: Boolean(r.accessKey),
      keyHint: maskSecretHint(r.accessKey),
      lastLatencyMs: typeof r.lastLatencyMs === 'number' ? r.lastLatencyMs : null,
      lastCheckedAt: r.lastCheckedAt || null,
      lastStatus: r.lastStatus || 'untested',
      lastError: safeText(r.lastError) || null,
      createdAt: r.createdAt || null,
      updatedAt: r.updatedAt || null,
    }
  }

  // ==================== Local Update Preferences ====================

  async getUpdatePrefs() {
    await this._ensureLoaded()
    return { ...this.state.updatePrefs }
  }

  async setUpdatePrefs({ channel, autoCheck, feedNote } = {}) {
    return this._mutate((st) => {
      if (channel === 'stable' || channel === 'beta') st.updatePrefs.channel = channel
      if (typeof autoCheck === 'boolean') st.updatePrefs.autoCheck = autoCheck
      if (typeof feedNote === 'string') st.updatePrefs.feedNote = feedNote.trim().slice(0, 120)
      return { ...st.updatePrefs }
    })
  }
}
