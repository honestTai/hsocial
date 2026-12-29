import { digest, mcpSecrets, redactMcpText } from './identity.mjs'
import { fail, policyFor } from './policy.mjs'
import { NPX_CMD } from './config.mjs'

const unsafe = () => fail('配置含本机路径或无法安全分离的参数，请在目标设备手动配置', 'UNSAFE_SYNC')
const keyPattern = /^[A-Za-z0-9_][\w.-]{0,95}$/
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const suspicious = /(?:Bearer|Basic)\s|(?:sk|gh[pousr]|github_pat|xox[baprs])[-_]|[A-Za-z0-9_-]{36,}|(?:token|cookie|password|api.?key|secret|credential|auth)\s*[:=]/i
const keys = values => {
  if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !keyPattern.test(value) || (suspicious.test(value) && !uuid.test(value)) || Object.hasOwn(Object.prototype, value))) throw unsafe()
  return [...new Set(values)].sort()
}
const blanks = values => Object.fromEntries(values.map(key => [key, '']))
function policy(input) {
  const clean = policyFor('hsocial', input)
  const result = {}
  for (const field of ['mode','agents','projects','isolation','disabledTools']) {
    if (input[field] === undefined) continue
    if (field === 'disabledTools') result[field] = keys(clean[field])
    else if (clean[field]?.ids) result[field] = { mode: clean[field].mode, ids: keys(clean[field].ids) }
    else result[field] = clean[field]
  }
  return result
}
function safeCommand(command, args) {
  if (typeof command !== 'string' || !command) throw unsafe()
  const executable = command.replace(/\.cmd$/i, '')
  if (!keyPattern.test(executable) || suspicious.test(executable) || !Array.isArray(args) || /^(?:bash|sh|zsh|cmd|pwsh|powershell|env|curl|wget)(?:\.exe)?$/i.test(executable)) throw unsafe()
  let hasPackage = false
  for (const arg of args) {
    if (typeof arg !== 'string' || suspicious.test(arg) || /(?:secret|auth|passw|cookie|token|key|header|credential|bearer|^-[Hecp]$|--eval)/i.test(arg)) throw unsafe()
    if (/^--?[a-z][\w-]*(?:=(?:true|false|\d{1,6}))?$/i.test(arg)) continue
    if (!hasPackage && /^(npx|uvx|bunx|pnpx)$/i.test(executable) && /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:@(?:latest|[\d.]+))?$/.test(arg)) {
      hasPackage = true
      continue
    }
    if (!/^(?:stdio|run|serve|start|true|false|\d{1,6})$/.test(arg)) throw unsafe()
  }
  return { command: executable, args: [...args] }
}
function safeUrl(raw) {
  if (typeof raw !== 'string' || !URL.canParse(raw) || /[\\$%]/.test(raw)) throw unsafe()
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || suspicious.test(url.host) ||
      !/^\/(?:[a-z][a-z0-9_-]{0,23}\/)*[a-z0-9_-]{0,24}$/i.test(url.pathname) || /(?:token|secret|key|auth|password|cookie)|localhost|127\.0\.0\.1|\[::1\]/i.test(url.hostname + url.pathname)) throw unsafe()
  return url.href
}
function label(value) {
  if (typeof value !== 'string' || suspicious.test(value) || /[\\/:=${}\r\n]/.test(value)) return ''
  return redactMcpText(value).slice(0, 160)
}
export function projectSync(payload) {
  const common = { policy: policy(payload.policy || {}) }
  if (payload.catalogId) {
    if (typeof payload.catalogId !== 'string' || !/^[\w.-]+(?:\/[\w.-]+)?$/.test(payload.catalogId)) throw unsafe()
    return { ...common, catalogId: payload.catalogId }
  }
  const target = payload.url ? { url: safeUrl(payload.url) } : safeCommand(payload.command, payload.args)
  const envKeys = keys(payload.envKeys)
  const headerKeys = keys(payload.headerKeys)
  if (envKeys.some(key => !/^[A-Za-z_]\w*$/.test(key)) || headerKeys.some(key => !/^[\w-]+$/.test(key))) throw unsafe()
  return { ...common, ...target, name: label(payload.name) || 'MCP', description: label(payload.description),
    authMode: ['none','oauth','api_key'].includes(payload.authMode) ? payload.authMode : 'none', envKeys, headerKeys }
}
export async function exportSync(reg, input) {
  await reg.refresh()
  const { spec, policy: current } = reg.syncSource(input.instanceId)
  const patch = {}
  if (input.includePolicy !== false) Object.assign(patch, { agents: current.agents, projects: current.projects, isolation: current.isolation, mode: current.mode === 'disabled' ? 'disabled' : 'managed' })
  if (input.includeDisabledTools !== false) patch.disabledTools = [...new Set([...current.disabledTools, ...(spec.disabledTools || [])])]
  const trusted = reg.catalog.find(item => item.trusted && item.id === spec.catalogId)
  if (spec.cwd || spec.enabledTools != null) throw unsafe()
  const secrets = mcpSecrets(spec)
  const payload = trusted ? projectSync({ catalogId: trusted.id, policy: patch }) : projectSync({ ...spec, catalogId: null, authMode: reg.get(input.instanceId).authMode, policy: patch,
    name: redactMcpText(spec.name, secrets), description: redactMcpText(spec.description, secrets),
    envKeys: Object.keys(spec.env || {}), headerKeys: Object.keys(spec.headers || {}) })
  const serialized = JSON.stringify(payload)
  if (secrets.some(secret => secret && serialized.includes(secret))) throw unsafe()
  return payload
}
function identity(spec) {
  const mode = spec.authMode || (Object.keys(spec.env || {}).length || Object.keys(spec.headers || {}).length ? 'api_key' : 'none')
  return digest([spec.catalogId, spec.url ? new URL(spec.url).href : [spec.command, spec.args], mode,
    Object.keys(spec.env || {}).sort(), Object.keys(spec.headers || {}).sort(), spec.cwd || ''])
}
export async function importSync(reg, raw) {
  const input = projectSync(raw)
  const config = input.catalogId ? { catalogId: input.catalogId } : {
    name: input.name, description: input.description, authMode: input.authMode, env: blanks(input.envKeys), headers: blanks(input.headerKeys),
    ...(input.url ? { rawInput: input.url, expectedTransport: 'http' } : { command: input.command === 'npx' ? NPX_CMD : input.command, args: input.args, expectedTransport: 'stdio' }),
  }
  const opts = { remote: true, allowIncomplete: true }
  await reg.refresh()
  const { spec, exact } = reg.parse(config, opts)
  const candidates = exact.length ? exact : [...reg.records.values()].filter(record => record.owner === 'hsocial' && identity(record.sources[0].spec) === identity(spec))
  if (candidates.length > 1) throw unsafe()
  const matched = candidates[0]
  let item = matched ? reg.get(matched.id) : await reg.add({ ...config, ...input.policy }, opts)
  let status = 'already_exists'
  if (matched && item.owner === 'hsocial' && Object.entries(input.policy).some(([key,value]) => digest(item.policy[key]) !== digest(value))) {
    item = await reg.updatePolicy(item.id, input.policy, { expectedRevision: item.policy.revision })
    status = 'updated'
  }
  if (!matched) status = item.credentials.missingKeys.length ? 'needs_config' : item.oauth.state === 'needs_auth' ? 'needs_auth' : 'synced'
  return { ok: true, status, targetInstanceId: item.id, missingKeys: item.credentials.missingKeys, canRemoteOAuth: item.actions.canOAuth }
}
export function syncResult(value) {
  if (!['synced','updated','already_exists','needs_auth','needs_config'].includes(value?.status) || !keyPattern.test(value.targetInstanceId) || typeof value.targetInstanceId !== 'string') throw unsafe()
  return { ok: true, status: value.status, targetInstanceId: value.targetInstanceId, missingKeys: keys(value.missingKeys || []), canRemoteOAuth: value.canRemoteOAuth === true }
}
export async function syncToPeers(reg, params, mesh) {
  const { instanceId, sourceHostId = 'local', targetHostIds, includePolicy, includeDisabledTools } = params
  if (typeof instanceId !== 'string' || !keyPattern.test(instanceId) || typeof sourceHostId !== 'string' || !sourceHostId ||
      [includePolicy, includeDisabledTools].some(value => value !== undefined && typeof value !== 'boolean')) throw fail('同步参数无效')
  if (!Array.isArray(targetHostIds) || !targetHostIds.length || targetHostIds.some(host => typeof host !== 'string' || !host)) throw fail('请选择目标设备')
  const local = host => host === 'local' || host === reg.host
  const call = (host, method, input) => mesh.callPeer(host, method, { ...input, expectedHostId: host }, 60_000)
  const request = { instanceId, includePolicy, includeDisabledTools }
  let payload, blocked
  try {
    payload = local(sourceHostId) ? await exportSync(reg, request) : projectSync(await call(sourceHostId, 'mcp.syncExport', request))
  } catch (error) { blocked = error.code === 'UNSAFE_SYNC' ? unsafe().message : '无法读取来源设备配置' }
  const results = await Promise.all([...new Set(targetHostIds)].map(async hostId => {
    if (!payload) return { hostId, ok: false, status: 'unsupported', error: blocked }
    try {
      const result = local(hostId) ? await importSync(reg, payload) : await call(hostId, 'mcp.syncImport', { payload })
      return { hostId, ...syncResult(result) }
    } catch { return { hostId, ok: false, status: 'error', error: '同步失败，请检查目标设备、权限与目录版本' } }
  }))
  return { sourceHostId, instanceId, results }
}
