import { ACP_HARNESSES } from '../acp-harnesses.mjs'
import { allows } from './policy-store.mjs'
import { allowedDirectory, filesystemId } from './filesystem.mjs'
import { hasExplicitChromeEndpointArgs, isChromeDevtoolsMcpSpec, mcpSecrets, redactMcpText } from './identity.mjs'
import { extractEnvPlaceholders, findMissingLocalMcpTarget, resolveRuntimeArgs, resolveRuntimeHeaders, resolveServerRuntimeEnv, resolveEnvValue } from './config.mjs'

export function getAgentMcpCapabilities(agentId, protocol) {
  const claude = ['claude-code', 'claude'].includes(agentId)
  const adapter = agentId === 'codex' ? 'codex' : claude ? (['claude','claude-cli'].includes(protocol) ? 'claude-cli' : 'claude-acp') : 'acp'
  return { agentId, protocol: adapter, supportsSessionMcp: !ACP_HARNESSES[agentId]?.noSessionMcp,
    strictMcpConfig: adapter === 'claude-cli', supportsNativeSuppression: ['codex','claude-cli'].includes(adapter) }
}
export const validCodexKey = name => /^[\w-]+$/.test(name)
export const codexSuppressionArgs = plan => (plan?.nativeSuppressions || []).flatMap(({ nativeName }) =>
  validCodexKey(nativeName) ? ['-c', `mcp_servers.${nativeName}.enabled=false`] : [])

export function credentials(spec) {
  const { resolved, missing } = resolveServerRuntimeEnv(spec.env)
  const refs = extractEnvPlaceholders(spec.url, spec.args, spec.headers, spec.env)
  const emptyHeaders = Object.keys(spec.headers || {}).filter(key => !spec.headers[key]?.trim())
  const missingKeys = [...new Set([...missing, ...emptyHeaders, ...refs.filter(k => !resolveEnvValue('${' + k + '}', resolved))])]
  return { envKeys: [...new Set([...Object.keys(spec.env || {}), ...refs])], headerKeys: Object.keys(spec.headers || {}), missingKeys }
}
export function runtimeSpec(record, source, projectId, name) {
  const { spec } = source
  const { resolved: env } = resolveServerRuntimeEnv(spec.env)
  return { id: record.id, name, displayName: redactMcpText(spec.name, mcpSecrets(spec)), transport: spec.transport, command: spec.command,
    authMode: spec.authMode || record.authMode, url: resolveEnvValue(spec.url, env), headers: resolveRuntimeHeaders(spec.headers, env), args: resolveRuntimeArgs(spec.args, env), env,
    cwd: spec.cwd, missingTarget: findMissingLocalMcpTarget(spec), sourcePlugin: spec.sourcePlugin, official: record.owner === 'builtin',
    isolation: record.policy.isolation, projectId, enabledTools: spec.enabledTools,
    disabledTools: [...new Set([...(spec.disabledTools || []), ...record.policy.disabledTools])] }
}

function binding(record, cap, projectId, selected, available, includeMissing) {
  const { id, owner, policy, sources } = record
  const { agentId, strictMcpConfig } = cap
  const eligible = sources.filter(s => s.status === 'present' && (!s.projectId || projectId === s.projectId))
  const native = eligible.filter(s => s.agentId === agentId)
  const source = policy.preferredSourceId ? eligible.find(s => s.id === policy.preferredSourceId) : native[0] || eligible[0]
  const suppressible = s => cap.protocol === 'codex' && s.kind === 'config' && validCodexKey(s.nativeName)
  const enforcement = !native.length || strictMcpConfig || native.every(suppressible) ? 'full' : native.some(suppressible) ? 'partial' : 'external'
  const answer = (mode, reasonCode, level = enforcement) => ({ id, agentId, mode, reasonCode, enforcement: level, source,
    unsuppressedChrome: !strictMcpConfig && native.some(s => (mode === 'native' || !suppressible(s)) &&
      isChromeDevtoolsMcpSpec(s.spec) && (s.spec.url || hasExplicitChromeEndpointArgs(s.spec.args))),
    suppress: mode !== 'native' ? native.filter(suppressible) : [] })
  if (!cap.supportsSessionMcp) return answer('unsupported', 'no_session_mcp', 'none')
  if (policy.mode === 'disabled') return answer('disabled', 'disabled')
  if (!selected) return answer('disabled', 'not_selected')
  if (!allows(policy.agents, agentId) || !allows(policy.projects, projectId)) return answer('disabled', 'out_of_scope')
  if (!source || (owner === 'agent' && !native.length && sources.some(s => s.agentId === agentId && s.status === 'disabled' && (!s.projectId || projectId === s.projectId)))) return answer('disabled', 'source_unavailable')
  if (!available(id, projectId)) return answer('disabled', 'unavailable')
  if (owner === 'agent' && !native.length && !policy.shareWithOtherAgents) return answer('unshared', 'not_shared', 'none')
  if (native.length && !strictMcpConfig && policy.mode === 'follow_native' && !policy.disabledTools.length) return answer('native', 'follow_native', 'external')
  if (credentials(source.spec).missingKeys.length) return answer('disabled', 'needs_config')
  if (native.length && !strictMcpConfig && enforcement === 'external') return answer('native', 'cannot_suppress', 'external')
  if (!includeMissing && findMissingLocalMcpTarget(source.spec)) return answer('disabled', 'missing_dependency')
  return answer('managed', strictMcpConfig && native.length ? 'strict_config' : 'managed')
}

