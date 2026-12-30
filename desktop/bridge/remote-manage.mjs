import { downloadFields, previewTooLarge } from './file-preview-error.mjs'
import { GIT_ACTIONS } from './project-git.mjs'
import { mcpManageMethods, remoteText, remoteMcpView } from './mcp/remote.mjs'
import { redact } from '../../dist/core/log.js'

// Workbench management a paired device may do on this computer. Each entry says
// which grant every hop needs, which parameters are accepted, and what is sent
// back. Results never carry launch commands, environment values, skill paths or
// cookies. Changing a device's own grant or remote control is not listed: only
// this computer can do that.
const MAX_FILE_BYTES = 8 * 1024 * 1024
const pick = (value, keys) => Object.fromEntries(keys.filter((k) => value?.[k] !== undefined).map((k) => [k, value[k]]))
const only = (...keys) => (params) => pick(params, keys)
// Transfers use their own authenticated dispatch rather than the management RPC dispatcher.
export const openExportParams = only('target', 'sessionId', 'worktreePath', 'projectId')

function googleStatus({ google } = {}) {
  const status = pick(google, ['available','connected','expired','signingIn','email','enabledServiceIds'])
  status.services = (google?.services || []).map(only('id','name','enName','description','enDescription','kind','group','granted','enabled'))
  return { google: status }
}
const text = (value, max = 300) => (value ? String(redact(String(value))).slice(0, max) : null)

const checkResult = (c) => c && {
  status: c.status, checkedAt: c.checkedAt ?? null, error: text(c.error),
  tools: (c.tools || []).slice(0, 200).map((t) => ({ name: t.name, description: String(t.description || '').slice(0, 200) })),
}
const plugin = (p) => p && remoteMcpView({
  ...pick(p, ['id', 'name', 'enName', 'category', 'description', 'enabled', 'agents', 'projects', 'disabledTools', 'transport', 'catalogId', 'sourceAgents', 'envKeys', 'missingEnvKeys']),
  probe: p.probe ? { status: p.probe.status } : null,
  lastCheck: checkResult(p.lastCheck),
  ...(p.missingTarget ? { broken: true } : {}),
})
const tools = (s) => ({
  plugins: (s.plugins || []).map(plugin),
  customPlugins: (s.customPlugins || []).map(plugin),
  discoveredMcps: (s.discoveredMcps || []).map((d) => ({
    ...pick(d, ['id', 'transport', 'imported', 'isBuiltinHsocial']), name: remoteText(d.name),
    agents: [...new Set((d.sources || []).map((x) => x.agentName))],
  })),
  mcpCatalog: (s.mcpCatalog || []).map((c) => remoteMcpView(pick(c, ['id', 'name', 'category', 'origin', 'author', 'featured', 'description', 'requiredEnvKeys', 'installed']))),
  skills: (s.skills || []).map((k) => pick(k, ['id', 'name', 'description', 'source', 'sourceLabel', 'enabled', 'agents'])),
})
const marketItem = item => Object.fromEntries(Object.entries(pick(item, [
  'id','kind','origin','category','name','enName','author','enAuthor','version','description','enDescription','featured','tags',
  'size','installs','builtin','installed','enabled','installedVersion','updateAvailable','installedAt','hasRemotePackage','trusted',
])).map(([key, value]) => [key, typeof value === 'string' ? remoteText(value) : Array.isArray(value) ? value.map(remoteText) : value]))
const market = (s) => s && {
  ...pick(s, ['registryStatus','lastSyncAt','autoUpdatePlugins','installedExternalCount','updatablePluginCount','updatedAt']),
  registryName: remoteText(s.registryName), registryError: s.registryError ? '市场同步失败' : null,
  catalog: (s.catalog || []).map(marketItem), platforms: (s.platforms || []).map(marketItem),
  workspaceApps: (s.workspaceApps || []).map(marketItem),
}
const marketAction = (r) => ({ ok: r?.ok !== false, pluginId: r?.pluginId ?? null })

// Never forward arbitrary error details or free-form summaries across a device boundary.
export function remoteErrorFields(error) {
  return error?.code === 'too_large' ? downloadFields(error.detail?.file) : confirmationFields(error)
}

