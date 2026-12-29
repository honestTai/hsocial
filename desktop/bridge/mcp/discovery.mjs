import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { NPX_CMD, sanitizeEnvMap, sanitizeHeadersMap } from './config.mjs'
import { mcpSourceId } from './identity.mjs'

export const agentNames = { 'claude-code': 'Claude Code', codex: 'Codex', cursor: 'Cursor', antigravity: 'Antigravity',
  gemini: 'Gemini CLI', kimi: 'Kimi Code', qwen: 'Qwen Code', opencode: 'OpenCode' }
const record = x => x && typeof x === 'object' && !Array.isArray(x)
export const parseCodexTomlMcpServers = text => parseToml(text).mcp_servers ?? {}
const variable = /^[a-z_]\w*$/i
const reserved = new Set(['workbench_agents', 'hsocial-collab', 'hsocial_collab'])

export function normalizeExternal(name, raw, root) {
  if (!name || !record(raw)) return null
  const expand = value => root ? String(value).replace(/\$\{(?:CLAUDE_PLUGIN_ROOT|PLUGIN_ROOT|CODEX_PLUGIN_ROOT|extensionPath)\}/g, () => root) : String(value)
  const map = obj => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, expand(v)]))
  const env = map(sanitizeEnvMap(raw.env ?? raw.environment))
  const headers = map(sanitizeHeadersMap(raw.headers ?? raw.http_headers))
  if (Array.isArray(raw.env_vars)) for (const key of raw.env_vars) if (variable.test(key)) env[key] ??= '${' + key + '}'
  for (const [k, v] of Object.entries(sanitizeHeadersMap(raw.env_http_headers))) if (variable.test(v)) headers[k] = '${' + v + '}'
  if (raw.bearer_token_env_var && variable.test(raw.bearer_token_env_var) && !Object.keys(headers).some(k => /^authorization$/i.test(k))) {
    headers.Authorization = 'Bearer ${' + raw.bearer_token_env_var + '}'
  }
  const url = expand(raw.url || raw.serverUrl || raw.httpUrl || '').trim()
  const cmd = Array.isArray(raw.command) ? raw.command[0] : raw.command
  if (url ? !/^https?:\/\//i.test(url) || !URL.canParse(url) : typeof cmd !== 'string' || !cmd.trim()) return null
  const args = Array.isArray(raw.command) ? raw.command.slice(1) : raw.args ?? []
  if (!Array.isArray(args) || args.some(a => typeof a !== 'string')) return null
  const cwd = typeof raw.cwd === 'string' ? expand(raw.cwd) : url ? undefined : root
  return { name, env, headers, url, transport: url ? 'http' : 'stdio', cwd: cwd && root ? resolve(root, cwd) : cwd,
    ...(['none','oauth','api_key'].includes(raw.authMode) && { authMode: raw.authMode }),
    command: url ? NPX_CMD : expand(cmd), args: url ? ['-y', 'mcp-remote', url] : args.map(expand),
    disabledTools: Array.isArray(raw.disabled_tools ?? raw.disabledTools) ? (raw.disabled_tools ?? raw.disabledTools).filter(x => typeof x === 'string') : [],
    enabledTools: Array.isArray(raw.enabled_tools) ? raw.enabled_tools.filter(x => typeof x === 'string') : null }
}

// Walk down from the configured root without following plugin or configuration links.
export async function checkPath(path, root) {
  const paths = []
  for (let p = resolve(path); ; p = dirname(p)) {
    paths.push(p)
    if (p === resolve(root) || dirname(p) === p) break
  }
  let st
  for (const p of paths.reverse()) {
    st = await lstat(p)
    if (st.isSymbolicLink()) throw new Error('Unsafe MCP path')
  }
  return st
}

