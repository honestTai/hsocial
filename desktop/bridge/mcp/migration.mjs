import { basename } from 'node:path'
import { fail, policyFor, rememberSources } from './policy-store.mjs'
import { mcpInstanceKey, mcpDefinitionKey } from './identity.mjs'
import { MCP_CATALOG } from './catalog.mjs'

// Used exclusively to recognize v3 dismissal records.
export function mcpSignature({ url = '', command = '', args = [] } = {}) {
  const target = url || (args.includes('mcp-remote') ? args.find((a) => /^https?:\/\//i.test(a)) : '')
  if (target) return `url:${target.toLowerCase().replace(/\/+$/, '')}`
  const program = basename(String(command)).replace(/\.(?:cmd|exe)$/i, '').toLowerCase()
  const rest = args.map(String)
  if (['npx', 'bunx', 'pnpx', 'uvx', 'pipx'].includes(program)) {
    const pkg = rest.find((a) => !a.startsWith('-') && !['run', 'dlx', 'exec'].includes(a))
    // Same package with other options can be another account or database.
    const options = rest.slice(rest.indexOf(pkg) + 1).filter((a) => !/^--?(?:y|yes|stdio)$/.test(a))
    return `pkg:${String(pkg ?? '').replace(/(.)@[^/@]*$/, '$1').toLowerCase()} ${options.join(' ')}`.trim()
  }
  return `run:${program} ${rest.join(' ')}`.trim()
}

export function managedSpec(spec, id) {
  const { name, description = '', catalogId = null, transport = spec.url ? 'http' : 'stdio', authMode, command, url = '', args = [], env = {}, headers = {}, cwd } = spec
  return {
    owner: 'hsocial',
    id,
    name,
    description,
    catalogId,
    transport,
    ...(authMode && ['none', 'oauth', 'api_key'].includes(authMode) ? { authMode } : {}),
    command,
    url,
    args,
    env,
    headers,
    cwd,
  }
}
export function migrateLegacy(state, legacy, records) {
  if (state.migration.version) return
  const { entries } = state.policies
  const migration = { version: 2, legacyIds: {}, pending: [] }
  const external = [...records.values()].filter(r => r.owner === 'agent')
  const set = (r, patch) => {
    if (!entries[r.id]) entries[r.id] = { ...policyFor(r.owner, patch), revision: 1 }
    if (r.owner === 'agent') rememberSources(state.policies, r)
  }
  const scope = p => ({ agents: p.agents, projects: p.projects, disabledTools: p.disabledTools || [] })
  for (const p of legacy.customPlugins || []) {
    if (typeof p?.id !== 'string' || !/^[\w.-]{1,96}$/.test(p.id) || Object.hasOwn(Object.prototype, p.id)) throw fail('旧 MCP 标识无效，已保留原文件')
    if (!p.sourceAgents?.length) {
      state.managed[p.id] ??= managedSpec(p, p.id)
      set(state.managed[p.id], { ...scope(p), mode: p.enabled === false ? 'disabled' : 'managed' })
      migration.legacyIds[p.id] = p.id
      continue
    }
    const candidates = external.filter(r => r.sources.some(s => p.sourceAgents.includes(s.agentId)))
    const match = candidates.find(r => r.key === mcpInstanceKey({ ...p, disabledTools: [] }))
    if (!match) {
      const drift = candidates.some(r => r.sources.some(s => s.nativeName === p.name || mcpDefinitionKey(s.spec) === mcpDefinitionKey(p)))
      migration.pending.push({ legacyId: p.id, migrationState: drift ? 'drifted' : 'orphaned', needsShareReview: false, instanceId: null })
      continue
    }
    migration.legacyIds[p.id] = match.id
    if (p.enabled !== false && !entries[match.id]?.shareWithOtherAgents) migration.pending.push({ legacyId: p.id, migrationState: 'matched', needsShareReview: true, instanceId: match.id })
    set(match, { ...scope(p), mode: p.enabled === false ? 'disabled' : 'follow_native' })
  }
  for (const r of external) if (r.sources.some(s => legacy.dismissedMcps?.includes(mcpSignature(s.spec)))) {
    set(r, {})
    entries[r.id].hidden = true
  }
  for (const id of ['chrome-devtools','google','xcode','playwright','cloudflare']) {
    const p = legacy.builtinScopes?.[id]
    const enabled = legacy.pluginStates?.[id]
    if (!p && enabled == null) continue
    let r = records.get(id)
    if (!r && (id === 'playwright' || id === 'cloudflare') && enabled) {
      const template = MCP_CATALOG.find(t => t.id === (id === 'playwright' ? 'io.github.playwright/mcp' : 'com.cloudflare/docs-mcp'))
      r = state.managed[id] = managedSpec({ ...template, catalogId: template.id }, id)
    }
    if (r) set(r, { ...scope(p || {}), mode: (enabled ?? r.policy.mode !== 'disabled') ? 'managed' : 'disabled' })
  }
  state.migration = migration
}
