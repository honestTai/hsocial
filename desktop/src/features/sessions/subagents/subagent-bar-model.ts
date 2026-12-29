/**
 * Pluggable presentation model for sub-agent navigation bars & sidebar trees.
 * Prevents large fan-out trees (10–50+ sub-agents) from exploding into multi-row walls.
 */
import type { AcpSessionSummary } from '../../../types'

export const MAX_INLINE_SUBAGENTS = 3
export const MAX_SIDEBAR_VISIBLE_CHILDREN = 4

export type SubagentFilterTab = 'all' | 'active' | 'done'

export interface SubagentBarSummary {
  readonly ordered: readonly AcpSessionSummary[]
  readonly inline: readonly AcpSessionSummary[]
  readonly overflowCount: number
  readonly runningCount: number
  readonly attentionCount: number
  readonly completedCount: number
}

function isWaitingAttention(s: AcpSessionSummary): boolean {
  return (s.pendingCount ?? 0) > 0 || (s.questionCount ?? 0) > 0
}

function sessionPriority(s: AcpSessionSummary, runningSet?: ReadonlySet<string>): number {
  if (isWaitingAttention(s)) return 0
  if (runningSet?.has(s.id)) return 1
  if (s.failed) return 2
  return 3
}

/** Deterministic priority order: waiting/pending -> running -> error -> most recently updated. */
export function rankSubagentSessions(
  sessions: readonly AcpSessionSummary[],
  runningSet?: ReadonlySet<string>,
): AcpSessionSummary[] {
  return [...sessions].sort((a, b) => {
    const pa = sessionPriority(a, runningSet)
    const pb = sessionPriority(b, runningSet)
    if (pa !== pb) return pa - pb
    const ta = Date.parse(a.updatedAt || '') || 0
    const tb = Date.parse(b.updatedAt || '') || 0
    if (ta !== tb) return tb - ta
    return a.id.localeCompare(b.id)
  })
}

/** Partition sub-agents into a compact single-row inline preview + overflow count for the popover drawer. */
export function partitionSubagentBar(
  sessions: readonly AcpSessionSummary[],
  runningSet?: ReadonlySet<string>,
  maxInline = MAX_INLINE_SUBAGENTS,
): SubagentBarSummary {
  const ordered = rankSubagentSessions(sessions, runningSet)
  let runningCount = 0
  let attentionCount = 0
  for (const s of ordered) {
    if (isWaitingAttention(s)) attentionCount++
    if (runningSet?.has(s.id)) runningCount++
  }
  const completedCount = Math.max(0, ordered.length - runningCount)
  // When all sub-agents are already completed and there are many (> maxInline),
  // show at most 2 inline chips so the single-row bar stays ultra clean and leaves room for controls.
  const effectiveCap =
    runningCount === 0 && attentionCount === 0 && ordered.length > maxInline
      ? Math.min(2, maxInline)
      : maxInline
  const inline = ordered.slice(0, Math.max(0, effectiveCap))
  const overflowCount = Math.max(0, ordered.length - inline.length)
  return {
    ordered,
    inline,
    overflowCount,
    runningCount,
    attentionCount,
    completedCount,
  }
}

export function filterSubagentSessions(
  ordered: readonly AcpSessionSummary[],
  filter: SubagentFilterTab,
  query: string,
  runningSet?: ReadonlySet<string>,
): AcpSessionSummary[] {
  const q = query.trim().toLowerCase()
  return ordered.filter((s) => {
    const isActive = Boolean(runningSet?.has(s.id) || isWaitingAttention(s))
    if (filter === 'active' && !isActive) return false
    if (filter === 'done' && isActive) return false
    if (!q) return true
    return (
      (s.title || '').toLowerCase().includes(q) ||
      (s.delegateRole || '').toLowerCase().includes(q) ||
      (s.agentId || '').toLowerCase().includes(q)
    )
  })
}

/**
 * Select bounded visible children under an expanded sidebar parent node,
 * guaranteeing that active/running/pending/selected children are never hidden behind "show more".
 */
export function selectVisibleSidebarChildren<T extends { session: AcpSessionSummary }>(
  children: readonly T[],
  opts: {
    expandedAll: boolean
    isSearching: boolean
    activeSessionId?: string | null
    runningSet?: ReadonlySet<string>
    limit?: number
  },
): { visible: readonly T[]; hiddenCount: number } {
  const limit = opts.limit ?? MAX_SIDEBAR_VISIBLE_CHILDREN
  if (opts.expandedAll || opts.isSearching || children.length <= limit) {
    return { visible: children, hiddenCount: 0 }
  }
  const important: T[] = []
  const normal: T[] = []
  for (const child of children) {
    const s = child.session
    const keep =
      s.id === opts.activeSessionId ||
      Boolean(opts.runningSet?.has(s.id)) ||
      isWaitingAttention(s)
    if (keep) important.push(child)
    else normal.push(child)
  }
  const visible = [...important, ...normal].slice(0, Math.max(limit, important.length))
  return {
    visible,
    hiddenCount: Math.max(0, children.length - visible.length),
  }
}
