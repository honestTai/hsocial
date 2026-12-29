import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { redact } from '../../../dist/core/log.js'

export const digest = (value) => createHash('sha256').update(JSON.stringify(value, (_, v) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)).digest('hex')
export const mcpSourceId = (...parts) => `src_${digest(parts).slice(0, 28)}`
const sensitive = /token|auth|secret|passw|credential|cookie|key|signature|^sig$|^code$|session|ticket|bearer|jwt/i
const flag = /^(?:--(?:eval|print|headers?|token|access-token|api[-_]?key|secret|client-secret|password|auth(?:orization)?|bearer|cookie|env)|-[Hsecp])(?:=|$)/i

export function sanitizeUrlForPublic(raw) {
  try {
    const u = new URL(raw)
    if (!/^(https?|wss?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):$/.test(u.protocol)) return ''
    u.username = u.password = u.hash = ''
    for (const k of [...u.searchParams.keys()]) {
      if (sensitive.test(k) || /:\/\//.test(u.searchParams.get(k))) u.searchParams.delete(k)
    }
    u.pathname = u.pathname.replace(/\/(token|key|secret|auth)\/[^/]+/gi, '/$1/***')
    return u.href
  } catch { return '' }
}

export function redactMcpText(value, secrets = []) {
  let text = String(value ?? '')
  for (const secret of secrets) if (typeof secret === 'string' && secret) text = text.replaceAll(secret, '***')
  return String(redact(text.replace(/\b(?:gh[pousr]|github_pat|sk|xox[baprs])[-_][a-z0-9_.-]{6,}/gi, '***').replace(/[a-z][\w+.-]*:\/\/[^\s'"<>]+/gi, url => sanitizeUrlForPublic(url) || '***')
    .replace(/(?:--?(?:header|H)(?:\s+|=)|\b(?:authorization|cookie)\s*[:=])[^\r\n]+/gi, '***')
    .replace(/\b(?:Bearer|Basic)\s+\S+|(?:[\w-]*(?:token|api[-_]?key|secret|password|auth|cookie)[\w-]*)["']?\s*(?:[=:]|\s)\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '***')))
}

export function sanitizeArgsForPublic(args = []) {
  let hide = false
  return args.map(String).map(s => {
    if (hide) { const header = hide === 'header'; hide = false; return header && /^[\w-]+:/.test(s) ? s.split(':')[0] + ': ***' : '***' }
    if (flag.test(s)) {
      if (s.includes('=')) return s.split('=')[0] + '=***'
      hide = /^(?:--header|-H)$/.test(s) ? 'header' : true
      return s
    }
    if (/^-H.+/.test(s)) return '***'
    return redactMcpText(s)
  })
}

export function mcpSecrets(spec) {
  const args = spec.args || []
  const clean = sanitizeArgsForPublic(args)
  const secrets = [...Object.values(spec.env || {}), ...Object.values(spec.headers || {})]
  for (const [i, arg] of args.entries()) if (arg !== clean[i]) secrets.push(arg, arg.replace(/^[^=]+=/, ''))
  for (const raw of [spec.url, ...args]) {
    if (!raw || !raw.includes('://')) continue
    try {
      const u = new URL(raw.replace(/^--[^=]+=/, ''))
      secrets.push(u.username, u.password, ...u.searchParams.values())
    } catch { secrets.push(raw) }
  }
  return [...new Set(secrets.flatMap(s => [s, s?.replace(/^(?:[\w-]+:\s*)?(?:Bearer|Basic)\s+/i, ''),
    s?.replace(/^[\w-]+:\s+(?!\/\/)/, '')]).filter(Boolean))].sort((a,b) => b.length - a.length)
}

function targetOf({ url, args = [] }) {
  return url || (args.includes('mcp-remote') && args.find(a => /^https?:\/\//i.test(a))) || ''
}
export function mcpDefinitionKey(spec) {
  const target = targetOf(spec)
  if (target) {
    const url = sanitizeUrlForPublic(target).split('?')[0].replace(/\/+$/, '')
    return `url:${url}`
  }
  const bin = basename(spec.command || '').replace(/\.(cmd|exe)$/i, '').toLowerCase()
  if (['npx', 'bunx', 'pnpx', 'uvx', 'pipx'].includes(bin)) {
    const pkg = (spec.args || []).find(a => !a.startsWith('-') && !['exec', 'run', 'dlx'].includes(a))
    if (pkg) return `pkg:${pkg.replace(/(.)@[^/@]*$/, '$1')}`
  }
  const entry = /^(?:node|python[\d.]*|ruby|deno|bun|bash|sh|zsh)$/.test(bin) ? spec.args?.[0] : ''
  return `run:${bin}:${entry || ''}`
}

// Private comparison only. Public source IDs depend on location, never on credential values.
export function mcpInstanceKey(spec) {
  const { command = '', args = [], cwd = '', env = {}, headers = {}, url = '' } = spec
  let endpoint = url
  if (url) {
    try { endpoint = new URL(url).href } catch { endpoint = url }
  }
  const http = Boolean(url && (!spec.transport || spec.transport === 'http'))
  const fallback = http && /^npx(?:\.cmd)?$/i.test(command) && args[0] === '-y' && args[1] === 'mcp-remote' && args[2] === url &&
    args.slice(3).every((val, i) => i % 2 === 0 ? val === '--header' : Object.entries(headers).some(([k,v]) => val === `${k}: ${v}`))
  return digest([http ? 'http' : 'stdio', endpoint, fallback ? '' : command, fallback ? [] : args,
    cwd || '', digest([env, headers]), spec.disabledTools || [], spec.enabledTools ?? null])
}
export const isSameMcp = (a, b) => mcpInstanceKey(a) === mcpInstanceKey(b)
export const isChromeDevtoolsMcpSpec = (s) => /^chrome[-_]?devtools(?:[-_]?mcp)?$/i.test(s.name) || /chrome-devtools-mcp/i.test([s.command, ...s.args || []].join(' '))
export const hasExplicitChromeEndpointArgs = (args = []) => /(?:^|\s)--(?:browser-?url|ws-?endpoint|port|host)(?:=|\s|$)/i.test(args.join(' '))

export function mcpEnvironment(explicit = {}, base = process.env) {
  const allowed = /^(?:PATH|HOME|USERPROFILE|SystemRoot|TEMP|TMP|TMPDIR|LANG|LC_ALL|NODE_EXTRA_CA_CERTS|APPDATA|LOCALAPPDATA|COMSPEC|PATHEXT|WINDIR)$/i
  return { ...Object.fromEntries(Object.entries(base).filter(([key, v]) => allowed.test(key) && typeof v === 'string' && !v.startsWith('()'))), ...explicit }
}
