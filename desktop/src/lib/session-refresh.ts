import type { AcpSessionSummary, AgentPlan } from '../types'

export interface SingleFlightRefresher {
  trigger: () => Promise<void>
  cancel: () => void
  isInFlight: () => boolean
}

/**
 * Coalesces bursts of refresh calls (for example 100 archive events arriving together)
 * into a single in-flight request plus at most one trailing follow-up if invalidated
 * while the request was running.
 */
export function createSingleFlightRefresher(
  task: () => Promise<void>,
  opts: { minIntervalMs?: number; now?: () => number } = {},
): SingleFlightRefresher {
  const minIntervalMs = Math.max(0, opts.minIntervalMs ?? 0)
  const now = opts.now ?? (() => Date.now())
  let activePromise: Promise<void> | null = null
  let pendingFollowUp = false
  let lastCompletedAt = 0
  let cooldownTimer: ReturnType<typeof setTimeout> | null = null
  let cancelled = false

  const runLoop = async () => {
    try {
      while (!cancelled) {
        pendingFollowUp = false
        try {
          await task()
        } catch {}
        lastCompletedAt = now()
        if (!pendingFollowUp || cancelled) break
      }
    } finally {
      activePromise = null
    }
  }

  const trigger = (): Promise<void> => {
    cancelled = false
    if (activePromise) {
      pendingFollowUp = true
      return activePromise
    }
    const elapsed = now() - lastCompletedAt
    if (minIntervalMs > 0 && lastCompletedAt > 0 && elapsed < minIntervalMs) {
      if (!cooldownTimer) {
        const waitMs = Math.max(1, minIntervalMs - elapsed)
        cooldownTimer = setTimeout(() => {
          cooldownTimer = null
          if (!cancelled) void trigger()
        }, waitMs)
      }
      return Promise.resolve()
    }
    activePromise = runLoop()
    return activePromise
  }

  const cancel = () => {
    cancelled = true
    pendingFollowUp = false
    if (cooldownTimer) {
      clearTimeout(cooldownTimer)
      cooldownTimer = null
    }
  }

  return {
    trigger,
    cancel,
    isInFlight: () => activePromise !== null,
  }
}

/** Returns the previous Set reference unchanged when membership does not change. */
export function updateStringSet(
  prev: Set<string>,
  id: string,
  present: boolean,
): Set<string> {
  if (prev.has(id) === present) return prev
  const next = new Set(prev)
  if (present) next.add(id)
  else next.delete(id)
  return next
}

/** Returns the previous string[] reference unchanged when membership does not change. */
export function updateStringArraySet(
  prev: string[] | undefined,
  id: string,
  present: boolean,
): string[] {
  const list = prev ?? []
  const idx = list.indexOf(id)
  if (present) {
    if (idx >= 0) return list
    return [...list, id]
  }
  if (idx < 0) return list
  return list.filter((item) => item !== id)
}

function plansEqual(a: AgentPlan | null | undefined, b: AgentPlan | null | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.updatedAt !== b.updatedAt || a.explanation !== b.explanation) return false
  if (a.entries.length !== b.entries.length) return false
  for (let i = 0; i < a.entries.length; i++) {
    const ae = a.entries[i]
    const be = b.entries[i]
    if (ae.content !== be.content || ae.status !== be.status || ae.priority !== be.priority) return false
  }
  return true
}

function remoteOriginEqual(
  a: AcpSessionSummary['remoteOrigin'],
  b: AcpSessionSummary['remoteOrigin'],
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.hostId === b.hostId &&
    a.hostName === b.hostName &&
    (a.sessionId ?? null) === (b.sessionId ?? null) &&
    (a.collabId ?? null) === (b.collabId ?? null)
  )
}

function activeCollabEqual(
  a: AcpSessionSummary['activeCollab'],
  b: AcpSessionSummary['activeCollab'],
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.id === b.id &&
    a.scope === b.scope &&
    a.action === b.action &&
    a.direction === b.direction &&
    (a.targetHostId ?? null) === (b.targetHostId ?? null) &&
    (a.targetHostName ?? null) === (b.targetHostName ?? null) &&
    (a.targetAgentId ?? null) === (b.targetAgentId ?? null) &&
    (a.targetSessionId ?? null) === (b.targetSessionId ?? null) &&
    (a.role ?? null) === (b.role ?? null)
  )
}

