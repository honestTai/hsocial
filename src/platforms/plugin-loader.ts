import { AsyncLocalStorage } from 'node:async_hooks'
import { closeSync, constants, existsSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import Module, { createRequire } from 'node:module'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PACKAGE_ROOT, pluginsDir } from '../core/paths.js'
import { installPluginSdk } from '../core/plugin-sdk.js'
import type { Platform } from '../core/registry.js'

export interface InstalledPlatformManifest {
  id: string
  kind?: string
  name?: string
  enName?: string
  version?: string
  entry?: string
  enabled?: boolean
  author?: string
  description?: string
  enDescription?: string
  installedAt?: string
  sha256?: string
  sourceUrl?: string
  provides?: { platformsDir?: string }
}

export interface PluginLoadSummary {
  loaded: string[]
  errors: Array<{ id: string; error: string }>
}

let nodePathInitialized = false

function ensureRuntimeNodeModulesOnPath(): void {
  if (nodePathInitialized) return
  nodePathInitialized = true
  const candidates = [
    process.env.HSOCIAL_RUNTIME_DIR ? join(process.env.HSOCIAL_RUNTIME_DIR, 'node_modules') : '',
    join(PACKAGE_ROOT, 'node_modules'),
  ].filter((d) => d && existsSync(d))
  if (candidates.length === 0) return
  const existing = (process.env.NODE_PATH || '').split(delimiter).filter(Boolean)
  let changed = false
  for (const dir of candidates) {
    if (!existing.includes(dir)) {
      existing.push(dir)
      changed = true
    }
  }
  if (changed) {
    process.env.NODE_PATH = existing.join(delimiter)
    const modWithInit = Module as unknown as { _initPaths?: () => void }
    if (typeof modWithInit._initPaths === 'function') {
      modWithInit._initPaths()
    }
  }
}

function isValidPlatformExport(candidate: unknown): candidate is Platform {
  if (!candidate || typeof candidate !== 'object') return false
  const p = candidate as Record<string, unknown>
  return (
    typeof p.id === 'string' &&
    p.id.trim().length > 0 &&
    typeof p.name === 'string' &&
    Array.isArray(p.aliases) &&
    typeof p.defaultEndpoint === 'string' &&
    Boolean(p.endpoints) &&
    typeof p.endpoints === 'object'
  )
}

function isSafeRelativeEntry(entry: string): boolean {
  if (!entry || isAbsolute(entry)) return false
  const normalized = entry.replace(/\\/g, '/')
  if (normalized.startsWith('/') || normalized.includes('..') || normalized.includes('\0')) return false
  return /^[a-zA-Z0-9._/-]+\.(?:cjs|mjs|js)$/.test(normalized)
}

function isInsideDir(parentDir: string, targetPath: string): boolean {
  const normParent = parentDir.replace(/[\\/]+$/, '')
  const prefix = normParent + (process.platform === 'win32' ? '\\' : '/')
  if (process.platform === 'win32') {
    return targetPath.toLowerCase().startsWith(prefix.toLowerCase())
  }
  return targetPath.startsWith(prefix)
}

// Bridge scans can require the full host manifest before importing any bundled code.
const appChecks = new AsyncLocalStorage<(manifest: unknown, dir: string) => void>()
export function withWorkspaceAppValidator<T>(check: (manifest: unknown, dir: string) => void, scan: () => T): T {
  return appChecks.run(check, scan)
}

const workspaceOwners = new WeakMap<Platform, string>()

export function workspacePlatformOwner(platform: Platform): string | undefined {
  return workspaceOwners.get(platform)
}

function checkedChild(root: string, rel: string): string {
  if (!rel || !/^[a-zA-Z0-9._/-]+$/.test(rel) || rel.startsWith('/') || rel.includes('..')) {
    throw new Error('Unsafe relative plugin path')
  }
  let path = root
  for (const segment of rel.split('/')) {
    path = join(path, segment)
    if (lstatSync(path).isSymbolicLink()) throw new Error('Symlink in plugin path')
  }
  const real = realpathSync(path)
  if (!isInsideDir(root, real)) throw new Error('Plugin path escaped plugin dir')
  return real
}

