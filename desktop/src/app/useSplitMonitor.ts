import { useCallback, useState } from 'react'

export type SplitPaneLayout = 1 | 2 | 4

export interface SplitPaneSlot {
  slotId: string
  hostId: string
  sessionId: string | null
}

const STORAGE_LAYOUT_KEY = 'hsocial-split-monitor-layout'
const STORAGE_SLOTS_KEY = 'hsocial-split-monitor-slots'

function defaultSlots(): SplitPaneSlot[] {
  return [
    { slotId: 'slot-1', hostId: 'local', sessionId: null },
    { slotId: 'slot-2', hostId: 'local', sessionId: null },
    { slotId: 'slot-3', hostId: 'local', sessionId: null },
    { slotId: 'slot-4', hostId: 'local', sessionId: null },
  ]
}

function persistSlots(next: SplitPaneSlot[]) {
  try {
    localStorage.setItem(STORAGE_SLOTS_KEY, JSON.stringify(next))
  } catch {}
}

export function useSplitMonitor() {
  const [layout, setLayoutState] = useState<SplitPaneLayout>(() => {
    const saved = Number(localStorage.getItem(STORAGE_LAYOUT_KEY) || '1')
    return saved === 2 || saved === 4 ? saved : 1
  })
  const [slots, setSlotsState] = useState<SplitPaneSlot[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_SLOTS_KEY)
      if (!raw) return defaultSlots()
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed) || parsed.length < 4) return defaultSlots()
      return parsed.slice(0, 4).map((item, idx) => ({
        slotId: `slot-${idx + 1}`,
        hostId: typeof item?.hostId === 'string' && item.hostId ? item.hostId : 'local',
        sessionId: typeof item?.sessionId === 'string' && item.sessionId ? item.sessionId : null,
      }))
    } catch {
      return defaultSlots()
    }
  })

  const setLayout = useCallback((next: SplitPaneLayout) => {
    setLayoutState(next)
    try {
      localStorage.setItem(STORAGE_LAYOUT_KEY, String(next))
    } catch {}
  }, [])

  const assignSlot = useCallback((slotIndex: number, hostId: string, sessionId: string | null) => {
    setSlotsState((prev) => {
      const next = prev.map((slot, idx) => (idx === slotIndex ? { ...slot, hostId, sessionId } : slot))
      persistSlots(next)
      return next
    })
  }, [])

  const seedFromSessions = useCallback(
    (candidates: Array<{ hostId: string; sessionId: string }>) => {
      setSlotsState((prev) => {
        const used = new Set(prev.filter((s) => s.sessionId).map((s) => `${s.hostId}:${s.sessionId}`))
        let changed = false
        const next = prev.map((slot) => {
          if (slot.sessionId) return slot
          const candidate = candidates.find((c) => !used.has(`${c.hostId}:${c.sessionId}`))
          if (!candidate) return slot
          used.add(`${candidate.hostId}:${candidate.sessionId}`)
          changed = true
          return { ...slot, hostId: candidate.hostId, sessionId: candidate.sessionId }
        })
        if (changed) persistSlots(next)
        return changed ? next : prev
      })
    },
    [],
  )

  /** Clear persisted slots pointing to deleted, archived, or revoked sessions for hydrated hosts only. */
  const pruneSlots = useCallback(
    (validKeys: ReadonlySet<string>, hydratedHosts?: ReadonlySet<string>) => {
      setSlotsState((prev) => {
        let changed = false
        const next = prev.map((slot) => {
          if (!slot.sessionId) return slot
          if (hydratedHosts && !hydratedHosts.has(slot.hostId)) return slot
          const key = `${slot.hostId}:${slot.sessionId}`
          if (validKeys.has(key)) return slot
          changed = true
          return { ...slot, hostId: 'local', sessionId: null }
        })
        if (changed) persistSlots(next)
        return changed ? next : prev
      })
    },
    [],
  )

  return { layout, setLayout, slots, assignSlot, seedFromSessions, pruneSlots }
}
