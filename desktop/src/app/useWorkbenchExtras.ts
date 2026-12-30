import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { rpc } from '../lib/api'
import { notifyProjectChange } from '../lib/execution'
import { useDesktopI18n } from '../lib/i18n'
import type {
  AcpPermissionMode,
  AcpSessionDetail,
  AcpSessionSummary,
  ImportExternalSessionsResp,
  NavTab,
  RemotePeerSummary,
} from '../types'
import { selectSplitSyncCandidates, type useSplitMonitor } from './useSplitMonitor'
import {
  buildLiveTopologySnapshot,
  isHiddenMonitorSession,
} from '../features/sessions/split/live-topology-model.ts'

interface UseWorkbenchExtrasOptions {
  activeTab: NavTab
  activeSession: AcpSessionDetail | null
  activeSessionHostId: string
  activeSessionIdRef: MutableRefObject<string | null>
  activeSessionHostIdRef: MutableRefObject<string>
  panelCeiling: AcpPermissionMode
  acpSessions: AcpSessionSummary[]
  botSessionIds?: ReadonlySet<string>
  runningSessionIds: Set<string>
  remotePeers: RemotePeerSummary[]
  peerSessionsByHost: Record<string, AcpSessionSummary[]>
  peerRunningIdsByHost: Record<string, string[]>
  localSessionsLoadedRef: MutableRefObject<boolean>
  peerSessionsLoadedRef: MutableRefObject<Set<string>>
  loadedSessionsTick: number
  wikiHostId: string
  splitMonitor: Pick<ReturnType<typeof useSplitMonitor>, 'layout' | 'setLayout' | 'setViewMode' | 'syncSlotsFromLive' | 'pruneSlots'>
  setActiveSession: Dispatch<SetStateAction<AcpSessionDetail | null>>
  setSelectedProjectId: Dispatch<SetStateAction<string | null>>
  setPeerProjects: Dispatch<SetStateAction<Record<string, string | null>>>
  setDraftAcpPrompt: Dispatch<SetStateAction<string | undefined>>
  setRemoteProjectGitByScope: Dispatch<SetStateAction<Record<string, boolean>>>
  navigate: (tab: NavTab) => void
  openNewSessionStage: (targetHostId?: unknown) => void
  handleSelectAcpSession: (sessionId: string) => Promise<void>
  handleSendAcpPrompt: (text: string, opts: Record<string, never>) => Promise<boolean>
  refreshAcpSessionsList: () => Promise<void> | void
  refreshPeerSessions: (hostId: string) => Promise<void>
  refreshWorkbenchProjects: () => Promise<void> | void
  pushToast: (kind: 'success' | 'error' | 'info' | 'attention', title: string, detail?: string) => void
}

/**
 * Cohesive controller hook for Split Monitor seeding/pruning, Worktree removal sync,
 * Wiki distillation/ask handoffs, and External Session Import callbacks.
 */
