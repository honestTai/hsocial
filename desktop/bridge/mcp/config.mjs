import { basename, isAbsolute, join } from 'node:path'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { STRIPPED_AGENT_ENV_KEYS } from '../cli-runner.mjs'
export const NPX_CMD = process.platform === 'win32' ? 'npx.cmd' : 'npx'

export function cleanStr(raw, max = 120) {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max)
}

function safeServerKey(raw, fallback = 'plugin') {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32)
  return cleaned || fallback
}

export function splitShellWords(raw) {
  const input = String(raw || '').trim()
  const out = []
  let cur = ''
  let quote = null
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        cur += input[++i]
      } else if (ch === quote) {
        quote = null
      } else {
        cur += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur)
        cur = ''
      }
    } else {
      cur += ch
    }
  }
  if (cur) out.push(cur)
  return out
}

export function sanitizeEnvMap(env) {
  const cleanEnv = Object.create(null)
  if (env && typeof env === 'object' && !Array.isArray(env)) {
    for (const [k, v] of Object.entries(env)) {
      const ek = cleanStr(k, 80)
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(ek) && typeof v === 'string') {
        cleanEnv[ek] = v
      }
    }
  }
  return { ...cleanEnv }
}

export function sanitizeHeadersMap(headers) {
  const cleanHeaders = Object.create(null)
  if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
    for (const [k, v] of Object.entries(headers)) {
      const hk = cleanStr(k, 80)
      if (/^[A-Za-z0-9-]+$/.test(hk) && typeof v === 'string') {
        cleanHeaders[hk] = v
      }
    }
  }
  return { ...cleanHeaders }
}

function isEnvReference(val) {
  return typeof val === 'string' && /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(val)
}

export function extractEnvPlaceholders(...values) {
  const keys = []
  const scan = (val) => {
    if (typeof val === 'string') {
      for (const m of val.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
        if (m[1]) keys.push(m[1])
      }
    } else if (Array.isArray(val)) {
      for (const item of val) scan(item)
    } else if (val && typeof val === 'object') {
      for (const v of Object.values(val)) scan(v)
    }
  }
  for (const v of values) scan(v)
  return [...new Set(keys)]
}

export function resolveEnvValue(val, extraEnv = null) {
  const str = String(val ?? '')
  if (!str) return ''
  return str.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key) => {
    if (STRIPPED_AGENT_ENV_KEYS.has(key.toUpperCase())) return ''
    if (extraEnv && Object.prototype.hasOwnProperty.call(extraEnv, key) && extraEnv[key]) {
      return String(extraEnv[key])
    }
    return String(process.env[key] ?? '')
  })
}

export function resolveServerRuntimeEnv(envMap) {
  const resolved = {}
  const missing = []
  for (const [k, rawVal] of Object.entries(envMap || {})) {
    const val = resolveEnvValue(rawVal)
    if (!String(rawVal || '').trim()) {
      missing.push(k)
    } else if (val) {
      resolved[k] = val
    } else if (isEnvReference(rawVal)) {
      missing.push(k)
    }
  }
  return { resolved, missing }
}

export function resolveRuntimeArgs(args, extraEnv = null) {
  if (!Array.isArray(args)) return []
  return args.map((a) => resolveEnvValue(String(a ?? ''), extraEnv))
}

function deriveNameFromUrl(urlStr) {
  try {
    const u = new URL(urlStr)
    const hostPart = u.hostname.replace(/^www\./, '').split('.')[0] || 'remote'
    return safeServerKey(hostPart, 'remote_mcp')
  } catch {
    return 'remote_mcp'
  }
}

function deriveNameFromCommand(cmd, args) {
  const pkgArg = (args || []).filter((_,i) => !/^(?:--(?:header|token|api-key|secret|auth|password)|-H)$/.test(args[i-1])).find((a) => !a.startsWith('-') && (a.includes('/') || a.includes('mcp') || a.includes('server')))
  if (pkgArg) {
    const tail = pkgArg.split('/').pop().replace(/@[^@]+$/, '').replace(/^server-/, '').replace(/-mcp$/, '')
    if (tail) return safeServerKey(tail, 'mcp_server')
  }
  return safeServerKey(basename(cmd || '').replace(/\.(cmd|exe|bat|mjs|js)$/i, ''), 'mcp_server')
}

