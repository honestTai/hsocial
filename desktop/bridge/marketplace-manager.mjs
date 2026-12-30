// 开放插件市场客户端（零硬编码私域列表，直连官方市场源 https://hsocial.app/api/marketplace/catalog）：
// - 开源核心默认零内置社交平台源码，社交自媒体与扩展平台插件、MCP 服务器、技能与工作流均由官方市场按需动态下发；
// - 支持可选自定义市场源 URL（面向企业内网或私有自托管，默认留空即使用官方免费市场）；
// - 支持从市场源按 ID 一键下载 .tgz、校验 SHA-256、安全解压（拒绝符号链接与路径穿越）到 ~/.hsocial/plugins/<id>/；
// - 支持直接从本地 .tgz 插件包或直链 URL 安装（供插件开发者本地调试）；
// - 安装/卸载/启停后立即热加载/热卸载 PLATFORMS & ACTIVE_PLATFORMS，无需重启。
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { withFileTransaction, writeFileAtomic } from '../../dist/core/fsutil.js'
import { writePrivateJson } from './mcp/policy-store.mjs'
import { catalogView, marketEntry } from './mcp/catalog.mjs'
import { sanitizeUrlForPublic, redactMcpText } from './mcp/identity.mjs'
import { hsocialHome, pluginsDir } from '../../dist/core/paths.js'
import { isTestEnvironment, PROD_PORTAL_SERVER_URL } from './portal-traffic.mjs'
import { ensureSecurePrivateDir, readPrivateJsonStrict } from './mobile-link.mjs'
import { activeWorkspacePlatforms, readAppManifest, refreshPluginPlatforms, validateWorkspaceAppManifest } from './workspace-app-manager.mjs'

const publicUrl = url => /^https?:/i.test(url) ? sanitizeUrlForPublic(url) : url
const execFileAsync = promisify(execFile)
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024 // 64 MiB cap
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/

export const OFFICIAL_MARKETPLACE_URL =
  process.env.HSOCIAL_MARKETPLACE_URL || 'https://hsocial.app/api/marketplace/catalog'

export const BUILTIN_OPENSOURCE_PLATFORMS = []

const BUILTIN_SET = new Set(BUILTIN_OPENSOURCE_PLATFORMS.map((p) => p.id))

function cleanStr(raw, max = 300) {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max)
}

function assertNoSymlinksRecursive(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name)
    const st = lstatSync(full)
    if (st.isSymbolicLink() || (!st.isDirectory() && (!st.isFile() || st.nlink !== 1))) {
      throw new Error(`插件压缩包包含非法符号链接：${ent.name}`)
    }
    if (st.isDirectory()) {
      assertNoSymlinksRecursive(full)
    }
  }
}

