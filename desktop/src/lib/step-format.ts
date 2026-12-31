// Turns the raw steps of a turn into something readable: what was done to what, with runs of
// tool calls folded together and the agent's own bookkeeping left out.
import type { AcpEntry, CollabMeta } from '../types'

export type ToolStep = Extract<AcpEntry, { kind: 'tool' }>
export type StepKind = 'read' | 'edit' | 'search' | 'shell' | 'web' | 'tool'

const baseName = (path: string) => path.replace(/["'`]/g, '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
const POSIX_LAUNCH = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z|fi)?sh\s+-l?c\s+(['"])/
const PS_LAUNCH = /^("[^"]+"|'[^']+'|\S+)\s+(?:-(?:NoProfile|NonInteractive|NoLogo|NoExit|ExecutionPolicy\s+\w+)\s+)*-(?:Command|c)\s+(['"])/i
const PS_SYNTAX = /(?:^|[;\n])\s*(?:\$[\w:]+\s*=|\[Console\]::|(?:(?:Set|Get|Write|Remove|New|Join|Resolve|Split)-[a-z]+|sl)\b|(?:cd|pushd)\s+['"]?[a-z]:\\)/i

type ShellDialect = 'posix' | 'powershell' | 'auto'

/** Read one quoted launcher argument, decoding only its outer quoting layer. */
function wrapperBody(body: string, quote: string, dialect: Exclude<ShellDialect, 'auto'>) {
  const powershell = dialect === 'powershell'
  const singleEscape = powershell ? "''" : "'\\''"
  let script = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    const next = body[i + 1]
    if (quote === "'" && body.startsWith(singleEscape, i)) {
      script += quote
      i += singleEscape.length - 1
    } else if (quote === '"' && (ch === '\\' || (powershell && ch === '`')) && (next === quote || next === ch)) {
      script += next
      i++
    } else if (ch === quote) {
      return { script, tail: body.slice(i + 1) }
    } else {
      script += ch
    }
  }
  return { script, tail: null }
}

function shellSource(raw: string) {
  const cmd = raw.trim()
  const original = { script: cmd, dialect: 'auto' as const, chained: false }
  const posix = POSIX_LAUNCH.exec(cmd)
  const launcher = posix ?? PS_LAUNCH.exec(cmd)
  if (!launcher || (!posix && !/^(?:pwsh|powershell)(?:\.exe)?$/i.test(baseName(launcher[1])))) return original

  const dialect: ShellDialect = posix ? 'posix' : 'powershell'
  const { script, tail } = wrapperBody(cmd.slice(launcher[0].length), launcher.at(-1)!, dialect)
  if (tail !== null) {
    // Keep extra arguments intact. For a chain, only the step label uses the first script.
    if (tail && !/^[ \t]*(?:&&|\|\||;|\r?\n)/.test(tail)) return original
    return { script: script.trim(), dialect, chained: !!tail }
  }
  // The bridge slices before the UI trims. A lone unfinished word is ambiguous without a preview marker.
  if (raw.length < 500 && !script.endsWith('…') && !/\s/.test(script)) return original
  return { script: script.replace(/…$/, '').trim(), dialect, chained: false }
}

export function unwrapShellCommand(cmd: string): string {
  const source = shellSource(cmd)
  return source.chained ? cmd.trim() : source.script
}

const STEP_LIST_RE = /^(?:run\s+|mcp tool\s+)?(?:[\w-]+(?:__|: |\/))*(?:todowrite|todo_write|write_todos|update_steps|update_plan|task(?:create|update|list|get))$/i
/** The step list has its own bar, so its updates are not steps themselves. */
export const isStepListCall = (e: ToolStep) => STEP_LIST_RE.test((e.title || e.command || '').trim())

const READ_RE = /^(?:file|read|read_file|view_file)\s+(\S.*)$/i
const EDIT_RE = /^(?:write|write_file|create|edit|edit_file|multiedit|notebookedit|apply_patch|str_replace_editor)\s+(\S.*)$/i
const SEARCH_RE = /^(?:grep|glob|rg|find|git grep|grep_search|find_by_name|list_dir|ls)\b/i
const MCP_RE = /^(?:mcp__|MCP\s+Tool\b|MCP\s*[·:]|workbench_agents__)/i

/** Keep tool identity separate from its parameters, paths and free-form descriptions. */
export function toolIdentity(text: string): string {
  return text.trim().replace(/^(?:run\s+)?(?:mcp(?:__|\s+Tool\b|\s*[·:])\s*)?/i, '')
    .replace(/\s+[·/]\s+/g, '__').split(/\s/, 1)[0]
}

export const isBrowserTool = (name: string) =>
  /(?:^|__)(?:browser|web_?search|web_?fetch|navigate|playwright|chrome|hsocial_chrome|screenshot|snapshot)(?:_|$)/i.test(name)

const SHELL_PREAMBLE = [
  /^set\s+-[euxofv]+(?:\s+-[euxofv]+)*(?:\s+pipefail)?$/,
  /^(?:shopt\s+-[su]|umask|chcp|Set-StrictMode|cd|Set-Location|sl|pushd)(?:\s|$)/i,
  /^(?:\$(?:ErrorActionPreference|ProgressPreference|VerbosePreference|PSNativeCommandUseErrorActionPreference|OutputEncoding)|\[Console\]::OutputEncoding)\s*=/i,
  /^(?:export\s+)?[A-Za-z_]\w*=(?:[^\s"'`|&()]+|"[^"`]*"|'[^']*')?$/,
  /^\$\w+\s*=\s*(?:\$[\w.:]+|[+-]?\d+(?:\.\d+)?|"[^"`]*"|'[^']*')$/,
]
const PATH_SETUP = /^\$\w+\s*=\s*(?:Resolve-Path|Join-Path|Split-Path)\s+[^|&()]+(?:\|\s*ForEach-Object\s*\{\s*Join-Path\s+[^|&(){}]+\})?$/i

/** Preserve quoted newlines and pipelines. Only unquoted chain operators start a new command. */
function* shellSegments(script: string, dialect: ShellDialect) {
  const powershell = dialect === 'powershell' || (dialect === 'auto' && PS_SYNTAX.test(script))
  const escape = powershell ? '`' : '\\'
  let part = ''
  const closers: string[] = []
  let pipeline = false
  for (let i = 0; i < script.length; i++) {
    const ch = script[i]
    const next = script[i + 1]
    const scope = closers.at(-1)
    if (ch === scope) {
      closers.pop()
      part += ch
    } else if (scope === "'") {
      part += ch
    } else if (next && (ch === escape || (dialect === 'auto' && ch === '`' && next === '\n' && !closers.includes('`')))) {
      // Raw PowerShell may have no other dialect hints. A closing POSIX backtick
      // was already handled above and must not consume the following newline.
      if (next !== '\n') part += ch + next
      i++
    } else if (ch === '$' && next === '(') {
      closers.push(')')
      part += '$('
      i++
    } else if (!powershell && ch === '`') {
      closers.push('`')
      part += ch
    } else if (scope === '"') {
      part += ch
    } else if (ch === '"' || ch === "'" || ch === '(') {
      closers.push(ch === '(' ? ')' : ch)
      part += ch
    } else if ((ch === '#' && (!part || /\s$/.test(part))) ||
      (!part && /^(?:::|@?rem(?:\s|$))/i.test(script.slice(i, i + 5)))) {
      const end = script.indexOf('\n', i)
      if (scope) part += script.slice(i, end < 0 ? undefined : end)
      if (end < 0) break
      i = end - 1
    } else if (scope) {
      part += ch
    } else if (ch === '\n' || ch === ';' || ((ch === '&' || ch === '|') && next === ch)) {
      if (part) yield { text: part.trimEnd(), pipeline }
      part = ''
      pipeline = false
      if (ch === '&' || ch === '|') i++
    } else if (part || !/\s/.test(ch)) {
      if (ch === '|' || ch === '&') pipeline = true
      part += ch
    }
  }
  if (part) yield { text: part.trimEnd(), pipeline }
}

/** Keep the original first line if the script consists entirely of setup. */
export function extractPrimaryShellLine(command: string): string {
  const { script, dialect } = shellSource(command)
  for (const { text, pipeline } of shellSegments(script.replace(/\r\n?/g, '\n'), dialect)) {
    if (PATH_SETUP.test(text) || /^chcp\s+\d+\s*\|\s*Out-Null$/i.test(text)) continue
    if (pipeline || text.includes('$(') || !SHELL_PREAMBLE.some((rule) => rule.test(text))) return text
  }
  return script.split(/\r?\n/, 1)[0].trim()
}

/** Some live views only have the raw ACP shell category, without a described step. */
export function classifyCommand(title: string, command: string) {
  const run = extractPrimaryShellLine(command || title)
  if (SEARCH_RE.test(run)) return { kind: 'search', target: run } as const
  const mcp = MCP_RE.test(run) ? run : MCP_RE.test(title) ? title.split('\n')[0].trim() : ''
  if (mcp) {
    const target = mcp.replace(/^mcp(?:__|\s+Tool\b|\s*[·:])\s*/i, '').replace(/__|\s+\/\s+/g, ' · ')
    return { kind: isBrowserTool(toolIdentity(mcp)) ? 'web' : 'tool', target: target || mcp } as const
  }
  return { kind: 'shell', target: run } as const
}

export function describeStep(e: ToolStep): { kind: StepKind; target: string } {
  const title = unwrapShellCommand(e.title || '')
  const command = unwrapShellCommand(e.command || '')
  const line = (title || command).split('\n')[0].trim()
  const read = READ_RE.exec(line)
  if (read) return { kind: 'read', target: baseName(read[1]) }
  const edit = EDIT_RE.exec(line) || EDIT_RE.exec(command.split('\n')[0])
  if (edit) return { kind: 'edit', target: edit[1].split(/,\s+/).map(baseName).join(', ') }
  const classified = classifyCommand(e.title || '', e.command || '')
  if (e.category === 'edit' || e.category === 'read' || e.category === 'search') {
    return { kind: e.category, target: classified.target || line }
  }
  if (classified.kind !== 'shell') return classified
  const shellTitle = command && /^(?:shell|terminal|bash|pwsh|powershell|exec_command)$/i.test(line)
  if (e.category !== 'shell' && !shellTitle && (/^(?:MCP\b|[\w-]+: \w)/.test(line) || /^[\w-]+$/.test(line))) {
    return { kind: isBrowserTool(toolIdentity(line)) ? 'web' : 'tool', target: line.replace(/__/g, ' · ') }
  }
  return { kind: e.category === 'mcp' || e.category === 'task' ? 'tool' : 'shell', target: classified.target || line }
}

export type StepGroup<T> =
  | { kind: 'text'; entry: T }
  | { kind: 'tools'; id: string; tools: ToolStep[] }
  | { kind: 'collab'; id: string; tool: ToolStep; collab: CollabMeta }

/** Consecutive tool calls become one group; collaboration handoffs stand out on their own. */
export function groupSteps<T extends { kind: string; id: string }>(entries: readonly T[]): StepGroup<Exclude<T, ToolStep>>[] {
  const out: StepGroup<Exclude<T, ToolStep>>[] = []
  for (const entry of entries) {
    if (entry.kind !== 'tool') {
      if ((entry as { text?: string }).text?.trim()) out.push({ kind: 'text', entry: entry as Exclude<T, ToolStep> })
      continue
    }
    const tool = entry as unknown as ToolStep
    if (isStepListCall(tool)) continue
    if (tool.collab) {
      out.push({ kind: 'collab', id: tool.id, tool, collab: tool.collab })
      continue
    }
    const last = out[out.length - 1]
    if (last?.kind === 'tools') last.tools.push(tool)
    else out.push({ kind: 'tools', id: tool.id, tools: [tool] })
  }
  return out
}

const COUNT_LABEL: Record<StepKind, [(n: number) => string, (n: number) => string]> = {
  read: [(n) => `读取 ${n} 个文件`, (n) => `read ${n} file${n > 1 ? 's' : ''}`],
  edit: [(n) => `修改 ${n} 个文件`, (n) => `changed ${n} file${n > 1 ? 's' : ''}`],
  search: [(n) => `搜索 ${n} 次`, (n) => `searched ${n}×`],
  shell: [(n) => `运行 ${n} 条命令`, (n) => `ran ${n} command${n > 1 ? 's' : ''}`],
  web: [(n) => `浏览网页 ${n} 次`, (n) => `browsed ${n}×`],
  tool: [(n) => `调用工具 ${n} 次`, (n) => `used tools ${n}×`],
}

export function summarizeTools(tools: readonly ToolStep[], isEn: boolean): string {
  const seen = new Map<StepKind, Set<string>>()
  for (const e of tools) {
    const { kind, target } = describeStep(e)
    if (!seen.has(kind)) seen.set(kind, new Set())
    // The same file read twice is one file; every command counts.
    seen.get(kind)!.add(kind === 'read' || kind === 'edit' ? target : e.id)
  }
  return [...seen].map(([kind, set]) => COUNT_LABEL[kind][isEn ? 1 : 0](set.size)).join(isEn ? ', ' : '，')
}
