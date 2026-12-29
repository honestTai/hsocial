import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, lstatSync, openSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { HsocialError } from '../../dist/core/errors.js'
import { withFileTransaction, writeFileAtomic } from '../../dist/core/fsutil.js'
import { inspectAuthHealth } from '../../dist/core/health.js'
import { redact } from '../../dist/core/log.js'
import { hsocialHome, packageJson } from '../../dist/core/paths.js'
import { READ_ACTIONS } from '../../dist/core/vocab.js'
import { workspaceProvidesPlatform } from '../../dist/platforms/index.js'
import { withWorkspaceAppValidator } from '../../dist/platforms/plugin-loader.js'
import { classifyPreviewExtension } from './file-preview.mjs'
import { ensureSecurePrivateDir, readPrivateJsonStrict } from './mobile-link.mjs'
import { ACTIVE_PLATFORMS, findActivePlatform, refreshActivePlatforms } from './pack-filter.mjs'
import { commandOptions, isCommandWrite, needsCommandConfirmation } from './platform-command.mjs'
import { projectScheduleJobForGrant } from './remote-manage.mjs'
import { normalizeTrigger } from './schedule-expr.mjs'
import { projectPublicItem, publicText, scoreAndRankItems } from './structured-data.mjs'
import { buildSdkScript, checkedAppPath, injectSdkIntoHtml, MAX_UI_BYTES, MIME_TYPES, publicAsset, readAppFile, SDK, validAssetPath, WorkspaceAppServer } from './workspace-app-server.mjs'

const ID = /^[a-z0-9][a-z0-9_-]{0,40}$/
const JOB_ID = /^sch_[a-zA-Z0-9_-]{4,48}$/
const MAX_STORAGE = 4 * 1024 * 1024
const publicCommandErrors = new Set(['CONFIRM_REQUIRED', 'USAGE', 'AUTH_REQUIRED', 'AUTH_EXPIRED', 'UNSUPPORTED', 'RATE_LIMITED', 'NOT_FOUND', 'NETWORK', 'RISK_CONTROL'])
const grants = new Set(['readonly', 'confirm_writes', 'full'])

function hashInput(input) {
  // Canonicalize object keys recursively while preserving array order.
  const json = JSON.stringify(input, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
  return createHash('sha256').update(json).digest('hex')
}
const forbidden = () => new HsocialError('FORBIDDEN', '插件未启用或没有此权限')
const invalid = () => new HsocialError('USAGE', '工作台插件参数无效')
const unavailable = () => new HsocialError('UNSUPPORTED', '此主机不支持该能力')
const permissions = {
  'platforms.list': 'platforms.read', 'platforms.health': 'platforms.read', 'platforms.capture': 'browser.capture',
  'schedules.list': 'schedules.manage', 'schedules.upsert': 'schedules.manage', 'schedules.toggle': 'schedules.manage',
  'schedules.runNow': 'schedules.manage', 'schedules.openInHost': 'schedules.manage',
  'datasets.query': 'datasets.read', 'datasets.score': 'datasets.read', 'datasets.append': 'datasets.write',
  'agents.launchSession': 'agents.launch', 'media.grantStreamUrl': 'media.stream',
  'storage.get': 'storage.private', 'storage.set': 'storage.private', 'storage.delete': 'storage.private',
  'service.call': 'service.spawn',
}

// The Linux runtime ships without docs/. Keep this schema standalone and strict at every level.
const text = (max) => z.string().max(max)
const required = (max) => text(max).refine((s) => s.trim().length > 0)
const path = text(120).regex(/^(?!.*\.\.)(?!\/)[a-zA-Z0-9._/-]+$/)
const script = path.regex(/\.(?:mjs|cjs|js)$/)
const permission = z.enum(['readonly', 'confirm_writes'])
const timezone = text(64).optional()
const schedule = z.strictObject({
  id: z.string().regex(JOB_ID), name: required(64), description: text(240).default(''),
  defaultEnabled: z.boolean().default(false), preferredHost: z.enum(['local', 'linux_or_local']).default('local'), permission,
  trigger: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('cron'), expr: text(64).min(5), timezone }),
    z.strictObject({ kind: z.literal('interval'), everyMinutes: z.int().min(1).max(1440), timezone }),
    z.strictObject({ kind: z.literal('once'), runAt: text(48).min(10), timezone }),
  ]),
  executor: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('shell_command'), command: required(2000),
      escalate: z.strictObject({
        onNonZeroExit: z.boolean().default(true), matchRegex: text(240).optional(), agentPrompt: required(4000),
        permissionMode: permission.default('readonly'),
      }).optional(),
    }),
    z.strictObject({
      kind: z.literal('agent_session'), prompt: required(8000), mcpServerIds: z.array(text(64)).max(32).optional(),
      sessionPolicy: z.enum(['isolated', 'reuse_dedicated', 'append_session']).default('isolated'),
    }),
  ]),
})
const manifestV1 = z.strictObject({
  $schema: text(256).optional(), id: z.string().regex(ID), kind: z.literal('workspace-app'), protocolVersion: z.literal('1'),
  name: required(60), enName: required(60).optional(), version: text(32).regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/),
  minHostVersion: text(32).regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/).optional(),
  author: text(60).optional(), enAuthor: text(60).optional(), description: text(300).optional(), enDescription: text(300).optional(),
  homepage: z.url().max(300).optional(), enabled: z.boolean().default(true),
  sidebar: z.strictObject({
    label: required(24), enLabel: required(24).optional(), icon: z.string().regex(/^[a-z0-9-]{1,32}$/),
    order: z.int().min(0).max(1000).default(100), badgeKey: z.string().regex(/^[a-z0-9_-]{1,32}$/).optional(),
  }).optional(),
  ui: z.strictObject({
    entry: path.regex(/\.html$/), themeTokens: z.boolean().default(true), retention: z.enum(['unmount', 'keep-alive']).default('unmount'),
  }).optional(),
  provides: z.strictObject({
    platformsDir: path.optional(), skillsDir: path.optional(),
    mcp: z.strictObject({ id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,48}$/), entry: script, transport: z.literal('stdio').default('stdio') }).optional(),
    service: z.strictObject({ entry: script, idleTimeoutSec: z.int().min(30).max(86400).default(600) }).optional(),
  }).default({}),
  schedules: z.array(schedule).max(20).default([]),
  permissions: z.array(z.enum([...new Set([...Object.values(permissions), 'platforms.write_confirm'])])).refine((p) => new Set(p).size === p.length),
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(), installedAt: z.iso.datetime({ offset: true }).optional(), sourceUrl: text(1000).optional(),
})

