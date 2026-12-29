import { redactMcpText, sanitizeUrlForPublic } from './identity.mjs'
import { projectSync, syncResult } from './sync.mjs'
import { fail } from './policy.mjs'

export const policyFields = ['agents','projects','disabledTools','mode','shareWithOtherAgents','isolation','hidden','preferredSourceId']
const base = ['id','instanceId','expectedHostId','expectedRevision','clientRequestId']
const add = ['rawInput','catalogId','name','description','sourceId','forceNew','env','headers','authMode','confirm','enabled','expectedTransport', ...policyFields]
const fields = {
  capabilities: ['agentId','protocol'], list: ['includeHidden','projectId'], get: [], sources: [], refresh: ['includeHidden','projectId'],
  runtime: [], catalog: [], plan: ['agentId','protocol','projectId','mcpServerIds'], previewAdd: add, check: [], add,
  updatePolicy: [...policyFields,'patch'], update: [...policyFields,'enabled','env'], setEnabled: ['enabled'], setShare: ['shareWithOtherAgents','enabled','shareWithAllAgents'],
  setSecret: ['key','value','target'], forget: [], unhide: [], remove: [], confirmMigration: ['decision','legacyId'],
  oauthBegin: ['redirectUri','clientId','clientSecret','force','clearCustomClient','flowId'], oauthFinish: ['flowId','state','code'],
  oauthCancel: ['flowId'], oauthSignOut: ['flowId'], syncExport: ['includePolicy','includeDisabledTools'], syncImport: ['payload'],
}
const pick = (p, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(p, k)).map(k => [k,p[k]]))
export function remoteMcpInput(method, p) {
  if (!Object.hasOwn(fields, method.slice(4))) throw fail('仅限本机调用', 'FORBIDDEN')
  const result = pick(p, [...base, ...fields[method.slice(4)]])
  if (method === 'mcp.syncImport') result.payload = projectSync(result.payload)
  if (result.patch) result.patch = pick(result.patch, policyFields)
  if (method === 'mcp.add' && !result.instanceId && !result.sourceId && !result.catalogId && result.confirm !== true) {
    throw Object.assign(new Error('远程添加原始 MCP 配置需要明确确认'), { code: 'CONFIRM_REQUIRED' })
  }
  return result
}

// Positive field allowlist also applies at the final relay hop, even for older hosts.
const safeFields = new Set(`schemaVersion hostId revision summary total hidden enabled pending items item catalog agentCapabilities sourceErrors migration
  hub upstreams connected activeProcesses watcherActive watchedDirs agentStats nativeCount managedCount disabledCount
  version legacyIds legacyId migrationState needsShareReview instanceId id definitionId name enName label description enDescription owner pluginId catalogId distribution publisher
  transport sources policy bindings health credentials actions kind agentId agentName projectId nativeName status disabled mode ids agents projects disabledTools
  shareWithOtherAgents isolation preferredSourceId enforcement reasonCode tools checkedAt error envKeys headerKeys missingKeys missingEnvKeys
  canShare canManage canToggle canEditPolicy canCheck canRemove canForget canEditCredentials canManageApp canOAuth category origin author featured requiredEnvKeys trusted requiresInstall
  authMode docsUrl keyUrl oauth supported state expiresAt hasCustomClient hasRefreshToken categories order maintenanceStatus requiresCustomClient accessMode flowId
  protocol supportsSessionMcp strictMcpConfig supportsNativeSuppression capabilities nativePassThrough managedMounts nativeSuppressions blocked unsupported systemServices
  chromeDecision inject sourceId parsed matchKind existingInstances warnings plugin sourceAgents lastCheck probe ok installed broken files`.split(/\s+/))
export function remoteText(value) {
  return redactMcpText(value).replace(/(^|[\s=:("'`])(?:[a-z]:[\\/]|~?\/|\\\\)[^\s]+/gi, '$1***')
}
export function remoteMcpView(v) {
  if (Array.isArray(v)) return v.map(remoteMcpView)
  if (typeof v === 'string') return remoteText(v)
  if (!v || typeof v !== 'object') return v
  const result = {}
  for (const [k, value] of Object.entries(v)) {
    if (k === 'docsUrl' || k === 'keyUrl') {
      const url = sanitizeUrlForPublic(value)
      result[k] = url.startsWith('https://') ? url.split('?')[0] : null
    } else if (k === 'displayTarget') result[k] = ''
    else if (k === 'missingTarget') result[k] = !!value
    else if (k === 'legacyIds' && value && !Array.isArray(value)) result[k] = Object.fromEntries(Object.entries(value).filter(([a,b]) => /^[\w.-]+$/.test(a) && /^[\w.-]+$/.test(b)))
    else if (k === 'error') result[k] = value ? 'MCP 服务检查失败' : null
    else if (safeFields.has(k)) result[k] = remoteMcpView(value)
  }
  return result
}
export function remoteMcpResult(method, result) {
  if (method === 'mcp.syncExport') return projectSync(result)
  if (method === 'mcp.syncImport') return syncResult(result)
  if (['mcp.oauthFinish','mcp.oauthCancel','mcp.oauthSignOut'].includes(method)) {
    return { ...(method === 'mcp.oauthFinish' && { ok: result?.ok === true }), oauth: remoteMcpView(result?.oauth) }
  }
  if (method === 'mcp.oauthBegin') {
    const { status, url, flowId, oauth } = result
    if (['authorized','no_auth_required'].includes(status)) return { status, url: null, flowId: null, oauth: remoteMcpView(oauth) }
    if (status !== 'redirect' || !URL.canParse(url) || !/^[\w-]+$/.test(flowId) || typeof flowId !== 'string') throw fail('无效的授权返回')
    const target = new URL(url)
    const sensitive = /token|secret|password|cookie|api.?key|verifier/i
    const resource = target.searchParams.get('resource')
    if (target.username || target.password || target.hash || !['http:','https:'].includes(target.protocol) ||
        (target.protocol === 'http:' && target.hostname !== '127.0.0.1') || [...target.searchParams.keys()].some(key => sensitive.test(key)) ||
        (resource && (!URL.canParse(resource) || new URL(resource).search || new URL(resource).username || new URL(resource).password))) throw fail('授权地址不安全')
    return { status, url: target.href, flowId, oauth: remoteMcpView(oauth) }
  }
  return remoteMcpView(result)
}
export const mcpManageMethods = Object.fromEntries(Object.keys(fields).map(action => {
  const method = `mcp.${action}`
  const read = ['capabilities','list','get','sources','refresh','runtime','catalog','plan','previewAdd'].includes(action)
  return [method, { grant: read ? 'readonly' : action === 'check' ? 'confirm_writes' : 'full', write: !read,
    params: p => remoteMcpInput(method, p), result: result => remoteMcpResult(method, result), timeoutMs: 60000 }]
}))