export function confirmationFields(error) {
  if (error?.code !== 'CONFIRM_REQUIRED' || !error.detail) return {}
  const { platform, resource, action, confirmToken } = error.detail
  if (![platform, resource, action].every(v => typeof v === 'string' && /^[\w-]{1,64}$/.test(v))) return {}
  const detail = { platform, resource, action, summary: `${platform} ${resource} ${action}` }
  if (typeof confirmToken === 'string' && /^hct_[A-Za-z0-9_-]{24,96}$/.test(confirmToken)) detail.confirmToken = confirmToken
  return { detail }
}

const account = (a) => ({
  ...pick(a, ['platform', 'endpoint', 'account', 'current', 'label', 'tags', 'status', 'updated_at', 'expires_at', 'days_until_expiry', 'recommendations']),
  user: a.user ? { id: a.user.id ?? null, name: a.user.name ?? null } : null,
  cooldownUntil: a.risk_guard?.state === 'cooldown' ? a.risk_guard.cooldown_until ?? null : null,
})
const accounts = (o) => ({
  summary: o.summary,
  platforms: (o.platforms || []).map((p) => ({
    ...pick(p, ['platformId', 'name', 'supportsChromeCapture', 'accountCount', 'healthyCount', 'attentionCount', 'defaultAccount']),
    accounts: (p.accounts || []).map(account),
  })),
})
const project = (p) => p && pick(p, ['id', 'name', 'path', 'isGit', 'branch', 'exists', 'shareGit', 'shareExports'])
const usage = (s) => ({
  scannedAt: s.scannedAt,
  hourly: Array.isArray(s.hourly) ? s.hourly.map((x) => pick(x, ['hour', 'totalTokens', 'requests'])) : undefined,
  daily30: Array.isArray(s.daily30) ? s.daily30.map((x) => pick(x, ['day', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens', 'requests', 'byAgent'])) : undefined,
  sources: s.sources ? pick(s.sources, ['claudeFiles', 'codexFiles', 'geminiFiles', 'kimiFiles', 'qwenFiles', 'opencodeFiles', 'ledgerRecords']) : undefined,
  ranges: Object.fromEntries(Object.entries(s.ranges || {}).map(([key, r]) => [key, {
    bucket: r.bucket,
    previousBucket: r.previousBucket,
    byAgent: r.byAgent,
    byModel: (r.byModel || []).slice(0, 50),
    series: (r.series || []).map((x) => pick(x, ['key', 'label', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens', 'requests', 'byAgent'])),
    insights: Array.isArray(r.insights) ? r.insights.slice(0, 4).map((i) => pick(i, ['kind', 'title', 'enTitle', 'detail', 'enDetail'])) : [],
    sessionCount: Number(r.sessionCount) || 0,
  }])),
})
const usageSessions = (r) => ({
  items: (r?.items || []).slice(0, 100).map((x) => pick(x, [
    'sessionKey', 'agentId', 'model', 'models', 'project', 'sourceKind',
    'startedAt', 'lastAt', 'day', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens', 'requests', 'cacheHitRate',
  ])),
  total: Number(r?.total) || 0,
  page: Number(r?.page) || 1,
  pageSize: Number(r?.pageSize) || 20,
  totalPages: Number(r?.totalPages) || 1,
  scannedAt: r?.scannedAt ?? null,
})
const file = (res) => {
  if (Number(res?.file?.size || 0) > MAX_FILE_BYTES) {
    throw previewTooLarge(res.file)
  }
  return res
}
const GRANT_RANK = { readonly: 0, confirm_writes: 1, full: 2 }

function projectScheduleExecutor(executor, permissionMode, grant = 'readonly') {
  if (!executor || typeof executor !== 'object') return executor
  const gRank = GRANT_RANK[grant] ?? 0
  const isShell = executor.kind === 'shell_command'
  const isFullJob = permissionMode === 'full'
  // Full grant sees editable fields; confirm_writes only sees editable config of non-shell, non-full jobs;
  // readonly never receives raw shell commands, prompts, or escalate prompts.
  const allowDetails = gRank >= 2 || (gRank === 1 && !isShell && !isFullJob)
  if (allowDetails) return executor
  if (isShell) {
    return {
      kind: 'shell_command',
      ...(executor.projectId ? { projectId: executor.projectId } : {}),
      ...(executor.escalate ? { escalate: { onNonZeroExit: executor.escalate.onNonZeroExit !== false } } : {}),
    }
  }
  if (executor.kind === 'bot_task') {
    return pick(executor, ['kind', 'botId', 'delivery'])
  }
  return pick(executor, ['kind', 'projectId', 'agentId', 'agentAuto', 'modelId', 'effort', 'sessionPolicy'])
}

export function projectScheduleJobForGrant(j, grant = 'readonly') {
  if (!j || typeof j !== 'object') return j
  const base = pick(j, [
    'id', 'name', 'description', 'enabled', 'tags', 'origin',
    'trigger', 'permissionMode', 'policy', 'state',
    'scheduleText', 'scheduleTextEn', 'running', 'createdAt', 'updatedAt',
  ])
  return {
    ...base,
    executor: projectScheduleExecutor(j.executor, j.permissionMode, grant),
  }
}

export function projectSchedulesSnapshotForGrant(s, grant = 'readonly') {
  if (!s || typeof s !== 'object') return s
  const lastChange = s.lastChange && typeof s.lastChange === 'object'
    ? {
        ...pick(s.lastChange, ['action', 'jobId', 'sourceSessionId']),
        ...(s.lastChange.job ? { job: projectScheduleJobForGrant(s.lastChange.job, grant) } : {}),
      }
    : undefined
  return {
    ...pick(s, ['channel', 'revision', 'hostName', 'headless', 'timezone', 'settings', 'counts']),
    jobs: (s.jobs || []).map((j) => projectScheduleJobForGrant(j, grant)),
    ...(lastChange ? { lastChange } : {}),
  }
}

const scheduleRuns = (r) => r && {
  jobId: r.jobId,
  total: Number(r.total) || 0,
  runs: (r.runs || []).slice(0, 100).map((x) => pick(x, [
    'id', 'jobId', 'status', 'source', 'attempt', 'scheduledFor',
    'startedAt', 'finishedAt', 'durationMs', 'sessionId', 'projectId', 'escalated',
    'exitCode', 'tokens', 'artifacts', 'summary', 'error',
  ])),
}
const scheduleSaveParams = (p, ctx = {}) => {
  const src = p?.job && typeof p.job === 'object' ? p.job : p
  const job = pick(src, ['id', 'name', 'description', 'enabled', 'tags', 'origin', 'trigger', 'executor', 'permissionMode', 'policy'])
  return {
    job,
    ...(p?.sourceSessionId ? { sourceSessionId: String(p.sourceSessionId).slice(0, 64) } : {}),
    ...(ctx.grant ? { maxPermissionCeiling: ctx.grant } : {}),
  }
}
const confirmed = (...keys) => (params) => ({ ...pick(params, keys), confirm: true })

const SLOW_MS = 180_000
const read = (grant, spec = {}) => ({ grant, ...spec })
const write = (spec = {}) => ({ grant: 'full', write: true, ...spec })
const syncParams = (...keys) => (params, context = {}) => ({
  ...pick(params, keys), _grant: context.grant, _deviceId: context.deviceId,
  _peerHostId: context.peerHostId, _check: context.check,
})

const METHODS = {
  'sync.manifest': read('readonly', { params: syncParams('domains', 'known') }),
  'sync.pull': read('readonly', { params: syncParams('wiki', 'memory', 'data') }),
  'sync.push': write({ grant: 'confirm_writes', params: syncParams('wiki', 'memory', 'data') }),
  'sync.notify': read('readonly', { params: syncParams('sourceHostId', 'domains') }),

  // Tools and marketplace
  'plugins.list': read('readonly', { params: only(), result: tools }),
  'plugins.refresh': read('confirm_writes', { params: only(), result: tools, timeoutMs: 60_000 }),
  'plugins.toggle': write({ params: only('id', 'enabled') }),
  'plugins.importDiscovered': write({ params: only('names'), result: (r) => ({ importedCount: r?.importedCount ?? 0 }) }),
  ...mcpManageMethods,
  'skills.read': read('confirm_writes', { params: only('id'), result: (r) => pick(r, ['id', 'name', 'sourceLabel', 'content']) }),
  'skills.toggle': write({ params: only('id', 'enabled') }),
  'marketplace.list': read('readonly', { params: only(), result: market }),
  'marketplace.status': read('readonly', { params: only(), result: market }),
  'marketplace.refresh': read('confirm_writes', { params: only(), result: market }),
  'marketplace.setRegistry': write({ params: only('url', 'registryUrl'), result: market }),
  'marketplace.setAutoUpdate': write({ params: only('enabled'), result: market }),
  // Only by catalog id: a device never points this computer at a package of its own.
  'marketplace.install': write({ params: only('id'), result: marketAction, timeoutMs: SLOW_MS, required: 'id' }),
  'marketplace.update': write({ params: only('id', 'forceRefresh'), result: marketAction, timeoutMs: SLOW_MS, required: 'id' }),
  'marketplace.uninstall': write({ params: only('id'), result: marketAction }),
  'marketplace.togglePlatform': write({ params: only('id', 'enabled'), result: marketAction }),

  // Platform accounts
  'auth.overview': read('confirm_writes', { params: only(), result: accounts }),
  'auth.status': read('confirm_writes', {
    params: only('platform', 'account'),
    result: (r) => ({ loggedIn: r.status?.logged_in === true, name: r.status?.user?.name ?? null }),
    timeoutMs: 60_000,
  }),
  'auth.use': write({ params: confirmed('platform', 'account'), result: () => ({ ok: true }) }),
  'auth.updateMeta': write({ params: confirmed('platform', 'endpoint', 'account', 'label'), result: () => ({ ok: true }) }),
  'auth.logout': write({ params: confirmed('platform', 'account'), result: () => ({ ok: true }), required: 'account' }),
  'browser.launchSubAccount': write({ params: only('platform'), result: (r) => pick(r, ['sessionId', 'platform']), timeoutMs: 60_000 }),
  'browser.captureOneClick': write({
    params: (p) => ({ ...pick(p, ['platform', 'sessionId']), ...(p.sessionId ? { mode: 'isolated' } : {}), openLoginIfNeeded: false, accountMode: 'auto', confirm: true }),
    result: (r) => ({ status: r?.status ?? null, message: text(r?.message) }),
    timeoutMs: SLOW_MS,
  }),
  // The default session belongs to the computer; a device may only close the login window it opened.
  'browser.close': write({
    params: (p) => {
      if (!/^sub-[\w-]{8,64}$/.test(String(p.sessionId || ''))) throw Object.assign(new Error('只能关闭账号登录窗口'), { code: 'restricted' })
      return { sessionId: p.sessionId }
    },
    result: () => ({ ok: true }),
  }),

  // Google for the assistant on this computer. The browser runs on the caller; the grant stays here.
  'google.status': read('confirm_writes', { params: only(), result: googleStatus }),
  // Whoever may talk to the assistant may connect an account for it.
  'google.begin': write({ grant: 'confirm_writes', params: only('redirectUri', 'client', 'serviceIds'), result: only('url') }),
  'google.setServices': write({ params: only('serviceIds'), result: googleStatus }),
  'google.finish': write({ grant: 'confirm_writes', params: only('state', 'code'), result: googleStatus, timeoutMs: 40_000 }),
  'google.signOut': write({ params: only(), result: googleStatus }),

  // Agents
  'acp.checkAgentUpdates': read('confirm_writes', { timeoutMs: SLOW_MS }),
  'acp.installAgent': write({ timeoutMs: SLOW_MS }),
  'acp.updateAgent': write({ timeoutMs: SLOW_MS }),
  'acp.updateAgentSettings': write(),
  'acp.oneClickSetup': write({ timeoutMs: SLOW_MS }),
  'acp.cancelAgentJob': write(),

  // API providers. A key can be sent in but is never sent back, only its last four characters.
  'providers.list': read('confirm_writes', { params: only() }),
  'providers.save': write({ params: (p) => ({ agentId: p.agentId, provider: pick(p.provider, ['id', 'source', 'name', 'note', 'web', 'icon', 'base', 'key', 'keyField', 'protocol', 'models', 'modelList', 'confirmKeyReuse', 'confirmKeyReuseOrigin', 'cloneFrom']) }) }),
  'providers.apply': write({ params: (p) => ({ agentId: p.agentId, provider: pick(p.provider, ['id', 'source', 'name', 'note', 'web', 'icon', 'base', 'key', 'keyField', 'protocol', 'models', 'modelList', 'env', 'confirmKeyReuse', 'confirmKeyReuseOrigin', 'cloneFrom']) }) }),
  'providers.connect': write({ params: (p) => ({ agentId: p.agentId, provider: pick(p.provider, ['id', 'source', 'name', 'note', 'web', 'icon', 'base', 'key', 'keyField', 'protocol', 'models', 'modelList', 'env', 'confirmKeyReuse', 'confirmKeyReuseOrigin', 'cloneFrom']) }), timeoutMs: 40_000 }),
  'providers.syncAgents': write({ params: only('agentId', 'id', 'targetAgentIds', 'activate') }),
  'providers.use': write({ params: only('agentId', 'id') }),
  'providers.adopt': write({ params: only('agentId') }),
  'providers.remove': write({ params: only('agentId', 'id') }),
  'providers.move': write({ params: only('agentId', 'id', 'delta') }),
  'providers.test': write({ params: (p) => ({ agentId: p.agentId, provider: pick(p.provider, ['id', 'base', 'key', 'protocol', 'confirmKeyReuse', 'confirmKeyReuseOrigin', 'cloneFrom']) }) }),
  'providers.previewCcSwitch': write({ params: only() }),
  'providers.importCcSwitch': write({ params: only('ids') }),

  // Official sign-in of an agent. Shows the page and one-time code, never the credentials.
  'agentLogin.start': write({ params: (p) => ({ agentId: p.agentId, remote: true }) }),
  'agentLogin.status': write({ params: only('agentId') }),
  'agentLogin.submit': write({ params: only('agentId', 'code') }),
  'agentLogin.cancel': write({ params: only('agentId') }),

  'wiki.listVaults': read('readonly', { params: only(), result: r => ({
    vaults: r.vaults.map(only('id', 'kind', 'name', 'projectId', 'pageCount', 'rawCount', 'exists')),
  }) }),
  'wiki.listPages': read('readonly', { params: only('vaultId', 'tag', 'query') }),
  'wiki.readPage': read('readonly', { params: only('vaultId', 'slug') }),
  'wiki.search': read('readonly', { params: only('query', 'vaultId', 'limit') }),
  'wiki.graph': read('readonly', { params: only('vaultId') }),
  'wiki.readRaw': read('readonly', { params: only('vaultId', 'name') }),
  'wiki.listRaw': read('readonly', { params: only('vaultId') }),
  'wiki.savePage': write({ grant: 'confirm_writes', params: only('vaultId', 'slug', 'title', 'body', 'tags', 'sources', 'mode', 'expectedVersion') }),
  'wiki.deletePage': write({ grant: 'confirm_writes', params: only('vaultId', 'slug', 'confirmed', 'expectedVersion') }),
  // A paired device may supply text, never a path on the execution host.
  'wiki.ingestRaw': write({ grant: 'confirm_writes', params: only('vaultId', 'name', 'content') }),

  // What the agents on this computer remember
  'memory.list': read('confirm_writes', { params: only() }),
  'memory.save': write({ params: only('id', 'text', 'projectId') }),
  'memory.remove': write({ params: only('id') }),
  'memory.enable': write({ params: only('enabled') }),

  // Scheduled tasks on this computer (read allowed for readonly with stripped sensitive executor details; writes respect grant & clamp permissionMode)
  'schedules.list': read('readonly', { params: only(), result: (r, ctx = {}) => projectSchedulesSnapshotForGrant(r, ctx.grant || 'readonly') }),
  'schedules.runs': read('readonly', { params: only('id', 'jobId', 'limit'), result: scheduleRuns }),
  'schedules.preview': read('readonly', { params: only('trigger', 'count') }),
  'schedules.save': write({ grant: 'confirm_writes', params: scheduleSaveParams, result: (r, ctx = {}) => ({ job: projectScheduleJobForGrant(r?.job, ctx.grant || 'readonly') }) }),
  'schedules.toggle': write({ grant: 'confirm_writes', params: (p, ctx = {}) => ({ ...pick(p, ['id', 'enabled']), ...(ctx.grant ? { maxPermissionCeiling: ctx.grant } : {}) }), result: (r, ctx = {}) => ({ job: projectScheduleJobForGrant(r?.job, ctx.grant || 'readonly') }) }),
  'schedules.delete': write({ grant: 'confirm_writes', params: (p, ctx = {}) => ({ ...pick(p, ['id']), ...(ctx.grant ? { maxPermissionCeiling: ctx.grant } : {}) }), result: (r) => ({ ok: Boolean(r?.ok) }) }),
  'schedules.trigger': write({ grant: 'confirm_writes', params: (p, ctx = {}) => ({ id: p.id, ...(ctx.grant ? { maxPermissionCeiling: ctx.grant } : {}) }) }),
  'schedules.cancelRun': write({ grant: 'confirm_writes', params: (p, ctx = {}) => ({ id: p.id, ...(ctx.grant ? { maxPermissionCeiling: ctx.grant } : {}) }) }),
  'schedules.resetBreaker': write({ grant: 'confirm_writes', params: (p, ctx = {}) => ({ ...pick(p, ['id', 'enable']), ...(ctx.grant ? { maxPermissionCeiling: ctx.grant } : {}) }), result: (r, ctx = {}) => ({ job: projectScheduleJobForGrant(r?.job, ctx.grant || 'readonly') }) }),
  'schedules.setSettings': write({ params: only('maxConcurrent', 'pausedAll') }),

  // Projects and source files
  'projects.list': read('full', { params: only(), result: (r) => ({ projects: (r.projects || []).map(project) }) }),
  'projects.add': write({ params: only('path', 'name'), result: (r) => ({ project: project(r.project) }) }),
  'projects.remove': write({ params: only('id') }),
  'projects.shareGit': write({ params: only('id', 'enabled') }),
  'projects.shareExports': write({ params: only('id', 'enabled') }),
  'projects.tree': read('full', { params: only('id', 'projectId', 'relDir', 'worktreePath') }),
  'projects.files': read('full', { params: only('id', 'projectId', 'relDir', 'worktreePath') }),
  'projects.readFile': read('full', { params: only('id', 'projectId', 'relPath', 'worktreePath') }),
  'projects.branches': read('full', { params: only('projectId', 'summaryOnly', 'worktreePath') }),
  'projects.switchBranch': write({ params: only('projectId', 'worktreePath', 'kind', 'name', 'expectedBranch', 'expectedHead', 'confirmed') }),
  'projects.gitStatus': read('full', { params: only('id', 'projectId', 'worktreePath') }),
  'projects.gitDiff': read('full', { params: only('id', 'projectId', 'worktreePath', 'relPath', 'staged') }),
  ...Object.fromEntries(Object.entries(GIT_ACTIONS).map(([name, spec]) => {
    const options = { params: only(...spec.params), ...(spec.slowTimeout ? { timeoutMs: SLOW_MS } : {}) }
    return ['projects.' + name, spec.access === 'read' ? read('full', options) : write(options)]
  })),
  'files.readAgent': read('readonly', {
    params: (p, ctx) => ({ ...pick(p, ['projectId', 'sessionId', 'worktreePath']), target: String(p.target || ''),
      known: p.known, original: p.original === true, remote: true, _grant: ctx?.grant || 'readonly' }),
    result: file,
  }),

  // Settings
  'usage.summary': read('readonly', { params: only('forceRefresh'), result: usage, timeoutMs: 60_000 }),
  'usage.sessions': read('readonly', {
    params: only('range', 'agentId', 'day', 'query', 'sortBy', 'sortDir', 'page', 'pageSize', 'forceRefresh'),
    result: usageSessions,
    timeoutMs: 60_000,
  }),
  'doctor.run': read('confirm_writes', { params: only(), timeoutMs: 60_000 }),
  'config.list': read('confirm_writes', { params: only() }),
  'config.set': write({ params: confirmed('key', 'value') }),
  'config.unset': write({ params: confirmed('key') }),
  'workspace.instructions': write({
    params: (p) => (p.action === 'save' ? { action: 'save', instructions: p.instructions } : {}),
    result: only('instructions'),
  }),
}

export const manageSpec = (method) => (Object.hasOwn(METHODS, method) ? METHODS[method] : null)

export async function runManage(spec, method, params, dispatch, context = {}) {
  if (spec.required && !String(params[spec.required] || '').trim()) {
    throw Object.assign(new Error('缺少操作目标'), { code: 'invalid_params' })
  }
  const { permissionCeiling: _c, expectedHostId: _h, viaDeviceId: _v, ...rest } = params
  const result = await dispatch(method, spec.params ? spec.params(method.startsWith('mcp.') ? params : rest, context) : rest)
  return spec.result ? spec.result(result, context) : result
}
