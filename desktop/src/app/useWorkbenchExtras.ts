import { useCallback, useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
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
import type { SplitPaneLayout } from './useSplitMonitor'

interface UseWorkbenchExtrasOptions {
  activeTab: NavTab
  activeSession: AcpSessionDetail | null
  activeSessionHostId: string
  activeSessionIdRef: MutableRefObject<string | null>
  activeSessionHostIdRef: MutableRefObject<string>
  panelCeiling: AcpPermissionMode
  acpSessions: AcpSessionSummary[]
  runningSessionIds: Set<string>
  remotePeers: RemotePeerSummary[]
  peerSessionsByHost: Record<string, AcpSessionSummary[]>
  peerRunningIdsByHost: Record<string, string[]>
  localSessionsLoadedRef: MutableRefObject<boolean>
  peerSessionsLoadedRef: MutableRefObject<Set<string>>
  loadedSessionsTick: number
  wikiHostId: string
  splitMonitor: {
    layout: SplitPaneLayout
    setLayout: (next: SplitPaneLayout) => void
    seedFromSessions: (candidates: Array<{ hostId: string; sessionId: string }>) => void
    pruneSlots: (validKeys: ReadonlySet<string>, hydratedHosts?: ReadonlySet<string>) => void
  }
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

  const handleToggleSplitMonitor = useCallback(() => {
    if (splitMonitor.layout > 1) {
      splitMonitor.setLayout(1)
      return
    }
    const candidates: Array<{ hostId: string; sessionId: string }> = []
    if (activeSession?.id) {
      candidates.push({ hostId: activeSessionHostId, sessionId: activeSession.id })
    }
    for (const sid of runningSessionIds) {
      candidates.push({ hostId: 'local', sessionId: sid })
    }
    for (const s of acpSessions) {
      if (!s.archived) candidates.push({ hostId: 'local', sessionId: s.id })
    }
    for (const peer of remotePeers) {
      if (!peer.online || peer.revoked) continue
      for (const sid of peerRunningIdsByHost[peer.hostId] ?? []) {
        candidates.push({ hostId: peer.hostId, sessionId: sid })
      }
      for (const s of peerSessionsByHost[peer.hostId] ?? []) {
        if (!s.archived) candidates.push({ hostId: peer.hostId, sessionId: s.id })
      }
    }
    splitMonitor.seedFromSessions(candidates)
    splitMonitor.setLayout(2)
    if (activeTab !== 'session') navigate('session')
  }, [
    acpSessions,
    activeSession?.id,
    activeSessionHostId,
    activeTab,
    navigate,
    peerRunningIdsByHost,
    peerSessionsByHost,
    remotePeers,
    runningSessionIds,
    splitMonitor,
  ])

  // Prune persisted Split Monitor slots ONLY for hosts whose full session list has successfully resolved!
  useEffect(() => {
    const loadedHosts = new Set<string>()
    const validKeys = new Set<string>()
    if (localSessionsLoadedRef.current) {
      loadedHosts.add('local')
      for (const s of acpSessions) {
        if (!s.archived) validKeys.add(`local:${s.id}`)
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
        if (!s.archived) validKeys.add(`${peer.hostId}:${s.id}`)
      }
    }
    if (loadedHosts.size === 0) return
    splitMonitor.pruneSlots(validKeys, loadedHosts)
  }, [acpSessions, loadedSessionsTick, localSessionsLoadedRef, peerSessionsByHost, peerSessionsLoadedRef, remotePeers, splitMonitor])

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
