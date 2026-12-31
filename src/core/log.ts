const SENSITIVE = /cookie|token|authorization|password|secret|ticket|sessdata|ct0|api[-_]?key|private[-_]?key|access[-_]?key|passkey|bearer|^ts_sign$|^client_cert$/i
const URL_USERINFO = /\/\/[^/?#\s]+@/g
const COOKIE_HEADER = /\b((?:set-)?cookie)(["']?\s*[:=]\s*)[^\n]*/gi
// Match the entire key, including provider prefixes and camelCase suffixes.
// Keep the field name and delimiters to make sanitized diagnostics useful.
const FIELD = String.raw`(?<![\w-])([\w-]*(?:authorization|token|password|secret(?:[-_]?key)?|ticket|sessdata|ct0|api[-_]?key|private[-_]?key|access[-_]?key(?:[-_]?id)?|passkey|bearer|ts_sign|client_cert))`
// Consume a block before masking its header. Blank lines and comments must not
// detach the remainder of a secret from its key. Stop at the next unindented key.
const YAML_BLOCK = new RegExp(String.raw`(?:${FIELD}|\b(?:set-)?cookies?)(["']?[ \t]*:[ \t]*)[|>][+\d-]{0,2}[ \t]*(?:#[^\r\n]*)?(?:\r?\n(?:[ \t][^\r\n]*|(?=\r?\n)))+`, 'gi')
// In partial log records a quoted field can end at EOF. Basic header payloads can include commas and semicolons.
const SENSITIVE_PAIR = new RegExp(String.raw`${FIELD}(["']?\s*[:=]\s*)(?:(basic[ \t]+)\S+|(bearer[ \t]+)?("(?:\\.|[^"\\])*(?:"|\\?$)|'(?:''|\\.|[^'\\])*(?:'|\\?$)|[^\s,;&]+))`, 'gi')
const CLI_SECRET = /(?<![\w-])(--(?:[\w-]*?(?:api[-_]?key|token|password|secret(?:[-_]?key)?|access[-_]?key(?:[-_]?id)?|private[-_]?key|bearer|authorization|cookies?))|-[pb])(=|[ \t]+)(?:(?:bearer|basic|digest|token|negotiate)[ \t]+)?(?:"(?:\\.|[^"\\])*"|'[^']*'|\S+)/gi
// A username can also be "command". Require both a command boundary and a known executable.
const COMMAND_PATH_PREFIX = /(?:^|[;\n|&({`]|(?:^|[ \t])(?:-l?c|-Command)[ \t]+['"])[ \t]*command[ \t]+$/
const SAFE_EXECUTABLE = /^(?:git|gh|npm|npx|pnpm|yarn|bun|node|python3?(?:\.\d+)?|pytest|pip3?|uv|cargo|rustc|go|swiftc?|docker|kubectl|rg|grep|find|ls|cat|echo|pwd|env|sh|bash|zsh|pwsh|powershell)$/
const AUTH_SCHEME = /\b(Bearer)[ \t]+[a-z0-9._~+\/=-]+/gi

// Stop at any non-Base64 character, but never accept a prefix of a malformed padded value.
const BASIC_BASE64 = /\b(Basic[ \t]+)([A-Za-z0-9+/]{4,}={0,2})(?![A-Za-z0-9+/=])/gi
const BASIC_LOGIN = /\b(Basic[ \t]+)[^\s"'`:：,{}]+:/.source
// A quoted pair ends at its own unescaped quote. Bare passwords may contain either quote.
const BASIC_QUOTED = new RegExp(String.raw`(["'])${BASIC_LOGIN}(?:\\.|(?!\1)[^\\\s])+`, 'gi')
const BASIC_PLAIN = new RegExp(String.raw`(?<!["'])${BASIC_LOGIN}(\S+)`, 'gi')
const BASIC_WRAPPERS = new Map([['`', '`'], ['**', '**'], ['(', ')'], ['[', ']'], ['{', '}']])
const basicUtf8 = new TextDecoder('utf-8', { fatal: true })

function maskBasicBase64(match: string, prefix: string, candidate: string): string {
  if (candidate.length % 4 !== 0) return match
  const bytes = Buffer.from(candidate, 'base64')
  if (bytes.toString('base64') !== candidate) return match
  try {
    const decoded = basicUtf8.decode(bytes)
    return decoded.length >= 3 && decoded.includes(':') && !/[\u0000-\u001f\u007f-\u009f]/.test(decoded) ? `${prefix}***` : match
  } catch {
    return match // Ordinary words can be canonical Base64 without encoding valid UTF-8.
  }
}

function maskBasicPlain(_match: string, prefix: string, password: string, offset: number, input: string): string {
  // Every non-space character can be part of the password. Keep only a paired outer delimiter.
  const opener = input.endsWith('**', offset) ? '**' : input[offset - 1]
  const close = BASIC_WRAPPERS.get(opener)
  const wrapped = close && password.length > close.length && password.endsWith(close)
  return `${prefix}***${wrapped ? close : ''}`
}

// Free-form labels and legacy session titles may contain keys without a field name.
const PROVIDER_CREDENTIAL = /glpat-[\w-]{20,}|AIza[\w-]{35}/g

function maskCliArgument(match: string, flag: string, separator: string, offset: number, input: string): string {
  const masked = `${flag}${separator}***`
  if (flag !== '-p' || separator === '=') return masked

  // Allow a shell operator or a matching wrapper quote, never concatenated text like git'other'.
  const value = match.slice(flag.length + separator.length)
  const word = /^([\w.-]+)(['"]?)(?=$|[|;&)])/.exec(value)
  if (!word) return masked
  const [, executable, quote] = word
  const prefix = input.slice(0, offset)
  if (quote && /(?:^|[ \t])(?:-l?c|-Command)[ \t]+(['"])[^'"\n]*$/.exec(prefix)?.[1] !== quote) return masked
  if (!COMMAND_PATH_PREFIX.test(prefix)) return masked + quote
  return SAFE_EXECUTABLE.test(executable) ? match : masked + value.slice(executable.length)
}

function maskFields(value: string): string {
  return value
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '***')
    .replace(YAML_BLOCK, (block: string) => block.slice(0, block.indexOf(':') + 1) + ' ***')
    .replace(CLI_SECRET, maskCliArgument)
    .replace(URL_USERINFO, '//***@').replace(COOKIE_HEADER, '$1$2***')
    .replace(SENSITIVE_PAIR, (_match, key, delimiter, basic, bearer, payload) => {
      const quote = payload?.[0] === '"' || payload?.[0] === "'" ? payload[0] : ''
      const closing = quote && payload.length > 1 && payload.endsWith(quote) ? quote : ''
      return `${key}${delimiter}${basic || bearer || ''}${quote}***${closing}`
    })
    .replace(AUTH_SCHEME, '$1 ***')
    .replace(BASIC_QUOTED, '$1$2***')
    .replace(BASIC_PLAIN, maskBasicPlain)
    .replace(BASIC_BASE64, maskBasicBase64)
    .replace(PROVIDER_CREDENTIAL, '***')
}

// Keep JSON values isolated from neighboring fields. Leave safe input byte-for-byte intact.
function redactJson(value: string, depth: number): string | undefined {
  let changed = false
  let fields = 0
  try {
    const parsed = JSON.parse(value, (key, part) => {
      // A credential can itself be a property name. Redacting its value alone would still expose it.
      if (key && maskFields(key) !== key) {
        changed = true
        return undefined
      }
      if (part && typeof part === 'object' && !Array.isArray(part)) fields += Object.keys(part).length
      const safe = SENSITIVE.test(key) && part != null ? '***'
        : typeof part === 'string' ? redactString(part, depth + 1) : part
      if (safe !== part) changed = true
      return safe
    })
    // JSON.parse discards earlier duplicate keys before the reviver runs. Never return those raw values.
    if (!changed && value.includes(':')) {
      for (const token of value.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?/g)) {
        if (token[1]) fields--
      }
    }
    return changed || fields < 0 ? JSON.stringify(parsed) : value
  } catch (error) {
    // Fragments fall through to the text rules. Fail closed on excessive nesting.
    if (!(error instanceof SyntaxError)) return '***'
  }
}

function redactString(value: string, depth = 0): string {
  const escaped = /\\(?:["\\]|u[\da-f]{4})/i.test(value)
  if (/^\s*[[{]/.test(value) || (escaped && /^\s*"/.test(value))) {
    if (depth >= 8) return '***'
    const safe = redactJson(value, depth)
    if (safe !== undefined) return safe
  }
  if (escaped) {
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