export function sessionSummariesEqual(a: AcpSessionSummary, b: AcpSessionSummary): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.agentId === b.agentId &&
    a.modelId === b.modelId &&
    (a.effort ?? null) === (b.effort ?? null) &&
    a.permissionMode === b.permissionMode &&
    (a.projectId ?? null) === (b.projectId ?? null) &&
    (a.projectName ?? null) === (b.projectName ?? null) &&
    (a.worktreePath ?? null) === (b.worktreePath ?? null) &&
    (a.worktreeBranch ?? null) === (b.worktreeBranch ?? null) &&
    Boolean(a.worktreeRemoved) === Boolean(b.worktreeRemoved) &&
    (a.importedExternalId ?? null) === (b.importedExternalId ?? null) &&
    (a.parentSessionId ?? null) === (b.parentSessionId ?? null) &&
    (a.delegateRole ?? null) === (b.delegateRole ?? null) &&
    Boolean(a.pinned) === Boolean(b.pinned) &&
    Boolean(a.archived) === Boolean(b.archived) &&
    (a.archivedAt ?? null) === (b.archivedAt ?? null) &&
    Boolean(a.recovered) === Boolean(b.recovered) &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    (a.pendingCount ?? 0) === (b.pendingCount ?? 0) &&
    (a.questionCount ?? 0) === (b.questionCount ?? 0) &&
    Boolean(a.failed) === Boolean(b.failed) &&
    a.entryCount === b.entryCount &&
    (a.origin ?? null) === (b.origin ?? null) &&
    (a.scheduleId ?? null) === (b.scheduleId ?? null) &&
    (a.scheduleName ?? null) === (b.scheduleName ?? null) &&
    plansEqual(a.plan, b.plan) &&
    remoteOriginEqual(a.remoteOrigin, b.remoteOrigin) &&
    activeCollabEqual(a.activeCollab, b.activeCollab)
  )
}

/**
 * Updates a newest-first session summary list without allocating a new array when
 * no visible summary field changed, and avoids O(N log N) full sorts on routine
 * in-place streaming updates.
 */
export function upsertSessionSummaryStable(
  prev: AcpSessionSummary[],
  incoming: AcpSessionSummary,
): AcpSessionSummary[] {
  const existingIdx = prev.findIndex((item) => item.id === incoming.id)
  if (existingIdx >= 0) {
    const existing = prev[existingIdx]
    if (sessionSummariesEqual(existing, incoming)) return prev

    const timeUnchanged = existing.updatedAt === incoming.updatedAt
    if (timeUnchanged) {
      const next = prev.slice()
      next[existingIdx] = incoming
      return next
    }

    // Check if the item still belongs at the same index (common when already at index 0)
    const prevNeighbor = existingIdx > 0 ? prev[existingIdx - 1] : null
    const nextNeighbor = existingIdx + 1 < prev.length ? prev[existingIdx + 1] : null
    const afterPrev = !prevNeighbor || prevNeighbor.updatedAt.localeCompare(incoming.updatedAt) >= 0
    const beforeNext = !nextNeighbor || incoming.updatedAt.localeCompare(nextNeighbor.updatedAt) >= 0
    if (afterPrev && beforeNext) {
      const next = prev.slice()
      next[existingIdx] = incoming
      return next
    }

    // Remove and re-insert into sorted newest-first position in O(N)
    const next = prev.slice()
    next.splice(existingIdx, 1)
    let insertAt = next.length
    for (let i = 0; i < next.length; i++) {
      if (incoming.updatedAt.localeCompare(next[i].updatedAt) >= 0) {
        insertAt = i
        break
      }
    }
    next.splice(insertAt, 0, incoming)
    return next
  }

  // Brand-new session: insert in newest-first order in O(N)
  const next = prev.slice()
  let insertAt = next.length
  for (let i = 0; i < next.length; i++) {
    if (incoming.updatedAt.localeCompare(next[i].updatedAt) >= 0) {
      insertAt = i
      break
    }
  }
  next.splice(insertAt, 0, incoming)
  return next
}

/** Keeps a Set bounded by dropping oldest insertion entries once size exceeds maxSize. */
export function addBoundedSet(set: Set<string>, value: string, maxSize = 400): void {
  if (set.has(value)) return
  set.add(value)
  while (set.size > maxSize) {
    const oldest = set.values().next().value
    if (oldest === undefined) break
    set.delete(oldest)
  }
}

/** Keeps a plain key->value record bounded (FIFO/LRU style on key update). */
export function setBoundedRecord<T>(
  prev: Record<string, T>,
  key: string,
  value: T,
  maxSize = 120,
): Record<string, T> {
  if (Object.prototype.hasOwnProperty.call(prev, key) && prev[key] === value) return prev
  const entries = Object.entries(prev).filter(([k]) => k !== key)
  if (entries.length >= maxSize) {
    entries.splice(0, entries.length - maxSize + 1)
  }
  entries.push([key, value])
  return Object.fromEntries(entries)
}
