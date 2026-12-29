import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { hsocialHome } from '../../dist/core/paths.js'

function contains(parent, path) {
  const rel = relative(parent, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

// macOS exposes its system temp directories through these two fixed aliases.
function localPath(path) {
  const absolute = resolve(path)
  return process.platform === 'darwin' ? absolute.replace(/^\/(var|tmp)(?=\/|$)/, '/private/$1') : absolute
}

/** A launch directory is not automatically a safe MCP grant. Fail closed on
 * missing paths, directory links (including ancestors), volumes and state. */
export function workspaceRoot(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return null
  try {
    const dir = localPath(path)
    if (dir === dirname(dir) || contains(dir, localPath(homedir())) || !lstatSync(dir).isDirectory()) return null
    const real = realpathSync.native(dir)
    if (relative(dir, real) || relative(real, realpathSync.native(path))) return null
    for (const home of new Set([hsocialHome(), join(homedir(), '.hsocial')])) {
      const state = localPath(home)
      const protectedDir = lstatSync(state, { throwIfNoEntry: false }) ? realpathSync.native(state) : state
      if (contains(real, protectedDir)) return null
      if (contains(protectedDir, real) && !contains(join(protectedDir, 'workspace'), real)) return null
    }
    return real
  } catch {
    return null
  }
}

// An explicit list replaces cwd, including [] for servers launched in $HOME.
export function workspaceRoots({ cwd, roots = [cwd] }) {
  const dirs = new Set()
  for (const entry of Array.isArray(roots) ? roots : []) {
    try {
      const path = typeof entry === 'string' ? entry : entry.uri
      const dir = workspaceRoot(/^file:/i.test(path) ? fileURLToPath(path) : path)
      if (dir) dirs.add(dir)
    } catch { /* Ignore malformed or non-file URIs. */ }
  }
  return [...dirs].map((dir) => ({ uri: pathToFileURL(dir).href }))
}

function insideWorkspace(root, file) {
  if (file.split(sep === '\\' ? /[\\/]/ : '/').includes('..')) return false
  const target = localPath(resolve(root, file))
  if (!contains(root, target) || workspaceRoot(root) !== root) return false
  let current = root
  for (const part of relative(root, target).split(sep)) {
    current = join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (!stat) break
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1)) return false
  }
  return true
}

// Older Chrome servers may ignore roots entirely. Constrain local file
// arguments here as well, including not-yet-created screenshot destinations.
export function chromePathsAllowed({ name, arguments: args }, roots) {
  try {
    for (const [key, value] of Object.entries(args ?? {})) {
      const urlAllowed = key === 'sourcePath' || key === 'installUrlOrBundleUrl'
      if (!urlAllowed && !/filePaths?$|^outputDirPath$/i.test(key) && !(name === 'mock_network' && key === 'body')) continue
      for (const path of Array.isArray(value) ? value : [value]) {
        if (typeof path !== 'string' || !path || path !== path.trim()) return false
        if (urlAllowed && /^(https?|wss?):\/\//i.test(path)) continue
        const file = /^file:/i.test(path) ? fileURLToPath(path) : path
        if (!roots.some(({ uri }) => insideWorkspace(fileURLToPath(uri), file))) return false
      }
    }
    return true
  } catch {
    return false
  }
}