function resolveDownloadTarget(baseRegistryUrl, rawDownloadUrl) {
  const raw = String(rawDownloadUrl || '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw)) return raw
  if (/^https?:\/\//i.test(baseRegistryUrl || '')) {
    return new URL(raw, baseRegistryUrl).toString()
  }
  if (baseRegistryUrl) {
    const baseDir = baseRegistryUrl.toLowerCase().endsWith('.json')
      ? dirname(baseRegistryUrl)
      : baseRegistryUrl
    return resolve(baseDir, raw)
  }
  return raw
}

function appFields(item) {
  return {
    protocolVersion: item.protocolVersion ?? '1', minHostVersion: item.minHostVersion ?? null,
    sidebar: item.sidebar ?? null, ui: item.ui ?? null, provides: item.provides ?? {},
    permissions: Array.isArray(item.permissions) ? item.permissions : [],
    schedules: Array.isArray(item.schedules) ? item.schedules : [],
  }
}

function normalizeRemoteKind(rawKind) {
  const k = cleanStr(rawKind || 'plugin', 24).toLowerCase()
  if (['workspace-app', 'workspace_app', 'app'].includes(k)) return 'workspace-app'
  if (k === 'platform' || k === 'plugin') return 'plugin'
  if (k === 'mcp' || k === 'skill' || k === 'workflow') return k
  return 'plugin'
}

const HSOCIAL_AUTHOR_RE = /^hsocial(?:\s|$|官方|official|[-_])/i

export function normalizeMarketplaceOrigin(raw) {
  const v = cleanStr(raw || '', 24).toLowerCase()
  if (v === 'hsocial' || v === 'first_party' || v === 'first-party' || v === 'self_official') return 'hsocial'
  if (v === 'vendor' || v === 'third_party' || v === 'third-party' || v === 'official_vendor' || v === 'partner') return 'vendor'
  if (v === 'local' || v === 'project' || v === 'custom' || v === 'self' || v === 'user') return 'local'
  return null
}

export function inferMarketplaceOrigin({ origin, author, enAuthor, builtin = false, fromRemote = false, trusted = false } = {}) {
  if (builtin) return 'hsocial'
  const explicit = normalizeMarketplaceOrigin(origin)
  if (trusted && (explicit === 'hsocial' || (!explicit && [author, enAuthor].some(a => HSOCIAL_AUTHOR_RE.test(cleanStr(a, 80)))))) return 'hsocial'
  if (explicit && explicit !== 'hsocial') return explicit
  return fromRemote ? 'vendor' : 'local'
}

export function compareSemver(a, b) {
  const parse = (v) => {
    const cleaned = String(v || '').trim().replace(/^v/i, '')
    const [main, pre = ''] = cleaned.split('-', 2)
    const nums = main.split('.').map((n) => {
      const parsed = Number.parseInt(n, 10)
      return Number.isFinite(parsed) ? parsed : 0
    })
    while (nums.length < 3) nums.push(0)
    return { nums, pre }
  }
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
    const diff = (pa.nums[i] || 0) - (pb.nums[i] || 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  if (pa.pre === pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  return pa.pre.localeCompare(pb.pre)
}

function hasRemotePluginUpdate(installed, remote) {
  if (!installed || !remote?.downloadUrl) return false
  const remoteVer = cleanStr(remote.version || '', 32)
  const instVer = cleanStr(installed.version || '', 32)
  if (remoteVer && instVer) {
    const cmp = compareSemver(remoteVer, instVer)
    if (cmp > 0) return true
    if (cmp < 0) return false
  }
  const remoteSha = cleanStr(remote.sha256 || '', 128).toLowerCase()
  const instSha = cleanStr(installed.sha256 || '', 128).toLowerCase()
  return Boolean(remoteSha && instSha && remoteSha !== instSha)
}

const WIN_RETRY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
const WIN_RENAME_DELAYS_MS = [50, 100, 150, 250, 350, 500]

async function renameWithRetry(from, to) {
  if (process.platform !== 'win32') return rename(from, to)
  for (let i = 0; ; i++) {
    try {
      return await rename(from, to)
    } catch (err) {
      if (!WIN_RETRY_CODES.has(err?.code) || i >= WIN_RENAME_DELAYS_MS.length) throw err
      await new Promise((resolve) => setTimeout(resolve, WIN_RENAME_DELAYS_MS[i]))
    }
  }
}

const DEFAULT_AUTO_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000 // 6h

export class MarketplaceManager {
  constructor(opts = {}) {
    this.homeDir = opts.homeDir || join(hsocialHome(), 'workbench')
    this.pluginsRoot = opts.pluginsDir || pluginsDir()
    this.officialUrl = cleanStr(opts.officialUrl || OFFICIAL_MARKETPLACE_URL, 600)
    this.autoSync = opts.autoSync !== false
    this.autoUpdate = opts.autoUpdate !== false
    this.autoUpdateIntervalMs =
      typeof opts.autoUpdateIntervalMs === 'number' && Number.isFinite(opts.autoUpdateIntervalMs) && opts.autoUpdateIntervalMs >= 0
        ? opts.autoUpdateIntervalMs
        : DEFAULT_AUTO_UPDATE_INTERVAL_MS
    this.stateFile = join(this.homeDir, 'marketplace.json')
    this.lockFile = join(this.homeDir, 'marketplace.lock')
    this.onBeforeWorkspaceAppReplace = typeof opts.onBeforeWorkspaceAppReplace === 'function' ? opts.onBeforeWorkspaceAppReplace : null
    this.onWorkspaceAppsChanged = typeof opts.onWorkspaceAppsChanged === 'function' ? opts.onWorkspaceAppsChanged : null
    this.onChange = typeof opts.onChange === 'function' ? opts.onChange : null
    this.onAutoUpdate = typeof opts.onAutoUpdate === 'function' ? opts.onAutoUpdate : null
    this.state = {
      customRegistryUrl: '',
      disabledBuiltins: [],
      autoUpdatePlugins: true,
      updatedAt: new Date().toISOString(),
    }
    this.remoteItems = []
    this.registryStatus = 'idle' // 'idle' | 'connected' | 'offline' | 'error'
    this.registryError = null
    this.registryName = 'hsocial 官方市场'
    this.lastSyncAt = null
    this.installedMap = new Map() // id -> manifest
    this.loadErrors = []
    this._installingIds = new Set()
    this._autoUpdatePromise = null
    this._autoUpdateTimer = null
    this._disposed = false
  }

  get effectiveRegistryUrl() {
    return this.state.customRegistryUrl || this.officialUrl
  }

  async init() {
    await this.initLocal()
    await this.startRegistry()
  }

  async initLocal() {
    await ensureSecurePrivateDir(this.homeDir)
    await ensureSecurePrivateDir(this.pluginsRoot)
    const saved = await readPrivateJsonStrict(this.stateFile).catch(() => null)
    if (saved && typeof saved === 'object') {
      const legacyCustom = cleanStr(saved.customRegistryUrl ?? saved.registryUrl ?? '', 600)
      this.state = {
        customRegistryUrl: legacyCustom === this.officialUrl ? '' : legacyCustom,
        disabledBuiltins: Array.isArray(saved.disabledBuiltins)
          ? saved.disabledBuiltins.map((s) => cleanStr(s, 40).toLowerCase()).filter(Boolean)
          : [],
        autoUpdatePlugins: saved.autoUpdatePlugins !== false,
        updatedAt: saved.updatedAt || new Date().toISOString(),
      }
    }
    this.scanInstalledOnDisk()
    const loadRes = await refreshPluginPlatforms(this.pluginsRoot)
    this.loadErrors = loadRes.errors || []
    return loadRes
  }

  async startRegistry() {
    if (URL.parse(this.effectiveRegistryUrl)?.origin === PROD_PORTAL_SERVER_URL && isTestEnvironment(this.homeDir)) return
    if (!this._disposed && this.autoSync && this.effectiveRegistryUrl) {
      await this.refreshRegistry().catch(() => {})
      if (this.autoUpdate && this.state.autoUpdatePlugins && !this._disposed) {
        void this.autoUpdateInstalledPlugins().catch(() => {})
      }
      this._ensureAutoUpdateTimer()
    }
  }

  _ensureAutoUpdateTimer() {
    if (this._disposed || !this.autoUpdate || !this.state.autoUpdatePlugins || this.autoUpdateIntervalMs <= 0) {
      this._clearAutoUpdateTimer()
      return
    }
    if (this._autoUpdateTimer) return
    this._autoUpdateTimer = setInterval(() => {
      if (this._disposed || !this.state.autoUpdatePlugins) return
      void this.autoUpdateInstalledPlugins({ refresh: true }).catch(() => {})
    }, this.autoUpdateIntervalMs)
    this._autoUpdateTimer.unref?.()
  }

  _clearAutoUpdateTimer() {
    if (this._autoUpdateTimer) {
      clearInterval(this._autoUpdateTimer)
      this._autoUpdateTimer = null
    }
  }

  dispose() {
    this._disposed = true
    this._clearAutoUpdateTimer()
  }

  async setAutoUpdatePlugins(enabled) {
    this.state.autoUpdatePlugins = Boolean(enabled)
    await this._persist()
    this._ensureAutoUpdateTimer()
    this._emit()
    if (this.state.autoUpdatePlugins && this.autoUpdate && !this._disposed) {
      void this.autoUpdateInstalledPlugins({ refresh: this.remoteItems.length === 0 }).catch(() => {})
    }
    return this.getSnapshot()
  }

  async autoUpdateInstalledPlugins({ refresh = false } = {}) {
    if (this._disposed || !this.state.autoUpdatePlugins) {
      return { updated: [], failed: [], skipped: true }
    }
    if (this._autoUpdatePromise) return this._autoUpdatePromise

    const run = async () => {
      if (refresh && this.effectiveRegistryUrl) {
        await this.refreshRegistry().catch(() => {})
      }
      if (this._disposed || !this.state.autoUpdatePlugins) {
        return { updated: [], failed: [], skipped: true }
      }
      const { platforms, workspaceApps } = this.getSnapshot()
      const candidates = [...platforms, ...workspaceApps].filter(
        (p) => !p.builtin && p.installed && p.enabled && p.hasRemotePackage && p.updateAvailable && !this._installingIds.has(p.id),
      )
      const updated = []
      const failed = []
      for (const item of candidates) {
        if (this._disposed || !this.state.autoUpdatePlugins) break
        try {
          const res = await this.installPlugin({ id: item.id })
          updated.push({
            id: item.id,
            name: item.name,
            enName: item.enName || item.name,
            previousVersion: res.previousVersion,
            version: res.manifest?.version || item.availableVersion || item.version,
          })
        } catch (err) {
          failed.push({
            id: item.id,
            name: item.name,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
      if (updated.length > 0 && this.onAutoUpdate && !this._disposed) {
        try {
          this.onAutoUpdate({ updated, failed, snapshot: this.getSnapshot() })
        } catch {}
      }
      return { updated, failed, skipped: false }
    }

    this._autoUpdatePromise = run().finally(() => {
      this._autoUpdatePromise = null
    })
    return this._autoUpdatePromise
  }

  async _persist() {
    await ensureSecurePrivateDir(this.homeDir)
    this.state.updatedAt = new Date().toISOString()
    await withFileTransaction(this.lockFile, async () => {
      await writePrivateJson(this.stateFile, this.state)
    })
  }

  _emit() {
    if (!this.onChange) return
    try {
      this.onChange(this.getSnapshot())
    } catch {}
  }

  scanInstalledOnDisk() {
    this.installedMap.clear()
    if (!existsSync(this.pluginsRoot) || !lstatSync(this.pluginsRoot).isDirectory()) return
    let entries
    try {
      entries = readdirSync(this.pluginsRoot, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.isSymbolicLink() || !ent.isDirectory()) continue
      const dir = join(this.pluginsRoot, ent.name)
      const manifestPath = join(dir, 'manifest.json')
      if (!existsSync(manifestPath)) continue
      try {
        if (lstatSync(manifestPath).isSymbolicLink()) continue
        const manifest = readAppManifest(dir)
        if (manifest.kind === 'workspace-app') {
          const app = validateWorkspaceAppManifest(manifest, dir, ent.name)
          const platformIds = activeWorkspacePlatforms(app).map((p) => p.id)
          this.installedMap.set(app.id, { ...app, dir, provides: { ...app.provides, platformIds } })
          continue
        }
        const kind = normalizeRemoteKind(manifest.kind || 'plugin')
        if (kind !== 'plugin') continue
        const id = cleanStr(manifest.id || ent.name, 100).toLowerCase()
        const entry = cleanStr(manifest.entry || 'index.cjs', 120)
        if (!PLUGIN_ID_RE.test(id) || !existsSync(join(dir, entry))) continue
        this.installedMap.set(id, {
          ...manifest,
          id,
          kind: 'plugin',
          entry,
          enabled: manifest.enabled !== false,
          dir,
        })
      } catch {}
    }
  }

  async setRegistryUrl(rawUrl) {
    const cleaned = cleanStr(rawUrl, 600)
    if (cleaned && !/^https?:\/\//i.test(cleaned) && !isAbsolute(cleaned)) {
      throw new Error('市场源地址必须是 https:// / http:// URL 或本机绝对路径')
    }
    if ((cleaned || this.officialUrl) !== this.effectiveRegistryUrl) this.remoteItems = []
    this.state.customRegistryUrl = cleaned === this.officialUrl ? '' : cleaned
    await this._persist()
    return this.refreshRegistry()
  }

  async refreshRegistry() {
    const url = this.effectiveRegistryUrl
    if (!url) {
      this.remoteItems = []
      this.registryStatus = 'offline'
      this.registryError = '未配置市场源地址'
      this._emit()
      return this.getSnapshot()
    }

    try {
      const trusted = url === this.officialUrl && !this.state.customRegistryUrl
      let parsed
      if (/^https?:\/\//i.test(url)) {
        const res = await fetch(url, {
          redirect: trusted ? 'error' : 'follow',
          signal: AbortSignal.timeout(12000),
          headers: { accept: 'application/json' },
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        parsed = await res.json()
      } else {
        const target = url.toLowerCase().endsWith('.json') ? url : join(url, 'marketplace.json')
        if (!existsSync(target)) throw new Error(`找不到市场索引文件：${target}`)
        parsed = JSON.parse(await readFile(target, 'utf8'))
      }

      const rawItems = Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed) ? parsed : null
      if (!rawItems) throw new Error('市场索引格式无法识别（缺少 items 数组）')

      if (url !== this.effectiveRegistryUrl) return this.getSnapshot()
      this.remoteItems = rawItems
        .filter((it) => it && typeof it === 'object' && PLUGIN_ID_RE.test(String(it.id || '').toLowerCase()))
        .map((it) => {
          const kind = normalizeRemoteKind(it.kind)
          const fallbackAuthor = kind === 'mcp' ? '' : (parsed?.name || 'hsocial 官方市场')
          const fallbackEnAuthor = kind === 'mcp' ? '' : (parsed?.name || 'hsocial Marketplace')
          const author = cleanStr(it.author || fallbackAuthor, 60)
          const enAuthor = cleanStr(it.enAuthor || it.author || fallbackEnAuthor, 60)
          const origin = inferMarketplaceOrigin({
            origin: it.origin,
            author,
            enAuthor,
            fromRemote: true, trusted,
          })
          return {
            ...(kind === 'workspace-app' ? appFields(it) : {}),
            id: String(it.id).toLowerCase(),
            kind, trusted,
            origin,
            category: cleanStr(it.category || 'social', 32),
            name: cleanStr(it.name || it.id, 60),
            enName: cleanStr(it.enName || it.name || it.id, 60),
            author: author || (origin === 'hsocial' ? 'hsocial 官方' : 'Official'),
            enAuthor: enAuthor || author || (origin === 'hsocial' ? 'hsocial Official' : 'Official'),
            version: cleanStr(it.version || '1.0.0', 32),
            description: cleanStr(it.description || '', 300),
            enDescription: cleanStr(it.enDescription || it.description || '', 300),
            icon: cleanStr(it.icon || '', 120) || null,
            featured: Boolean(it.featured),
            tags: Array.isArray(it.tags) ? it.tags.map((t) => cleanStr(t, 32)).filter(Boolean).slice(0, 8) : [],
            downloadUrl: resolveDownloadTarget(url, it.downloadUrl || it.archive || ''),
            sha256: cleanStr(it.sha256 || '', 128) || null,
            size: typeof it.size === 'number' ? it.size : null,
            mcpSpec: kind === 'mcp' && it.mcpSpec && typeof it.mcpSpec === 'object' ? it.mcpSpec : null,
            installs: typeof it.installs === 'number' ? it.installs : 0,
          }
        })
      this.registryStatus = 'connected'
      this.registryError = null
      this.registryName = cleanStr(parsed?.name || (this.state.customRegistryUrl ? '自定义市场源' : 'hsocial 官方市场'), 80)
      this.lastSyncAt = new Date().toISOString()
    } catch (err) {
      this.registryStatus = 'offline'
      this.registryError = err instanceof SyntaxError ? '市场索引无法解析' : redactMcpText(err?.message || '更新市场失败')
    }

    this._emit()
    return this.getSnapshot()
  }

  _pingRemoteInstall(pluginId) {
    const base = this.effectiveRegistryUrl
    if (!/^https?:\/\//i.test(base) || !pluginId) return
    try {
      const u = new URL(base)
      if (!u.pathname.endsWith('/api/marketplace/catalog')) return
      const pingUrl = `${u.origin}/api/marketplace/items/${encodeURIComponent(pluginId)}/install-ping`
      fetch(pingUrl, { method: 'POST', signal: AbortSignal.timeout(4000) }).catch(() => {})
    } catch {}
  }

  async installPlugin({ id, packagePath, packageUrl, expectedSha256, forceRefresh } = {}) {
    let sourcePathOrUrl = cleanStr(packagePath || packageUrl || '', 1000)
    let shaExpected = cleanStr(expectedSha256 || '', 128).toLowerCase()
    const targetId = cleanStr(id || '', 100).toLowerCase()
    let fromRemoteCatalog = false
    let matchedRemote = null

    if (!sourcePathOrUrl && targetId) {
      if (forceRefresh || this.remoteItems.length === 0) {
        await this.refreshRegistry()
      }
      const remote = this.remoteItems.find((r) => r.id === targetId)
      if (!remote || !remote.downloadUrl) {
        throw new Error(`市场中未找到插件「${targetId}」的可用安装包，请刷新市场或改用本地 .tgz 安装。`)
      }
      sourcePathOrUrl = remote.downloadUrl
      fromRemoteCatalog = true
      matchedRemote = remote
      if (!shaExpected && remote.sha256) shaExpected = remote.sha256.toLowerCase()
    }

    if (!sourcePathOrUrl) {
      throw new Error('请提供市场插件 ID、下载 URL 或本地 .tgz 插件包路径')
    }

    const installKey = targetId || sourcePathOrUrl
    if (this._installingIds.has(installKey)) {
      throw new Error(`插件「${targetId || '目标包'}」正在安装或更新中，请稍候`)
    }
    this._installingIds.add(installKey)

    const workDir = await mkdtemp(join(tmpdir(), 'hsocial-mkt-install-'))
    const archiveFile = join(workDir, 'plugin.tgz')
    const extractDir = join(workDir, 'extract')
    try {
      await mkdir(extractDir, { recursive: true, mode: 0o700 })

      let archiveBuf
      if (/^https?:\/\//i.test(sourcePathOrUrl)) {
        const res = await fetch(sourcePathOrUrl, { signal: AbortSignal.timeout(45000) })
        if (!res.ok) throw new Error(`下载插件失败：HTTP ${res.status}`)
        const lenHeader = Number(res.headers.get('content-length') || 0)
        if (lenHeader > MAX_ARCHIVE_BYTES) throw new Error('插件包超过 64 MiB 体积上限')
        const chunks = []
        let size = 0
        for await (const chunk of res.body) {
          size += chunk.length
          if (size > MAX_ARCHIVE_BYTES) throw new Error('插件包超过 64 MiB 体积上限')
          chunks.push(chunk)
        }
        archiveBuf = Buffer.concat(chunks)
      } else {
        const absLocal = resolve(sourcePathOrUrl)
        if (!existsSync(absLocal)) throw new Error(`本地插件包不存在：${absLocal}`)
        const st = lstatSync(absLocal)
        if (!st.isFile()) throw new Error('插件包必须是文件（.tgz / .tar.gz）')
        if (st.size > MAX_ARCHIVE_BYTES) throw new Error('插件包超过 64 MiB 体积上限')
        archiveBuf = await readFile(absLocal)
      }

      if (archiveBuf.length > MAX_ARCHIVE_BYTES) throw new Error('插件包超过 64 MiB 体积上限')
      await withFileTransaction(join(workDir, '.archive.lock'), () => writeFileAtomic(archiveFile, archiveBuf, { overwrite: false }))
      const actualSha = createHash('sha256').update(archiveBuf).digest('hex').toLowerCase()
      if (shaExpected && actualSha !== shaExpected) {
        throw new Error(`插件包 SHA-256 校验失败（期望 ${shaExpected.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…）`)
      }

      const { stdout: names } = await execFileAsync('tar', ['-tzf', archiveFile], { timeout: 25000 })
      if (names.split('\n').some((name) => /^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(name))) throw new Error('插件包路径越界')
      const { stdout: listing } = await execFileAsync('tar', ['-tvzf', archiveFile], { timeout: 25000 })
      if (listing.split('\n').some((line) => line && !/^[-d]/.test(line))) throw new Error('插件压缩包包含非法符号链接或特殊文件')
      await execFileAsync('tar', ['-xzf', archiveFile, '-C', extractDir], { timeout: 25000 })
      assertNoSymlinksRecursive(extractDir)

      let payloadRoot = extractDir
      if (!existsSync(join(payloadRoot, 'manifest.json'))) {
        const topEntries = readdirSync(extractDir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.'))
        if (topEntries.length === 1 && topEntries[0].isDirectory() && existsSync(join(extractDir, topEntries[0].name, 'manifest.json'))) {
          payloadRoot = join(extractDir, topEntries[0].name)
        }
      }

      const manifestPath = join(payloadRoot, 'manifest.json')
      if (!existsSync(manifestPath)) {
        throw new Error('插件包缺少 manifest.json')
      }
      const manifest = readAppManifest(payloadRoot)
      const pluginId = cleanStr(manifest.id || targetId, 100).toLowerCase()
      if (!PLUGIN_ID_RE.test(pluginId)) {
        throw new Error(`非法的插件 ID：${pluginId}`)
      }
      if (targetId && pluginId !== targetId) {
        throw new Error(`插件包 ID 不匹配（期望 ${targetId}，实际 ${pluginId}）`)
      }
      const isApp = manifest.kind === 'workspace-app'
      const kind = isApp ? 'workspace-app' : 'plugin'
      if ((matchedRemote && matchedRemote.kind !== kind) || (!isApp && manifest.kind && !['plugin', 'platform'].includes(manifest.kind))) {
        throw new Error('插件类型不匹配')
      }
      const entryRel = cleanStr(manifest.entry || 'index.cjs', 120)
      if (isApp) {
        validateWorkspaceAppManifest(manifest, payloadRoot, pluginId)
        if (fromRemoteCatalog && (!matchedRemote.sha256 || matchedRemote.sha256.toLowerCase() !== actualSha)) throw new Error('市场插件缺少有效的 SHA-256 校验值')
      } else if (!entryRel || entryRel.includes('..') || isAbsolute(entryRel) || !existsSync(join(payloadRoot, entryRel))) {
        throw new Error(`插件包入口文件无效或缺失：${entryRel}`)
      }

      const resolvedOrigin = matchedRemote?.origin || inferMarketplaceOrigin({
        origin: manifest.origin,
        author: manifest.author,
        enAuthor: manifest.enAuthor,
        fromRemote: fromRemoteCatalog,
        sourceUrl: /^https?:\/\//i.test(sourcePathOrUrl) ? sourcePathOrUrl : '',
      })
      return await this._mutatePlugins(async () => {
        this.scanInstalledOnDisk()
        const installedManifest = {
          ...manifest,
          id: pluginId,
          kind,
          ...(!isApp && { origin: resolvedOrigin, entry: entryRel }),
          enabled: isApp ? this.installedMap.get(pluginId)?.enabled ?? manifest.enabled !== false : true,
          sha256: actualSha,
          installedAt: new Date().toISOString(),
          sourceUrl: /^https?:\/\//i.test(sourcePathOrUrl) ? new URL(sourcePathOrUrl).origin + new URL(sourcePathOrUrl).pathname : undefined,
        }
        await writePrivateJson(manifestPath, installedManifest)

        const destDir = join(this.pluginsRoot, pluginId)
        const prevInstalled = this.installedMap.get(pluginId) || null
        const wasInstalled = existsSync(destDir)
        if (wasInstalled && (!prevInstalled || prevInstalled.kind !== kind || !lstatSync(destDir).isDirectory())) {
          throw new Error('目标目录不属于该类型的已安装插件')
        }
        await this._replacePlugin(pluginId, payloadRoot, isApp)

        if (fromRemoteCatalog && !wasInstalled) {
          this._pingRemoteInstall(pluginId)
        }

        this._emit()
        return {
          ok: true,
          pluginId,
          updated: wasInstalled,
          previousVersion: prevInstalled?.version || null,
          manifest: installedManifest,
          snapshot: this.getSnapshot(),
        }
      })
    } finally {
      this._installingIds.delete(installKey)
      rmSync(workDir, { recursive: true, force: true })
    }
  }

  async _mutatePlugins(operation) {
    await ensureSecurePrivateDir(this.pluginsRoot)
    return withFileTransaction(join(this.pluginsRoot, '.marketplace.lock'), operation)
  }

  async _reload(pluginId, isApp) {
    this.scanInstalledOnDisk()
    if (isApp && existsSync(join(this.pluginsRoot, pluginId)) && !this.installedMap.has(pluginId)) throw new Error('应用加载失败')
    const summary = await refreshPluginPlatforms(this.pluginsRoot)
    this.loadErrors = summary.errors
    if (!this.loadErrors.some((e) => e.id === pluginId) && isApp && this.onWorkspaceAppsChanged) {
      const result = await this.onWorkspaceAppsChanged(summary, pluginId)
      this.loadErrors = [...this.loadErrors, ...(result?.loadErrors || [])]
    }
    const failure = this.loadErrors.find((e) => e.id === pluginId)
    if (failure) throw new Error(failure.error)
  }

  // Stage on the destination volume. Hidden staging/backup directories are never scanned.
  async _replacePlugin(pluginId, payload, isApp) {
    const dest = join(this.pluginsRoot, pluginId)
    const staging = await mkdtemp(join(this.pluginsRoot, '.install-'))
    const backup = join(staging, 'previous')
    const next = join(staging, 'next')
    const wasInstalled = existsSync(dest)
    let keepBackup = false
    let release = null
    try {
      if (payload) await cp(payload, next, { recursive: true })
      if (isApp && wasInstalled && this.onBeforeWorkspaceAppReplace) {
        release = await this.onBeforeWorkspaceAppReplace(pluginId)
      }
      if (wasInstalled) await renameWithRetry(dest, backup)
      try {
        if (payload) await renameWithRetry(next, dest)
        await this._reload(pluginId, isApp)
      } catch {
        keepBackup = wasInstalled
        if (payload && existsSync(dest)) await renameWithRetry(dest, next)
        if (existsSync(backup)) await renameWithRetry(backup, dest)
        await this._reload(pluginId, isApp).catch(() => {})
        throw new Error(wasInstalled ? '插件更新后加载失败，已回滚至旧版本' : '插件安装后加载失败，已回滚')
      }
    } finally {
      try { release?.() } catch {}
      if (!keepBackup || !existsSync(backup)) await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }

  async uninstallPlugin(rawId) {
    const pluginId = cleanStr(rawId, 100).toLowerCase()
    if (!PLUGIN_ID_RE.test(pluginId)) throw new Error('非法的插件 ID')
    if (BUILTIN_SET.has(pluginId)) throw new Error('内置开源平台不可卸载，可通过开关停用')
    return this._mutatePlugins(async () => {
      this.scanInstalledOnDisk()
      const installed = this.installedMap.get(pluginId)
      if (installed) await this._replacePlugin(pluginId, null, installed.kind === 'workspace-app')
      this._emit()
      return { ok: true, pluginId, snapshot: this.getSnapshot() }
    })
  }

  async togglePlatform(rawId, enabled) {
    const pluginId = cleanStr(rawId, 100).toLowerCase()
    const nextEnabled = Boolean(enabled)
    if (BUILTIN_SET.has(pluginId)) {
      const set = new Set(this.state.disabledBuiltins)
      if (nextEnabled) set.delete(pluginId)
      else set.add(pluginId)
      this.state.disabledBuiltins = [...set]
      await this._persist()
      this._emit()
      return { ok: true, pluginId, enabled: nextEnabled, snapshot: this.getSnapshot() }
    }

    return this._mutatePlugins(async () => {
      this.scanInstalledOnDisk()
      const installed = this.installedMap.get(pluginId)
      if (!installed) throw new Error(`插件「${pluginId}」尚未安装`)
      const manifestPath = join(installed.dir, 'manifest.json')
      const previous = readAppManifest(installed.dir)
      const isApp = installed.kind === 'workspace-app'
      await writePrivateJson(manifestPath, { ...previous, enabled: nextEnabled })
      try {
        await this._reload(pluginId, isApp)
      } catch {
        await writePrivateJson(manifestPath, previous)
        await this._reload(pluginId, isApp).catch(() => {})
        throw new Error('插件启停失败，已回滚')
      }
      this._emit()
      return { ok: true, pluginId, enabled: nextEnabled, snapshot: this.getSnapshot() }
    })
  }

  getSnapshot() {
    this.scanInstalledOnDisk()
    const disabledBuiltins = new Set(this.state.disabledBuiltins)

    const platforms = []
    const workspaceApps = []
    const seen = new Set()

    for (const bp of BUILTIN_OPENSOURCE_PLATFORMS) {
      seen.add(bp.id)
      platforms.push({
        ...bp,
        origin: 'hsocial',
        installed: true,
        enabled: !disabledBuiltins.has(bp.id),
        hasRemotePackage: false,
      })
    }

    for (const remote of this.remoteItems) {
      if (!['plugin', 'workspace-app'].includes(remote.kind) || seen.has(remote.id)) continue
      if (this.installedMap.has(remote.id) && this.installedMap.get(remote.id).kind !== remote.kind) continue
      seen.add(remote.id)
      const installed = this.installedMap.get(remote.id)
      const updateAvailable = hasRemotePluginUpdate(installed, remote)
      const list = remote.kind === 'workspace-app' ? workspaceApps : platforms
      list.push({
        ...remote,
        ...(installed?.kind === 'workspace-app' && appFields(installed)),
        ...(updateAvailable && remote.kind === 'workspace-app' && { availablePermissions: remote.permissions }),
        builtin: false,
        version: installed?.version || remote.version || null,
        installedVersion: installed?.version || null,
        availableVersion: remote.version || null,
        installedSha256: installed?.sha256 || null,
        updateAvailable,
        installed: Boolean(installed),
        enabled: installed ? installed.enabled !== false : false,
        installedAt: installed?.installedAt || null,
        hasRemotePackage: Boolean(remote.downloadUrl),
      })
    }

    for (const [id, installed] of this.installedMap.entries()) {
      if (seen.has(id)) continue
      seen.add(id)
      const origin = inferMarketplaceOrigin({
        origin: installed.origin,
        author: installed.author,
        enAuthor: installed.enAuthor,
        fromRemote: false,
        sourceUrl: installed.sourceUrl || '',
      })
      const list = installed.kind === 'workspace-app' ? workspaceApps : platforms
      list.push({
        id,
        kind: installed.kind,
        ...(installed.kind === 'workspace-app' && appFields(installed)),
        origin,
        category: cleanStr(installed.category || 'social', 32),
        builtin: false,
        name: installed.name || id,
        enName: installed.enName || installed.name || id,
        author: installed.author || '本地插件',
        enAuthor: installed.enAuthor || installed.author || 'Local Plugin',
        version: installed.version || '1.0.0',
        installedVersion: installed.version || '1.0.0',
        availableVersion: null,
        installedSha256: installed.sha256 || null,
        updateAvailable: false,
        description: installed.description || '',
        enDescription: installed.enDescription || installed.description || '',
        icon: installed.icon || null,
        featured: false,
        tags: Array.isArray(installed.tags) ? installed.tags : [],
        installed: true,
        enabled: installed.enabled !== false,
        installedAt: installed.installedAt || null,
        hasRemotePackage: false,
        size: null,
        installs: 0,
      })
    }

    const catalog = this.remoteItems.filter((item) => item.kind !== 'workspace-app').map((remote) => {
      const template = marketEntry(remote)
      const view = template && catalogView(template)
      const installed = remote.kind === 'plugin' && this.installedMap.get(remote.id)?.kind === 'plugin' ? this.installedMap.get(remote.id) : null
      return {
        ...remote,
        ...(remote.kind === 'mcp' && { mcpSpec: view ? { transport: view.transport, requiredEnvKeys: view.requiredEnvKeys } : null,
          ...(view && { name: view.name, description: view.description, author: view.author }) }),
        downloadUrl: /^https?:/i.test(remote.downloadUrl) ? sanitizeUrlForPublic(remote.downloadUrl) : remote.downloadUrl,
        builtin: BUILTIN_SET.has(remote.id),
        installed: BUILTIN_SET.has(remote.id) || Boolean(installed),
        enabled: BUILTIN_SET.has(remote.id)
          ? !disabledBuiltins.has(remote.id)
          : installed
            ? installed.enabled !== false
            : false,
        installedVersion: installed?.version || null,
        installedSha256: installed?.sha256 || null,
        updateAvailable: remote.kind === 'plugin' ? hasRemotePluginUpdate(installed, remote) : false,
        installedAt: installed?.installedAt || null,
        hasRemotePackage: Boolean(remote.downloadUrl),
      }
    })

    catalog.push(...workspaceApps)
    const updatablePluginCount = [...platforms, ...workspaceApps].filter((p) => p.updateAvailable).length

    return {
      officialRegistryUrl: publicUrl(this.officialUrl),
      customRegistryUrl: publicUrl(this.state.customRegistryUrl),
      registryUrl: publicUrl(this.effectiveRegistryUrl),
      registryStatus: this.registryStatus,
      registryError: this.registryError,
      registryName: this.registryName,
      lastSyncAt: this.lastSyncAt,
      autoUpdatePlugins: Boolean(this.state.autoUpdatePlugins),
      installedExternalCount: this.installedMap.size,
      updatablePluginCount,
      catalog,
      platforms,
      workspaceApps,
      loadErrors: this.loadErrors,
      updatedAt: this.state.updatedAt,
    }
  }
}