export function useWorkbenchExtras({
  activeTab,
  activeSession,
  activeSessionHostId,
  activeSessionIdRef,
  activeSessionHostIdRef,
  panelCeiling,
  acpSessions,
  botSessionIds,
  runningSessionIds,
  remotePeers,
  peerSessionsByHost,
  peerRunningIdsByHost,
  localSessionsLoadedRef,
  peerSessionsLoadedRef,
  loadedSessionsTick,
  wikiHostId,
  splitMonitor,
  setActiveSession,
  setSelectedProjectId,
  setPeerProjects,
  setDraftAcpPrompt,
  setRemoteProjectGitByScope,
  navigate,
  openNewSessionStage,
  handleSelectAcpSession,
  handleSendAcpPrompt,
  refreshAcpSessionsList,
  refreshPeerSessions,
  refreshWorkbenchProjects,
  pushToast,
}: UseWorkbenchExtrasOptions) {
  const { isEn, t } = useDesktopI18n()

  const { layout, setLayout, setViewMode, syncSlotsFromLive, pruneSlots } = splitMonitor
  const open = layout > 1
  const wasMonitorOpenRef = useRef(false)

  const handleToggleSplitMonitor = useCallback(() => {
    if (open) {
      setLayout(1)
      return
    }
    setViewMode('topology')
    setLayout(2)
    if (activeTab !== 'session') navigate('session')
  }, [activeTab, navigate, open, setLayout, setViewMode])

  // Clear invalid pins before filling auto slots in the same render. Only prune hydrated hosts.
  useEffect(() => {
    const wasOpen = wasMonitorOpenRef.current
    wasMonitorOpenRef.current = open
    if (!open) return
    const loadedHosts = new Set<string>()
    const validKeys = new Set<string>()
    if (localSessionsLoadedRef.current) {
      loadedHosts.add('local')
      for (const s of acpSessions) {
        if (!isHiddenMonitorSession(s, botSessionIds)) validKeys.add(`local:${s.id}`)
      }
    }
    for (const peer of remotePeers) {
      if (peer.revoked) {
        loadedHosts.add(peer.hostId)
        continue
      }
      if (!peerSessionsLoadedRef.current.has(peer.hostId)) continue
      const list = peerSessionsByHost[peer.hostId]
      if (!list) continue
      loadedHosts.add(peer.hostId)
      for (const s of list) {
        if (!isHiddenMonitorSession(s)) validKeys.add(`${peer.hostId}:${s.id}`)
      }
    }
    if (loadedHosts.size) pruneSlots(validKeys, loadedHosts)

    // Refill on opening, restoring an open layout, and updates to live sessions.
    // Recent sessions can fill spare panes even if there is only one active session.
    const snapshot = buildLiveTopologySnapshot({
      localHost: null, localAgents: [], peerAgentsByHost: {}, isEn,
      localSessions: acpSessions, localRunningIds: runningSessionIds, botSessionIds,
      remotePeers, peerSessionsByHost, peerRunningIdsByHost,
      scope: 'recent', deviceFilter: 'all', agentFilter: 'all',
    })
    const { candidates, retainKeys } = selectSplitSyncCandidates(snapshot)
    const visibleCount = layout === 4 ? 4 : 2
    syncSlotsFromLive(candidates, !wasOpen && open, visibleCount, retainKeys)
  }, [
    acpSessions, botSessionIds, isEn, layout, loadedSessionsTick, localSessionsLoadedRef, open,
    peerRunningIdsByHost, peerSessionsByHost, peerSessionsLoadedRef, pruneSlots,
    remotePeers, runningSessionIds, syncSlotsFromLive,
  ])

  const handleActiveProjectGitChange = useCallback(
    (hostId: string, projectId: string | null, isGit: boolean) => {
      if (hostId === 'local') return
      const key = `${hostId}:${projectId ?? ''}`
      setRemoteProjectGitByScope((prev) => (prev[key] === isGit ? prev : { ...prev, [key]: isGit }))
    },
    [setRemoteProjectGitByScope],
  )

  const handleWorktreeRemoved = useCallback(
    (ctx: { hostId: string; sessionId: string | null; projectId: string; worktreePath: string }) => {
      const { hostId, sessionId, projectId, worktreePath } = ctx
      if (
        sessionId &&
        activeSessionHostIdRef.current === hostId &&
        activeSessionIdRef.current === sessionId
      ) {
        setActiveSession((prev) =>
          prev && prev.id === sessionId && prev.worktreePath === worktreePath
            ? { ...prev, worktreeRemoved: true }
            : prev,
        )
      }
      if (hostId === 'local') {
        void refreshAcpSessionsList()
        if (sessionId) {
          void rpc<{ session: AcpSessionDetail | null }>('acp.getSession', { sessionId })
            .then((res) => {
              if (
                res?.session &&
                activeSessionHostIdRef.current === 'local' &&
                activeSessionIdRef.current === sessionId
              ) {
                setActiveSession(res.session)
              }
            })
            .catch(() => {})
        }
      } else {
        void refreshPeerSessions(hostId)
        if (sessionId) {
          void rpc<{ session: AcpSessionDetail | null }>('peers.sessionDetail', { hostId, sessionId })
            .then((res) => {
              if (
                res?.session &&
                activeSessionHostIdRef.current === hostId &&
                activeSessionIdRef.current === sessionId
              ) {
                setActiveSession(res.session)
              }
            })
            .catch(() => {})
        }
      }
      if (projectId) notifyProjectChange(hostId, projectId)
    },
    [activeSessionHostIdRef, activeSessionIdRef, refreshAcpSessionsList, refreshPeerSessions, setActiveSession],
  )

  const handleDistillToWiki = useCallback(() => {
    if (!activeSession) return
    if (activeSession.permissionMode === 'readonly' || panelCeiling === 'readonly') {
      pushToast('info', t('只读会话无法直接写入知识库', 'Read-only sessions cannot write to Wiki'))
      return
    }
    const targetVault = activeSession.projectId ? `project:${activeSession.projectId}` : 'global'
    const prompt = isEn
      ? `Distill the key findings, architecture decisions, and reusable pitfalls from this session ("${activeSession.title}", sessionId=${activeSession.id}) into our shared Markdown Wiki by calling wiki_upsert(vault_id="${targetVault}", sources=["session:${activeSession.id}"], confirm=true). Cross-reference related pages with [[wikilinks]].`
      : `请将本次会话（「${activeSession.title}」，sessionId=${activeSession.id}）的核心结论、关键决策与可复用经验，调用 wiki_upsert(vault_id="${targetVault}", sources=["session:${activeSession.id}"], confirm=true) 整理沉淀到共享 Markdown 知识库，并用 [[双链]] 关联已有相关页面。`
    void handleSendAcpPrompt(prompt, {})
  }, [activeSession, handleSendAcpPrompt, isEn, panelCeiling, pushToast, t])

  const handleAskAgentFromWiki = useCallback(
    (prompt: string, projectId?: string | null, targetHostId?: string) => {
      const host = targetHostId || wikiHostId
      openNewSessionStage(host)
      if (projectId) {
        if (host === 'local') setSelectedProjectId(projectId)
        else setPeerProjects((prev) => ({ ...prev, [host]: projectId }))
      }
      setDraftAcpPrompt(prompt)
    },
    [openNewSessionStage, setDraftAcpPrompt, setPeerProjects, setSelectedProjectId, wikiHostId],
  )

  const handleImportedExternalSessions = useCallback(
    (resp: ImportExternalSessionsResp) => {
      void refreshAcpSessionsList()
      void refreshWorkbenchProjects()
      if (resp.importedSessionIds.length > 0) {
        void handleSelectAcpSession(resp.importedSessionIds[0])
      }
    },
    [handleSelectAcpSession, refreshAcpSessionsList, refreshWorkbenchProjects],
  )

  return {
    handleToggleSplitMonitor,
    handleActiveProjectGitChange,
    handleWorktreeRemoved,
    handleDistillToWiki,
    handleAskAgentFromWiki,
    handleImportedExternalSessions,
  }
}
