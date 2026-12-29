import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { withFileTransaction } from '../../../dist/core/fsutil.js'
import { readPrivateJsonStrict } from '../mobile-link.mjs'
import { ACP_HARNESSES } from '../acp-harnesses.mjs'
import { agentNames, discoverMcps } from './discovery.mjs'
import { McpConfigWatcher } from './watcher.mjs'
import { digest, mcpInstanceKey, mcpSourceId, mcpDefinitionKey, mcpSecrets, redactMcpText, sanitizeArgsForPublic, sanitizeUrlForPublic } from './identity.mjs'
import { McpPolicyStore, rememberSources, policyFor, legacyScope, fail, writePrivateJson } from './policy-store.mjs'
import { migrateLegacy, managedSpec } from './migration.mjs'
import { credentials, runtimeSpec, getAgentMcpCapabilities, McpRuntimePlanner } from './runtime-planner.mjs'
import { templates, catalogView, marketEntry, MCP_CATALOG_CATEGORIES } from './catalog.mjs'
import { allowedDirectory, filesystemId } from './filesystem.mjs'
import { closePeerFlows } from './peer-oauth.mjs'
import { parseMcpConfigInput, splitShellWords, sanitizeEnvMap, sanitizeHeadersMap, findMissingLocalMcpTarget, extractEnvPlaceholders } from './config.mjs'
import { probe } from './probe.mjs'
import { McpOAuthManager, normalizeServerUrl, validateRedirect } from './oauth.mjs'

const builtins = [
  { id: 'google', name: 'hsocial_google', label: 'Google', transport: 'builtin' },
  { id: 'chrome-devtools', name: 'hsocial-chrome', label: 'Chrome DevTools', transport: 'builtin', enabled: false },
  { id: 'xcode', name: 'xcode', label: 'Xcode', transport: 'stdio', command: '/usr/bin/xcrun', args: ['mcpbridge'] },
]
const selectedSource = r => r.sources.find(s => s.id === r.policy.preferredSourceId && s.status === 'present') ||
  (!r.policy.preferredSourceId && r.sources.find(s => s.status === 'present'))
function oauthUrl(record) {
  const source = selectedSource(record)
  if (!source || source.spec.transport !== 'http') return ''
  try { return normalizeServerUrl(runtimeSpec(record, source, null, 'oauth').url) } catch { return '' }
}
const emptyHealth = status => ({ status, tools: [], checkedAt: null, error: null })
const validId = id => typeof id === 'string' && /^[\w.-]{1,96}$/.test(id) && !Object.hasOwn(Object.prototype, id)
function validateTemplate(template, input) {
  if (!template?.trusted) throw fail('仅可远程添加官方目录模板', 'FORBIDDEN')
  const allowed = catalogView(template).requiredEnvKeys
  if (Object.keys(input.headers || {}).length || (input.authMode != null && input.authMode !== template.authMode) ||
      [...Object.keys(input.env || {}), ...extractEnvPlaceholders(input.env)].some(key => !allowed.includes(key))) {
    throw fail('不得覆盖模板的请求头、认证方式或使用未声明的变量', 'FORBIDDEN')
  }
}
const sourceView = s => ({ id: s.id, label: s.label || s.kind, kind: s.kind, agentId: s.agentId, agentName: agentNames[s.agentId] ?? null,
  projectId: s.projectId, pluginId: s.pluginId, nativeName: redactMcpText(s.nativeName, mcpSecrets(s.spec)), status: s.status, disabled: s.status === 'disabled' })
