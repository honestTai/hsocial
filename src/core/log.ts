const SENSITIVE = /cookie|token|authorization|password|secret|ticket|sessdata|ct0|api[-_]?key|private[-_]?key|access[-_]?key|passkey|bearer|^ts_sign$|^client_cert$/i
const URL_USERINFO = /\/\/[^/?#\s]+@/g
const COOKIE_HEADER = /\b((?:set-)?cookie)(["']?\s*[:=]\s*)[^\n]*/gi
// Match the entire key, including provider prefixes and camelCase suffixes.
// Keep the field name and delimiters to make sanitized diagnostics useful.
const FIELD = String.raw`(?<![\w-])([\w-]*(?:authorization|token|password|secret(?:[-_]?key)?|ticket|sessdata|ct0|api[-_]?key|private[-_]?key|access[-_]?key(?:[-_]?id)?|passkey|bearer|ts_sign|client_cert))`
// Consume a block before masking its header. Blank lines and comments must not
// detach the remainder of a secret from its key. Stop at the next unindented key.
const YAML_BLOCK = new RegExp(String.raw`(?:${FIELD}|\b(?:set-)?cookies?)(["']?[ \t]*:[ \t]*)[|>][+\d-]{0,2}[ \t]*(?:#[^\r\n]*)?(?:\r?\n(?:[ \t][^\r\n]*|(?=\r?\n)))+`, 'gi')
const SENSITIVE_PAIR = new RegExp(String.raw`${FIELD}(["']?\s*[:=]\s*)((?:bearer|basic)[ \t]+)?(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^\s,;&]+)`, 'gi')
const CLI_SECRET = /(?<![\w-])(--(?:[\w-]*?(?:api[-_]?key|token|password|secret(?:[-_]?key)?|access[-_]?key(?:[-_]?id)?|private[-_]?key|bearer|authorization|cookies?))|-[pb])(=|[ \t]+)(?:(?:bearer|basic|digest|token|negotiate)[ \t]+)?(?:"(?:\\.|[^"\\])*"|'[^']*'|\S+)/gi
const AUTH_SCHEME = /\b(Bearer)[ \t]+[a-z0-9._~+\/=-]+/gi

function maskFields(value: string): string {
  return value
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '***')
    .replace(YAML_BLOCK, (block: string) => block.slice(0, block.indexOf(':') + 1) + ' ***')
    .replace(CLI_SECRET, '$1$2***')
    .replace(URL_USERINFO, '//***@').replace(COOKIE_HEADER, '$1$2***').replace(SENSITIVE_PAIR, '$1$2$3***')
    .replace(AUTH_SCHEME, '$1 ***')
}

// Inspect string values inside serialized JSON without reformatting safe input.
// A partially escaped log fragment may have neither an outer object nor quotes.
function redactString(value: string, depth = 0): string {
  if (/\\(?:["\\]|u[\da-f]{4})/i.test(value)) {
    if (depth >= 8) return '***'
    if (/^\s*[[{"]/.test(value)) {
      try {
        const pending: unknown[] = [JSON.parse(value)]
        while (pending.length) {
          const part = pending.pop()
          if (typeof part === 'string' && redactString(part, depth + 1) !== part) return '***'
          if (part && typeof part === 'object') for (const [key, child] of Object.entries(part)) {
            if (SENSITIVE.test(key) && child != null) return '***'
            pending.push(child)
          }
        }
      } catch { /* May be a fragment of a larger message. */ }
    }
    const decoded = value.replace(/(?<!\\)\\+(?=["'])/g, '')
    if (decoded !== value && maskFields(decoded) !== decoded) return '***'
  }
  return maskFields(value)
}

/**
 * 给凭证打码：对象里键名敏感的值换成 ***；字符串里的 Cookie 头整行打码，key=value / key: value 只打码值，
 * URL 里的用户名密码（代理地址）也打码。
 */
export function redact(value: unknown): unknown {
  if (typeof value === 'string') return redactString(value)
  if (Array.isArray(value)) return value.map(redact)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE.test(k) && v != null ? '***' : redact(v)
    return out
  }
  return value
}

export interface Logger {
  /** -v 时输出，已脱敏。 */
  debug(message: string, data?: unknown): void
  /** 提示与进度，-q 时不输出。 */
  info(message: string): void
  warn(message: string): void
}

export function createLogger(options: { verbose?: boolean; quiet?: boolean } = {}): Logger {
  const write = (line: string) => process.stderr.write(line + '\n')
  return {
    debug(message, data) {
      if (!options.verbose) return
      const suffix = data === undefined ? '' : ' ' + JSON.stringify(redact(data))
      write(`[hsocial:debug] ${redact(message)}${suffix}`)
    },
    info(message) {
      if (!options.quiet) write(`[hsocial] ${redact(message)}`)
    },
    warn(message) {
      write(`[hsocial] 警告：${redact(message)}`)
    },
  }
}
