import type { AcpSessionSummary } from '../../types'
import { collectScheduledSessionIds, matchesSessionQuery } from '../../lib/session-organize.ts'

export interface SidebarDeviceDescriptor {
  hostId: string
  name: string
  online: boolean
  grant: 'readonly' | 'confirm_writes' | 'full'
}

export interface SidebarSessionRow {
  s: AcpSessionSummary
  device: SidebarDeviceDescriptor
  key: string
  isPinned: boolean
  isScheduled: boolean
  running: boolean
}

export interface SidebarDerivedIndex {
  scopedRows: SidebarSessionRow[]
  activeScopedRows: SidebarSessionRow[]
  scheduledScopedRows: SidebarSessionRow[]
  archivedScopedRows: SidebarSessionRow[]
  runningScopedRows: SidebarSessionRow[]
  runningScheduledCount: number
  pinnedSessions: SidebarSessionRow[]
  pinnedKeySet: Set<string>
  pinnedScheduledSessions: SidebarSessionRow[]
  pinnedScheduledKeySet: Set<string>
  scheduledKeySet: Set<string>
}

/**
 * Single-pass memoizable builder for Sidebar session partitions.
 * Uses a Set for O(1) pin lookup instead of repeated Array.includes() scans.
 */
export function buildSidebarSessionIndex(params: {
  allDevices: readonly SidebarDeviceDescriptor[]
  acpSessions: readonly AcpSessionSummary[]
  peerSessionsByHost: Readonly<Record<string, readonly AcpSessionSummary[]>>
  runningSessionIds: ReadonlySet<string>
  peerRunningIdsByHost: Readonly<Record<string, readonly string[]>>
  pinSet: ReadonlySet<string>
  showAll: boolean
  scopeHost: string
  searchQuery: string
}): SidebarDerivedIndex {
  const {
    allDevices,
    acpSessions,
    peerSessionsByHost,
    runningSessionIds,
    peerRunningIdsByHost,
    pinSet,
    showAll,
    scopeHost,
    searchQuery,
  } = params

  const isSearching = searchQuery.trim().length > 0
  const scopedRows: SidebarSessionRow[] = []
  const scheduledKeySet = new Set<string>()

  for (const device of allDevices) {
    if (!showAll && device.hostId !== scopeHost) continue
    const local = device.hostId === 'local'
    const sessions = local ? acpSessions : peerSessionsByHost[device.hostId] || []
    const runningSet = local ? runningSessionIds : new Set(peerRunningIdsByHost[device.hostId] || [])
    const hostScheduledIds = collectScheduledSessionIds(sessions)
    for (let i = 0; i < sessions.length; i++) {
      const s = sessions[i]
      const key = `${device.hostId}:${s.id}`
      const isPinned = s.archived ? false : s.pinned === true || (s.pinned !== false && pinSet.has(key))
      const isScheduled = hostScheduledIds.has(s.id)
      if (isScheduled) scheduledKeySet.add(key)
      scopedRows.push({
        s,
        device,
        key,
        isPinned,
        isScheduled,
        running: device.online && runningSet.has(s.id),
      })
    }
  }

  // Only sort across multiple devices; single-host sessions arrive already sorted newest-first
  if (showAll && allDevices.length > 1) {
    scopedRows.sort((a, b) => b.s.updatedAt.localeCompare(a.s.updatedAt))
  }

  const activeScopedRows: SidebarSessionRow[] = []
  const scheduledScopedRows: SidebarSessionRow[] = []
  const archivedScopedRows: SidebarSessionRow[] = []
  const runningScopedRows: SidebarSessionRow[] = []
  const pinnedSessions: SidebarSessionRow[] = []
  const pinnedKeySet = new Set<string>()
  const pinnedScheduledSessions: SidebarSessionRow[] = []
  const pinnedScheduledKeySet = new Set<string>()
  let runningScheduledCount = 0

  for (let i = 0; i < scopedRows.length; i++) {
    const row = scopedRows[i]
    if (row.running) runningScopedRows.push(row)
    if (row.s.archived) {
      archivedScopedRows.push(row)
    } else if (row.isScheduled) {
      scheduledScopedRows.push(row)
      if (row.running) runningScheduledCount += 1
      if (row.isPinned && (!isSearching || matchesSessionQuery(row.s, searchQuery, row.device.name))) {
        pinnedScheduledSessions.push(row)
        pinnedScheduledKeySet.add(row.key)
      }
    } else {
      activeScopedRows.push(row)
      if (row.isPinned && (!isSearching || matchesSessionQuery(row.s, searchQuery, row.device.name))) {
        pinnedSessions.push(row)
        pinnedKeySet.add(row.key)
      }
    }
  }

  return {
    scopedRows,
    activeScopedRows,
    scheduledScopedRows,
    archivedScopedRows,
    runningScopedRows,
    runningScheduledCount,
    pinnedSessions,
    pinnedKeySet,
    pinnedScheduledSessions,
    pinnedScheduledKeySet,
    scheduledKeySet,
  }
}