export async function loadInstalledPlatformPluginsFromDisk(
  rootDir: string = pluginsDir(),
): Promise<{ platforms: Platform[]; errors: PluginLoadSummary['errors']; memberships: Map<string, Set<string>> }> {
  type Candidate = { id: string; name: string; owner?: string; realEntry: string; realPluginDir: string; entryRel: string }
  const selected = new Map<string, Candidate>()
  const memberships = new Map<string, Set<string>>()
  const platforms: Platform[] = []
  const errors: Array<{ id: string; error: string }> = []
  if (!existsSync(rootDir)) return { platforms, errors, memberships }

  let realRoot: string
  try {
    if (lstatSync(rootDir).isSymbolicLink()) return { platforms, errors, memberships }
    realRoot = realpathSync(rootDir)
  } catch {
    return { platforms, errors, memberships }
  }

  ensureRuntimeNodeModulesOnPath()
  installPluginSdk()

  try {
    scan(realRoot)
  } catch {
    return { platforms, errors, memberships }
  }
  // Resolve precedence without evaluating any shadowed module's top-level code.
  for (const candidate of selected.values()) await load(candidate)
  const loaded = new Set(platforms.map(p => p.id.toLowerCase()))
  for (const ids of memberships.values()) for (const id of ids) if (!loaded.has(id)) ids.delete(id)
  return { platforms, errors, memberships }

  function scan(root: string, owner?: string): void {
    for (const dirent of readdirSync(root, { withFileTypes: true })) {
      if (dirent.name.startsWith('.')) continue
      if (dirent.isSymbolicLink()) {
        if (owner) errors.push({ id: owner, error: 'Symlink in bundled platforms' })
        continue
      }
      if (!dirent.isDirectory()) continue
      try {
        const dir = join(root, dirent.name)
        const realDir = realpathSync(dir)
        if (lstatSync(dir).isSymbolicLink() || !isInsideDir(root, realDir)) throw new Error('Unsafe plugin directory')
        discover(realDir, dirent.name, owner)
      } catch {
        errors.push({ id: owner ?? dirent.name, error: 'Invalid or unreadable plugin path or manifest' })
      }
    }
  }

  function discover(realPluginDir: string, name: string, owner?: string): void {
    const manifestPath = join(realPluginDir, 'manifest.json')
    if (!existsSync(manifestPath) && !owner) return
    if (!lstatSync(manifestPath).isFile()) throw new Error('Invalid manifest file')
    const fd = openSync(manifestPath, constants.O_RDONLY | constants.O_NOFOLLOW)
    let manifest: InstalledPlatformManifest
    try {
      manifest = JSON.parse(readFileSync(fd, 'utf8')) as InstalledPlatformManifest
    } finally {
      closeSync(fd)
    }
    if (manifest.enabled === false) return
    if (!owner && manifest.kind === 'workspace-app') {
      const dir = manifest.provides?.platformsDir
      if (dir === undefined) return
      if (manifest.id !== name || !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(name) || typeof dir !== 'string') {
        throw new Error('Invalid workspace app')
      }
      appChecks.getStore()?.(manifest, realPluginDir)
      scan(checkedChild(realPluginDir, dir), name)
      return
    }
    if (manifest.kind && manifest.kind !== 'platform' && manifest.kind !== 'plugin') return
    const id = owner || manifest.id || name
    if (owner && (manifest.id !== name || !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(name))) {
      errors.push({ id, error: 'Invalid bundled platform ID' })
      return
    }
    const entryRel = String(manifest.entry || 'index.cjs').trim()
    if (!isSafeRelativeEntry(entryRel)) {
      errors.push({ id, error: owner ? 'Unsafe bundled platform entry' : `Unsafe plugin entry path: ${entryRel}` })
      return
    }

    const entryAbs = resolve(realPluginDir, entryRel)
    let realEntry: string
    try {
      if (!existsSync(entryAbs) || lstatSync(entryAbs).isSymbolicLink()) {
        errors.push({ id, error: `Plugin entry missing or symlink: ${entryRel}` })
        return
      }
      realEntry = owner ? checkedChild(realPluginDir, entryRel) : realpathSync(entryAbs)
      if (!isInsideDir(realPluginDir, realEntry)) {
        errors.push({ id, error: `Plugin entry escaped plugin dir: ${entryRel}` })
        return
      }
    } catch (err) {
      errors.push({ id, error: owner ? 'Failed to load bundled platform' : err instanceof Error ? err.message : String(err) })
      return
    }

    const key = (manifest.id || name).toLowerCase()
    if (owner) {
      if (!memberships.has(owner)) memberships.set(owner, new Set())
      memberships.get(owner)!.add(key)
      if (selected.has(key) && !selected.get(key)?.owner) return
    }
    selected.set(key, { id, name, owner, realEntry, realPluginDir, entryRel })
  }

  async function load({ id, name, owner, realEntry, realPluginDir, entryRel }: Candidate): Promise<void> {
    try {
      // An earlier import can modify paths between discovery and execution.
      if (checkedChild(realPluginDir, entryRel) !== realEntry || !lstatSync(realEntry).isFile()) {
        throw new Error('Plugin entry changed during scan')
      }
      let mod: unknown
      if (realEntry.endsWith('.cjs')) {
        const req = createRequire(realEntry)
        if (req.cache?.[realEntry]) delete req.cache[realEntry]
        mod = req(realEntry)
      } else {
        const st = lstatSync(realEntry)
        const mtime = owner ? `${st.mtimeMs}-${st.ino}` : Math.floor(st.mtimeMs)
        mod = await import(`${pathToFileURL(realEntry).href}?t=${mtime}`)
      }
      const modObj = mod as Record<string, unknown> | null
      const exported = modObj?.default ?? modObj?.platform ?? mod
      if (!isValidPlatformExport(exported)) {
        errors.push({ id, error: 'Plugin entry did not export a valid Platform adapter' })
        return
      }
      if (owner) {
        if (exported.id !== name) {
          errors.push({ id, error: 'Invalid bundled platform ID' })
          return
        }
        workspaceOwners.set(exported, owner)
      }
      platforms.push(exported)
    } catch (err) {
      errors.push({
        id,
        error: owner ? 'Failed to load bundled platform' : err instanceof Error ? err.message : String(err),
      })
    }
  }
}