/**
 * Smart MCP config parser.
 * Accepts:
 *  - URL: https://docs.mcp.cloudflare.com/mcp
 *  - JSON: {"mcpServers": {"name": {...}}} or {"command": ..., "args": ...} or {"url": ...}
 *  - CLI snippet: `claude mcp add ...` / `codex mcp add ...`
 *  - Plain command: `npx -y @modelcontextprotocol/server-memory`
 */
export function parseMcpConfigInput(rawInput, fallbackName = '') {
  const text = String(rawInput || '').trim()
  if (!text) throw Object.assign(new Error('请输入 MCP 服务配置、命令或 URL'), { code: 'USAGE' })

  // 1. Direct HTTP(S) URL
  if (/^https?:\/\/\S+$/i.test(text)) {
    const url = text
    const name = cleanStr(fallbackName, 64) || deriveNameFromUrl(url)
    return {
      name,
      transport: 'http',
      url,
      command: NPX_CMD,
      args: ['-y', 'mcp-remote', url],
      env: {},
      headers: {},
    }
  }

  // 2. JSON config (`{"mcpServers": {...}}` or single server object)
  if (text.startsWith('{')) {
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw Object.assign(new Error('JSON 格式无效，请检查括号与引号'), { code: 'USAGE' })
    }
    let entryName = cleanStr(fallbackName, 64)
    let entry = parsed
    if (parsed && typeof parsed.mcpServers === 'object' && parsed.mcpServers && !Array.isArray(parsed.mcpServers)) {
      const keys = Object.keys(parsed.mcpServers)
      if (keys.length === 0) throw Object.assign(new Error('mcpServers 中未包含任何服务定义'), { code: 'USAGE' })
      entryName = entryName || cleanStr(keys[0], 64)
      entry = parsed.mcpServers[keys[0]]
    } else if (parsed && typeof parsed.servers === 'object' && parsed.servers && !Array.isArray(parsed.servers)) {
      const keys = Object.keys(parsed.servers)
      if (keys.length === 0) throw Object.assign(new Error('servers 中未包含任何服务定义'), { code: 'USAGE' })
      entryName = entryName || cleanStr(keys[0], 64)
      entry = parsed.servers[keys[0]]
    }
    if (!entry || typeof entry !== 'object') {
      throw Object.assign(new Error('无效的 MCP 服务 JSON 结构'), { code: 'USAGE' })
    }
    const env = sanitizeEnvMap(entry.env)
    const headers = sanitizeHeadersMap(entry.headers)
    if (typeof entry.url === 'string' && /^https?:\/\//i.test(entry.url.trim())) {
      const url = entry.url.trim()
      const args = ['-y', 'mcp-remote', url]
      for (const [hk, hv] of Object.entries(headers)) {
        args.push('--header', `${hk}: ${hv}`)
      }
      return {
        name: entryName || deriveNameFromUrl(url),
        transport: 'http',
        ...(['none','oauth','api_key'].includes(entry.authMode) && { authMode: entry.authMode }),
        url,
        command: NPX_CMD,
        args,
        env,
        headers,
      }
    }
    const command = cleanStr(entry.command, 200)
    if (!command) throw Object.assign(new Error('JSON 中缺少 command 或 url 字段'), { code: 'USAGE' })
    const args = Array.isArray(entry.args) ? entry.args.map(String) : []
    return {
      name: entryName || entry.name || deriveNameFromCommand(command, args),
      cwd: typeof entry.cwd === 'string' ? entry.cwd : undefined,
      transport: 'stdio',
      url: '',
      command,
      args,
      env,
      headers: {},
    }
  }

  // 3. `claude mcp add ...` or `codex mcp add ...`
  const words = splitShellWords(text)
  if (words.length >= 4 && /^(claude|codex)$/i.test(words[0]) && words[1] === 'mcp' && words[2] === 'add') {
    const rest = words.slice(3)
    const env = {}
    const headers = {}
    let transport = ''
    const positional = []
    let afterDoubleDash = false
    for (let i = 0; i < rest.length; i++) {
      const tok = rest[i]
      if (!afterDoubleDash && tok === '--') {
        afterDoubleDash = true
        continue
      }
      if (!afterDoubleDash && (tok === '--transport' || tok === '-t') && i + 1 < rest.length) {
        transport = rest[++i].toLowerCase()
        continue
      }
      if (!afterDoubleDash && (tok === '--scope' || tok === '-s') && i + 1 < rest.length) {
        i++
        continue
      }
      if (!afterDoubleDash && (tok === '--env' || tok === '-e') && i + 1 < rest.length) {
        const pair = rest[++i]
        const eq = pair.indexOf('=')
        if (eq > 0) env[pair.slice(0, eq).trim()] = pair.slice(eq + 1)
        continue
      }
      if (!afterDoubleDash && (tok === '--header' || tok === '-H') && i + 1 < rest.length) {
        const pair = rest[++i]
        const col = pair.indexOf(':')
        if (col > 0) headers[pair.slice(0, col).trim()] = pair.slice(col + 1).trim()
        continue
      }
      positional.push(tok)
    }
    const parsedName = cleanStr(fallbackName, 64) || cleanStr(positional[0], 64)
    const target = positional[1] || ''
    if (!parsedName || !target) {
      throw Object.assign(new Error('无法解析 mcp add 命令，请确认包含服务名称与命令/URL'), { code: 'USAGE' })
    }
    if (transport === 'http' || transport === 'sse' || /^https?:\/\//i.test(target)) {
      const cleanHeaders = sanitizeHeadersMap(headers)
      const args = ['-y', 'mcp-remote', target]
      for (const [hk, hv] of Object.entries(cleanHeaders)) {
        args.push('--header', `${hk}: ${hv}`)
      }
      return {
        name: parsedName,
        transport: 'http',
        url: target,
        command: NPX_CMD,
        args,
        env: sanitizeEnvMap(env),
        headers: cleanHeaders,
      }
    }
    return {
      name: parsedName,
      transport: 'stdio',
      url: '',
      command: cleanStr(target, 200),
      args: positional.slice(2).map(String),
      env: sanitizeEnvMap(env),
      headers: {},
    }
  }

  // 4. Plain shell command (e.g. `npx -y @modelcontextprotocol/server-memory`)
  if (words.length === 0) {
    throw Object.assign(new Error('无法解析启动命令'), { code: 'USAGE' })
  }
  const command = cleanStr(words[0], 200)
  const args = words.slice(1).map(String)
  return {
    name: cleanStr(fallbackName, 64) || deriveNameFromCommand(command, args),
    transport: 'stdio',
    url: '',
    command,
    args,
    env: {},
    headers: {},
  }
}