const safeDisplay = spec => {
  const values = mcpSecrets(spec)
  return { name: redactMcpText(spec.name, values), description: redactMcpText(spec.description, values),
    transport: spec.transport, displayTarget: spec.url ? sanitizeUrlForPublic(spec.url) : redactMcpText(basename(spec.command || ''), values),
    credentials: credentials(spec), missingTarget: !!findMissingLocalMcpTarget(spec) }
}
const externalId = source => 'ext_' + source.id.slice(4)
function groupInstances(sources, state) {
  const records = new Map(), groups = new Map()
  for (const spec of Object.values(state.managed)) {
    if (spec.owner !== 'hsocial') throw fail('无效的自有 MCP 配置')
    // A removed policy is a tombstone until managed.json has also committed.
    if (!Object.hasOwn(state.policies.entries, spec.id)) continue
    sources.push({ id: mcpSourceId('hsocial', spec.id), owner: spec.owner, kind: 'managed', nativeName: spec.name,
      agentId: null, projectId: null, pluginId: null, status: 'present', spec })
  }
  for (const s of sources) {
    const key = mcpInstanceKey(s.spec)
    const group = s.owner === 'agent' ? 'external:' + key : s.owner + ':' + s.spec.id
    if (!groups.has(group)) groups.set(group, { key, owner: s.owner, sources: [] })
    groups.get(group).sources.push(s)
  }
  const liveIds = new Set(sources.filter(s => s.owner === 'agent').map(externalId))
  // Only a source present at the time of consent may carry an existing grant
  // forward when the original source vanishes. Equality alone is insufficient.
  const previous = new Map()
  for (const [id, ids] of Object.entries(state.policies.sourceIds)) {
    if (!liveIds.has(id)) for (const sid of ids) previous.set(sid, id)
  }
  for (const r of groups.values()) {
    const external = r.owner === 'agent'
    const anchored = r.sources.find(s => state.policies.anchors[externalId(s)] === r.key)
    const first = anchored || r.sources[0]
    const priorId = external && r.sources.map(s => previous.get(s.id)).find(id => id && state.policies.anchors[id] === r.key)
    const id = external ? (!anchored && priorId) || externalId(first) : first.spec.id
    if (!validId(id) || records.has(id)) continue
    const stored = state.policies.entries[id]
    const changed = external && stored && state.policies.anchors[id] !== r.key
    const defaults = first.spec.enabled === false ? { mode: 'disabled' } : {}
    const policy = policyFor(r.owner, changed ? { mode: 'disabled', hidden: stored.hidden, shareWithOtherAgents: false } : stored || defaults, stored)
    records.set(id, { ...r, id, policy, drifted: !!changed })
  }
  return records
}

