import { classifyCommand, describeStep, isBrowserTool, toolIdentity, type StepKind, type ToolStep } from './step-format.ts'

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
const DOCKER_RE = /(?:^|[\s/;|&`"'(=])(?:docker(?:-compose)?|kubectl|helm|podman)\b/i
const TERMINAL_LAUNCH_RE = /^(?:terminal|pty|spawn_terminal|open_terminal|launch_terminal|启动终端)$/i
const COMPUTER_RE = /^(?:computer|desktop_control|电脑控制|模拟器)$/i
// Keep the bridge's collaboration actions and legacy projected titles paired.
const COLLAB_NAMES = new Set([
  'start_session', '启动子智能体会话',
  'send_message', '向子智能体发送消息',
  'get_session', '获取子智能体结果',
  'watch_sessions', '等待子智能体完成',
  'stop_session', '停止子会话',
  'archive_session', '归档子会话',
  'send_attachment', '跨设备发送附件',
  'schedule', '管理定时任务',
  'connect_provider', '连接模型服务',
  'list_targets', '查看在线设备',
  'list_agents', '查看可用智能体与模型',
  'list_workspace', '查看工作区',
  'list_sessions', '查看会话列表',
])

function isCollabTool(identity: string) {
  return COLLAB_NAMES.has(identity.toLowerCase().replace(/^workbench_agents__/, ''))
}

// Only flags with a separate value advance past another token. The first sudo
// value flag ends a cluster, so -iu foo consumes foo but -uroot is self-contained.
const WRAPPERS = new Map<string, { takesValue?: RegExp; lookup?: RegExp }>([
  ['sudo', { takesValue: /^(?:-[^ugCDRThprtU-]*[ugCDRThprtU]|--(?:user|group|chdir|host|prompt|chroot|command-timeout|role|type|other-user|close-from))$/ }],
  ['env', { takesValue: /^(?:-[uC]|--unset|--chdir)$/ }],
  ['command', { lookup: /^-p*[vV]/ }],
  ['nohup', {}],
  ['time', { takesValue: /^(?:-[fo]|--format|--output)$/ }],
])

function shellInvocation(run: string) {
  const invocation = run
    .replace(/^(?:export\s+)?\$?\w+\s*=\s*"?\$\(/, '')
    .replace(/^\$\w+\s*=\s*/, '')
    .replace(/^&\s+/, '')
  // Sticky matching stops at the first unquoted operator, even without surrounding spaces.
  const word = /\s*((?:"[^"]*"|'[^']*'|[^\s"'|&;<>()])+)/y
  const next = () => word.exec(invocation)?.[1].replace(/["']/g, '') ?? ''
  let token = next()
  while (token) {
    if (/^\w+=/.test(token)) {
      token = next()
      continue
    }
    const executable = token.split(/[\\/]/).pop()?.replace(/\.exe$/i, '') ?? ''
    const wrapper = WRAPPERS.get(executable)
    if (!wrapper) return { executable, arg: next() }
    token = next()
    while (token.startsWith('-')) {
      if (token === '--') {
        token = next()
        break
      }
      if (wrapper.lookup?.test(token)) return { executable, arg: token }
      if (wrapper.takesValue?.test(token) && !next()) return { executable: '', arg: '' }
      token = next()
    }
  }
  return { executable: '', arg: '' }
}

function languageRuntime(text: string): ToolRuntimeId | undefined {
  if (PYTHON_RE.test(text)) return 'python'
  if (TS_RE.test(text)) return 'ts'
  if (RUST_RE.test(text)) return 'rust'
  if (SWIFT_RE.test(text)) return 'swift'
  if (GO_RE.test(text)) return 'go'
  if (NODE_RE.test(text)) return 'node'
}

interface RuntimeDetails {
  runtime: ToolRuntimeId
  simulator?: 'ios' | 'android'
  collab?: boolean
  terminalLaunch?: boolean
}

function runtimeDetails(kind: StepKind, target: string, title: string, category?: string): RuntimeDetails {
  if (kind === 'search') return { runtime: 'search' }
  if (kind === 'read' || kind === 'edit') return { runtime: languageRuntime(target) ?? kind }
  if (kind === 'web') return { runtime: 'browser' }

  const tool = kind === 'tool'
  // Match tool identities before shell parsing strips paths and wrapper commands.
  const identity = tool ? toolIdentity(target) : target
  if (tool) {
    if (isCollabTool(identity) || (!identity.includes('__') && isCollabTool(title.trim()))) {
      return { runtime: 'mcp', collab: true }
    }
  } else if (category !== 'shell') {
    // Old projections can contain an exact action or just JSON and a localized title.
    const legacy = /^[{\[]/.test(target) ? title.trim() : target
    if ((category === 'verify' || category === 'analyze' || /^\p{Script=Han}/u.test(legacy)) && isCollabTool(legacy)) {
      return { runtime: 'mcp', collab: true }
    }
  }
  const { executable, arg } = tool ? { executable: identity, arg: '' } : shellInvocation(target)
  const name = tool ? executable.split('__').at(-1)! : executable
  if (/^(?:simctl|DeviceInteraction)$/i.test(name) || (name === 'xcrun' && arg === 'simctl')) {
    return { runtime: 'swift', simulator: 'ios' }
  }
  if (/^(?:adb|emulator)$/i.test(name)) return { runtime: 'shell', simulator: 'android' }
  if (isBrowserTool(executable)) return { runtime: 'browser' }
  if (COMPUTER_RE.test(name)) return { runtime: 'computer' }
  if (tool) {
    if (TERMINAL_LAUNCH_RE.test(name) || TERMINAL_LAUNCH_RE.test(title.trim())) return { runtime: 'shell', terminalLaunch: true }
    return { runtime: PYTHON_RE.test(name) ? 'python' : 'mcp' }
  }
  if (executable.toLowerCase() === 'git') return { runtime: 'git' }
  if (DOCKER_RE.test(name)) return { runtime: 'docker' }
  const runtime = languageRuntime(name === 'go' ? `go ${arg}` : name) ?? 'shell'
  return { runtime, terminalLaunch: runtime === 'shell' && TERMINAL_LAUNCH_RE.test(title.trim()) }
}

/** For views without a full ACP entry, apply the same command and tool identity rules. */
export function detectRuntimeFromText(title: string, command: string, kind: StepKind, category?: string): ToolRuntimeId {
  const primary = classifyCommand(title || '', command || '')
  if (kind === 'shell') kind = primary.kind
  if (kind === 'shell' && category === 'mcp') kind = 'tool'
  const target = kind === 'tool' && primary.kind === 'shell' ? title || command : primary.target
  return runtimeDetails(kind, target, title || '', category).runtime
}

function classifyActivity(step: ToolStep) {
  const { kind, target } = describeStep(step)
  return { kind, target, ...runtimeDetails(kind, target, step.title || '', step.category) }
}

/** A collaboration already has a dedicated row. Route all other tools by the same identity as the step list. */
export function classifyLiveToolActivity(step: ToolStep) {
  if (step.collab) return null
  const { kind, target, runtime, simulator, collab } = classifyActivity(step)
  if (collab) return null
  if (simulator) return { kind: 'simulator', platform: simulator } as const
  if (runtime === 'browser') return { kind: 'browser', label: target } as const
  const liveKind = kind === 'edit' || kind === 'tool' ? kind : 'terminal'
  return { kind: liveKind, label: target, runtime, since: Date.parse(step.at) || Date.now() } as const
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
  const { kind, target, runtime, simulator, terminalLaunch } = classifyActivity(step)
  const verb = (() => {
    if (kind === 'read') return isEn ? 'Read file' : '读取文件'
    if (kind === 'edit') return isEn ? 'Edit file' : '修改文件'
    if (kind === 'search') return isEn ? 'Search' : '搜索'
    if (simulator === 'ios') return isEn ? 'iOS Simulator' : '操作 iOS 模拟器'
    if (simulator === 'android') return isEn ? 'Android Emulator' : '操作 Android 模拟器'
    if (terminalLaunch) return isEn ? 'Terminal' : '启动终端'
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
    isMonoTarget: kind === 'shell' || kind === 'tool' || kind === 'search',
    tone: runtimeTone(runtime),
  }
}