export class ChromeMcpResolver {
  static decide(bindings) {
    // ACP and special plugin entries can survive a host-side opt-out.
    // A still-active explicit native endpoint must not start a second browser.
    if (bindings.some(b => b.unsuppressedChrome)) return { inject: false, reasonCode: 'explicit_endpoint' }
    const active = bindings.filter(b => ['managed','native'].includes(b.mode))
    const chrome = active.filter(b => b.id !== 'chrome-devtools' && isChromeDevtoolsMcpSpec(b.source.spec))
    if (chrome.some(b => b.source.spec.url || hasExplicitChromeEndpointArgs(b.source.spec.args))) return { inject: false, reasonCode: 'explicit_endpoint' }
    if (chrome.some(b => b.mode === 'native' || b.source.owner === 'agent')) return { inject: false, reasonCode: 'native_chrome' }
    return active.some(b => b.id === 'chrome-devtools') ? { inject: true, reasonCode: 'authorized' } : { inject: false, reasonCode: 'not_authorized' }
  }
}

export class McpRuntimePlanner {
  constructor(registry) { this.registry = registry }
  #select({ agentId, protocol, projectId = null, mcpServerIds = null, _noTools = false, includeMissing = false }) {
    const reg = this.registry
    const capabilities = getAgentMcpCapabilities(agentId, protocol || reg.protocol(agentId))
    const ids = mcpServerIds && new Set(mcpServerIds.map(id => reg.resolveId(id)))
    const bindings = [...reg.records.values()].map(r => binding(r, capabilities, projectId, !_noTools && (!ids || ids.has(r.id)), reg.available, includeMissing))
    const chromeDecision = ChromeMcpResolver.decide(bindings)
    for (const b of bindings) {
      if (b.mode !== 'managed') continue
      const { id, source } = b
      if (source.spec.catalogId === filesystemId) {
        try { allowedDirectory(source.spec.env.ALLOWED_DIR, reg) } catch {
          b.mode = 'disabled'
          b.reasonCode = 'needs_config'
          continue
        }
      }
      const redundantChrome = id === 'chrome-devtools' ? !chromeDecision.inject :
        (chromeDecision.inject || chromeDecision.reasonCode === 'explicit_endpoint') && source && source.owner !== 'agent' &&
        isChromeDevtoolsMcpSpec(source.spec) && !source.spec.url && !hasExplicitChromeEndpointArgs(source.spec.args)
      if (redundantChrome) {
        b.mode = 'disabled'
        b.reasonCode = 'chrome_duplicate'
      }
    }
    return { capabilities, bindings, chromeDecision }
  }
  // Count effective bindings without building private launch specs or resolving headers.
  agentStats(agentId, protocol) {
    const { capabilities, bindings } = this.#select({ agentId, protocol })
    return { agentId, protocol: capabilities.protocol, supportsSessionMcp: capabilities.supportsSessionMcp,
      nativeCount: bindings.filter(b => b.mode === 'native').length,
      managedCount: bindings.filter(b => b.mode === 'managed').length,
      disabledCount: bindings.filter(b => b.mode === 'disabled').length }
  }
  resolve(opts = {}) {
    const reg = this.registry
    const { agentId, projectId = null, _noTools = false } = opts
    const { capabilities, bindings, chromeDecision } = this.#select(opts)
    const plan = { revision: reg.revision, agentId, protocol: capabilities.protocol, capabilities, nativePassThrough: [], managedMounts: [],
      nativeSuppressions: [], blocked: [], unsupported: [], systemServices: capabilities.supportsSessionMcp && !_noTools ? ['workbench_agents'] : [], chromeDecision }
    const servers = []
    const used = new Set(['workbench_agents','hsocial-chrome','hsocial_google', ...bindings.flatMap(b => b.suppress.map(s => s.nativeName))])
    for (const b of bindings) if (b.mode === 'native') used.add(b.source.nativeName)
    for (const b of bindings) {
      const { id, source, suppress } = b
      for (const s of suppress) plan.nativeSuppressions.push({ id, nativeName: s.nativeName })
      if (b.mode === 'native') plan.nativePassThrough.push({ id, sourceId: source.id })
      else if (b.mode === 'managed' && id === 'chrome-devtools') plan.systemServices.push(id)
      else if (b.mode === 'managed') {
        const r = reg.records.get(id)
        const raw = redactMcpText(source.spec.name, mcpSecrets(source.spec)).toLowerCase().replace(/[^a-z0-9_-]+/g,'_').slice(0, 48)
        const base = r.owner === 'builtin' ? source.spec.name : `plugin_${raw || 'mcp'}`
        let name = base
        for (let i = 2; used.has(name) && id !== 'google'; i++) name = `${base}_${i}`
        used.add(name)
        plan.managedMounts.push({ id, sourceId: source.id, name })
        servers.push(runtimeSpec(r, source, projectId, name))
      } else plan[b.mode === 'unsupported' ? 'unsupported' : 'blocked'].push({ id, reasonCode: b.reasonCode })
    }
    return { plan, servers, bindings: bindings.map(({ source, suppress, unsuppressedChrome, ...b }) => b) }
  }
  plan(opts) {
    const { plan } = this.resolve(opts)
    // Only the private resolution used by Codex needs exact native names.
    for (const row of plan.nativeSuppressions) {
      const r = this.registry.require(row.id)
      row.nativeName = redactMcpText(row.nativeName, mcpSecrets(r.sources[0].spec))
    }
    return plan
  }
}
