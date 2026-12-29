// 个人 Agent 工作台核心管理（干净底座 + 远程协议 + MCP 扩展库与技能软链路生态）：
// - Projects：管理本地工作目录 / Git 仓库，严格拒绝符号链接与系统根目录；仅注册/移除元数据，绝不删除磁盘文件；
// - MCP Server Library & Plugins：
//   * 支持官方目录一键添加 + 手动智能解析（URL / 命令 / claude mcp add / codex mcp add / mcpServers JSON）；
//   * 支持按智能体（agents）、按项目（projects）、按单工具（disabledTools）细粒度开关；
//   * 支持真实 stdio MCP 握手探测（initialize + tools/list）发现工具清单与健康状态；
//   * 密钥与环境变量值仅存本机 0600 文件，支持 ${ENV_VAR} 引用，绝不向前端或日志回传明文；
// - Unified Skills Hub：统一发现 ~/.agents/skills、~/.claude/skills、~/.gemini/config/skills 及项目内 .agents/skills，
//   支持一键开关与按 Agent 作用域挂载；
// - Community Social Pack（social-pack）：严格作为可选扩展插件存在，按需插拔。
import { McpRegistry } from './mcp/registry.mjs'
import { writePrivateJson } from './mcp/policy-store.mjs'
import { catalogView } from './mcp/catalog.mjs'
export { MCP_CATALOG } from './mcp/catalog.mjs'
export { parseCodexTomlMcpServers } from './mcp/discovery.mjs'
export { parseMcpConfigInput, findMissingLocalMcpTarget } from './mcp/config.mjs'
export { mcpDefinitionKey as mcpCoreIdentity, isChromeDevtoolsMcpSpec, hasExplicitChromeEndpointArgs, isSameMcp } from './mcp/identity.mjs'
import { checkedAppPath } from './workspace-app-server.mjs'
import { MAX_ARTIFACT_GUIDE } from './artifacts.mjs'
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, existsSync, readdirSync } from 'node:fs'
import { lstat, open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { withFileTransaction } from '../../dist/core/fsutil.js'
import { redact } from '../../dist/core/log.js'
import { hsocialHome } from '../../dist/core/paths.js'
import { ensureSecurePrivateDir, readPrivateJsonStrict } from './mobile-link.mjs'
import { projectBranches, projectGitEnv, switchBranch } from './project-git.mjs'

const execFileAsync = promisify(execFile)
const __WB_DIR = dirname(fileURLToPath(import.meta.url))
const MAX_PROJECTS = 60
const MAX_SKILLS = 120
const MAX_PROJECT_FILE_BYTES = 512 * 1024 // 512 KiB source file cap
const MAX_GIT_DIFF_BYTES = 256 * 1024 // 256 KiB unified diff cap
const IGNORED_PROJECT_DIRS = new Set(['.git', 'node_modules', 'dist', 'target', '.next', 'build', '.turbo', '.cache'])
const VALID_PERMS = new Set(['readonly', 'confirm_writes', 'full'])
const NPX_CMD = process.platform === 'win32' ? 'npx.cmd' : 'npx'

// Opening a folder can block a libuv worker on the macOS privacy dialog.
// Queue the first open for projects in the same protected folder and share
// concurrent reads of one project. Never save or emulate the user's grant.
export function macProjectAccess(home = homedir(), check = async (path) => {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  await handle.close()
}) {
  const pending = new Map()
  const groups = new Map()
  const roots = ['Documents', 'Desktop', 'Downloads'].map((name) => join(home, name))
  return (dir) => {
    const root = roots.find((r) => dir === r || dir.startsWith(r + sep))
    if (!root) return Promise.resolve()
    if (pending.has(dir)) return pending.get(dir)
    const previous = groups.get(root)
    const request = (async () => {
      if (previous) await previous.catch(() => {})
      try {
        await check(dir)
      } catch (err) {
        if (err.code === 'EPERM' || err.code === 'EACCES') {
          throw Object.assign(new Error('请检查项目文件夹读取权限'), {
            code: 'PROJECT_ACCESS', folder: basename(root),
          })
        }
        throw err
      }
    })().finally(() => {
      if (groups.get(root) === request) groups.delete(root)
      pending.delete(dir)
    })
    groups.set(root, request)
    pending.set(dir, request)
    return request
  }
}

export function isSocialPluginInstalled() {
  return false
}

function cleanStr(raw, max = 120) {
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

function normalizeScopeList(raw, max = 50) {
  if (raw == null || raw === 'all') return null
  if (!Array.isArray(raw)) return null
  const list = [...new Set(raw.map((s) => cleanStr(s, 120)).filter(Boolean))].slice(0, max)
  return list.length > 0 ? list : null
}

export const BUILTIN_PLUGINS = [
  {
    id: 'chrome-devtools',
    name: '连接日常 Chrome',
    enName: 'Chrome Browser Control',
    category: 'official',
    description: '统一通过 hsocial-chrome 接管本机日常 Chrome 的标签页与登录态（自动规避 macOS 权限冲突）。前端联调默认使用内置隔离浏览器，无需启用。',
    enDescription: 'Unified hsocial-chrome bridge for your existing desktop Chrome tabs and sign-ins. Built-in isolated browser handles dev previews independently.',
    defaultEnabled: false,
    capabilities: ['browser', 'dom', 'network', 'screenshot'],
    setupHint: '统一复用工作台已授权的 Chrome 调试通道，自动去重各智能体原生配置里的 --autoConnect 重复项。',
    enSetupHint: 'Reuses the workbench-authorized Chrome CDP channel and deduplicates legacy native --autoConnect entries.',
    runtimeServer: null, // Managed directly by acp-host chrome-devtools resolver so toggle controls it cleanly
  },
  {
    id: 'xcode',
    name: 'Xcode 与 iOS 模拟器',
    enName: 'Xcode & iOS Simulator',
    category: 'developer',
    description: '使用 Xcode 27 自带的官方工具编译、运行应用，并点按、滑动和检查 iOS 模拟器。在含 Xcode 工程的项目中自动启用。',
    enDescription: 'Build, run and operate apps in the iOS Simulator with the tools that ship with Xcode 27. Active in projects with an Xcode project.',
    defaultEnabled: true,
    capabilities: ['build', 'simulator', 'preview', 'tests'],
    setupHint: '首次使用时 Xcode 会弹窗询问是否允许该智能体，同意即可。',
    enSetupHint: 'Xcode asks once whether to allow the agent.',
    runtimeServer: { name: 'xcode', command: '/usr/bin/xcrun', args: ['mcpbridge'], env: {} },
  },
  {
    id: 'office-docs',
    name: '办公文档套件',
    enName: 'Office Docs',
    category: 'productivity',
    description: '支持生成与预览 PPT、Word、Excel、PDF 与视频等真实可编辑文件。',
    enDescription: 'Create and preview real editable PPT, Word, Excel, PDF, and video files.',
    defaultEnabled: true,
    capabilities: ['pptx', 'docx', 'xlsx', 'pdf', 'video', 'markdown'],
    setupHint: '内置 PPTX 幻灯片 / Word / Excel / PDF / 视频预览器，结合本机 Node / Python 即可直接产出文件。',
    enSetupHint: 'Built-in PPTX slides, Word, Excel, PDF, and video previewers with local Node/Python generation.',
    runtimeServer: null,
  },
  {
    id: 'github',
    name: 'GitHub 协作',
    enName: 'GitHub',
    category: 'developer',
    description: '连接本机 gh 登录态或自定义扩展，审查 PR、管理 Issue、查看 CI 与分支状态。',
    enDescription: 'Connect local gh auth or custom extension to review PRs, issues, and CI.',
    defaultEnabled: true,
    capabilities: ['repos', 'issues', 'pull_requests', 'actions'],
    setupHint: '在本机终端执行 `gh auth login` 即可自动识别状态（绝不读取或回传 Token）。',
    enSetupHint: 'Run `gh auth login` in your terminal to connect automatically (tokens are never read or returned).',
    runtimeServer: null,
  },
]

function xcodeBridgeInstalled() {
  if (process.platform !== 'darwin') return false
  const developer = process.env.DEVELOPER_DIR || '/Applications/Xcode.app/Contents/Developer'
  return existsSync(join(developer, 'usr/bin/mcpbridge')) || existsSync('/usr/bin/mcpbridge')
}
let xcodeTools = null
/** Xcode 27 and later. Asked once: a new Xcode is picked up when the app restarts. */
function hasXcodeTools() {
  if (process.platform !== 'darwin') return false
  try { xcodeTools ??= Boolean(execFileSync('/usr/bin/xcrun', ['--find', 'mcpbridge'], { timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).length) } catch { xcodeTools = false }
  return xcodeTools
}

/** Its fifty tools only help where there is something to build. Looks a few folders deep. */
export function hasXcodeProject(dir, depth = 3) {
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return false }
  const folders = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !/^(?:node_modules|Pods|build|dist|target|DerivedData|vendor)$/.test(e.name))
  return folders.some((e) => /\.(?:xcodeproj|xcworkspace)$/.test(e.name)) ||
    (depth > 1 && folders.slice(0, 60).some((e) => hasXcodeProject(join(dir, e.name), depth - 1)))
}

async function probeGitRepo(dirPath) {
  try {
    const gitEntry = await lstat(join(dirPath, '.git')).catch(() => null)
    if (!gitEntry) return { isGit: false, branch: null }
    const { stdout } = await execFileAsync('git', ['-C', dirPath, 'symbolic-ref', '--quiet', 'HEAD'], {
      env: projectGitEnv(),
      timeout: 2500,
      windowsHide: true,
      maxBuffer: 16 * 1024,
    })
    const branch = stdout.trimEnd().replace(/^refs\/heads\//, '') || null
    return { isGit: true, branch }
  } catch {
    return { isGit: true, branch: null }
  }
}

async function probeBinary(cmd, args) {
  try {
    await execFileAsync(cmd, args, {
      timeout: 3000,
      windowsHide: true,
      maxBuffer: 16 * 1024,
    })
    return true
  } catch {
    return false
  }
}

function resolveBundledNpxCli() {
  for (const candidate of [
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  ]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function parseSkillFrontmatter(rawText, fallbackName) {
  const text = String(rawText || '')
  let name = fallbackName
  let description = ''
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (fm) {
    const block = fm[1]
    const nMatch = /^name\s*:\s*(.+)$/m.exec(block)
    const dMatch = /^description\s*:\s*(.+)$/m.exec(block)
    if (nMatch) name = cleanStr(nMatch[1].replace(/^['"]|['"]$/g, ''), 64) || fallbackName
    if (dMatch) description = cleanStr(dMatch[1].replace(/^['"]|['"]$/g, ''), 240)
  }
  if (!description) {
    const body = fm ? text.slice(fm[0].length) : text
    const firstLine = body
      .split(/\r?\n/)
      .map((l) => l.replace(/^#+\s*/, '').trim())
      .find((l) => l.length > 4)
    if (firstLine) description = cleanStr(firstLine, 200)
  }
  return { name, description }
}

async function readPluginSkill(root, file) {
  const rel = relative(root, file).split(sep).join('/')
  const target = checkedAppPath(root, rel)
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const live = await handle.stat()
    const expected = await lstat(checkedAppPath(root, rel))
    if (live.size > 256 * 1024 || live.dev !== expected.dev || live.ino !== expected.ino) throw new Error('无效的插件技能文件')
    return await handle.readFile('utf8')
  } finally { await handle.close() }
}

export class WorkbenchManager {
  constructor({ homeDir, skillRoots = null, emitEvent = () => {}, log = () => {}, agentHome, codexHome, hostId, agents, market, watch, onToolsChanged = () => {} }) {
    this.onToolsChanged = onToolsChanged
    this.mcpRegistry = new McpRegistry({ homeDir, agentHome, codexHome, hostId, agents, market, emitEvent, watch,
      projects: () => this.projects, apps: () => this.workspaceApps?.getManagedMcpSpecs() ?? [],
      available: (id, projectId) => {
        if (id === 'google') return !!this.google?.offered
        if (id !== 'xcode') return true
        const dir = this.projects.find(p => p.id === projectId)?.path
        return Boolean(dir && this.hasXcodeTools() && hasXcodeProject(dir))
      },
      onChange: ids => this._toolsChanged(ids),
    })
    /** Shared Google sign-in, see google-connect.mjs. */
    this.google = null
    this.dir = homeDir
    this.customSkillRoots = Array.isArray(skillRoots) ? skillRoots : null
    this.checkProjectAccess = process.platform === 'darwin' ? macProjectAccess() : null
    this.emitEvent = typeof emitEvent === 'function' ? emitEvent : () => {}
    this.log = typeof log === 'function' ? log : () => {}
    this.projects = []
    this.switchingProjects = new Set()
    this.instructions = ''
    this.artifactGuide = ''
    this.computerAccess = false // agents of local sessions may use every app without asking
    this.computerSilent = true // prefer background screenshot/AX/postToPid without raising windows
    this.computerFallback = 'strict' // 'strict' | 'idle_borrow'
    this.computerNotifyMode = 'once_silent' // 'once_silent' | 'island_pill'
    this.pluginStates = {} // pluginId -> boolean
    this.builtinScopes = {} // pluginId -> { agents, projects, lastCheck }
    this.skillStates = {} // skillId -> boolean (default true)
    this.skillAgents = {} // skillId -> string[] | null
    this.skills = []
    this.probes = {}
    this.saveChain = Promise.resolve()
    this.disposed = false
  }

  get files() {
    return {
      lock: join(this.dir, '.workbench.lock'),
      state: join(this.dir, 'workbench.json'),
    }
  }

  async init() {
    if (this.disposed) return this.getSnapshot()
    await ensureSecurePrivateDir(this.dir)
    const saved = await withFileTransaction(this.files.lock, () => readPrivateJsonStrict(this.files.state))
    if (saved && typeof saved === 'object') {
      this.instructions = typeof saved.instructions === 'string' ? saved.instructions.slice(0, 6000) : ''
      this.artifactGuide = typeof saved.artifactGuide === 'string' ? saved.artifactGuide.slice(0, MAX_ARTIFACT_GUIDE) : ''
      this.computerAccess = saved.computerAccess === true
      this.computerSilent = saved.computerSilent !== false
      this.computerFallback = saved.computerFallback === 'idle_borrow' ? 'idle_borrow' : 'strict'
      this.computerNotifyMode = saved.computerNotifyMode === 'island_pill' ? 'island_pill' : 'once_silent'
      this.projects = Array.isArray(saved.projects) ? saved.projects.slice(0, MAX_PROJECTS) : []
      this.pluginStates = saved.pluginStates && typeof saved.pluginStates === 'object' && !Array.isArray(saved.pluginStates)
        ? { ...saved.pluginStates }
        : {}
      this.builtinScopes = saved.builtinScopes && typeof saved.builtinScopes === 'object' && !Array.isArray(saved.builtinScopes)
        ? { ...saved.builtinScopes }
        : {}
      this.skillStates = saved.skillStates && typeof saved.skillStates === 'object' && !Array.isArray(saved.skillStates)
        ? { ...saved.skillStates }
        : {}
      this.skillAgents = saved.skillAgents && typeof saved.skillAgents === 'object' && !Array.isArray(saved.skillAgents)
        ? { ...saved.skillAgents }
        : {}
    }
    await this.mcpRegistry.init()
    for (const id of ['google','xcode','chrome-devtools','cloudflare','playwright']) delete this.pluginStates[id]
    await this.scanSkills()
    this._emitUpdated()
    return this.getSnapshot()
  }

  dispose() {
    this.disposed = true
    this.mcpRegistry?.dispose?.()
  }

  _persist() {
    if (this.disposed) return Promise.resolve()
    const payload = {
      v: 3,
      instructions: this.instructions,
      artifactGuide: this.artifactGuide,
      computerAccess: this.computerAccess,
      computerSilent: this.computerSilent,
      computerFallback: this.computerFallback,
      computerNotifyMode: this.computerNotifyMode,
      projects: this.projects,
      pluginStates: this.pluginStates,
      skillStates: this.skillStates,
      skillAgents: this.skillAgents,
    }
    const op = this.saveChain.then(async () => {
      await ensureSecurePrivateDir(this.dir)
      await withFileTransaction(this.files.lock, async () => {
        const saved = await readPrivateJsonStrict(this.files.state, { requireObject: true })
        const pending = this.mcpRegistry.unresolved(saved?.customPlugins)
        await writePrivateJson(this.files.state, { ...payload, ...(pending.length && { customPlugins: pending }) })
      })
    })
    this.saveChain = op.catch((err) => {
      this.log('workbench-manager persist failed', err?.message)
    })
    return op
  }

  async setInstructions(value) {
    if (typeof value !== 'string' || value.length > 6000 || value.includes('\0')) throw new Error('个人指令最多 6000 字符')
    const previous = this.instructions
    this.instructions = value.trim()
    try { await this._persist() } catch (err) { this.instructions = previous; throw err }
    return { instructions: this.instructions }
  }

  getComputerPrefs() {
    return {
      silent: this.computerSilent !== false,
      fallback: this.computerFallback === 'idle_borrow' ? 'idle_borrow' : 'strict',
      notifyMode: this.computerNotifyMode === 'island_pill' ? 'island_pill' : 'once_silent',
    }
  }

  async setComputerAccess(on) {
    const previous = this.computerAccess
    this.computerAccess = Boolean(on)
    try { await this._persist() } catch (err) { this.computerAccess = previous; throw err }
  }

  async setComputerPrefs(patch = {}) {
    const applied = {}
    if (typeof patch.allowed === 'boolean') {
      applied.allowed = { prev: this.computerAccess, next: patch.allowed }
      this.computerAccess = patch.allowed
    }
    if (typeof patch.silent === 'boolean') {
      applied.silent = { prev: this.computerSilent, next: patch.silent }
      this.computerSilent = patch.silent
    }
    if (patch.fallback === 'strict' || patch.fallback === 'idle_borrow') {
      applied.fallback = { prev: this.computerFallback, next: patch.fallback }
      this.computerFallback = patch.fallback
    }
    if (patch.notifyMode === 'once_silent' || patch.notifyMode === 'island_pill') {
      applied.notifyMode = { prev: this.computerNotifyMode, next: patch.notifyMode }
      this.computerNotifyMode = patch.notifyMode
    }
    try {
      await this._persist()
    } catch (err) {
      if (applied.allowed && this.computerAccess === applied.allowed.next) this.computerAccess = applied.allowed.prev
      if (applied.silent && this.computerSilent === applied.silent.next) this.computerSilent = applied.silent.prev
      if (applied.fallback && this.computerFallback === applied.fallback.next) this.computerFallback = applied.fallback.prev
      if (applied.notifyMode && this.computerNotifyMode === applied.notifyMode.next) this.computerNotifyMode = applied.notifyMode.prev
      throw err
    }
    return { allowed: this.computerAccess, ...this.getComputerPrefs() }
  }

  /** The user's own design rules, added to the built-in artifact guide. */
  async setArtifactGuide(value) {
    if (typeof value !== 'string' || value.length > MAX_ARTIFACT_GUIDE || value.includes('\0')) throw new Error(`设计规范最多 ${MAX_ARTIFACT_GUIDE} 字符`)
    const previous = this.artifactGuide
    this.artifactGuide = value.trim()
    try { await this._persist() } catch (err) { this.artifactGuide = previous; throw err }
    return { instructions: this.artifactGuide }
  }

  _emitUpdated(changedProjectId) {
    if (this.disposed) return
    try {
      this.emitEvent({ channel: 'workbench:updated', ...this.getSnapshot(), ...(changedProjectId && { changedProjectId }) })
    } catch {}
  }

  listMcpCatalog() {
    const installed = new Set(this.customPlugins.map(p => p.catalogId))
    return this.mcpRegistry.catalog.map(t => ({ ...catalogView(t), installed: installed.has(t.id) }))
  }

  async refreshProbes() {
    const bundledNpxCli = resolveBundledNpxCli()
    const [hasGh, ghAuthed, hasPython3, hasNode, hasNpx, hasLibreOffice] = await Promise.all([
      probeBinary('gh', ['--version']),
      probeBinary('gh', ['auth', 'status']),
      probeBinary('python3', ['--version']),
      probeBinary(process.execPath, ['--version']),
      bundledNpxCli
        ? probeBinary(process.execPath, [bundledNpxCli, '--version'])
        : probeBinary(NPX_CMD, ['--version']),
      probeBinary('soffice', ['--version']),
    ])
    this.probes = {
      'chrome-devtools': {
        status: this.isPluginEnabled('chrome-devtools') ? (hasNpx ? 'connected' : 'needs_setup') : 'disabled',
        npx: hasNpx,
      },
      xcode: { status: !hasXcodeTools() ? 'not_installed' : this.isPluginEnabled('xcode') ? 'connected' : 'disabled' },
      github: {
        status: hasGh ? (ghAuthed ? 'connected' : 'needs_auth') : 'not_installed',
        cliInstalled: hasGh,
        authenticated: hasGh && ghAuthed,
      },
      'office-docs': {
        status: hasNode || hasPython3 ? 'connected' : 'needs_setup',
        python3: hasPython3,
        node: hasNode,
        libreOffice: hasLibreOffice,
      },
      'social-pack': {
        status: !isSocialPluginInstalled()
          ? 'not_installed'
          : this.isPluginEnabled('social-pack')
            ? 'connected'
            : 'disabled',
        installed: isSocialPluginInstalled(),
      },
    }
    return this.probes
  }

  _skillSearchRoots() {
    if (this.customSkillRoots) return this.customSkillRoots
    const home = homedir()
    const roots = [
      { source: 'user', label: '~/.agents/skills', dir: join(home, '.agents', 'skills') },
      { source: 'user', label: '~/.claude/skills', dir: join(home, '.claude', 'skills') },
      { source: 'user', label: '~/.gemini/config/skills', dir: join(home, '.gemini', 'config', 'skills') },
      { source: 'workbench', label: 'workbench/skills', dir: join(this.dir, 'skills') },
    ]
    for (const proj of this.projects) {
      roots.push({
        source: 'project',
        label: proj.name,
        projectPath: proj.path,
        dir: join(proj.path, '.agents', 'skills'),
      })
    }
    return roots
  }

  get customPlugins() {
    return [...this.mcpRegistry.records.values()].filter(r => r.owner === 'hsocial' ||
      (r.owner === 'agent' && !r.policy.hidden && (r.policy.shareWithOtherAgents || r.policy.mode === 'managed'))).map(r => this.mcpRegistry.legacy(r.id))
  }

  get discoveredMcps() {
    return [...this.mcpRegistry.records.values()].filter(r => r.owner === 'agent' && !r.policy.hidden).map(r => {
      const v = this.mcpRegistry.view(r, [])
      return { ...this.mcpRegistry.legacy(r.id), sources: v.sources, imported: r.policy.shareWithOtherAgents || r.policy.mode === 'managed', isBuiltinHsocial: false }
    })
  }

  async refreshPlugins() {
    await Promise.all([this.scanSkills(), this.mcpRegistry.refresh()])
    return this.getSnapshot()
  }

  async scanAgentMcps(homeOverride) {
    if (homeOverride) this.mcpRegistry.agentHome = homeOverride
    await this.mcpRegistry.refresh()
    return this.discoveredMcps
  }

  async mergeAgentMcps() { return this.scanAgentMcps() }

  async importDiscoveredMcps({ names = 'all', enable = true } = {}) {
    await this.scanAgentMcps()
    const found = this.discoveredMcps
    const imported = []
    for (const d of found) {
      if (!d.sources.some(s => s.status === 'present')) continue
      if (names !== 'all' && !(Array.isArray(names) && (names.includes(d.id) ||
        (names.includes(d.name) && found.filter(other => other.name === d.name).length === 1)))) continue
      await this.mcpRegistry.setShare(d.id, enable === true)
      imported.push(this.mcpRegistry.legacy(d.id))
    }
    return { importedCount: imported.length, imported, discoveredMcps: this.discoveredMcps }
  }

  async syncWorkspaceApps(manager) {
    this.workspaceApps = manager
    await Promise.all([this.scanSkills(), this.mcpRegistry.refresh()])
    this._toolsChanged()
  }

  /** 统一发现本机、应用与项目内全部 SKILL.md 技能，供所有外部 Agent 共享挂载。 */
  async scanSkills() {
    const roots = [...this._skillSearchRoots(), ...(this.workspaceApps?.getExtraSkillRoots() ?? [])]
    const discovered = []
    const seenIds = new Set()

    for (const root of roots) {
      if (discovered.length >= MAX_SKILLS) break
      if (root.projectPath && this.checkProjectAccess) {
        try { await this.checkProjectAccess(root.projectPath) } catch { continue }
      }
      const dirInfo = await stat(root.dir).catch(() => null)
      if (!dirInfo?.isDirectory()) continue
      let entries = []
      try {
        entries = await readdir(root.dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (discovered.length >= MAX_SKILLS) break
        if (!entry.name || entry.name.startsWith('.')) continue
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
        const skillDir = join(root.dir, entry.name)
        const skillFile = join(skillDir, 'SKILL.md')
        let content = ''
        try {
          if (root.pluginId) content = await readPluginSkill(root.dir, skillFile)
          else {
            const st = await stat(skillFile)
            if (!st.isFile() || st.size > 256 * 1024) continue
            content = await readFile(skillFile, 'utf8')
          }
        } catch {
          continue
        }
        const { name, description } = parseSkillFrontmatter(content, entry.name)
        const id = `${root.source}:${root.pluginId ? root.pluginId + ':' : ''}${safeServerKey(entry.name, 'skill')}`
        if (seenIds.has(id)) continue
        seenIds.add(id)
        discovered.push({
          id,
          slug: cleanStr(entry.name, 64),
          name,
          description,
          source: root.source,
          sourceLabel: root.sourceLabel ?? root.label,
          ...(root.pluginId && { pluginId: root.pluginId }),
          path: skillFile,
          enabled: id in this.skillStates ? Boolean(this.skillStates[id]) : true,
          agents: normalizeScopeList(this.skillAgents[id]),
        })
      }
    }

    this.skills = discovered
    return this.skills
  }

  async toggleSkill(id, enabled, agents = undefined) {
    const key = cleanStr(id, 100)
    if (!key) throw Object.assign(new Error('技能 ID 不能为空'), { code: 'USAGE' })
    if (enabled !== undefined) {
      this.skillStates[key] = Boolean(enabled)
    }
    if (agents !== undefined) {
      const norm = normalizeScopeList(agents)
      if (norm) this.skillAgents[key] = norm
      else delete this.skillAgents[key]
    }
    this.skills = this.skills.map((s) =>
      s.id === key
        ? {
            ...s,
            enabled: key in this.skillStates ? Boolean(this.skillStates[key]) : s.enabled,
            agents: normalizeScopeList(this.skillAgents[key]),
          }
        : s,
    )
    await this._persist()
    this._emitUpdated()
    return { id: key, enabled: this.skillStates[key] !== false, agents: normalizeScopeList(this.skillAgents[key]) }
  }

  /** 按已发现且启用的技能 ID 或 slug 安全读取 SKILL.md 原文（供外部 Agent 调用 read_skill 或 UI 预览）。 */
  async readSkillContent(idOrSlug, { allowDisabled = false } = {}) {
    const q = cleanStr(idOrSlug, 100).toLowerCase()
    if (!q) throw Object.assign(new Error('请提供要读取的技能名称或 ID'), { code: 'USAGE' })
    if (this.skills.length === 0) await this.scanSkills()
    const match = this.skills.find(
      (s) =>
        (allowDisabled || s.enabled !== false) &&
        (s.id.toLowerCase() === q || s.slug.toLowerCase() === q || s.name.toLowerCase() === q),
    )
    if (!match) {
      throw Object.assign(new Error(`未找到已启用的技能「${idOrSlug}」`), { code: 'NOT_FOUND' })
    }
    let content
    if (match.pluginId) {
      const root = this.workspaceApps?.getExtraSkillRoots().find((r) => r.pluginId === match.pluginId)
      if (!root) throw Object.assign(new Error('插件已停用'), { code: 'FORBIDDEN' })
      content = await readPluginSkill(root.dir, match.path)
    } else content = await readFile(match.path, 'utf8')
    return {
      id: match.id,
      slug: match.slug,
      name: match.name,
      source: match.source,
      sourceLabel: match.sourceLabel,
      content: content.slice(0, 128 * 1024),
    }
  }

  resolveRuntimeMcpServers(opts = {}) {
    return this.mcpRegistry.planner.resolve({ ...opts, includeMissing: !opts.skipMissingTargets }).servers
  }

  /** 生成紧凑的统一技能索引摘要（支持按 agentId 过滤）。 */
  resolveActiveSkillsSummary(maxOrOpts = 24) {
    const maxItems = typeof maxOrOpts === 'number' ? maxOrOpts : Number(maxOrOpts?.maxItems || 24)
    const agentId = typeof maxOrOpts === 'object' && maxOrOpts?.agentId ? cleanStr(maxOrOpts.agentId, 64) : null
    const active = this.skills
      .filter((s) => s.enabled !== false && (!agentId || !s.agents || s.agents.length === 0 || s.agents.includes(agentId)))
      .slice(0, maxItems)
    if (active.length === 0) return ''
    const lines = ['[工作台统一技能库（按需阅读对应 SKILL.md 遵循规范）]']
    for (const s of active) {
      lines.push(`- ${s.name} (${s.path}): ${s.description || '专用技能'}`)
    }
    return lines.join('\n')
  }

  hasXcodeTools() {
    return this.probes.xcode ? this.probes.xcode.status !== 'not_installed' : xcodeBridgeInstalled()
  }

  isPluginEnabled(id) {
    const key = cleanStr(id, 64)
    if (this.mcpRegistry.records.has(key)) return this.mcpRegistry.require(key).policy.mode !== 'disabled'
    if (key === 'social-pack' && !isSocialPluginInstalled()) return false
    const builtin = BUILTIN_PLUGINS.find((p) => p.id === key)
    if (builtin) {
      return key in this.pluginStates ? Boolean(this.pluginStates[key]) : builtin.defaultEnabled
    }
    return false
  }

  async getEnrichedProjects() {
    const current = this.projects
    if (this.projectReads?.projects === current) return this.projectReads.result
    const result = this._readProjects(current)
    this.projectReads = { projects: current, result }
    try { return await result }
    finally { if (this.projectReads?.result === result) this.projectReads = null }
  }

  async _readProjects(projects) {
    const out = []
    for (const proj of projects) {
      // macOS may deny even the metadata lookup on a nested directory.
      // Keep the project selected and report the affected switch locally.
      try {
        await this.checkProjectAccess?.(proj.path)
      } catch (err) {
        if (err.code === 'PROJECT_ACCESS') {
          out.push({ ...proj, deniedFolder: err.folder, isGit: false, branch: null })
        } else {
          out.push({ ...proj, exists: false, isGit: false, branch: null })
        }
        continue
      }
      const info = await lstat(proj.path).catch(() => null)
      const validDir = Boolean(info && info.isDirectory() && !info.isSymbolicLink())
      const git = validDir ? await probeGitRepo(proj.path) : { isGit: false, branch: null }
      out.push({
        ...proj,
        exists: validDir,
        isGit: git.isGit,
        branch: git.branch,
      })
    }
    return out
  }

  getSnapshot() {
    const plugins = BUILTIN_PLUGINS.filter((p) => p.id !== 'xcode' || process.platform === 'darwin').map(({ runtimeServer: _rs, ...p }) => {
      const scope = this.mcpRegistry.records.has(p.id) ? this.mcpRegistry.legacy(p.id) : this.builtinScopes[p.id] || {}
      return {
        ...p,
        enabled: this.isPluginEnabled(p.id),
        softLinked: Boolean(_rs) || p.id === 'chrome-devtools',
        agents: scope.agents ?? null,
        projects: scope.projects ?? null,
        lastCheck: scope.lastCheck || null,
        probe: this.probes[p.id] || { status: 'unconfigured' },
      }
    })
    return {
      projects: this.projects.map((p) => ({ ...p })),
      plugins,
      customPlugins: [...this.customPlugins, ...[...this.mcpRegistry.records.values()].filter(r => r.owner === 'workspace_app').map(r => this.mcpRegistry.legacy(r.id))],
      discoveredMcps: this.discoveredMcps.map((d) => ({ ...d, sources: d.sources.map((s) => ({ ...s })) })),
      mcpCatalog: this.listMcpCatalog(),
      skills: this.skills.map((s) => ({ ...s })),
      socialPackEnabled: this.isPluginEnabled('social-pack'),
      chromeDevtoolsEnabled: this.isPluginEnabled('chrome-devtools'),
      updatedAt: new Date().toISOString(),
    }
  }

  async getSnapshotAsync() {
    const projects = await this.getEnrichedProjects()
    return {
      ...this.getSnapshot(),
      projects,
    }
  }

  async addProject({ path: rawPath, name, defaultAgentId = '', defaultPermission = 'confirm_writes' } = {}) {
    if (this.disposed) throw Object.assign(new Error('工作台服务已关闭'), { code: 'DISPOSED' })
    if (this.projects.length >= MAX_PROJECTS) {
      throw Object.assign(new Error(`最多注册 ${MAX_PROJECTS} 个项目目录`), { code: 'USAGE' })
    }
    const cleanedPath = cleanStr(rawPath, 500)
    if (!cleanedPath) throw Object.assign(new Error('请输入项目目录路径'), { code: 'USAGE' })
    const absPath = resolve(cleanedPath)
    if (absPath === parse(absPath).root) {
      throw Object.assign(new Error('不允许直接注册磁盘根目录，请选择具体项目文件夹'), { code: 'USAGE' })
    }
    const lst = await lstat(absPath).catch(() => null)
    if (!lst) throw Object.assign(new Error('该目录不存在'), { code: 'NOT_FOUND' })
    if (lst.isSymbolicLink()) {
      throw Object.assign(new Error('出于安全考虑，不支持将符号链接注册为项目目录'), { code: 'USAGE' })
    }
    if (!lst.isDirectory()) {
      throw Object.assign(new Error('所选路径不是文件夹'), { code: 'USAGE' })
    }
    await this.checkProjectAccess?.(absPath)

    const dup = this.projects.find((p) => p.path === absPath)
    if (dup) {
      const git = await probeGitRepo(absPath)
      return { ...dup, exists: true, isGit: git.isGit, branch: git.branch }
    }

    const now = new Date().toISOString()
    const proj = {
      id: `prj_${randomUUID().slice(0, 10)}`,
      name: cleanStr(name, 64) || basename(absPath) || 'Project',
      path: absPath,
      defaultAgentId: cleanStr(defaultAgentId, 40),
      defaultPermission: VALID_PERMS.has(defaultPermission) ? defaultPermission : 'confirm_writes',
      shareExports: false,
      shareGit: false,
      createdAt: now,
      updatedAt: now,
    }
    this.projects = [proj, ...this.projects]
    await this._persist()
    await Promise.all([this.scanSkills(), this.mcpRegistry.refresh()])
    this._emitUpdated(proj.id)
    const git = await probeGitRepo(absPath)
    return { ...proj, exists: true, isGit: git.isGit, branch: git.branch }
  }

  previewProjects(remote) {
    return remote ? this.projects.filter((p) => p.shareExports === true) : this.projects
  }

  async setProjectExportSharing(id, enabled) {
    return this.setProjectSharing(id, 'shareExports', enabled)
  }

  async setProjectSharing(id, key, enabled) {
    if (!['shareGit', 'shareExports'].includes(key)) throw new Error('未知共享设置')
    const project = this.getProjectSync(id)
    if (!project || typeof enabled !== 'boolean') throw new Error('请选择项目并指定共享范围')
    const previous = project[key]
    project[key] = enabled
    try {
      await this._persist()
    } catch (error) {
      project[key] = previous
      throw error
    }
    this._emitUpdated(project.id)
    return { id: project.id, [key]: enabled }
  }

  async removeProject(id) {
    const key = cleanStr(id, 64)
    const before = this.projects.length
    this.projects = this.projects.filter((p) => p.id !== key)
    if (this.projects.length === before) return false
    await this._persist()
    await Promise.all([this.scanSkills(), this.mcpRegistry.refresh()])
    this._emitUpdated(key)
    return true
  }

  async resolveProjectDir(id) {
    const key = cleanStr(id, 64)
    const proj = this.projects.find((p) => p.id === key)
    if (!proj) return null
    try { await this.checkProjectAccess?.(proj.path) } catch (err) {
      if (err.code === 'PROJECT_ACCESS') throw err
      return null
    }
    const lst = await lstat(proj.path).catch(() => null)
    if (!lst || !lst.isDirectory() || lst.isSymbolicLink()) return null
    const st = await stat(proj.path).catch(() => null)
    if (!st?.isDirectory()) return null
    return { project: proj, dir: proj.path }
  }

  getProjectSync(id) {
    const key = cleanStr(id, 64)
    return this.projects.find((p) => p.id === key) || null
  }

  async _resolveSafeProjectPath(projectId, relPath = '') {
    const resolvedProj = await this.resolveProjectDir(projectId)
    if (!resolvedProj) throw Object.assign(new Error('未找到有效的已注册项目目录'), { code: 'NOT_FOUND' })
    const rootReal = await realpath(resolvedProj.dir)
    const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim()
    if (cleanRel.includes('\0') || cleanRel.split('/').includes('..')) {
      throw Object.assign(new Error('非法相对路径'), { code: 'USAGE' })
    }
    const targetAbs = cleanRel ? resolve(rootReal, cleanRel) : rootReal
    if (targetAbs !== rootReal && !targetAbs.startsWith(`${rootReal}${sep}`)) {
      throw Object.assign(new Error('禁止访问项目目录之外的路径'), { code: 'USAGE' })
    }
    const lst = await lstat(targetAbs).catch(() => null)
    if (!lst) throw Object.assign(new Error('目标路径不存在'), { code: 'NOT_FOUND' })
    if (lst.isSymbolicLink()) throw Object.assign(new Error('安全限制：不支持直接读取符号链接'), { code: 'USAGE' })
    const targetReal = await realpath(targetAbs)
    if (targetReal !== rootReal && !targetReal.startsWith(`${rootReal}${sep}`)) {
      throw Object.assign(new Error('禁止访问项目目录之外的路径'), { code: 'USAGE' })
    }
    return { project: resolvedProj.project, rootReal, targetReal, lstatInfo: lst }
  }

  async listProjectFiles(projectId, relDir = '') {
    const { project, rootReal, targetReal, lstatInfo } = await this._resolveSafeProjectPath(projectId, relDir)
    if (!lstatInfo.isDirectory()) throw Object.assign(new Error('目标路径不是目录'), { code: 'USAGE' })
    const rawEntries = await readdir(targetReal, { withFileTypes: true })
    const entries = []
    for (const e of rawEntries) {
      if (!e.name || e.name === '.DS_Store') continue
      if (e.isSymbolicLink()) continue
      if (e.isDirectory() && IGNORED_PROJECT_DIRS.has(e.name)) continue
      const full = join(targetReal, e.name)
      const st = await lstat(full).catch(() => null)
      if (!st || st.isSymbolicLink()) continue
      entries.push({
        name: e.name,
        relPath: relative(rootReal, full).replace(/\\/g, '/'),
        isDir: st.isDirectory(),
        size: st.isFile() ? st.size : 0,
      })
      if (entries.length >= 300) break
    }
    entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
    return {
      projectId: project.id,
      projectName: project.name,
      relDir: relative(rootReal, targetReal).replace(/\\/g, '/'),
      entries,
    }
  }

  /** Agents often cite a file by its last path segments: look those up when the path itself doesn't exist. */
  async resolveProjectFile(projectId, relPath) {
    if (!relPath) throw Object.assign(new Error('请指定文件路径'), { code: 'USAGE' })
    let relPaths = [String(relPath).replace(/\\/g, '/').replace(/^\.?\/+/, '')]
    const locate = () => this._resolveSafeProjectPath(projectId, relPaths[0])
    const found = await locate().catch(async (err) => {
      const dir = err.code === 'NOT_FOUND' && (await this.resolveProjectDir(projectId))?.dir
      if (!dir) throw err
      const { stdout } = await execFileAsync('git', ['--no-optional-locks', '-C', dir, 'ls-files', '-z', '-co', '--exclude-standard'],
        { env: projectGitEnv(), timeout: 5000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }).catch(() => ({ stdout: '' }))
      const matches = [...new Set(stdout.split('\0'))].filter((path) => path.endsWith(`/${relPaths[0]}`)).slice(0, 12)
      if (!matches.length) throw err
      relPaths = matches
      return locate()
    })
    if (!found.lstatInfo.isFile()) throw Object.assign(new Error('目标路径不是普通文件'), { code: 'USAGE' })
    return { ...found, relPaths }
  }

  async readProjectFile(projectId, relPath) {
    const { project, rootReal, targetReal } = await this.resolveProjectFile(projectId, relPath)
    const handle = await open(targetReal, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const st = await handle.stat()
      const readLen = Math.min(st.size, MAX_PROJECT_FILE_BYTES)
      const buf = Buffer.alloc(readLen)
      let offset = 0
      while (offset < readLen) {
        const { bytesRead } = await handle.read(buf, offset, readLen - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      const slice = buf.subarray(0, offset)
      if (slice.includes(0)) {
        return {
          projectId: project.id,
          relPath: relative(rootReal, targetReal).replace(/\\/g, '/'),
          name: basename(targetReal),
          size: st.size,
          binary: true,
          text: '',
          truncated: false,
        }
      }
      return {
        projectId: project.id,
        relPath: relative(rootReal, targetReal).replace(/\\/g, '/'),
        name: basename(targetReal),
        size: st.size,
        binary: false,
        text: slice.toString('utf8'),
        truncated: st.size > MAX_PROJECT_FILE_BYTES,
      }
    } finally {
      await handle.close()
    }
  }

  async getProjectBranches({ projectId, summaryOnly }) {
    const project = await this.resolveProjectDir(projectId)
    if (!project || project.project.id !== projectId) throw new Error('未找到有效的已注册项目目录')
    const result = await projectBranches(project.dir, projectId, summaryOnly === true)
    if (project.project.shareGit === true) result.shareGit = true
    return result
  }

  async switchProjectBranch(params, checkAccess) {
    const { projectId } = params
    const project = await this.resolveProjectDir(projectId)
    if (!project || project.project.id !== projectId) throw new Error('未找到有效的已注册项目目录')
    if (this.switchingProjects.has(projectId)) throw new Error('项目正在切换分支，请稍后重试')
    this.switchingProjects.add(projectId)
    this.projectReads = null
    try {
      const result = await switchBranch(project.dir, params, () => {
        if (this.getProjectSync(projectId)?.path !== project.dir) throw new Error('项目已变化，请重新选择')
        checkAccess()
      })
      if (project.project.shareGit === true) result.shareGit = true
      this._emitUpdated(projectId)
      return result
    } finally {
      this.projectReads = null
      this.switchingProjects.delete(projectId)
    }
  }

  async getProjectGitStatus(projectId) {
    const resolvedProj = await this.resolveProjectDir(projectId)
    if (!resolvedProj) throw Object.assign(new Error('未找到有效的已注册项目目录'), { code: 'NOT_FOUND' })
    const git = await probeGitRepo(resolvedProj.dir)
    if (!git.isGit) {
      return { projectId: resolvedProj.project.id, isGit: false, branch: null, changedFiles: [] }
    }
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['--no-optional-locks', '-C', resolvedProj.dir, 'status', '--porcelain=v1', '-z', '-uall'],
        { env: projectGitEnv(), timeout: 5000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      )
      const changedFiles = []
      const records = stdout.split('\0')
      for (let i = 0; i < records.length; i++) {
        const line = records[i]
        if (!line || line.length < 4) continue
        const x = line[0]
        const y = line[1]
        // -z prints the destination first, then a separate source for renames.
        if (/[RC]/.test(x + y)) i++
        changedFiles.push({
          path: line.slice(3),
          code: `${x}${y}`.trim() || 'M',
          staged: x !== ' ' && x !== '?',
          unstaged: y !== ' ',
          untracked: x === '?' && y === '?',
        })
        if (changedFiles.length >= 200) break
      }
      return {
        projectId: resolvedProj.project.id,
        projectName: resolvedProj.project.name,
        isGit: true,
        branch: git.branch,
        changedFiles,
      }
    } catch {
      throw new Error('无法读取 Git 状态，请检查项目目录并刷新')
    }
  }

  // Separate from full project access. Never fall back to reading an untracked file
  // even when the repository changes between status and diff.
  async reviewProjectChanges({ projectId, relPath, staged }) {
    const project = this.getProjectSync(projectId)
    const check = () => {
      if (!project || project.id !== projectId || this.getProjectSync(projectId) !== project || project.shareGit !== true) {
        throw new Error('请先在执行设备的项目设置中开启 Git 差异共享')
      }
    }
    check()
    const status = await this.getProjectGitStatus(projectId)
    check()
    const files = status.changedFiles.filter((f) => !f.untracked && !/(?:^|\/)(?:\.env(?:\.|$)|\.npmrc$|id_rsa|id_ed25519)|\.(?:pem|p12|key)$/i.test(f.path))
    if (relPath == null) {
      const counts = await this._gitLineCounts(projectId).catch(() => new Map())
      check()
      return { ...status, changedFiles: files.map((f) => ({ ...f, ...counts.get(f.path) })), limited: status.changedFiles.length >= 200 }
    }
    if (typeof staged !== 'boolean' || typeof relPath !== 'string' || !relPath || relPath.includes('\\') || !files.some((f) => f.path === relPath && (staged ? f.staged : f.unstaged))) {
      throw new Error('该文件不在当前可查看的改动中，请刷新')
    }
    const data = await this.getProjectGitDiff(projectId, relPath, staged, false)
    check()
    return { ...data, diff: redact(data.diff) }
  }

  /** Added and removed lines per tracked file since the last commit. Binary files and renames have none. */
  async _gitLineCounts(projectId) {
    const resolved = await this.resolveProjectDir(projectId)
    const { stdout } = await execFileAsync('git',
      ['--no-optional-locks', '-C', resolved.dir, 'diff', '--no-ext-diff', '--no-textconv', '--numstat', '-z', 'HEAD'],
      { env: projectGitEnv(), timeout: 5000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
    const counts = new Map()
    for (const record of stdout.split('\0')) {
      const m = /^(\d+)\t(\d+)\t([\s\S]+)$/.exec(record)
      if (m) counts.set(m[3], { additions: Number(m[1]), deletions: Number(m[2]) })
    }
    return counts
  }

  async getProjectGitDiff(projectId, relPath = '', staged = false, includeUntracked = true) {
    const resolvedProj = await this.resolveProjectDir(projectId)
    if (!resolvedProj) throw Object.assign(new Error('未找到有效的已注册项目目录'), { code: 'NOT_FOUND' })
    const cleanRel = String(relPath || '').replace(/\\/g, '/')
    if (cleanRel.startsWith('/') || cleanRel.includes('\0') || cleanRel.split('/').includes('..')) {
      throw Object.assign(new Error('非法文件路径'), { code: 'USAGE' })
    }
    const args = ['--literal-pathspecs', '-C', resolvedProj.dir, '-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color']
    if (staged) args.push('--cached')
    if (cleanRel) args.push('--', cleanRel)
    try {
      const { stdout } = await execFileAsync('git', args, {
        env: projectGitEnv(),
        timeout: 6000,
        windowsHide: true,
        maxBuffer: MAX_GIT_DIFF_BYTES * 2,
      })
      let diff = stdout || ''
      let clipped = false
      if (includeUntracked && !staged && !diff.trim() && cleanRel) {
        const { stdout: untracked } = await execFileAsync('git',
          ['--literal-pathspecs', '-C', resolvedProj.dir, 'ls-files', '-z', '--others', '--exclude-standard', '--', cleanRel],
          { env: projectGitEnv(), timeout: 5000, windowsHide: true })
        const preview = untracked === `${cleanRel}\0` && await this.readProjectFile(projectId, cleanRel).catch(() => null)
        if (preview && !preview.binary && preview.text) {
          clipped = preview.truncated || preview.text.split(/\r?\n/).length > 400
          const lines = preview.text.split(/\r?\n/).slice(0, 400).map((l) => `+${l}`).join('\n')
          diff = `--- /dev/null\n+++ b/${cleanRel}\n@@ -0,0 +1,${Math.min(400, preview.text.split(/\r?\n/).length)} @@\n${lines}`
        }
      }
      const truncated = clipped || Buffer.byteLength(diff, 'utf8') > MAX_GIT_DIFF_BYTES
      return {
        projectId: resolvedProj.project.id,
        relPath: cleanRel,
        staged: Boolean(staged),
        diff: truncated ? `${Buffer.from(diff).subarray(0, MAX_GIT_DIFF_BYTES).toString()}\n... [diff truncated]` : diff,
        truncated,
      }
    } catch {
      throw new Error('无法读取差异，文件过大或 Git 状态已变化')
    }
  }

  async togglePlugin(id, enabled) {
    if (this.mcpRegistry.records.has(id)) await this.mcpRegistry.setEnabled(id, enabled)
    else {
      if (!BUILTIN_PLUGINS.some(p => p.id === id)) throw Object.assign(new Error('未找到指定插件'), { code: 'NOT_FOUND' })
      this.pluginStates[id] = Boolean(enabled)
      await this._persist()
      await this.refreshProbes()
      this._toolsChanged()
    }
    return { id, enabled: Boolean(enabled) }
  }

  _toolsChanged(ids = []) {
    this.onToolsChanged(ids)
    this._emitUpdated()
  }

  async addCustomPlugin(input) { return this.addMcpServer(input) }
  async addMcpServer(input) {
    if (this.disposed) throw Object.assign(new Error('工作台服务已关闭'), { code: 'DISPOSED' })
    const item = await this.mcpRegistry.add(input)
    return this.mcpRegistry.legacy(item.id)
  }
  async updateMcpServer(id, patch) {
    const item = await this.mcpRegistry.updatePolicy(id, patch, patch)
    return this.mcpRegistry.legacy(item.id)
  }
  async checkMcpServer(id) { return this.mcpRegistry.check(id) }
  async removeCustomPlugin(id) { return (await this.mcpRegistry.remove(id)).ok }
}
