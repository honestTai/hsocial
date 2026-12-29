import type { NavTab } from '../types'
import { getWorkbenchViewDescriptor } from './workbench-descriptors.ts'

export interface SettingsStartTarget {
  hostId?: string
  agentId?: string
  section?: 'general' | 'notifications' | 'computer' | 'agents' | 'memory' | 'network' | 'extensions' | 'updates' | `provider:${string}`
  seq?: number
}

export interface NavigationHistoryState {
  stack: NavTab[]
  index: number
}

const MAX_NAV_HISTORY = 30

/** Push a tab onto navigation history (no-op if already active). */
export function pushNavigationTab(prev: NavigationHistoryState, nextTab: NavTab): NavigationHistoryState {
  if (prev.stack[prev.index] === nextTab) return prev
  const stack = [...prev.stack.slice(0, prev.index + 1), nextTab].slice(-MAX_NAV_HISTORY)
  return { stack, index: stack.length - 1 }
}

/**
 * Exit the full-page Settings view cleanly:
 * - Prefer stepping back to the most recent non-settings view in history.
 * - Otherwise fall back to the active session (if one exists) or `new-session`.
 */
export function exitSettingsNavigation(
  prev: NavigationHistoryState,
  hasActiveSession: boolean,
): NavigationHistoryState {
  if (prev.stack[prev.index] !== 'settings') return prev
  for (let i = prev.index - 1; i >= 0; i--) {
    if (prev.stack[i] !== 'settings') {
      return { stack: prev.stack, index: i }
    }
  }
  const fallback: NavTab = hasActiveSession ? 'session' : 'new-session'
  return pushNavigationTab(prev, fallback)
}

/** Toggle Settings page via Cmd/Ctrl+, shortcut: opens if not active, exits if already active. */
export function toggleSettingsNavigation(
  prev: NavigationHistoryState,
  hasActiveSession: boolean,
): NavigationHistoryState {
  return prev.stack[prev.index] === 'settings'
    ? exitSettingsNavigation(prev, hasActiveSession)
    : pushNavigationTab(prev, 'settings')
}

/** Resolve a concise back-button label showing where leaving Settings will return. */
export function resolveSettingsBackLabel(
  history: NavigationHistoryState,
  activeSessionTitle: string | null | undefined,
  isEn: boolean,
): string {
  let prevTab: NavTab | null = null
  for (let i = history.index - 1; i >= 0; i--) {
    if (history.stack[i] !== 'settings') {
      prevTab = history.stack[i]
      break
    }
  }
  if (prevTab === 'session' && activeSessionTitle?.trim()) {
    return activeSessionTitle.trim()
  }
  if (prevTab) {
    const desc = getWorkbenchViewDescriptor(prevTab)
    return isEn ? desc.enTitle : desc.title
  }
  if (activeSessionTitle?.trim()) return activeSessionTitle.trim()
  return isEn ? 'Workspace' : '工作台'
}