export async function discoverMcps({ home = homedir(), codexHome = process.env.CODEX_HOME || join(home, '.codex'), projects = [], apps = [], builtins = [] } = {}) {
  const sources = [], sourceErrors = [], files = [], watchFiles = []
  const report = (meta, status, name = '') => {
    const info = { id: mcpSourceId(meta.agentId, meta.file, meta.projectId, name), agentId: meta.agentId, label: basename(meta.file), status, kind: meta.kind || 'config' }
    files.push(info)
    if (status === 'invalid' || status === 'unreadable') sourceErrors.push(info)
  }
  async function load(meta, format = 'json') {
    // Include absent configs, but never follow plugin manifests to arbitrary watch roots.
    if (format !== 'dir' && meta.kind !== 'plugin') watchFiles.push({ file: meta.file, root: meta.root || home })
    try {
      await checkPath(meta.file, meta.root || home)
      if (format === 'dir') return (await readdir(meta.file, { withFileTypes: true })).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort((a,b) => a.localeCompare(b, 'en', { numeric: true }))
      const handle = await open(meta.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      let text
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.nlink > 1) throw new Error('Unsafe MCP source')
        text = await handle.readFile('utf8')
      } finally { await handle.close() }
      try {
        const data = format === 'toml' ? parseToml(text) : JSON.parse(text.replace(/^\uFEFF/, ''))
        if (!record(data)) throw new Error('Invalid MCP config')
        report(meta, 'present')
        return data
      } catch { report(meta, 'invalid') }
    } catch (e) { report(meta, e.code === 'ENOENT' ? 'missing' : 'unreadable') }
    return format === 'dir' ? [] : null
  }
  function collect(meta, servers) {
    if (servers === undefined) return
    if (!record(servers)) return report(meta, 'invalid')
    for (const [name, raw] of Object.entries(servers)) {
      if (reserved.has(name)) continue
      let spec
      try { spec = normalizeExternal(name, raw, meta.base) } catch { report(meta, 'invalid', name); continue }
      if (!spec) { report(meta, 'invalid', name); continue }
      const disabled = meta.disabled || raw.disabled === true || raw.enabled === false || meta.off?.includes(name)
      sources.push({ id: mcpSourceId(meta.agentId, meta.file, meta.projectId, name), owner: 'agent', agentId: meta.agentId,
        label: basename(meta.file), kind: meta.kind || 'config', projectId: meta.projectId || null, pluginId: meta.pluginId || null,
        status: disabled ? 'disabled' : 'present', nativeName: name, spec })
    }
  }
  async function config(agentId, file, extra = {}) {
    const meta = { agentId, file, ...extra }
    const data = await load(meta)
    if (!data) return null
    meta.off = Array.isArray(data.disabledMcpServers) ? data.disabledMcpServers : []
    collect(meta, data.mcpServers ?? data.mcp_servers ?? data.mcp ?? data.servers ?? (meta.bare ? data : undefined))
    return data
  }
  const claude = join(home, '.claude')
  const main = await config('claude-code', join(home, '.claude.json'))
  const settings = await config('claude-code', join(claude, 'settings.json'))
  await config('claude-code', join(claude, 'mcp.json'), { bare: true })
  for (const [agent, file] of [['cursor','.cursor/mcp.json'], ['kimi','.kimi-code/mcp.json'], ['kimi','.kimi/mcp.json'],
    ['gemini','.gemini/settings.json'], ['qwen','.qwen/settings.json'], ['opencode','.config/opencode/opencode.json'], ['opencode','.config/opencode/config.json']]) {
    await config(agent, join(home, file))
  }
  for (const { id, path } of projects) {
    if (!id || !path || !isAbsolute(path)) continue
    const meta = { kind: 'project', root: path, projectId: id, base: path }
    const project = main?.projects?.[path]
    collect({ ...meta, agentId: 'claude-code', file: join(home, '.claude.json'), off: Array.isArray(project?.disabledMcpServers) ? project.disabledMcpServers : [] }, project?.mcpServers)
    await config('claude-code', join(path, '.mcp.json'), meta)
    await config('cursor', join(path, '.cursor/mcp.json'), meta)
  }
  const dirs = (agentId, root, file) => load({ agentId, root, file, kind: 'plugin' }, 'dir')
  async function plugin(agentId, base, pluginId, disabled, root, files) {
    for (const file of files) await config(agentId, join(base, file), { kind: 'plugin', pluginId, disabled, root, base, bare: file === '.mcp.json' })
  }
  const installed = await load({ agentId: 'claude-code', file: join(claude, 'plugins/installed_plugins.json') })
  const known = new Set()
  for (const [id, entries] of Object.entries(installed?.plugins || {})) {
    for (const row of Array.isArray(entries) ? entries : [entries]) {
      const dir = row?.installPath
      if (typeof dir !== 'string' || !isAbsolute(dir) || known.has(dir)) continue
      known.add(dir)
      await plugin('claude-code', dir, id, settings?.enabledPlugins?.[id] !== true, dir.startsWith(claude) ? home : dir, ['.mcp.json', '.claude-plugin/plugin.json'])
    }
  }
  for (const id of await dirs('claude-code', home, join(claude, 'plugins'))) {
    const dir = join(claude, 'plugins', id)
    if (!known.has(dir)) await plugin('claude-code', dir, id, settings?.enabledPlugins?.[id] === false, home, ['.mcp.json', 'mcp.json', '.claude-plugin/plugin.json'])
  }
  for (const folder of ['config', 'antigravity']) {
    const dir = join(home, '.gemini', folder)
    await config('antigravity', join(dir, 'mcp_config.json'))
    const state = await load({ agentId: 'antigravity', file: join(dir, 'config.json') })
    for (const id of await dirs('antigravity', home, join(dir, 'plugins'))) {
      await plugin('antigravity', join(dir, 'plugins', id), id, state?.plugins?.[id]?.enabled === false, home, ['mcp.json','mcp_config.json','.mcp.json'])
    }
  }
  for (const agent of ['gemini', 'qwen']) {
    const dir = join(home, '.' + agent, 'extensions')
    const state = await load({ agentId: agent, file: join(dir, 'extension-enablement.json') })
    for (const id of await dirs(agent, home, dir)) await plugin(agent, join(dir, id), id, state?.[id]?.enabled === false, home, [agent + '-extension.json'])
  }
  const codex = { agentId: 'codex', file: join(codexHome, 'config.toml'), root: codexHome }
  const data = await load(codex, 'toml')
  collect(codex, data?.mcp_servers)
  for (const [id, state] of Object.entries(data?.plugins || {})) {
    const parts = /^([\w-][\w.-]*)@([\w-][\w.-]*)$/.exec(id)
    if (!parts || ['openai-bundled','openai-primary-runtime'].includes(parts[2])) continue
    const dir = join(codexHome, 'plugins/cache', parts[2], parts[1])
    const version = (await dirs('codex', codexHome, dir)).at(-1)
    if (version) await plugin('codex', join(dir, version), id, state?.enabled === false, codexHome, ['.mcp.json', '.codex-plugin/plugin.json'])
  }
  for (const [owner, list] of [['builtin', builtins], ['workspace_app', apps]]) for (const spec of list) {
    sources.push({ id: mcpSourceId(owner, spec.sourcePlugin, spec.id), owner, kind: owner, agentId: null, projectId: null,
      pluginId: spec.sourcePlugin || null, status: 'present', nativeName: spec.name, spec })
  }
  return { sources, sourceErrors, files, watchFiles }
}
