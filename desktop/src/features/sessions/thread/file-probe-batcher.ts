import { rpc } from '../../../lib/api'

const PROBE_BATCH_MS = 28
const MAX_CACHED_TARGETS = 1600

interface PendingProbe {
  targets: string[]
  resolve: (missing: string[]) => void
}

const probeResultCache = new Map<string, boolean>()
let pendingQueue: PendingProbe[] = []
let batchTimer: ReturnType<typeof setTimeout> | null = null

function rememberProbeResult(target: string, missing: boolean): void {
  if (probeResultCache.has(target)) probeResultCache.delete(target)
  probeResultCache.set(target, missing)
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

  const uncachedSet = new Set<string>()
  for (const req of batch) {
    for (const target of req.targets) {
      if (!probeResultCache.has(target)) uncachedSet.add(target)
    }
  }

  if (uncachedSet.size > 0) {
    const allTargets = [...uncachedSet]
    // Respect backend 60-target probe cap per call
    for (let i = 0; i < allTargets.length; i += 50) {
      const slice = allTargets.slice(i, i + 50)
      try {
        const res = await rpc<{ missing?: string[] }>('files.probe', { targets: slice })
        const missingSet = new Set(Array.isArray(res?.missing) ? res.missing : [])
        for (const target of slice) {
          rememberProbeResult(target, missingSet.has(target))
        }
      } catch {
        // Leave uncached on transient failure so a later mount can retry
      }
    }
  }

  for (const req of batch) {
    const missing = req.targets.filter((t) => probeResultCache.get(t) === true)
    req.resolve(missing)
  }
}

/**
 * Coalesces concurrent `files.probe` calls from multiple ReplyFiles mounts into
 * batched RPCs and caches results so revisiting historical sessions emits zero extra RPCs.
 */
export function probeReplyFilesBatched(targets: string[]): Promise<string[]> {
  if (targets.length === 0) return Promise.resolve([])
  let allCached = true
  for (const target of targets) {
    if (!probeResultCache.has(target)) {
      allCached = false
      break
    }
  }
  if (allCached) {
    return Promise.resolve(targets.filter((t) => probeResultCache.get(t) === true))
  }
  return new Promise((resolve) => {
    pendingQueue.push({ targets, resolve })
    if (!batchTimer) {
      batchTimer = setTimeout(() => {
        void flushProbeBatch()
      }, PROBE_BATCH_MS)
    }
  })
}

export function invalidateFileProbeCache(targets?: readonly string[]): void {
  if (!targets) {
    probeResultCache.clear()
    return
  }
  for (const target of targets) probeResultCache.delete(target)
}
