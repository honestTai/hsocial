import type { ChatArtifact } from '../../../lib/session-artifacts.ts'
import { classifyExtFrontend } from '../../../lib/file-preview-utils.ts'

export const CHAT_TAB_ID = 'chat' as const
export const PENDING_ARTIFACT_TAB_ID = 'pending:artifact' as const
export const MAX_SESSION_WORKSPACE_TABS = 8
export const MAX_SESSION_TAB_STORES = 24

export interface SessionWorkspaceTab {
  readonly id: string
  readonly target?: string
  readonly title: string
  readonly fileKind?: string
  /** Set while the agent is still generating an artifact; resolves once a newer artifact publishes. */
  readonly pendingAfter?: number
  /** True when generation ended without publishing a previewable artifact. */
  readonly empty?: boolean
}

export interface SessionWorkspaceTabState {
  readonly tabs: readonly SessionWorkspaceTab[]
  readonly activeTabId: string
}

export const EMPTY_SESSION_TAB_STATE: SessionWorkspaceTabState = Object.freeze({
  tabs: Object.freeze([]),
  activeTabId: CHAT_TAB_ID,
})

function tabIdForTarget(target: string): string {
  return `target:${target}`
}

function basenameFromTarget(target: string): string {
  const clean = target.split(/[?#]/)[0] || target
  const last = clean.split(/[\\/]/).filter(Boolean).pop() || clean
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

function inferKindFromTarget(target: string): string {
  const name = basenameFromTarget(target)
  const dot = name.lastIndexOf('.')
  if (dot < 0) return 'text'
  return classifyExtFrontend(name.slice(dot).toLowerCase()).kind
}

export function resolveArtifactTabMeta(
  target: string,
  artifacts: readonly ChatArtifact[] = [],
  fallbackTitle?: string,
  fallbackKind?: string,
): { title: string; fileKind: string } {
  const matched = artifacts.find((a) => a.target === target)
  if (matched) {
    return {
      title: matched.title || basenameFromTarget(target),
      fileKind: matched.kind || fallbackKind || inferKindFromTarget(target),
    }
  }
  return {
    title: fallbackTitle?.trim() || basenameFromTarget(target),
    fileKind: fallbackKind || inferKindFromTarget(target),
  }
}

export interface OpenArtifactTabInput {
  target: string
  title?: string
  fileKind?: string
  artifacts?: readonly ChatArtifact[]
}

/**
 * Open an artifact/preview tab in the session workspace (or focus it if already open).
 * Enforces `MAX_SESSION_WORKSPACE_TABS` by evicting the oldest inactive tab.
 */
export function openArtifactTab(
  state: SessionWorkspaceTabState,
  input: OpenArtifactTabInput,
): SessionWorkspaceTabState {
  const target = input.target.trim()
  if (!target) return state

  const { title, fileKind } = resolveArtifactTabMeta(target, input.artifacts, input.title, input.fileKind)
  const existingIdx = state.tabs.findIndex((t) => t.target === target)
  if (existingIdx >= 0) {
    const cur = state.tabs[existingIdx]
    const needsMetaUpdate = cur.title !== title || cur.fileKind !== fileKind || cur.empty
    if (!needsMetaUpdate && state.activeTabId === cur.id) return state
    const nextTabs = needsMetaUpdate
      ? state.tabs.map((t, i) => (i === existingIdx ? { ...t, title, fileKind, empty: undefined } : t))
      : state.tabs
    return { tabs: nextTabs, activeTabId: cur.id }
  }

  const nextTab: SessionWorkspaceTab = {
    id: tabIdForTarget(target),
    target,
    title,
    fileKind,
  }

  let baseTabs = state.tabs
  if (baseTabs.length >= MAX_SESSION_WORKSPACE_TABS) {
    const evictIdx = baseTabs.findIndex((t) => t.id !== state.activeTabId)
    const dropIdx = evictIdx >= 0 ? evictIdx : 0
    baseTabs = [...baseTabs.slice(0, dropIdx), ...baseTabs.slice(dropIdx + 1)]
  }

  return {
    tabs: [...baseTabs, nextTab],
    activeTabId: nextTab.id,
  }
}

/** Open or focus a placeholder tab while an artifact is being generated. */
export function openPendingArtifactTab(
  state: SessionWorkspaceTabState,
  after: number,
  title: string,
): SessionWorkspaceTabState {
  const existingIdx = state.tabs.findIndex((t) => t.id === PENDING_ARTIFACT_TAB_ID)
  if (existingIdx >= 0) {
    const cur = state.tabs[existingIdx]
    const nextTabs = state.tabs.map((t, i) =>
      i === existingIdx ? { ...t, title, pendingAfter: after, empty: undefined } : t,
    )
    return { tabs: nextTabs, activeTabId: cur.id }
  }
  let baseTabs = state.tabs
  if (baseTabs.length >= MAX_SESSION_WORKSPACE_TABS) {
    const evictIdx = baseTabs.findIndex((t) => t.id !== state.activeTabId)
    const dropIdx = evictIdx >= 0 ? evictIdx : 0
    baseTabs = [...baseTabs.slice(0, dropIdx), ...baseTabs.slice(dropIdx + 1)]
  }
  const tab: SessionWorkspaceTab = {
    id: PENDING_ARTIFACT_TAB_ID,
    title,
    pendingAfter: after,
  }
  return {
    tabs: [...baseTabs, tab],
    activeTabId: tab.id,
  }
}

export function selectWorkspaceTab(
  state: SessionWorkspaceTabState,
  tabId: string,
): SessionWorkspaceTabState {
  if (tabId === state.activeTabId) return state
  if (tabId === CHAT_TAB_ID || state.tabs.some((t) => t.id === tabId)) {
    return { ...state, activeTabId: tabId }
  }
  return state
}

/** Cycle across `[CHAT_TAB_ID, ...artifactTabs]` for keyboard Tab switching (`Ctrl+Tab` / `Ctrl+Shift+Tab`). */
export function cycleWorkspaceTab(
  state: SessionWorkspaceTabState,
  direction: 1 | -1 = 1,
): SessionWorkspaceTabState {
  if (state.tabs.length === 0) return state
  const order = [CHAT_TAB_ID, ...state.tabs.map((t) => t.id)]
  const curIdx = Math.max(0, order.indexOf(state.activeTabId))
  const nextIdx = (curIdx + direction + order.length) % order.length
  const nextId = order[nextIdx]
  return selectWorkspaceTab(state, nextId)
}

export function closeWorkspaceTab(
  state: SessionWorkspaceTabState,
  tabId: string,
): SessionWorkspaceTabState {
  const idx = state.tabs.findIndex((t) => t.id === tabId)
  if (idx < 0) return state
  const nextTabs = [...state.tabs.slice(0, idx), ...state.tabs.slice(idx + 1)]
  if (nextTabs.length === 0) return EMPTY_SESSION_TAB_STATE
  if (state.activeTabId !== tabId) {
    return { tabs: nextTabs, activeTabId: state.activeTabId }
  }
  const neighbor = nextTabs[Math.max(0, idx - 1)]
  return {
    tabs: nextTabs,
    activeTabId: neighbor ? neighbor.id : CHAT_TAB_ID,
  }
}

export function closeAllWorkspaceTabs(state: SessionWorkspaceTabState): SessionWorkspaceTabState {
  if (state.tabs.length === 0 && state.activeTabId === CHAT_TAB_ID) return state
  return EMPTY_SESSION_TAB_STATE
}

/** Update an existing tab's preview target (or jump to an already-open tab for that target). */
export function updateWorkspaceTabTarget(
  state: SessionWorkspaceTabState,
  tabId: string,
  nextTarget: string,
  artifacts: readonly ChatArtifact[] = [],
): SessionWorkspaceTabState {
  const target = nextTarget.trim()
  if (!target) return state

  const existing = state.tabs.find((t) => t.target === target)
  if (existing && existing.id !== tabId) {
    return selectWorkspaceTab(state, existing.id)
  }

  const idx = state.tabs.findIndex((t) => t.id === tabId)
  if (idx < 0) {
    return openArtifactTab(state, { target, artifacts })
  }
  const cur = state.tabs[idx]
  const { title, fileKind } = resolveArtifactTabMeta(target, artifacts)
  if (cur.target === target && cur.title === title && cur.fileKind === fileKind && !cur.empty) {
    return state
  }
  const nextId = tabIdForTarget(target)
  const nextTabs = state.tabs.map((t, i) =>
    i === idx ? { id: nextId, target, title, fileKind } : t,
  )
  return {
    tabs: nextTabs,
    activeTabId: state.activeTabId === tabId ? nextId : state.activeTabId,
  }
}

/**
 * Reconcile open tabs with incoming session artifacts & live pending state.
 * Preserves exact object reference when nothing changed to avoid re-renders during streaming.
 */
export function reconcileWorkspaceTabs(
  state: SessionWorkspaceTabState,
  artifacts: readonly ChatArtifact[],
  pending: boolean,
): SessionWorkspaceTabState {
  if (state.tabs.length === 0) return state

  let changed = false
  let nextActive = state.activeTabId
  const seenTargets = new Set<string>()
  const nextTabs: SessionWorkspaceTab[] = []

  for (const tab of state.tabs) {
    if (tab.pendingAfter !== undefined) {
      const published = artifacts.filter((a) => a.updatedAt > tab.pendingAfter!).at(-1)
      if (published) {
        changed = true
        const resolvedId = tabIdForTarget(published.target)
        if (seenTargets.has(published.target) || state.tabs.some((o) => o.id !== tab.id && o.target === published.target)) {
          if (nextActive === tab.id) nextActive = resolvedId
          continue
        }
        seenTargets.add(published.target)
        const resolvedTab: SessionWorkspaceTab = {
          id: resolvedId,
          target: published.target,
          title: published.title || basenameFromTarget(published.target),
          fileKind: published.kind || inferKindFromTarget(published.target),
        }
        nextTabs.push(resolvedTab)
        if (nextActive === tab.id) nextActive = resolvedId
        continue
      }
      if (!pending) {
        changed = true
        nextTabs.push({ id: tab.id, title: tab.title, empty: true })
        continue
      }
      nextTabs.push(tab)
      continue
    }

    if (tab.target) {
      if (seenTargets.has(tab.target)) {
        changed = true
        continue
      }
      seenTargets.add(tab.target)
      const matched = artifacts.find((a) => a.target === tab.target)
      if (matched && (matched.title !== tab.title || matched.kind !== tab.fileKind)) {
        changed = true
        nextTabs.push({ ...tab, title: matched.title || tab.title, fileKind: matched.kind || tab.fileKind })
        continue
      }
    }
    nextTabs.push(tab)
  }

  if (!changed) return state
  if (nextActive !== CHAT_TAB_ID && !nextTabs.some((t) => t.id === nextActive)) {
    nextActive = nextTabs[0]?.id ?? CHAT_TAB_ID
  }
  return { tabs: nextTabs, activeTabId: nextActive }
}

/** Bounded per-session tab map updater (prunes empty entries and enforces LRU cap). */
export function setBoundedSessionTabState(
  store: Record<string, SessionWorkspaceTabState>,
  sessionKey: string,
  nextState: SessionWorkspaceTabState,
  maxSessions = MAX_SESSION_TAB_STORES,
): Record<string, SessionWorkspaceTabState> {
  const prev = store[sessionKey]
  if (nextState.tabs.length === 0) {
    if (!prev) return store
    const copy = { ...store }
    delete copy[sessionKey]
    return copy
  }
  if (prev === nextState) return store
  const copy = { ...store }
  delete copy[sessionKey]
  copy[sessionKey] = nextState
  const keys = Object.keys(copy)
  if (keys.length > maxSessions) {
    for (let i = 0; i < keys.length - maxSessions; i++) {
      delete copy[keys[i]]
    }
  }
  return copy
}
