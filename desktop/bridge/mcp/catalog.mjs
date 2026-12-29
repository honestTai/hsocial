import builtinCatalog from './catalog-builtin.json' with { type: 'json' }
import { cleanStr, NPX_CMD, sanitizeHeadersMap, sanitizeEnvMap, extractEnvPlaceholders } from './config.mjs'
import { mcpSecrets, sanitizeUrlForPublic, sanitizeArgsForPublic, redactMcpText } from './identity.mjs'

export const MCP_CATALOG_CATEGORIES = Object.freeze(
  (builtinCatalog.categories || []).map((c) => Object.freeze({ ...c })),
)

function materializeBuiltinEntry(raw) {
  const transport = raw.transport === 'http' || raw.url ? 'http' : 'stdio'
  const url = typeof raw.url === 'string' ? raw.url.trim() : ''
  const headers = sanitizeHeadersMap(raw.headers)
  const env = sanitizeEnvMap(raw.env)
  let command = raw.command ? cleanStr(raw.command, 200) : NPX_CMD
  let args = Array.isArray(raw.args) ? raw.args.map((a) => cleanStr(a, 300)).filter(Boolean) : []
  if (transport === 'http' && url && args.length === 0) {
    args = ['-y', 'mcp-remote', url]
    for (const [hk, hv] of Object.entries(headers)) {
      args.push('--header', `${hk}: ${hv}`)
    }
  }
  return {
    id: raw.id,
    maintenanceStatus: raw.maintenanceStatus,
    requiresCustomClient: raw.requiresCustomClient === true,
    accessMode: raw.accessMode,
    name: raw.name,
    enName: raw.enName || raw.name,
    category: raw.category || 'productivity',
    author: raw.author || 'Model Context Protocol',
    origin: raw.origin || 'vendor',
    featured: Boolean(raw.featured),
    authMode: ['none', 'oauth', 'api_key'].includes(raw.authMode) ? raw.authMode : undefined,
    docsUrl: raw.docsUrl || null,
    keyUrl: raw.keyUrl || null,
    description: raw.description || '',
    enDescription: raw.enDescription || raw.description || '',
    transport,
    ...(url ? { url } : {}),
    command,
    args,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    env,
  }
}

/**
 * Curated built-in catalog loaded from declarative JSON (`catalog-builtin.json`).
 * Designed with the same schema as remote marketplace MCP entries so it can later
 * be served/overridden dynamically from a backend registry without UI changes.
 */
export const MCP_CATALOG = (builtinCatalog.servers || []).map(materializeBuiltinEntry)

function inferAuthMode(item) {
  if (item.authMode && ['none', 'oauth', 'api_key'].includes(item.authMode)) return item.authMode
  const keys = [...new Set([...Object.keys(item.env || {}), ...extractEnvPlaceholders(item.headers, item.args, item.url)])]
  if (keys.length > 0 || Object.keys(item.headers || {}).length > 0) return 'api_key'
  return 'none'
}

/** An MCP published in the marketplace, in the shape of the built-in catalogue. */
export function marketEntry(item) {
  const spec = item?.kind === 'mcp' ? item.mcpSpec : null
  if (!spec?.url && !spec?.command) return null
  const transport = spec.url ? 'http' : 'stdio'
  const url = typeof spec.url === 'string' ? spec.url.trim() : ''
  const headers = sanitizeHeadersMap(spec.headers)
  let command = cleanStr(spec.command || '', 200)
  let args = Array.isArray(spec.args) ? spec.args.map((a) => cleanStr(a, 300)).filter(Boolean) : []
  if (transport === 'http' && url && !command) {
    command = NPX_CMD
    args = ['-y', 'mcp-remote', url]
    for (const [hk, hv] of Object.entries(headers)) {
      args.push('--header', `${hk}: ${hv}`)
    }
  }
  const placeholderKeys = extractEnvPlaceholders(headers, args)
  const requiredKeys = [
    ...(Array.isArray(spec.requiredEnvKeys) ? spec.requiredEnvKeys : []),
    ...placeholderKeys,
  ]
  const env = {
    ...Object.fromEntries(requiredKeys.map((key) => [cleanStr(key, 80), '']).filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))),
    ...sanitizeEnvMap(spec.env),
  }
  const authMode = ['none', 'oauth', 'api_key'].includes(spec.authMode)
    ? spec.authMode
    : Object.keys(env).length > 0 || Object.keys(headers).length > 0
      ? 'api_key'
      : 'none'
  return {
    id: item.id,
    origin: item.trusted && item.origin === 'hsocial' ? 'hsocial' : ['local', 'vendor'].includes(item.origin) ? item.origin : 'community',
    author: item.author,
    category: item.category,
    trusted: item.trusted === true,
    market: true,
    name: item.name,
    description: item.description || '',
    authMode,
    docsUrl: typeof spec.docsUrl === 'string' && /^https?:\/\//i.test(spec.docsUrl) ? spec.docsUrl : null,
    keyUrl: typeof spec.keyUrl === 'string' && /^https?:\/\//i.test(spec.keyUrl) ? spec.keyUrl : null,
    transport,
    url,
    command,
    args,
    headers,
    env,
  }
}

export function templates(market = []) {
  const byId = new Map(MCP_CATALOG.map(t => [t.id, { ...t, trusted: true }]))
  for (const item of market) {
    const entry = marketEntry(item)
    if (entry && (!byId.has(entry.id) || entry.trusted)) byId.set(entry.id, entry)
  }
  return [...byId.values()]
}

export function catalogView(item) {
  const { id, name, enName, description, enDescription, category, author, origin, transport, url, command, args, headers, env } = item
  const secrets = mcpSecrets(item)
  const display = value => redactMcpText(value, secrets)
  const authMode = inferAuthMode(item)
  return {
    id,
    maintenanceStatus: item.maintenanceStatus || 'active',
    requiresCustomClient: item.requiresCustomClient === true,
    accessMode: item.accessMode || 'readwrite',
    name: display(name),
    enName: display(enName || name),
    category: display(category || 'productivity'),
    origin: origin || 'vendor',
    author: display(author || 'Model Context Protocol'),
    featured: !!item.featured,
    authMode,
    docsUrl: item.docsUrl ? sanitizeUrlForPublic(item.docsUrl) : null,
    keyUrl: item.keyUrl ? sanitizeUrlForPublic(item.keyUrl) : null,
    description: display(description),
    enDescription: display(enDescription),
    transport,
    ...(!item.market && { url: sanitizeUrlForPublic(url), command: display(command), args: sanitizeArgsForPublic(args) }),
    requiredEnvKeys: [...new Set([...Object.keys(env || {}), ...extractEnvPlaceholders(headers, args, url)])],
    trusted: item.trusted === true,
    requiresInstall: transport === 'stdio' && /^(npx|uvx|bunx)(\.cmd)?$/i.test(command),
  }
}
