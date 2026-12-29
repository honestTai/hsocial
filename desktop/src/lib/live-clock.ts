import { useEffect, useState } from 'react'

type Listener = (nowMs: number) => void

const listeners = new Set<Listener>()
let timerId: number | null = null

function tick() {
  if (typeof document !== 'undefined' && document.hidden) return
  const now = Date.now()
  for (const fn of listeners) fn(now)
}

function subscribe(fn: Listener): () => void {
  listeners.add(fn)
  if (timerId === null && typeof window !== 'undefined') {
    timerId = window.setInterval(tick, 1000)
  }
  return () => {
    listeners.delete(fn)
    if (listeners.size === 0 && timerId !== null && typeof window !== 'undefined') {
      window.clearInterval(timerId)
      timerId = null
    }
  }
}

/**
 * Shared 1-second clock hook across all live running rows (tools, collabs, docks, background tasks).
 * Uses a single global interval that pauses while the tab is hidden and cleans up automatically
 * when zero active subscribers remain — zero per-row timer storms.
 */
export function useSharedSecondTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    return subscribe(setNow)
  }, [active])
  return now
}