const SCRIPT_INTERPRETER_BINS = new Set([
  'node', 'node.exe', 'python', 'python3', 'python.exe', 'deno', 'bun', 'ruby', 'bash', 'sh', 'zsh',
])
const INTERPRETER_INLINE_FLAGS = new Set(['-e', '--eval', '-p', '--print', '-c', '-m'])
const INTERPRETER_VALUE_FLAGS = new Set(['-r', '--require', '--import', '--loader', '--env-file', '--conditions', '-C'])

function expandHomePath(p) {
  if (typeof p !== 'string') return ''
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

export function findMissingLocalMcpTarget(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (entry.transport === 'http') return null
  const command = String(entry.command || '').trim()
  if (!command) return null
  const expandedCmd = expandHomePath(command)
  if (isAbsolute(expandedCmd) && !existsSync(expandedCmd)) {
    return command
  }
  const base = basename(expandedCmd).toLowerCase()
  if (!SCRIPT_INTERPRETER_BINS.has(base)) return null
  const args = Array.isArray(entry.args) ? entry.args : []
  for (let i = 0; i < args.length; i++) {
    const tok = String(args[i] ?? '').trim()
    if (!tok) continue
    if (tok === '--') break
    if (INTERPRETER_INLINE_FLAGS.has(tok)) return null
    if (INTERPRETER_VALUE_FLAGS.has(tok)) {
      i++
      continue
    }
    if (tok.startsWith('-')) continue
    const expandedArg = expandHomePath(tok)
    if (isAbsolute(expandedArg) && !existsSync(expandedArg)) {
      return tok
    }
    break
  }
  return null
}

export function resolveRuntimeHeaders(headersMap, extraEnv = null) {
  const out = {}
  for (const [k, rawVal] of Object.entries(headersMap || {})) {
    const val = resolveEnvValue(rawVal, extraEnv).trim()
    if (val) out[k] = val
  }
  return out
}