export class McpRegistry {
  constructor({ homeDir, agentHome = homedir(), codexHome, hostId = 'local', projects = [], apps = [], market = [], agents, watch = true,
    available = id => !['google','xcode'].includes(id), emitEvent = () => {}, onChange = () => {}, allowLoopbackHttp, fetchImpl, now }) {
    Object.assign(this, { homeDir, agentHome, codexHome, hostId, projects, apps, market, agents, available, emitEvent, onChange })
    this.store = new McpPolicyStore(homeDir)
    this.records = new Map()
    this.sourceErrors = []
    this.files = []
    this.health = new Map()
    this.revision = 0
    this.migration = { version: 0, legacyIds: {}, pending: [] }
    this.planner = new McpRuntimePlanner(this)
    this.queue = Promise.resolve()
    this.disposed = false
    this.oauth = new McpOAuthManager({
      homeDir, allowLoopbackHttp, fetchImpl, now,
      onRevoke: id => this.onChange([id]),
      onStatusChange: (instanceId) => {
        this.health.delete(instanceId)
        this.revision++
        this.emitEvent({ channel: 'mcp:changed', hostId: this.host, revision: this.revision })
      },
      onAuthorized: async (instanceId) => {
        this.health.delete(instanceId)
        await this.check(instanceId).catch(() => {})
      },
    })
    this.watcher = watch ? new McpConfigWatcher(() => this.refresh()) : null
  }
  dispose() {
    this.disposed = true
    this.oauth?.dispose()
    closePeerFlows(this)
    this.watcher?.dispose()
  }
  get host() { return typeof this.hostId === 'function' ? this.hostId() || 'local' : this.hostId }
  get catalog() { return templates(typeof this.market === 'function' ? this.market() : this.market) }
  syncSource(id) {
    const record = this.require(id)
    const source = selectedSource(record)
    if (!source || record.drifted || !['agent','hsocial'].includes(record.owner)) throw fail('没有可同步的来源', 'FORBIDDEN')
    return { spec: source.spec, policy: record.policy }
  }
  agentList() {
    const agents = typeof this.agents === 'function' ? this.agents() : this.agents
    const list = agents ?? [...Object.keys(agentNames), ...Object.keys(ACP_HARNESSES)]
    return [...new Map(list.map(a => typeof a === 'string' ? [a,{ id: a }] : [a.id,a])).values()]
  }
  protocol(id) { return this.agentList().find(a => a.id === id)?.protocol }
  resolveId(id) { return Object.hasOwn(this.migration.legacyIds, id) ? this.migration.legacyIds[id] : id }
  require(id) {
    const r = this.records.get(this.resolveId(id))
    if (!r) throw fail('MCP 不存在或来源已移除，请刷新列表', 'NOT_FOUND')
    return r
  }
  async init() {
    await this.refresh({ silent: true })
    const file = join(this.homeDir, 'workbench.json')
    const legacy = await readPrivateJsonStrict(file, { requireObject: true })
    if (legacy && (legacy.customPlugins || legacy.dismissedMcps || legacy.builtinScopes || Object.keys(legacy.pluginStates || {}).some(id => builtins.some(b => b.id === id)))) {
      await withFileTransaction(join(this.homeDir, '.workbench.lock'), async () => {
        const saved = await readPrivateJsonStrict(file, { requireObject: true })
        if (!saved) return
        if (!this.migration.version) await this.store.edit(state => migrateLegacy(state, saved, this.records))
        await this.refresh({ silent: true })
        // Keep unresolved v3 records in place until the user explicitly decides.
        const remaining = this.unresolved(saved.customPlugins)
        const { customPlugins, dismissedMcps, builtinScopes, ...clean } = saved
        if (remaining.length) clean.customPlugins = remaining
        if (clean.pluginStates) for (const id of ['google','xcode','chrome-devtools','cloudflare','playwright']) delete clean.pluginStates[id]
        if (JSON.stringify(clean) !== JSON.stringify(saved)) await writePrivateJson(file, clean)
      })
    }
    return this.getSnapshot()
  }
  unresolved(plugins = []) { return plugins.filter(p => this.migration.pending.some(d => d.legacyId === p.id && !d.instanceId)) }
  refresh({ silent = false } = {}) {
    const operation = this.queue.then(async () => {
      const scan = await discoverMcps({ home: this.agentHome, codexHome: this.codexHome,
        projects: typeof this.projects === 'function' ? this.projects() : this.projects,
        apps: typeof this.apps === 'function' ? this.apps() : this.apps, builtins })
      await this.watcher?.sync(scan.watchFiles)
      const state = await this.store.read()
      const records = groupInstances([...scan.sources], state)
      const oauthTemplates = new Set(this.catalog.filter(item => item.authMode === 'oauth' && item.trusted).map(mcpDefinitionKey))
      for (const record of records.values()) {
        record.runtimeUrl = oauthUrl(record)
        const source = selectedSource(record)
        if (record.runtimeUrl && !source.spec.authMode && oauthTemplates.has(mcpDefinitionKey(source.spec))) record.authMode = 'oauth'
      }
      await this.oauth.hydrate([...records.keys()])
      for (const [id, record] of records) {
        const prev = this.records.get(id)
        const sourceId = selectedSource(record)?.id
        await this.oauth.bind(id, record.runtimeUrl, prev && (prev.key !== record.key || selectedSource(prev)?.id !== sourceId), sourceId)
      }
      const fingerprint = digest([state.policies.revision, state.migration, scan.sourceErrors, [...records].map(([id,r]) => [id,r.key,r.runtimeUrl,r.policy,r.sources.map(s => [s.id,s.status])])])
      const changed = fingerprint !== this.fingerprint
      const revoked = []
      for (const [id, prev] of this.records) {
        const next = records.get(id)
        if (!next) await this.oauth.bind(id, '', true)
        if (!next || prev.runtimeUrl !== next.runtimeUrl || prev.key !== next.key || digest(prev.policy) !== digest(next.policy) || selectedSource(prev)?.id !== selectedSource(next)?.id ||
            digest(prev.sources.map(sourceView)) !== digest(next.sources.map(sourceView))) {
          revoked.push(id)
          this.health.delete(id)
        }
      }
      this.records = records
      this.sourceErrors = scan.sourceErrors
      this.files = scan.files
      this.migration = state.migration
      this.fingerprint = fingerprint
      if (changed) {
        this.revision = Math.max(this.revision + 1, state.policies.revision)
        if (!silent) this.notify(revoked)
      }
    })
    const checked = operation.catch(() => {
      // Never authorize from a stale snapshot if a private file became unsafe.
      const revoked = [...this.records.keys()]
      this.records.clear()
      this.health.clear()
      this.fingerprint = null
      if (revoked.length) {
        this.revision++
        this.notify(revoked)
      }
      throw fail('无法安全读取 MCP 配置，请检查私有文件格式和权限', 'MCP_ERROR')
    })
    this.queue = checked.catch(() => undefined)
    return checked
  }
  notify(revoked = []) {
    if (this.disposed) return
    this.onChange(revoked)
    this.emitEvent({ channel: 'mcp:changed', hostId: this.host, revision: this.revision })
  }
  view(r, bindings, catalog = this.catalog) {
    const { id, owner, policy, sources } = r
    const active = selectedSource(r)
    const { spec, pluginId } = active || sources[0]
    const display = safeDisplay(spec)
    const def = mcpDefinitionKey(spec)
    const template = catalog.find(t => t.id === spec.catalogId && mcpDefinitionKey(t) === def) || catalog.find(t => mcpDefinitionKey(t) === def && !def.startsWith('run:'))
    const own = owner === 'hsocial', external = owner === 'agent', builtin = owner === 'builtin'
    const legacyIds = Object.keys(this.migration.legacyIds).filter(k => this.migration.legacyIds[k] === id)
    const missing = !active || r.drifted
    const cachedHealth = this.health.get(id)
    const hasStaticHeaders = display.credentials.headerKeys.length > 0
    const authMode = id === 'google'
      ? 'oauth'
      : (spec.authMode && ['none', 'oauth', 'api_key'].includes(spec.authMode))
        ? spec.authMode
        : template?.authMode
          ? template.authMode
          : (display.credentials.envKeys.length > 0 || hasStaticHeaders)
            ? 'api_key'
            : (spec.transport === 'http' && (this.oauth.hasTokens(id, r.runtimeUrl) || cachedHealth?.status === 'needs_auth'))
              ? 'oauth'
              : 'none'
    const oauth = spec.transport === 'http' && spec.url
      ? this.oauth.status(id, {
          serverUrl: r.runtimeUrl,
          authMode,
          hasStaticHeaders,
          healthStatus: cachedHealth?.status || 'untested',
        })
      : { supported: false, state: 'none', expiresAt: null, hasCustomClient: false, hasRefreshToken: false, flowId: null }
    const needsOAuthInitially = authMode === 'oauth' && spec.transport === 'http' && !['connected','refreshing'].includes(oauth.state)
    const status = missing && !sources.every(s => s.status === 'disabled')
      ? 'source_missing'
      : display.missingTarget
        ? 'missing_dependency'
        : display.credentials.missingKeys.length
          ? 'needs_config'
          : (id === 'google' && !this.available(id)) || needsOAuthInitially
            ? 'needs_auth'
            : 'untested'
    const canCheck = !missing && spec.transport !== 'builtin' && !display.missingTarget && !display.credentials.missingKeys.length
    const canOAuth = !missing && spec.transport === 'http' && Boolean(spec.url) && oauth.supported
    const docsUrl = template?.docsUrl ? sanitizeUrlForPublic(template.docsUrl) : null
    const keyUrl = template?.keyUrl ? sanitizeUrlForPublic(template.keyUrl) : null
    return { id, legacyIds, definitionId: template?.id || (builtin ? id : `def_${digest(def).slice(0,20)}`), ...display,
      label: spec.label ? redactMcpText(spec.label, mcpSecrets(spec)) : display.name, owner, pluginId, catalogId: spec.catalogId || template?.id || null,
      distribution: builtin ? 'hsocial' : template ? template.origin || 'vendor' : 'local', publisher: builtin ? 'hsocial' : redactMcpText(template?.author || pluginId || ''),
      authMode, docsUrl, keyUrl, oauth,
      sources: sources.map(sourceView), policy: structuredClone(policy), bindings: bindings ?? this.bindings().get(id) ?? [],
      health: needsOAuthInitially && cachedHealth?.status === 'connected' ? emptyHealth(status) : cachedHealth || emptyHealth(status), actions: { canShare: external && !!active, canManage: external || own, canToggle: true, canEditPolicy: true,
        canCheck, canRemove: own, canForget: external, canEditCredentials: own, canManageApp: owner === 'workspace_app', canOAuth } }
  }
  bindings(projectId) {
    const map = new Map()
    for (const a of this.agentList()) for (const { id, ...b } of this.planner.resolve({ agentId: a.id, protocol: a.protocol, projectId }).bindings) {
      if (!map.has(id)) map.set(id, [])
      map.get(id).push(b)
    }
    return map
  }
  getSnapshot({ includeHidden = false, projectId } = {}) {
    const bindings = this.bindings(projectId), catalog = this.catalog
    const records = [...this.records.values()]
    const items = records.filter(r => includeHidden || !r.policy.hidden).map(r => this.view(r, bindings.get(r.id) || [], catalog))
    return { schemaVersion: 2, hostId: this.host, revision: this.revision,
      summary: { total: records.length, hidden: records.filter(r => r.policy.hidden).length, enabled: records.filter(r => r.policy.mode !== 'disabled').length, pending: this.migration.pending.length },
      items, categories: MCP_CATALOG_CATEGORIES, catalog: catalog.map(catalogView), agentCapabilities: this.agentList().map(a => getAgentMcpCapabilities(a.id,a.protocol)),
      sourceErrors: this.sourceErrors, migration: structuredClone(this.migration) }
  }
  getRuntimeSnapshot(stats) {
    const watchedDirs = this.watcher?.size ?? 0
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0
    const hub = { upstreams: count(stats?.upstreams), connected: count(stats?.connected),
      activeProcesses: Array.isArray(stats?.pids) ? stats.pids.length : 0 }
    const agentStats = this.agentList().map(({ id, protocol }) => this.planner.agentStats(id, protocol))
    return { schemaVersion: 2, hostId: this.host, revision: this.revision, hub, watcherActive: watchedDirs > 0, watchedDirs, agentStats }
  }
  get(id) { return this.view(this.require(id)) }
  legacy(id) {
    const r = this.require(id), v = this.view(r, []), spec = (selectedSource(r) || r.sources[0]).spec
    const secrets = mcpSecrets(spec)
    return { id: v.id, name: v.name, description: v.description, catalogId: v.catalogId, transport: v.transport, enabled: r.policy.mode !== 'disabled',
      command: redactMcpText(spec.command, secrets), args: sanitizeArgsForPublic(spec.args).map(a => a.endsWith(': ***') ? a : redactMcpText(a, secrets)), url: sanitizeUrlForPublic(spec.url), envKeys: v.credentials.envKeys,
      headerKeys: v.credentials.headerKeys, missingEnvKeys: v.credentials.missingKeys, envRefs: {}, missingTarget: v.missingTarget ? 'missing' : null,
      agents: legacyScope(r.policy.agents), projects: legacyScope(r.policy.projects), disabledTools: r.policy.disabledTools, lastCheck: this.health.get(id) || null,
      sourceAgents: [...new Set(r.sources.map(s => s.agentId).filter(Boolean))], ...(spec.sourcePlugin && { sourcePlugin: spec.sourcePlugin }) }
  }
  parse(input, { remote = false, expectedTransport = input.expectedTransport, allowIncomplete = false } = {}) {
    const { catalogId = input.catalog, marketItem, name, description } = input
    const template = (!remote && marketEntry(marketItem)) || (catalogId && this.catalog.find(t => t.id === catalogId))
    if (catalogId && !template) throw fail('未找到目录模板', 'NOT_FOUND')
    if (remote && template) validateTemplate(template, input)
    const raw = template || (input.command ? { command: input.command, args: Array.isArray(input.args) ? input.args.map(String) : splitShellWords(input.args),
      name, transport: input.transport || (input.url ? 'http' : 'stdio'), url: input.url, cwd: input.cwd, headers: input.headers } : parseMcpConfigInput(input.rawInput || input.config, name))
    if (typeof raw.command !== 'string' || !raw.command || /[;&|`$<>\r\n\0]/.test(raw.command)) throw fail('启动命令禁止管道或拼接符号')
    if (raw.url && !/^https?:\/\//i.test(raw.url) || raw.url && !URL.canParse(raw.url)) throw fail('无效的 MCP 地址')
    if (expectedTransport != null && (!['http','stdio'].includes(expectedTransport) || raw.transport !== expectedTransport)) throw fail('MCP 传输方式不匹配')
    if (raw.url && (remote || expectedTransport === 'http')) {
      const url = new URL(normalizeServerUrl(raw.url))
      if (url.protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw fail('远程 MCP 地址必须使用 HTTPS')
    }
    if (!['stdio','http'].includes(raw.transport) || (raw.transport === 'http') !== !!raw.url ||
        (raw.cwd != null && typeof raw.cwd !== 'string')) throw fail('无效的 MCP 传输方式或工作目录')
    const mergedHeaders = { ...sanitizeHeadersMap(raw.headers), ...sanitizeHeadersMap(input.headers) }
    const requestedAuthMode = ['none', 'oauth', 'api_key'].includes(input.authMode)
      ? input.authMode
      : template?.authMode
    const syncedArgs = raw.transport === 'http' && raw.url && raw.args?.[1] === 'mcp-remote' && Object.keys(mergedHeaders).length > 0
      ? ['-y', 'mcp-remote', raw.url, ...Object.entries(mergedHeaders).flatMap(([k, v]) => ['--header', `${k}: ${v}`])]
      : raw.args
    const spec = managedSpec({ ...raw, args: syncedArgs, name: String(name || raw.name || 'MCP').slice(0, 128), description: String(description || raw.description || '').slice(0, 1200), catalogId: template?.id || null,
      ...(requestedAuthMode ? { authMode: requestedAuthMode } : {}),
      env: { ...sanitizeEnvMap(raw.env), ...sanitizeEnvMap(input.env) }, headers: mergedHeaders }, null)
    if (spec.catalogId === filesystemId && (!allowIncomplete || spec.env.ALLOWED_DIR)) spec.env.ALLOWED_DIR = allowedDirectory(spec.env.ALLOWED_DIR, this)
    const exact = [], family = []
    const key = mcpInstanceKey(spec), def = mcpDefinitionKey(spec)
    for (const r of this.records.values()) {
      if (r.key === key) exact.push(r)
      else if (mcpDefinitionKey(r.sources[0].spec) === def) family.push(r)
    }
    return { spec, exact, family }
  }
  async previewAdd(input, options = {}) {
    await this.refresh()
    const { spec, exact, family } = this.parse(input, options)
    const parsed = safeDisplay(spec)
    const bindings = this.bindings()
    return { parsed, matchKind: exact.length ? 'exact' : family.length ? 'family' : 'none',
      existingInstances: (exact.length ? exact : family).map(r => this.view(r, bindings.get(r.id) || [])), warnings: [...(parsed.missingTarget ? ['missing_dependency'] : []), ...(parsed.credentials.missingKeys.length ? ['needs_config'] : [])],
      requiresInstall: catalogView(spec).requiresInstall }
  }
  async add(input = {}, options = {}) {
    await this.refresh()
    if (input.instanceId || input.sourceId) {
      const id = input.instanceId || [...this.records.values()].find(r => r.sources.some(s => s.id === input.sourceId))?.id
      if (this.require(id).owner !== 'agent') throw fail('只能引用已发现的外部来源')
      if (input.expectedTransport && this.get(id).transport !== input.expectedTransport) throw fail('MCP 传输方式不匹配')
      const patch = Object.fromEntries(['agents','projects','disabledTools','isolation','mode','enabled'].filter(k => input[k] !== undefined).map(k => [k, input[k]]))
      return this.updatePolicy(id, { ...patch, shareWithOtherAgents: input.shareWithOtherAgents ?? true,
        ...(input.sourceId && { preferredSourceId: input.sourceId }) }, input)
    }
    const { spec, exact } = this.parse(input, options)
    if (exact.length && input.forceNew !== true) return this.view(exact[0])
    const id = await this.store.edit(state => {
      if (input.forceNew !== true) {
        const existing = Object.values(state.managed).find(s => mcpInstanceKey(s) === mcpInstanceKey(spec))
        if (existing && state.policies.entries[existing.id]) return existing.id
      }
      const id = 'mcp_' + randomUUID()
      state.managed[id] = { ...spec, id }
      state.policies.entries[id] = { ...policyFor('hsocial', { agents: input.agents, projects: input.projects, mode: input.enabled === false ? 'disabled' : input.mode || 'managed',
        disabledTools: input.disabledTools ?? [], isolation: input.isolation || 'session' }), revision: 1 }
      return id
    })
    await this.refresh()
    return this.get(id)
  }
  async mutate(instanceId, options, fn) {
    const before = this.require(instanceId)
    await this.refresh()
    const r = this.require(instanceId)
    if (before.key !== r.key) throw fail('配置来源已变化，请刷新后重试', 'REVISION_CONFLICT')
    await this.store.edit(async state => {
      const current = r.drifted ? r.policy : state.policies.entries[r.id] || r.policy
      if (r.owner === 'agent' && !r.drifted && current.revision && state.policies.anchors[r.id] !== r.key) throw fail('来源已改变，请刷新', 'REVISION_CONFLICT')
      if (r.drifted && state.policies.entries[r.id]?.revision !== r.policy.revision) throw fail('来源已改变，请刷新', 'REVISION_CONFLICT')
      if (options?.expectedRevision != null && options.expectedRevision !== current.revision) throw fail('策略已更新，请刷新后重试', 'REVISION_CONFLICT')
      if (r.owner === 'hsocial' && !state.managed[r.id]) throw fail('此 MCP 已被删除', 'NOT_FOUND')
      const patch = await fn(r, state, current)
      if (patch === null) return
      const updated = policyFor(r.owner, patch, current)
      if (updated.preferredSourceId && !r.sources.some(s => s.id === updated.preferredSourceId)) throw fail('来源不属于此实例')
      state.policies.entries[r.id] = { ...updated, revision: current.revision + 1 }
      if (r.owner === 'agent') rememberSources(state.policies, r)
    })
    await this.refresh()
    return this.records.has(r.id) ? this.get(r.id) : null
  }
  updatePolicy(id, patch, opts = {}) {
    return this.mutate(id, opts, (r, state, current) => {
      if (r.drifted && patch.enabled !== true && patch.mode !== 'managed' && patch.mode !== 'follow_native') throw fail('来源已漂移，请确认后重新启用', 'REVISION_CONFLICT')
      if (patch.env !== undefined || patch.headers !== undefined) {
        if (r.owner !== 'hsocial') throw fail('请在原始来源中管理密钥', 'FORBIDDEN')
        const s = state.managed[r.id]
        if (opts.remote && s.catalogId) validateTemplate(this.catalog.find(item => item.id === s.catalogId), patch)
        s.env = { ...s.env, ...sanitizeEnvMap(patch.env) }
        if (s.catalogId === filesystemId) s.env.ALLOWED_DIR = allowedDirectory(s.env.ALLOWED_DIR, this)
        s.headers = { ...s.headers, ...sanitizeHeadersMap(patch.headers) }
        if (s.transport === 'http' && s.args?.[1] === 'mcp-remote' && patch.headers) {
          s.args = ['-y','mcp-remote',s.url, ...Object.entries(s.headers).flatMap(([k,v]) => ['--header', `${k}: ${v}`])]
        }
      }
      if ((patch.hidden !== undefined || patch.shareWithOtherAgents !== undefined) && r.owner !== 'agent') throw fail('仅外部来源支持分享或隐藏')
      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') throw fail('无效的开关值')
        return { ...patch, mode: !patch.enabled ? 'disabled' : patch.mode || (current.mode !== 'disabled' ? current.mode : r.owner === 'agent' ? 'follow_native' : 'managed') }
      }
      return patch
    })
  }
  async setEnabled(id, enabled, opts) {
    if (typeof enabled !== 'boolean') throw fail('请选择启用或停用')
    return this.updatePolicy(id, { enabled }, opts)
  }
  async setShare(id, shareWithOtherAgents, opts) {
    if (opts?.shareWithAllAgents === true) return this.updatePolicy(id, { shareWithOtherAgents: true, agents: { mode: 'all' } }, opts)
    if (typeof shareWithOtherAgents !== 'boolean') throw fail('请选择是否共享')
    return this.updatePolicy(id, { shareWithOtherAgents }, opts)
  }
  setSecret(id, { key, value, target = 'env' }, opts) {
    if (typeof key !== 'string' || Object.hasOwn(Object.prototype, key) || !['env','headers'].includes(target) || !(target === 'env' ? /^[a-z_]\w*$/i : /^[\w-]+$/).test(key) || typeof value !== 'string' || /[\r\n]/.test(value)) throw fail('密钥格式错误')
    return this.updatePolicy(id, { [target]: { [key]: value } }, opts)
  }
  forget(id, opts) { return this.updatePolicy(id, { hidden: true }, opts) }
  unhide(id, opts) { return this.updatePolicy(id, { hidden: false }, opts) }
  async remove(id, opts) {
    await this.mutate(id, opts, async (r, state) => {
      if (r.owner !== 'hsocial') throw fail('只能删除 hsocial 自建服务，请在原应用管理或隐藏外部来源', 'FORBIDDEN')
      await this.oauth.signOut(r.id, opts)
      delete state.managed[r.id]
      delete state.policies.entries[r.id]
      delete state.migration.legacyIds[r.id]
      return null
    })
    return { ok: true }
  }
  oauthAuthProvider(spec) {
    if (!spec || spec.transport !== 'http' || !spec.url) return undefined
    if (Object.keys(spec.headers || {}).some((k) => /^authorization$/i.test(k))) return undefined
    if (!this.oauth.hasTokens(spec.id, spec.url)) return undefined
    return this.oauth.createTransportAuthProvider(spec.id, spec.url)
  }
  async oauthRecord(id, options) {
    await this.refresh()
    const record = this.require(id)
    if (options.expectedRevision != null && options.expectedRevision !== record.policy.revision) throw fail('策略已更新，请刷新后重试', 'REVISION_CONFLICT')
    this.oauth.assertFlow(record.id, options.flowId)
    return record
  }
  async oauthStart(id, options = {}, { remote = false, begin = false } = {}) {
    if (remote && !begin) throw fail('请通过本机桌面发起授权', 'FORBIDDEN')
    const redirectUri = begin ? validateRedirect(options.redirectUri) : undefined
    const record = await this.oauthRecord(id, options)
    if (!record.runtimeUrl || record.drifted) throw fail('仅有效的远程 HTTP MCP 服务支持 OAuth 授权登录')
    return this.oauth.signIn(record.id, record.runtimeUrl, { ...options, authMode: this.get(record.id).authMode, redirectUri, sourceId: selectedSource(record).id })
  }
  async oauthFinish(id, options) {
    const record = await this.oauthRecord(id, options)
    return this.oauth.finish(record.id, options)
  }
  async oauthCancel(id, options = {}) {
    const record = await this.oauthRecord(id, options)
    this.oauth.cancelSignIn(record.id, options)
    return { oauth: this.get(record.id).oauth }
  }
  async oauthSignOut(id, options = {}) {
    const record = await this.oauthRecord(id, options)
    await this.oauth.signOut(record.id, options)
    return { oauth: this.get(record.id).oauth }
  }
  async check(id) {
    await this.refresh()
    const r = this.require(id), source = selectedSource(r)
    const v = this.view(r, [])
    if (!v.actions.canCheck) return v.health
    if (source.spec.catalogId === filesystemId) allowedDirectory(source.spec.env.ALLOWED_DIR, this)
    const spec = runtimeSpec(r, source, null, 'probe')
    const authProvider = this.oauthAuthProvider(spec)
    const result = await probe(spec, { authProvider })
    await this.refresh()
    const current = this.records.get(r.id)
    if (!current || r.key !== current.key || r.runtimeUrl !== current.runtimeUrl || selectedSource(current)?.id !== source.id || r.policy.revision !== current.policy.revision) throw fail('探测时来源已改变', 'REVISION_CONFLICT')
    this.health.set(r.id, result)
    this.revision++
    this.emitEvent({ channel: 'mcp:changed', hostId: this.host, revision: this.revision })
    return result
  }
  async confirmMigration({ legacyId, decision, instanceId, expectedRevision }) {
    await this.refresh()
    await this.store.edit(state => {
      const row = state.migration.pending.find(p => p.legacyId === legacyId)
      if (!row || !['share','keep_native','dismiss','relink'].includes(decision)) throw fail('无效的迁移决定')
      if (decision === 'dismiss' && expectedRevision != null && expectedRevision !== (state.policies.entries[row.instanceId]?.revision ?? this.records.get(row.instanceId)?.policy.revision ?? state.policies.revision)) throw fail('迁移状态已变化', 'REVISION_CONFLICT')
      if (decision !== 'dismiss') {
        const r = this.require(decision === 'relink' ? instanceId : row.instanceId)
        if (r.owner !== 'agent' || !selectedSource(r) || (r.drifted && decision !== 'relink')) throw fail('请重新选择有效来源')
        const current = state.policies.entries[r.id] || r.policy
        if (expectedRevision != null && expectedRevision !== current.revision) throw fail('策略已更新', 'REVISION_CONFLICT')
        state.migration.legacyIds[legacyId] = r.id
        state.policies.entries[r.id] = { ...current, shareWithOtherAgents: decision === 'share', revision: current.revision + 1 }
        rememberSources(state.policies, r)
      }
      state.migration.pending = state.migration.pending.filter(p => p !== row)
    })
    await this.refresh()
    const file = join(this.homeDir, 'workbench.json')
    await withFileTransaction(join(this.homeDir, '.workbench.lock'), async () => {
      const old = await readPrivateJsonStrict(file, { requireObject: true })
      if (old?.customPlugins) await writePrivateJson(file, { ...old, customPlugins: this.unresolved(old.customPlugins) })
    })
    return structuredClone(this.migration)
  }
}
