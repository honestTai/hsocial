import type { AcpSessionDetail } from '../../../types'

export type SessionKey = `${string}:${string}`

export function makeSessionKey(hostId: string, sessionId: string): SessionKey {
  return `${hostId}:${sessionId}`
}

/** Fast O(M) byte-size estimate for a session detail without calling JSON.stringify. */
export function estimateSessionDetailBytes(detail: AcpSessionDetail | null | undefined): number {
  if (!detail) return 0
  let bytes = 512 + (detail.title?.length ?? 0) * 2
  const entries = detail.entries
  if (Array.isArray(entries)) {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]
      if (!e) continue
      bytes += 160
      if ('text' in e && typeof e.text === 'string') bytes += e.text.length * 2
      if (e.kind === 'tool') {
        bytes += (e.command?.length ?? 0) * 2 + (e.output?.length ?? 0) * 2 + (e.title?.length ?? 0) * 2
      } else if (e.kind === 'permission') {
        bytes += (e.command?.length ?? 0) * 2
      } else if (e.kind === 'question') {
        bytes += (e.message?.length ?? 0) * 2 + (e.title?.length ?? 0) * 2 + 256
      } else if (e.kind === 'compaction') {
        bytes += (e.summary?.length ?? 0) * 2
      }
    }
  }
  return bytes
}

export interface SessionDetailCacheOptions {
  maxEntries?: number
  maxEstimatedBytes?: number
}

interface CacheRecord {
  detail: AcpSessionDetail
  bytes: number
  cachedAt: number
}

export interface SessionDetailCache {
  get: (key: SessionKey) => AcpSessionDetail | null
  peek: (key: SessionKey) => AcpSessionDetail | null
  set: (key: SessionKey, detail: AcpSessionDetail, opts?: { pinnedKey?: SessionKey | null }) => void
  delete: (key: SessionKey) => void
  markDeleted: (key: SessionKey) => void
  isDeleted: (key: SessionKey) => boolean
  clearDeleted: (key: SessionKey) => void
  clearHost: (hostId: string) => void
  stats: () => { count: number; estimatedBytes: number }
  clear: () => void
}

/**
 * Bounded LRU cache for full AcpSessionDetail payloads keyed by `${hostId}:${sessionId}`.
 * Enables instant 0ms switch-back for recently visited conversations while capping renderer memory.
 */
export function createSessionDetailCache(opts: SessionDetailCacheOptions = {}): SessionDetailCache {
  const maxEntries = Math.max(2, opts.maxEntries ?? 12)
  const maxEstimatedBytes = Math.max(1024 * 1024, opts.maxEstimatedBytes ?? 14 * 1024 * 1024)
  const map = new Map<SessionKey, CacheRecord>()
  const deletedKeys = new Set<SessionKey>()
  let totalBytes = 0

  const evictIfNeeded = (pinnedKey?: SessionKey | null) => {
    if (map.size <= maxEntries && totalBytes <= maxEstimatedBytes) return
    for (const key of map.keys()) {
      if (map.size <= maxEntries && totalBytes <= maxEstimatedBytes) break
      if (pinnedKey && key === pinnedKey) continue
      const rec = map.get(key)
      if (rec) {
        totalBytes = Math.max(0, totalBytes - rec.bytes)
        map.delete(key)
      }
    }
  }

  return {
    get(key) {
      const rec = map.get(key)
      if (!rec) return null
      // Promote to MRU tail
      map.delete(key)
      map.set(key, rec)
      return rec.detail
    },
    peek(key) {
      return map.get(key)?.detail ?? null
    },
    set(key, detail, setOpts) {
      deletedKeys.delete(key)
      const prev = map.get(key)
      if (prev) {
        totalBytes = Math.max(0, totalBytes - prev.bytes)
        map.delete(key)
      }
      const bytes = estimateSessionDetailBytes(detail)
      map.set(key, { detail, bytes, cachedAt: Date.now() })
      totalBytes += bytes
      evictIfNeeded(setOpts?.pinnedKey ?? key)
    },
    delete(key) {
      const prev = map.get(key)
      if (prev) {
        totalBytes = Math.max(0, totalBytes - prev.bytes)
        map.delete(key)
      }
    },
    markDeleted(key) {
      const prev = map.get(key)
      if (prev) {
        totalBytes = Math.max(0, totalBytes - prev.bytes)
        map.delete(key)
      }
      deletedKeys.add(key)
      if (deletedKeys.size > 500) {
        const oldest = deletedKeys.values().next().value
        if (oldest) deletedKeys.delete(oldest)
      }
    },
    isDeleted(key) {
      return deletedKeys.has(key)
    },
    clearDeleted(key) {
      deletedKeys.delete(key)
    },
    clearHost(hostId) {
      const prefix = `${hostId}:`
      for (const [k, rec] of map.entries()) {
        if (k.startsWith(prefix)) {
          totalBytes = Math.max(0, totalBytes - rec.bytes)
          map.delete(k)
        }
      }
    },
    stats() {
      return { count: map.size, estimatedBytes: totalBytes }
    },
    clear() {
      map.clear()
      deletedKeys.clear()
      totalBytes = 0
    },
  }
}

export interface SelectionAttempt {
  seq: number
  key: SessionKey
  signal: AbortSignal
  isCurrent: () => boolean
}

export interface SessionSelectionCoordinator {
  begin: (hostId: string, sessionId: string) => SelectionAttempt
  cancelCurrent: () => number
  currentSeq: () => number
  currentKey: () => SessionKey | null
  isCurrent: (seq: number, key?: SessionKey) => boolean
}

/**
 * Coordinates two-phase session switching: cancels superseded in-flight RPCs via AbortController
 * and guards late responses with both monotonic sequence numbers and composite `(hostId, sessionId)` keys.
 */
export function createSessionSelectionCoordinator(): SessionSelectionCoordinator {
  let seq = 0
  let activeKey: SessionKey | null = null
  let activeController: AbortController | null = null

  const abortActive = () => {
    if (activeController) {
      try {
        activeController.abort()
      } catch {}
      activeController = null
    }
  }

  return {
    begin(hostId, sessionId) {
      abortActive()
      seq += 1
      const mySeq = seq
      const key = makeSessionKey(hostId, sessionId)
      activeKey = key
      const controller = new AbortController()
      activeController = controller
      return {
        seq: mySeq,
        key,
        signal: controller.signal,
        isCurrent: () => seq === mySeq && activeKey === key && !controller.signal.aborted,
      }
    },
    cancelCurrent() {
      abortActive()
      seq += 1
      activeKey = null
      return seq
    },
    currentSeq: () => seq,
    currentKey: () => activeKey,
    isCurrent: (candidateSeq, candidateKey) =>
      seq === candidateSeq && (candidateKey === undefined || activeKey === candidateKey),
  }
}
