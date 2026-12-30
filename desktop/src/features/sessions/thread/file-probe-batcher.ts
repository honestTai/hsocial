import { rpc } from '../../../lib/api'

const PROBE_BATCH_MS = 28
const MAX_CACHED_TARGETS = 1600

export interface ProbeFileScope {
  hostId?: string
  sessionId?: string | null
  worktreePath?: string | null
  projectId?: string | null
  /** Session revision (e.g. `updatedAt`) so newly written files invalidate stale missing cache entries. */
  revision?: string | null
}

interface PendingProbe {
  scopeKey: string
  scope: ProbeFileScope
  targets: string[]
  resolve: (missing: string[]) => void
}

const probeResultCache = new Map<string, boolean>()
let pendingQueue: PendingProbe[] = []
let batchTimer: ReturnType<typeof setTimeout> | null = null

function buildScopeKey(scope?: ProbeFileScope): string {
  if (!scope) return 'local||||'
  return `${scope.hostId || 'local'}|${scope.projectId || ''}|${scope.worktreePath || ''}|${scope.sessionId || ''}|${scope.revision || ''}`
}

function cacheKey(scopeKey: string, target: string): string {
  return `${scopeKey}\0${target}`
}

function rememberProbeResult(key: string, missing: boolean): void {
  if (probeResultCache.has(key)) probeResultCache.delete(key)
  probeResultCache.set(key, missing)
  while (probeResultCache.size > MAX_CACHED_TARGETS) {
    const oldest = probeResultCache.keys().next().value
    if (oldest === undefined) break
    probeResultCache.delete(oldest)
  }
}

async function flushProbeBatch(): Promise<void> {
  const batch = pendingQueue
  pendingQueue = []
  batchTimer = null
  if (batch.length === 0) return

  // Group uncached probes by execution scope (host, project, worktree, session) so
  // worktree-only files are probed inside their true worktree directory.
  const groups = new Map<string, { scope: ProbeFileScope; targets: Set<string> }>()
  for (const req of batch) {
    for (const target of req.targets) {
      if (probeResultCache.has(cacheKey(req.scopeKey, target))) continue
      let g = groups.get(req.scopeKey)
      if (!g) {
        g = { scope: req.scope, targets: new Set() }
        groups.set(req.scopeKey, g)
      }
      g.targets.add(target)
    }
  }

  for (const [scopeKey, group] of groups) {
    const allTargets = [...group.targets]
    for (let i = 0; i < allTargets.length; i += 50) {
      const slice = allTargets.slice(i, i + 50)
      try {
        const res = await rpc<{ missing?: string[] }>('files.probe', {
          targets: slice,
          ...(group.scope.sessionId ? { sessionId: group.scope.sessionId } : {}),
          ...(group.scope.worktreePath ? { worktreePath: group.scope.worktreePath } : {}),
          ...(group.scope.projectId ? { projectId: group.scope.projectId } : {}),
        })
        const missingSet = new Set(Array.isArray(res?.missing) ? res.missing : [])
        for (const target of slice) {
          rememberProbeResult(cacheKey(scopeKey, target), missingSet.has(target))
        }
      } catch {
        // Leave uncached on transient failure so a later mount can retry
      }
    }
  }

  for (const req of batch) {
    const missing = req.targets.filter((t) => probeResultCache.get(cacheKey(req.scopeKey, t)) === true)
    req.resolve(missing)
  }
}

/**
 * Coalesces concurrent `files.probe` calls per (host, project, worktree, session, revision)
 * scope and caches results so revisiting historical sessions emits zero extra RPCs while
 * accurately detecting worktree-only and newly written files.
 */
export function probeReplyFilesBatched(targets: string[], scope?: ProbeFileScope): Promise<string[]> {
  if (targets.length === 0) return Promise.resolve([])
  const scopeKey = buildScopeKey(scope)
  let allCached = true
  for (const target of targets) {
    if (!probeResultCache.has(cacheKey(scopeKey, target))) {
      allCached = false
      break
    }
  }
  if (allCached) {
    return Promise.resolve(targets.filter((t) => probeResultCache.get(cacheKey(scopeKey, t)) === true))
  }
  return new Promise((resolve) => {
    pendingQueue.push({ scopeKey, scope: scope || {}, targets, resolve })
    if (!batchTimer) {
      batchTimer = setTimeout(() => {
        void flushProbeBatch()
      }, PROBE_BATCH_MS)
    }
  })
}

export function clearProbeCache(): void {
  probeResultCache.clear()
}
