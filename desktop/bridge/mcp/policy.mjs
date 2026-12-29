export const fail = (message, code = 'USAGE') => Object.assign(new Error(message), { code })
const ids = values => {
  if (!Array.isArray(values) || values.some(id => typeof id !== 'string' || !id.trim() || id.length > 256 || /[\0\r\n]/.test(id))) throw fail('无效的作用域或工具名称')
  return [...new Set(values)]
}
export function normalizeScope(value) {
  if (value == null || value.mode === 'all') return { mode: 'all' }
  if (value.mode === 'none') return { mode: 'none' }
  if (Array.isArray(value)) return value.length ? { mode: 'include', ids: ids(value) } : { mode: 'none' }
  if (['include','exclude'].includes(value.mode)) {
    const list = ids(value.ids)
    return value.mode === 'include' && !list.length ? { mode: 'none' } : { mode: value.mode, ids: list }
  }
  throw fail('无效的 MCP 作用域')
}
export const allows = (scope, id) => scope.mode === 'all' || (scope.mode === 'include' && scope.ids.includes(id)) || (scope.mode === 'exclude' && !scope.ids.includes(id))
export const legacyScope = s => s.mode === 'all' ? null : s.mode === 'include' ? s.ids : []
export function policyFor(owner, patch = {}, current = {}) {
  const external = owner === 'agent'
  const merged = { mode: external ? 'follow_native' : 'managed', shareWithOtherAgents: false, hidden: false,
    preferredSourceId: null, disabledTools: [], isolation: 'session', ...current, ...patch }
  const { mode, isolation, shareWithOtherAgents, hidden, preferredSourceId } = merged
  if (!['managed','disabled', ...(external ? ['follow_native'] : [])].includes(mode) || !['session','project','shared'].includes(isolation) ||
      typeof hidden !== 'boolean' || typeof shareWithOtherAgents !== 'boolean' || (preferredSourceId !== null && !/^src_[a-f0-9]+$/.test(preferredSourceId))) throw fail('无效的 MCP 策略')
  return { mode, agents: normalizeScope(merged.agents), projects: normalizeScope(merged.projects), disabledTools: ids(merged.disabledTools),
    shareWithOtherAgents, isolation, hidden, preferredSourceId, revision: current.revision || 0 }
}
