import { useCallback, useEffect, useReducer, useState } from 'react'
import {
  selectAutoSplitCandidates,
  type LiveMonitorScope,
  type LiveMonitorViewMode,
  type LiveTopologySnapshot,
} from '../features/sessions/split/live-topology-model.ts'

export type SplitPaneLayout = 1 | 2 | 4
export type MonitorViewMode = LiveMonitorViewMode
export type MonitorScope = LiveMonitorScope

export interface SplitPaneSlot {
  slotId: string
  hostId: string
  sessionId: string | null
}

type Candidate = { hostId: string; sessionId: string }
type SlotAction =
  | { type: 'assign'; index: number; hostId: string; sessionId: string | null }
  | {
      type: 'sync'
      candidates: readonly Candidate[]
      forceReplace: boolean
      visibleCount?: number
      retainKeys?: ReadonlySet<string>
    }
  | { type: 'prune'; validKeys: ReadonlySet<string>; hydratedHosts?: ReadonlySet<string> }
  | { type: 'close' }

interface SlotState {
  slots: SplitPaneSlot[]
  manualSlots: boolean[]
}

const STORAGE_LAYOUT_KEY = 'hsocial-split-monitor-layout'
const STORAGE_MODE_KEY = 'hsocial-monitor-view-mode'
const empty = { hostId: 'local', sessionId: null }

function readSetting(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

// Slot choices belong to this monitor visit. Never hydrate old automatic or manual pins from disk.
export function createSplitSlots(): SlotState {
  return {
    slots: Array.from({ length: 4 }, (_, i) => ({ slotId: `slot-${i + 1}`, ...empty })),
    manualSlots: [false, false, false, false],
  }
}

function slotKey(slot: Pick<SplitPaneSlot, 'hostId' | 'sessionId'>) {
  return `${slot.hostId}:${slot.sessionId}`
}

/** Rank every candidate for vacancies. Retention is independent of rank and pane count. */
export function selectSplitSyncCandidates(snapshot: LiveTopologySnapshot) {
  const candidates = selectAutoSplitCandidates(snapshot, snapshot.nodes.length)
  const live = snapshot.nodes.filter(node => node.running || node.waitingCount > 0)
  const retainKeys = new Set((live.length ? live : snapshot.nodes).map(node => node.key))
  return { candidates, retainKeys }
}

export function reduceSplitSlots(state: SlotState, action: SlotAction): SlotState {
  if (action.type === 'close') return createSplitSlots()
  const { slots, manualSlots } = state
  const next = { slots: slots.slice(), manualSlots: manualSlots.slice() }
  function put(index: number, value: Candidate | typeof empty, manual = false) {
    next.slots[index] = { slotId: slots[index].slotId, hostId: value.hostId, sessionId: value.sessionId }
    next.manualSlots[index] = manual
  }
  if (action.type === 'assign') {
    if (!slots[action.index]) return state
    const { index, hostId, sessionId } = action
    const duplicate = slots.findIndex(s => s.hostId === hostId && s.sessionId === sessionId)
    if (sessionId && duplicate >= 0 && duplicate !== index) {
      next.slots[duplicate] = { ...slots[index], slotId: slots[duplicate].slotId }
      next.manualSlots[duplicate] = manualSlots[index]
    }
    put(index, sessionId ? { hostId, sessionId } : empty, !!sessionId)
  } else if (action.type === 'prune') {
    slots.forEach((slot, i) => {
      if (!slot.sessionId || (action.hydratedHosts && !action.hydratedHosts.has(slot.hostId))) return
      if (!action.validKeys.has(slotKey(slot))) put(i, empty)
    })
  } else {
    const count = Math.trunc(action.visibleCount ?? 4)
    const visibleCount = Number.isNaN(count) ? 4 : Math.max(1, Math.min(4, count))
    const available = new Map(action.candidates.map(c => [slotKey(c), c]))
    const retain = action.retainKeys ?? available
    const vacant: number[] = []
    // Only visible editors can reserve candidates. Fill vacancies after all survivors are known.
    for (let i = 0; i < visibleCount; i++) {
      const slot = slots[i]
      const key = slotKey(slot)
      if (manualSlots[i] || (slot.sessionId && !action.forceReplace && retain.has(key))) available.delete(key)
      else vacant.push(i)
    }
    const candidates = available.values()
    for (const index of vacant) put(index, candidates.next().value ?? empty)

    // Keep hidden manual picks unless the same session moved into view. In that case its pin follows it.
    for (let i = visibleCount; i < slots.length; i++) {
      if (!slots[i].sessionId) continue
      if (manualSlots[i]) {
        const key = slotKey(slots[i])
        const visible = next.slots.findIndex((slot, index) => index < visibleCount && slotKey(slot) === key)
        if (visible < 0) continue
        next.manualSlots[visible] = true
      }
      put(i, empty)
    }
  }
  return slots.every((slot, i) => slot.hostId === next.slots[i].hostId && slot.sessionId === next.slots[i].sessionId &&
    manualSlots[i] === next.manualSlots[i]) ? state : next
}

export function useSplitMonitor() {
  const [layout, setLayoutState] = useState<SplitPaneLayout>(() => {
    const saved = Number(readSetting(STORAGE_LAYOUT_KEY))
    return saved === 2 || saved === 4 ? saved : 1
  })
  const [viewMode, setViewMode] = useState<MonitorViewMode>(() => readSetting(STORAGE_MODE_KEY) === 'split' ? 'split' : 'topology')
  const [scope, setScope] = useState<MonitorScope>('live')
  const [{ slots, manualSlots }, dispatch] = useReducer(reduceSplitSlots, undefined, createSplitSlots)
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_LAYOUT_KEY, String(layout))
      localStorage.setItem(STORAGE_MODE_KEY, viewMode)
    } catch {}
  }, [layout, viewMode])

  const setLayout = useCallback((next: SplitPaneLayout) => {
    setLayoutState(next)
    if (next === 1) dispatch({ type: 'close' })
  }, [])
  const assignSlot = useCallback((index: number, hostId: string, sessionId: string | null) => {
    dispatch({ type: 'assign', index, hostId, sessionId })
  }, [])
  const syncSlotsFromLive = useCallback((
    candidates: readonly Candidate[], forceReplace = false, visibleCount = 4, retainKeys?: ReadonlySet<string>,
  ) => {
    dispatch({ type: 'sync', candidates, forceReplace, visibleCount, retainKeys })
  }, [])
  const pruneSlots = useCallback((validKeys: ReadonlySet<string>, hydratedHosts?: ReadonlySet<string>) => {
    dispatch({ type: 'prune', validKeys, hydratedHosts })
  }, [])
  return {
    open: layout > 1, layout, setLayout, viewMode, setViewMode, scope, setScope, slots, manualSlots,
    assignSlot, syncSlotsFromLive, seedFromSessions: syncSlotsFromLive, pruneSlots,
  }
}
