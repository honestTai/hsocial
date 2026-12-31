// Turns the raw steps of a turn into something readable: what was done to what, with runs of
// tool calls folded together and the agent's own bookkeeping left out.
import type { AcpEntry, CollabMeta } from '../types'

export type ToolStep = Extract<AcpEntry, { kind: 'tool' }>
export type StepKind = 'read' | 'edit' | 'search' | 'shell' | 'web' | 'tool'

/** Strip shell launchers so the step shows the command that actually ran. */
export function unwrapShellCommand(cmd: string): string {
  const m = cmd.match(/^(?:\/(?:usr\/)?bin\/)?(?:ba|z|fi)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/)
  if (m) return m[2].replace(m[1] === '"' ? /\\"/g : /'\\''/g, m[1]).trim()

  const ps = cmd.match(/^("[^"]+"|'[^']+'|\S+)\s+(?:-(?:NoProfile|NonInteractive|NoLogo|NoExit|ExecutionPolicy\s+\w+)\s+)*-(?:Command|c)\s+(['"])([\s\S]*)\2\s*$/i)
  if (!ps || !/^(?:pwsh|powershell)(?:\.exe)?$/i.test(baseName(ps[1]))) return cmd
  // Decode just one quoting layer. In particular, never interpret Windows path segments as \n or \t.
  return (ps[2] === '"' ? ps[3].replace(/\\(["\\])/g, '$1') : ps[3].replace(/''/g, "'")).trim()
}

const STEP_LIST_RE = /^(?:run\s+|mcp tool\s+)?(?:[\w-]+(?:__|: |\/))*(?:todowrite|todo_write|write_todos|update_steps|update_plan|task(?:create|update|list|get))$/i
/** The step list has its own bar, so its updates are not steps themselves. */
export const isStepListCall = (e: ToolStep) => STEP_LIST_RE.test((e.title || e.command || '').trim())

const READ_RE = /^(?:file|read|read_file|view_file)\s+(\S.*)$/i
const EDIT_RE = /^(?:write|write_file|create|edit|edit_file|multiedit|notebookedit|apply_patch|str_replace_editor)\s+(\S.*)$/i
const SEARCH_RE = /^(?:grep|glob|rg|find|git grep|grep_search|find_by_name|list_dir|ls)\b/i
const WEB_RE = /\b(?:browser|web_?search|web_?fetch|navigate|playwright)\b|browser_/i
const MCP_RE = /^(?:mcp__|MCP\s+Tool\b|MCP\s*[·:]|workbench_agents__)/i

/** Drop directory changes before classifying the actual command. */
const withoutCd = (cmd: string) => cmd.replace(/^(?:cd|Set-Location|sl)\s+(?:-(?:LiteralPath|Path)\s+)?(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;|\n)\s*/i, '')
const baseName = (path: string) => path.replace(/["'`]/g, '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path

/** Some live views only have the raw ACP shell category, without a described step. */
export function classifyCommand(title: string, command: string) {
  const run = withoutCd(command || title).split('\n').map((l) => l.trim()).find(Boolean) || ''
  if (SEARCH_RE.test(run)) return { kind: 'search', target: run } as const
  const mcp = MCP_RE.test(run) ? run : MCP_RE.test(title) ? title.split('\n')[0].trim() : ''
  if (mcp) {
    const target = mcp.replace(/^mcp(?:__|\s+Tool\b|\s*[·:])\s*/i, '').replace(/__|\s+\/\s+/g, ' · ')
    return { kind: WEB_RE.test(mcp) ? 'web' : 'tool', target: target || mcp } as const
  }
  return { kind: 'shell', target: run } as const
}

export function describeStep(e: ToolStep): { kind: StepKind; target: string } {
  const title = unwrapShellCommand((e.title || '').trim())
  const command = unwrapShellCommand((e.command || '').trim())
  const line = (title || command).split('\n')[0].trim()
  const read = READ_RE.exec(line)
  if (read) return { kind: 'read', target: baseName(read[1]) }
  const edit = EDIT_RE.exec(line) || EDIT_RE.exec(command.split('\n')[0])
  if (edit) return { kind: 'edit', target: edit[1].split(/,\s+/).map(baseName).join(', ') }
  const classified = classifyCommand(title, command)
  if (classified.kind !== 'shell') return classified
  if (/^(?:MCP\b|[\w-]+: \w)/.test(line) || /^[\w-]+$/.test(line)) {
    return { kind: WEB_RE.test(line) ? 'web' : 'tool', target: line.replace(/__/g, ' · ') }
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