export function readAppManifest(dir) {
  const file = checkedAppPath(dir, 'manifest.json')
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { return JSON.parse(readFileSync(fd, 'utf8')) } finally { closeSync(fd) }
}

function checkTree(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, item.name)
    if (item.isDirectory()) checkTree(file)
    else if (!item.isFile() || lstatSync(file).nlink !== 1) throw new Error('插件包含非法链接或特殊文件')
  }
}

export function validateWorkspaceAppManifest(raw, dir, expectedId = basename(dir)) {
  const parsed = manifestV1.safeParse(raw)
  if (!parsed.success) throw new Error(`工作台插件清单字段无效 ${parsed.error.issues[0].path.join('.')}`)
  const app = parsed.data
  // Fields exposed through the paired descriptor must not contain credentials.
  if (JSON.stringify(redact(app.schedules)) !== JSON.stringify(app.schedules)) throw invalid()
  if (app.id !== expectedId || (app.ui && !app.sidebar) || !lstatSync(dir).isDirectory()) throw invalid()
  const { platformsDir, mcp, skillsDir, service } = app.provides
  checkTree(dir)
  for (const sub of [platformsDir, skillsDir]) if (sub) checkedAppPath(dir, sub, true)
  for (const spec of [app.ui, mcp, service]) if (spec) checkedAppPath(dir, spec.entry)
  const ids = new Set()
  for (const job of app.schedules) {
    if (ids.has(job.id) || !app.permissions.includes('schedules.manage')) throw invalid()
    ids.add(job.id)
    try {
      normalizeTrigger(job.trigger)
      if (job.executor.escalate?.matchRegex) new RegExp(job.executor.escalate.matchRegex, 'i')
    } catch { throw invalid() }
  }
  return app
}

export function refreshPluginPlatforms(root) {
  return withWorkspaceAppValidator(validateWorkspaceAppManifest, () => refreshActivePlatforms(root))
}

export function activeWorkspacePlatforms(app) {
  if (!app.enabled || !app.provides.platformsDir) return []
  return ACTIVE_PLATFORMS.filter((p) => workspaceProvidesPlatform(app.id, p.id))
}

