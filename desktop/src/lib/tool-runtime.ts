import { classifyCommand, describeStep, unwrapShellCommand, type StepKind, type ToolStep } from './step-format.ts'

export type ToolRuntimeId =
  | 'python'
  | 'ts'
  | 'node'
  | 'rust'
  | 'swift'
  | 'go'
  | 'git'
  | 'docker'
  | 'mcp'
  | 'browser'
  | 'computer'
  | 'read'
  | 'edit'
  | 'search'
  | 'shell'

export interface ToolRuntimeMeta {
  runtime: ToolRuntimeId
  kind: StepKind
  target: string
  verb: string
  isMonoTarget: boolean
  tone: 'py' | 'node' | 'mcp' | 'cool' | 'warm'
}

const PYTHON_RE = /(?:^|[\s/;|&`"'(=])(?:python3?(?:\.\d+)?|pytest|pip3?|uv|poetry|conda|ruff|mypy|flask|uvicorn)\b|\.[pP][yY](?:\b|["'\s:])/
const TS_RE = /(?:^|[\s/;|&`"'(=])(?:tsc|tsx|vite|vitest|eslint|biome|turbo|next)\b|\.[tT][sS][xX]?(?:\b|["'\s:])/
const NODE_RE = /(?:^|[\s/;|&`"'(=])(?:node|npm|npx|pnpm|yarn|bun|jest)\b|\.[cm]?[jJ][sS][xX]?(?:\b|["'\s:])/
const RUST_RE = /(?:^|[\s/;|&`"'(=])(?:cargo|rustc|rustup|clippy)\b|\.[rR][sS](?:\b|["'\s:])/
const SWIFT_RE = /(?:^|[\s/;|&`"'(=])(?:swiftc?|xcodebuild|simctl|pod)\b|\.[sS][wW][iI][fF][tT](?:\b|["'\s:])/
const GO_RE = /(?:^|[\s/;|&`"'(=])(?:go\s+(?:test|build|run|mod|vet|fmt)|gofmt|golangci-lint)\b|\.[gG][oO](?:\b|["'\s:])/
const GIT_RE = /(?:^|[\s/;|&`"'(=])(?:git|gh)\s+[a-z-]+/i
const DOCKER_RE = /(?:^|[\s/;|&`"'(=])(?:docker(?:-compose)?|kubectl|helm|podman)\b/i
const TERMINAL_LAUNCH_RE = /(?:^|[\s:./_-])(?:terminal|pty|spawn_terminal|open_terminal|launch_terminal)\b|启动终端/i
const COMPUTER_RE = /(?:^|[\s:./_-])(?:computer|desktop_control|DeviceInteraction)\b|电脑控制|模拟器/i
const BROWSER_RE = /\b(?:browser|playwright|chrome|web_?search|web_?fetch|navigate|screenshot|snapshot)\b|browser_/i

/**
 * Pure runtime classifier for tool calls, scripts, and file edits.
 * Maps commands and tool names to crisp brand marks (Python, TypeScript, Node, Rust, Git, Docker, MCP, etc.).
 */
export function detectRuntimeFromText(
  title: string,
  command: string,
  kind: StepKind,
  category?: string,
): ToolRuntimeId {
  const cleanTitle = unwrapShellCommand((title || '').trim())
  const cleanCmd = unwrapShellCommand((command || '').trim())
  if (kind === 'shell') kind = classifyCommand(cleanTitle, cleanCmd).kind
  // Search terms and filenames can themselves look like other tools or runtimes.
  if (kind === 'search') return 'search'
  const combined = `${cleanTitle} ${cleanCmd}`

  if (COMPUTER_RE.test(combined)) return 'computer'
  if (kind === 'web' || BROWSER_RE.test(combined)) return 'browser'

  if (kind === 'read' || kind === 'edit') {
    if (PYTHON_RE.test(combined)) return 'python'
    if (TS_RE.test(combined)) return 'ts'
    if (RUST_RE.test(combined)) return 'rust'
    if (SWIFT_RE.test(combined)) return 'swift'
    if (GO_RE.test(combined)) return 'go'
    if (NODE_RE.test(combined)) return 'node'
    return kind
  }

  if (kind === 'tool' || category === 'mcp') {
    if (PYTHON_RE.test(cleanCmd)) return 'python'
    if (TERMINAL_LAUNCH_RE.test(combined)) return 'shell'
    return 'mcp'
  }

  // Shell / script inspection: detect specific language/toolchain logos first
  if (PYTHON_RE.test(combined)) return 'python'
  if (GIT_RE.test(combined)) return 'git'
  if (DOCKER_RE.test(combined)) return 'docker'
  if (RUST_RE.test(combined)) return 'rust'
  if (SWIFT_RE.test(combined)) return 'swift'
  if (GO_RE.test(combined)) return 'go'
  if (TS_RE.test(combined)) return 'ts'
  if (NODE_RE.test(combined)) return 'node'
  return 'shell'
}

export function runtimeTone(runtime: ToolRuntimeId): ToolRuntimeMeta['tone'] {
  switch (runtime) {
    case 'python':
      return 'py'
    case 'node':
      return 'node'
    case 'mcp':
      return 'mcp'
    case 'ts':
    case 'go':
    case 'docker':
    case 'browser':
    case 'shell':
    case 'read':
    case 'search':
      return 'cool'
    default:
      return 'warm'
  }
}

export function describeToolRuntime(step: ToolStep, isEn: boolean): ToolRuntimeMeta {
  const { kind, target } = describeStep(step)
  const runtime = detectRuntimeFromText(step.title || '', step.command || '', kind, step.category)
  const rawHint = `${step.title || ''} ${step.command || ''}`
  const isTerminalLaunch =
    (kind === 'shell' && TERMINAL_LAUNCH_RE.test(step.title || '')) ||
    (kind === 'tool' && TERMINAL_LAUNCH_RE.test(rawHint))

  const verb = (() => {
    if (kind === 'read') return isEn ? 'Read file' : '读取文件'
    if (kind === 'edit') return isEn ? 'Edit file' : '修改文件'
    if (kind === 'search') return isEn ? 'Search' : '搜索'
    if (isTerminalLaunch) return isEn ? 'Terminal' : '启动终端'
    switch (runtime) {
      case 'python':
        return isEn ? 'Run Python' : '运行 Python'
      case 'ts':
        return isEn ? 'TypeScript' : '前端构建'
      case 'node':
        return isEn ? 'Run Node' : '运行 Node'
      case 'rust':
        return isEn ? 'Run Cargo' : '运行 Cargo'
      case 'swift':
        return isEn ? 'Run Swift' : '运行 Swift'
      case 'go':
        return isEn ? 'Run Go' : '运行 Go'
      case 'git':
        return isEn ? 'Git' : 'Git 操作'
      case 'docker':
        return isEn ? 'Docker' : '容器命令'
      case 'mcp':
        return isEn ? 'Call tool' : '调用工具'
      case 'browser':
        return isEn ? 'Browse' : '浏览网页'
      case 'computer':
        return isEn ? 'Control app' : '操控桌面'
      default:
        return isEn ? 'Run script' : '运行脚本'
    }
  })()

  return {
    runtime,
    kind,
    target,
    verb,
    isMonoTarget: kind === 'shell' || kind === 'tool' || kind === 'search' || isTerminalLaunch,
    tone: runtimeTone(runtime),
  }
}
