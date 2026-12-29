import { redactMcpText } from './identity.mjs'

export const policyFields = ['agents','projects','disabledTools','mode','shareWithOtherAgents','isolation','hidden','preferredSourceId']
const base = ['id','instanceId','expectedHostId','expectedRevision','clientRequestId']
const add = ['rawInput','catalogId','name','description','sourceId','forceNew','env','confirm','enabled', ...policyFields]
const fields = {
  capabilities: ['agentId','protocol'], list: ['includeHidden','projectId'], get: [], sources: [], refresh: ['includeHidden','projectId'],
  runtime: [], catalog: [], plan: ['agentId','protocol','projectId','mcpServerIds'], previewAdd: add, check: [], add,
  updatePolicy: [...policyFields,'patch'], update: [...policyFields,'enabled','env'], setEnabled: ['enabled'], setShare: ['shareWithOtherAgents','enabled'],
  setSecret: ['key','value','target'], forget: [], unhide: [], remove: [], confirmMigration: ['decision','legacyId'],
}
const pick = (p, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(p, k)).map(k => [k,p[k]]))
export function remoteMcpInput(method, p) {
  const result = pick(p, [...base, ...fields[method.slice(4)]])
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
  canShare canManage canToggle canEditPolicy canCheck canRemove canForget canEditCredentials canManageApp category origin author featured requiredEnvKeys trusted requiresInstall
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
    if (k === 'displayTarget') result[k] = ''
    else if (k === 'missingTarget') result[k] = !!value
    else if (k === 'legacyIds' && value && !Array.isArray(value)) result[k] = Object.fromEntries(Object.entries(value).filter(([a,b]) => /^[\w.-]+$/.test(a) && /^[\w.-]+$/.test(b)))
    else if (k === 'error') result[k] = value ? 'MCP 服务检查失败' : null
    else if (safeFields.has(k)) result[k] = remoteMcpView(value)
  }
  return result
}
export const mcpManageMethods = Object.fromEntries(Object.keys(fields).map(action => {
  const method = `mcp.${action}`
  const read = ['capabilities','list','get','sources','refresh','runtime','catalog','plan','previewAdd'].includes(action)
  return [method, { grant: read ? 'readonly' : action === 'check' ? 'confirm_writes' : 'full', write: !read,
    params: p => remoteMcpInput(method, p), result: remoteMcpView, timeoutMs: 60000 }]
}))
