export interface WindowableBlock {
  kind: 'steps' | 'single'
  entry?: {
    kind: string
    status?: string
  }
}

export interface ThreadWindowResult {
  startBlockIndex: number
  hiddenBlockCount: number
  hiddenTurnCount: number
  totalTurns: number
}

export const INITIAL_VISIBLE_TURNS = 8
export const LOAD_MORE_TURNS_STEP = 8

/**
 * Computes a turn-aligned render window for long active conversation threads.
 * - Always keeps complete turns intact (never separates a turn's steps from its reply).
 * - Never hides any turn containing a pending permission approval or agent question.
 * - Returns startBlockIndex = 0 when the thread already fits within the turn budget.
 */
export function computeThreadWindow(
  blocks: readonly WindowableBlock[],
  visibleTurns = INITIAL_VISIBLE_TURNS,
): ThreadWindowResult {
  if (blocks.length === 0) {
    return { startBlockIndex: 0, hiddenBlockCount: 0, hiddenTurnCount: 0, totalTurns: 0 }
  }

  // Locate start indices of each user-anchored turn
  const turnStarts: number[] = []
  let earliestPendingTurnIdx = -1

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.kind === 'single' && b.entry?.kind === 'user') {
      turnStarts.push(i)
    } else if (turnStarts.length === 0) {
      turnStarts.push(0)
    }

    if (
      earliestPendingTurnIdx < 0 &&
      b.kind === 'single' &&
      (b.entry?.kind === 'permission' || b.entry?.kind === 'question') &&
      b.entry?.status === 'pending'
    ) {
      earliestPendingTurnIdx = turnStarts.length - 1
    }
  }

  const totalTurns = turnStarts.length
  const clampedTurns = Math.max(1, Math.floor(visibleTurns))
  let startTurnIdx = Math.max(0, totalTurns - clampedTurns)

  // Guarantee pending approvals/questions are always mounted and actionable
  if (earliestPendingTurnIdx >= 0 && earliestPendingTurnIdx < startTurnIdx) {
    startTurnIdx = earliestPendingTurnIdx
  }

  const startBlockIndex = turnStarts[startTurnIdx] ?? 0
  return {
    startBlockIndex,
    hiddenBlockCount: startBlockIndex,
    hiddenTurnCount: startTurnIdx,
    totalTurns,
  }
}