function descriptor(app, platformIds) {
  const { id, kind, protocolVersion, name, version, enabled, sidebar, ui, provides, permissions, schedules } = app
  return {
    id, kind, protocolVersion, name, enName: app.enName ?? name, version, minHostVersion: app.minHostVersion ?? null,
    description: app.description ?? '', enDescription: app.enDescription ?? app.description ?? '',
    author: app.author ?? '', enAuthor: app.enAuthor ?? app.author ?? '', enabled, installedAt: app.installedAt ?? null,
    sidebar: sidebar ? { ...sidebar, enLabel: sidebar.enLabel ?? sidebar.label, badgeKey: sidebar.badgeKey ?? null } : null,
    ui: ui ?? null,
    provides: {
      platformsDir: provides.platformsDir ?? null, platformIds, mcp: provides.mcp ?? null,
      skillsDir: provides.skillsDir ?? null, service: provides.service ?? null,
    },
    permissions, schedules,
  }
}

// A worker owns one newline-delimited JSON-RPC connection. Never relay stderr or raw worker errors.
class ServiceWorker {
  constructor(dir, spec, onClose) {
    const entry = checkedAppPath(dir, spec.entry)
    const env = Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG']
      .filter((key) => process.env[key]).map((key) => [key, process.env[key]]))
    // On Windows, using the plugin directory as cwd locks that folder (and any grandchild
    // processes inherit the lock), causing EBUSY on hot update/uninstall. Keep POSIX cwd=dir.
    const cwd = process.platform === 'win32' ? tmpdir() : dir
    this.child = spawn(process.execPath, [entry], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    this.exited = new Promise((resolve) => {
      const done = () => resolve()
      this.child.once('exit', done)
      this.child.once('close', done)
      this.child.once('error', done)
    })
    this.onClose = onClose
    this.idleMs = spec.idleTimeoutSec * 1000
    this.pending = new Map()
    this.sequence = 0
    this.timeouts = 0
    let buffer = ''
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk) => {
      buffer += chunk
      if (buffer.length > MAX_STORAGE) return this.close()
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        if (!line.trim()) continue
        let reply
        try { reply = JSON.parse(line) } catch { return this.close() }
        if (reply?.jsonrpc !== '2.0') return this.close()
        const request = this.pending.get(reply.id)
        if (!request) continue
        this.timeouts = 0
        this.pending.delete(reply.id)
        clearTimeout(request.timer)
        if (reply.error) request.reject(unavailable())
        else {
          try { request.resolve(redact(reply.result)) } catch { request.reject(invalid()) }
        }
        if (!this.pending.size) this.timer = setTimeout(() => this.close(), this.idleMs).unref()
      }
    })
    for (const stream of [this.child, this.child.stdin, this.child.stdout]) stream.on('error', () => this.close())
    this.child.once('exit', () => this.close())
    this.timer = setTimeout(() => this.close(), this.idleMs).unref()
  }

  call(method, params = {}) {
    if (this.closed || this.pending.size >= 32) throw unavailable()
    const id = String(++this.sequence)
    const request = JSON.stringify({ jsonrpc: '2.0', id, method, params })
    if (Buffer.byteLength(request) > MAX_STORAGE) throw invalid()
    clearTimeout(this.timer)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        reject(unavailable())
        if (++this.timeouts >= 2) this.close()
        else if (!this.pending.size) this.timer = setTimeout(() => this.close(), this.idleMs).unref()
      }, 60000).unref()
      this.pending.set(id, { resolve, reject, timer })
      this.child.stdin.write(request + '\n')
    })
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer)
      reject(unavailable())
    }
    this.pending.clear()
    this.child.stdin.destroy()
    if (this.child.exitCode === null && !this.child.signalCode) this.child.kill('SIGKILL')
    this.onClose()
  }

  async closeAndWait(timeoutMs = 3000) {
    this.close()
    if (this.child.exitCode !== null || this.child.signalCode !== null) return
    let timer
    try {
      await Promise.race([
        this.exited,
        new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs).unref() }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}

function describePlatform(p) {
  const commands = [...(p.endpoints[p.defaultEndpoint]?.commands?.values?.() ?? [])].map((c) => ({
    key: c.key, resource: c.resource, action: c.action, status: c.status, summary: publicText(c.summary),
    isWrite: isCommandWrite(c), requiresConfirm: isCommandWrite(c) || Boolean(c.confirm),
  }))
  const available = (key) => commands.some((c) => c.key === key && c.status === 'implemented')
  return {
    id: p.id, name: p.name, aliases: p.aliases, defaultEndpoint: p.defaultEndpoint, commands,
    capabilities: { hot: available('keyword hot'), search: available('item search'), detail: available('item get'), comments: available('comment list') },
  }
}

export class WorkspaceAppManager {
  constructor(opts = {}) {
    this.root = opts.pluginsDir ?? opts.pluginsRoot ?? join(opts.homeDir ?? hsocialHome(), 'plugins')
    this.home = opts.homeDir ?? dirname(this.root)
    this.hostVersion = opts.hostVersion ?? packageJson().version
    this.workbench = opts.workbenchManager
    this.scheduler = opts.schedulerService
    this.marketplace = opts.marketplaceManager
    this.store = opts.dashboardStore
    this.media = opts.mediaServer
    this.invoke = opts.invokePlatform ?? opts.runCommand
    this.health = opts.inspectAuthHealth ?? inspectAuthHealth
    this.emitEvent = opts.emitEvent ?? (() => {})
    this.ui = opts.uiEnabled === false ? null : opts.uiServer ?? new WorkspaceAppServer()
    this.apps = new Map()
    this.generations = new Map()
    this.confirmations = new Map()
    this.workers = new Map()
    this.stoppingWorkers = new Map()
    this.replacing = new Set()
    this.loadErrors = []
    this.queue = Promise.resolve()
    this.disposed = false
    if (this.marketplace && !this.marketplace.onBeforeWorkspaceAppReplace) {
      this.marketplace.onBeforeWorkspaceAppReplace = (id) => this.prepareForReplace(id)
    }
    // Scheduler startup may recover due jobs before the initial disk scan finishes.
    if (this.scheduler) this.scheduler.canRunSourcePlugin = (id) => {
      const app = this.apps.get(id)
      return Boolean(!this.disposed && app?.enabled && app.permissions.includes('schedules.manage'))
    }
  }

  list(ctx = {}) {
    const result = structuredClone({ apps: [...this.apps.values()], loadErrors: this.loadErrors })
    // Templates can carry the same private commands as the registered jobs.
    if (ctx.remote && ctx.permissionCeiling !== 'full') {
      for (const app of result.apps) {
        for (const job of app.schedules) job.executor = projectScheduleJobForGrant(job, ctx.permissionCeiling).executor
      }
    }
    return result
  }
  getApp(id) { return structuredClone(this.apps.get(id) ?? null) }

  sync(platformSummary, changedId) {
    const task = this.queue.then(() => this._sync(platformSummary, changedId))
    this.queue = task.catch(() => {})
    return task
  }

  async _sync(platformSummary, changedId) {
    if (this.disposed) throw unavailable()
    await ensureSecurePrivateDir(this.root)
    const summary = platformSummary ?? await refreshPluginPlatforms(this.root)
    const apps = new Map()
    const errors = []
    for (const item of readdirSync(this.root, { withFileTypes: true })) {
      const id = item.name
      if (id.startsWith('.') || (!item.isDirectory() && !item.isSymbolicLink())) continue
      try {
        const dir = checkedAppPath(this.root, id, true)
        const raw = readAppManifest(dir)
        if (raw.kind !== 'workspace-app') continue
        const app = validateWorkspaceAppManifest(raw, dir, id)
        const ids = activeWorkspacePlatforms(app).map((p) => p.id)
        apps.set(id, descriptor(app, ids))
        for (const failure of summary.errors.filter((e) => e.id === id)) errors.push(failure)
      } catch {
        errors.push({ id, error: '工作台插件清单或文件无效' })
      }
    }
    if (this.disposed) throw unavailable()
    for (const [id, previous] of this.apps) {
      const current = apps.get(id)
      if (!current?.enabled || JSON.stringify(current) !== JSON.stringify(previous) || id === changedId) {
        this.generations.delete(id)
        for (const [token, record] of this.confirmations) if (record.pluginId === id) this.confirmations.delete(token)
        this.ui?.revoke(id)
        this._stopWorker(id)
      }
    }
    for (const id of apps.keys()) if (!this.generations.has(id)) this.generations.set(id, Symbol())
    this.apps = apps
    this.loadErrors = errors
    if (this.scheduler) {
      for (const job of this.scheduler.listJobs()) {
        const app = apps.get(job.sourcePlugin)
        if (job.sourcePlugin && job.enabled && (!app?.enabled || !app.permissions.includes('schedules.manage'))) {
          await this.scheduler.toggleJob(job.id, false)
        }
      }
      for (const app of apps.values()) {
        if (!app.enabled || errors.some((e) => e.id === app.id)) continue
        const created = []
        try {
          for (const template of app.schedules) {
            const existing = this.scheduler.getJob(template.id)
            if (existing) {
              if (existing.sourcePlugin !== app.id) throw forbidden()
              continue
            }
            const job = await this.scheduler.saveJob({
              ...template, enabled: template.defaultEnabled, permissionMode: template.permission, sourcePlugin: app.id,
            })
            created.push(job.id)
          }
        } catch {
          for (const id of created) await this.scheduler.deleteJob(id)
          errors.push({ id: app.id, error: '插件定时任务注册失败' })
        }
      }
    }
    if (this.disposed) throw unavailable()
    await this.workbench?.syncWorkspaceApps(this)
    if (changedId) this.replacing.delete(changedId)
    const result = this.list()
    this.emitEvent({ channel: 'workspaceApps:changed', ...result })
    return result
  }

  _stopWorker(id) {
    const worker = this.workers.get(id)
    if (!worker) return null
    let set = this.stoppingWorkers.get(id)
    if (!set) {
      set = new Set()
      this.stoppingWorkers.set(id, set)
    }
    const done = worker.exited.finally(() => {
      set.delete(done)
      if (!set.size) this.stoppingWorkers.delete(id)
    })
    set.add(done)
    worker.close()
    return worker
  }

  async prepareForReplace(pluginId) {
    const id = String(pluginId || '').trim().toLowerCase()
    if (!id) return () => {}
    this.replacing.add(id)
    try {
      this.generations.delete(id)
      for (const [token, record] of this.confirmations) if (record.pluginId === id) this.confirmations.delete(token)
      this.ui?.revoke(id)
      const worker = this._stopWorker(id)
      if (worker) await worker.closeAndWait(3000)
      const pending = this.stoppingWorkers.get(id)
      if (pending?.size) {
        let timer
        try {
          await Promise.race([
            Promise.allSettled([...pending]),
            new Promise((resolve) => { timer = setTimeout(resolve, 3000).unref() }),
          ])
        } finally {
          clearTimeout(timer)
        }
      }
      return () => { this.replacing.delete(id) }
    } catch (err) {
      this.replacing.delete(id)
      throw err
    }
  }

  _enabled(id) {
    if (this.replacing.has(id)) throw unavailable()
    const app = this.apps.get(id)
    if (this.disposed || !app?.enabled) throw forbidden()
    return app
  }

  _dir(id) { return checkedAppPath(this.root, id, true) }

  getExtraSkillRoots() {
    const roots = []
    for (const app of this.apps.values()) {
      if (!app.enabled || !app.provides.skillsDir) continue
      try {
        const dir = checkedAppPath(this._dir(app.id), app.provides.skillsDir, true)
        roots.push({ dir, source: 'plugin', sourceLabel: app.name, pluginId: app.id })
      } catch { /* Removed since the last scan. */ }
    }
    return roots
  }

  getManagedMcpSpecs() {
    const specs = []
    for (const app of this.apps.values()) {
      const mcp = app.provides.mcp
      if (!app.enabled || !mcp) continue
      try {
        const entry = checkedAppPath(this._dir(app.id), mcp.entry)
        specs.push({ id: mcp.id, name: mcp.id, sourcePlugin: app.id, transport: 'stdio', command: process.execPath, args: [entry], env: {}, enabled: true })
      } catch { /* Removed since the last scan. */ }
    }
    return specs
  }

  async getUiUrl(pluginId) {
    const app = this._enabled(pluginId)
    if (!app.ui || !this.ui) throw unavailable()
    const file = checkedAppPath(this._dir(pluginId), app.ui.entry)
    const generation = this.generations.get(pluginId)
    const access = await this.ui.grant(pluginId, dirname(file), basename(file), app)
    if (this.generations.get(pluginId) !== generation || this.apps.get(pluginId)?.version !== app.version) {
      this.ui.revoke(pluginId)
      throw forbidden()
    }
    return { ...access, app: this.getApp(pluginId) }
  }

  async readUiAsset(pluginId, relPath = '') {
    const app = this._enabled(pluginId)
    const entry = app.ui?.entry
    if (!entry) throw unavailable()
    if (typeof relPath !== 'string') throw invalid()
    const rel = (relPath || entry).replace(/^\/+/, '')
    const generation = this.generations.get(pluginId)
    if (!validAssetPath(rel)) throw invalid()
    const mimeType = MIME_TYPES.get(extname(rel))
    if (!mimeType) throw forbidden()
    let buf
    if (basename(rel) === SDK) {
      buf = Buffer.from(buildSdkScript())
    } else {
      // Paths on the wire include the entry directory. Only that subtree is public,
      // just like the desktop grant. Keep the full path for parent link checks.
      const prefix = entry.slice(0, entry.lastIndexOf('/') + 1)
      if (!rel.startsWith(prefix)) throw forbidden()
      if (!publicAsset(rel, app.provides)) throw forbidden()
      try {
        buf = await readAppFile(this._dir(pluginId), rel, MAX_UI_BYTES)
      } catch { throw forbidden() }
      if (this._enabled(pluginId).version !== app.version || this.generations.get(pluginId) !== generation) throw forbidden()
      if (rel === entry) buf = Buffer.from(injectSdkIntoHtml(buf.toString('utf8'), `./${SDK}`))
      if (buf.length > MAX_UI_BYTES) throw forbidden()
    }
    return {
      pluginId, version: app.version, entry, path: rel, mimeType,
      base64: buf.toString('base64'), byteLength: buf.length, sha256: createHash('sha256').update(buf).digest('hex'),
    }
  }

  async setEnabled(id, enabled) {
    if (this.disposed || !this.apps.has(id) || typeof enabled !== 'boolean') throw invalid()
    if (this.marketplace) {
      await this.marketplace.togglePlatform(id, enabled)
      return this.apps.get(id)?.enabled === enabled ? this.list() : this.sync()
    }
    const dir = this._dir(id)
    const file = join(dir, 'manifest.json')
    const previous = readAppManifest(dir)
    validateWorkspaceAppManifest(previous, dir, id)
    await writeFileAtomic(file, JSON.stringify({ ...previous, enabled }, null, 2))
    try {
      const result = await this.sync()
      if (result.loadErrors.some((e) => e.id === id)) throw invalid()
      return result
    } catch (err) {
      await writeFileAtomic(file, JSON.stringify(previous, null, 2))
      await this.sync()
      throw err
    }
  }

  dispose() {
    this.disposed = true
    for (const id of [...this.workers.keys()]) this._stopWorker(id)
    this.ui?.dispose()
    this.apps.clear()
    this.generations.clear()
    this.confirmations.clear()
    this.replacing.clear()
  }

  async _storage(id, method, { key, value }) {
    if (typeof key !== 'string' || !key.trim() || key.length > 256 || /[\0-\x1f]|cookie|secret|password|token|authorization|private.?key|api.?key|session.?id|credential|^(__proto__|constructor|prototype)$/i.test(key)) throw invalid()
    const root = join(this.home, 'plugin-data')
    const dir = join(root, id)
    await ensureSecurePrivateDir(root)
    await ensureSecurePrivateDir(dir)
    const file = join(dir, 'kv.json')
    return withFileTransaction(join(dir, '.kv.lock'), async () => {
      this._enabled(id)
      const stat = lstatSync(file, { throwIfNoEntry: false })
      if (stat && (stat.size > MAX_STORAGE || !stat.isFile())) throw invalid()
      const data = stat ? await readPrivateJsonStrict(file) : {}
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid()
      if (method === 'storage.get') return Object.hasOwn(data, key) ? data[key] : null
      if (method === 'storage.delete') delete data[key]
      else {
        if (value === undefined || JSON.stringify(redact(value)) !== JSON.stringify(value)) throw invalid()
        data[key] = value
      }
      const bytes = JSON.stringify(data)
      if (Buffer.byteLength(bytes) > MAX_STORAGE) throw new HsocialError('USAGE', '插件存储超过 4 MiB 上限')
      await writeFileAtomic(file, bytes)
      return { ok: true }
    })
  }

  async _media(id, params) {
    if (!this.media) throw unavailable()
    const path = params.path ?? params.relPath
    if (typeof path !== 'string' || path.includes('..')) throw forbidden()
    const type = classifyPreviewExtension(path)
    if (!['video', 'audio'].includes(type?.kind)) throw forbidden()
    const roots = [
      [this.home, `plugin-data/${id}`, ''], [this.home, 'workspace/exports', 'workspace/exports/'], [this.home, 'exports', 'exports/'],
    ]
    for (const project of this.workbench?.projects ?? []) {
      if (project.path && project.id === params.projectId) roots.push([project.path, 'exports', 'exports/'])
    }
    for (const [base, sub, prefix] of roots) {
      let file
      try {
        const root = checkedAppPath(base, sub, true)
        const rel = isAbsolute(path) ? relative(join(base, sub), path).split(sep).join('/') : path.slice(prefix.length)
        if (!isAbsolute(path) && !path.startsWith(prefix)) continue
        file = checkedAppPath(root, rel)
      } catch { continue }
      return { url: await this.media.grant({ realPath: file, name: basename(file), mime: type.mime }) }
    }
    throw forbidden()
  }

  _schedule(id, method, params, ctx = {}) {
    if (!this.scheduler) throw unavailable()
    const ceiling = ctx.remote === true ? ctx.permissionCeiling : 'full'
    if (!grants.has(ceiling)) throw forbidden()
    if (method === 'schedules.list') {
      const jobs = this.scheduler.listJobs().filter(job => job.sourcePlugin === id)
      return ceiling === 'full' ? jobs : jobs.map(job => projectScheduleJobForGrant(job, ceiling))
    }
    if (ceiling === 'readonly') throw forbidden()
    const limits = { maxPermissionCeiling: ceiling }
    const input = method === 'schedules.upsert' ? params.job ?? params : params
    const jobId = input.id ?? input.jobId
    if (jobId != null && (typeof jobId !== 'string' || !JOB_ID.test(jobId))) throw invalid()
    const job = jobId && this.scheduler.getJob(jobId)
    if (job ? job.sourcePlugin !== id : method !== 'schedules.upsert') throw forbidden()
    if (ceiling !== 'full') {
      for (const ex of [job?.executor, input.executor]) {
        if (ex && (ex.kind === 'shell_command' || (ex.escalate && ex.escalate.permissionMode !== 'readonly'))) throw forbidden()
      }
      if (job?.permissionMode === 'full' || input.permissionMode === 'full' || input.permission === 'full') throw forbidden()
    }
    if (method === 'schedules.upsert') {
      const sid = input.executor?.dedicatedSessionId
      if (sid != null && (!job || !this.scheduler.ownsDedicatedSession?.(job, sid))) throw forbidden()
      const mode = input.permissionMode ?? input.permission ?? job?.permissionMode ?? 'readonly'
      return this.scheduler.saveJob({
        id: jobId, name: input.name, description: input.description, enabled: input.enabled, trigger: input.trigger,
        executor: input.executor, policy: input.policy, tags: input.tags, sourcePlugin: id,
        permissionMode: mode === 'readonly' ? 'readonly' : 'confirm_writes',
      }, limits)
    }
    if (job.permissionMode === 'full') throw forbidden()
    if (method === 'schedules.toggle') {
      if (typeof input.enabled !== 'boolean') throw invalid()
      return this.scheduler.toggleJob(jobId, input.enabled, limits)
    }
    return this.scheduler.triggerNow(jobId, limits)
  }

  _confirmCommand(app, params, ctx) {
    if (!app.permissions.includes('platforms.write_confirm') ||
        (ctx.remote && !['confirm_writes', 'full'].includes(ctx.permissionCeiling))) throw forbidden()
    const { platform, resource, action, account, endpoint, args, options, limit, cursor, dryRun } = params
    const binding = {
      pluginId: app.id, pluginVersion: app.version, platform, resource, action, account: account ?? null,
      argsHash: hashInput(args ?? []), optionsHash: hashInput({ endpoint, options: options ?? {}, limit, cursor, dryRun }),
      remote: Boolean(ctx.remote), deviceId: ctx.deviceId ?? null, grantEpoch: ctx.grantEpoch ?? null,
    }
    const now = Date.now()
    for (const [key, record] of this.confirmations) if (record.expires <= now) this.confirmations.delete(key)
    const pending = params.confirm === true && this.confirmations.get(params.confirmToken)
    if (pending && Object.keys(binding).every(key => pending[key] === binding[key])) {
      this.confirmations.delete(params.confirmToken)
      return
    }
    if (this.confirmations.size >= 128) this.confirmations.delete(this.confirmations.keys().next().value)
    const confirmToken = 'hct_' + randomBytes(24).toString('base64url')
    this.confirmations.set(confirmToken, { ...binding, expires: now + 120_000 })
    throw new HsocialError('CONFIRM_REQUIRED', '此操作需要用户确认', {
      detail: { platform, resource, action, summary: `${platform} ${resource} ${action}`, confirmToken },
    })
  }

  _datasets(method, params) {
    const platformId = params.platformId ?? params.platform
    if (platformId != null && (typeof platformId !== 'string' || !ID.test(platformId))) throw invalid()
    if (method === 'datasets.query') {
      if (!this.store) throw unavailable()
      const limit = Math.max(1, Math.min(200, Math.floor(Number(params.limit)) || 30))
      const { datasets, hotSnapshots } = this.store.getSnapshot()
      const matches = (item) => (!platformId || item.platformId === platformId) &&
        (!params.from || Date.parse(item.createdAt ?? item.updatedAt) >= Date.parse(params.from)) &&
        (!params.to || Date.parse(item.createdAt ?? item.updatedAt) <= Date.parse(params.to))
      return redact({
        datasets: datasets.filter(matches).slice(0, limit),
        hotSnapshots: Object.fromEntries(Object.entries(hotSnapshots).filter(([key, item]) => matches({ platformId: key, ...item })).slice(0, limit)),
      })
    }
    if (!Array.isArray(params.items) || params.items.length > 2000) throw invalid()
    const meta = { platformId: platformId ?? 'multi', resource: publicText(params.resource) || 'item', action: publicText(params.action) || 'list' }
    const items = params.items.map((item, index) => projectPublicItem(redact(item), meta, index))
    const scoringRule = params.scoringRule ?? params.rule
    if (method === 'datasets.score') return scoreAndRankItems(items, scoringRule, params.keywords)
    if (!this.store) throw unavailable()
    return this.store.createStructuredDataset({ ...meta, title: publicText(params.title) || '工作台数据', source: 'plugin', items, scoringRule })
  }

  async callPluginMethod(pluginId, method, params = {}, ctx = {}) {
    const app = this._enabled(pluginId)
    if (typeof method !== 'string' || !params || typeof params !== 'object' || Array.isArray(params)) throw invalid()
    if (method === 'plugin.getRuntime') {
      return {
        pluginId, version: app.version, hostVersion: this.hostVersion, permissions: [...app.permissions],
        platforms: activeWorkspacePlatforms(app).map(describePlatform),
        mcpIds: this.getManagedMcpSpecs().filter((s) => s.sourcePlugin === pluginId).map((s) => s.id),
        skills: (this.workbench?.skills ?? []).filter((s) => s.pluginId === pluginId && s.enabled).map((s) => s.id),
      }
    }
    const write = method === 'platforms.invoke' && !READ_ACTIONS.has(params.action)
    const required = method === 'platforms.invoke' ? (write ? 'platforms.write_confirm' : 'platforms.read') : permissions[method]
    if (!required || !app.permissions.includes(required)) throw forbidden()
    switch (method) {
      case 'platforms.list': return ACTIVE_PLATFORMS.map(describePlatform)
      case 'platforms.health': {
        const summaryOnly = ctx.remote && !['confirm_writes', 'full'].includes(ctx.permissionCeiling)
        const { summary, accounts } = await this.health({ platform: params.platform, account: summaryOnly ? undefined : params.account, verifyOnline: params.verifyOnline === true })
        const counts = Object.fromEntries(['total', 'healthy', 'warning', 'expired', 'cooldown']
          .filter(key => Number.isFinite(summary?.[key])).map(key => [key, summary[key]]))
        if (summaryOnly) return { summary: counts }
        return redact({
          summary: counts,
          accounts: accounts.map(({ platform, endpoint, account, current, status, user, expires_at }) => ({
            platform, endpoint, account, current, status, expires_at, nickname: publicText(user?.name),
          })),
        })
      }
      case 'platforms.invoke': {
        const { platform, resource, action } = params
        if (![platform, resource, action].every((s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(s))) throw invalid()
        const adapter = findActivePlatform(platform)
        const endpoint = params.endpoint || adapter?.defaultEndpoint
        if ((params.endpoint != null && typeof params.endpoint !== 'string') ||
            (params.account != null && typeof params.account !== 'string')) throw invalid()
        const ep = adapter?.endpoints && Object.hasOwn(adapter.endpoints, endpoint) && adapter.endpoints[endpoint]
        const command = ep?.commands?.get?.(`${resource} ${action}`)
        if (command?.stream) throw unavailable()
        let confirm = write
        try {
          if (command) confirm ||= needsCommandConfirmation(command, commandOptions(params, command))
        } catch { throw invalid() }
        if (confirm) this._confirmCommand(app, params, ctx)
        else if (params.confirm === true || params.confirmToken != null) throw forbidden()
        const run = ctx.invokePlatform ?? ctx.runCommand ?? this.invoke
        if (!run) throw unavailable()
        try {
          const { confirmToken: _token, ...input } = params
          return redact(await run({ ...input, confirm: Boolean(confirm) }))
        } catch (error) {
          throw new HsocialError(publicCommandErrors.has(error?.code) ? error.code : 'ERROR', '平台命令执行失败')
        }
      }
      case 'schedules.list': case 'schedules.upsert': case 'schedules.toggle': case 'schedules.runNow':
        return redact(await this._schedule(pluginId, method, params, ctx))
      case 'datasets.query': case 'datasets.score': case 'datasets.append': return this._datasets(method, params)
      case 'media.grantStreamUrl':
        if (ctx.remote === true) throw new HsocialError('UNSUPPORTED', '媒体流地址仅限本机访问')
        return this._media(pluginId, params)
      case 'storage.get': case 'storage.set': case 'storage.delete': return this._storage(pluginId, method, params)
      case 'service.call': {
        if (!app.provides.service || typeof params.method !== 'string' || !/^[\w.-]{1,128}$/.test(params.method)) throw invalid()
        if (!this.workers.has(pluginId)) {
          this.workers.set(pluginId, new ServiceWorker(this._dir(pluginId), app.provides.service, () => this.workers.delete(pluginId)))
        }
        return this.workers.get(pluginId).call(params.method, params.params ?? params.args)
      }
      default: throw unavailable()
    }
  }
}
