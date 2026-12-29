import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ExternalLink,
  Eye,
  EyeOff,
  Laptop,
  Loader2,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Share2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AgentMark } from '../../components/AgentMark'
import type { ConfirmRequest } from '../../components/ConfirmModal'
import { OsGlyph } from '../../components/OsGlyph'
import { BridgeError, openExternalUrl, rpc, subscribeEvents } from '../../lib/api'
import { workspaceRpc } from '../../lib/execution'
import { useDesktopI18n } from '../../lib/i18n'
import type {
  AcpAgentInfo,
  GoogleServiceId,
  GoogleStatus,
  McpAuthMode,
  McpHealth,
  McpInstanceView,
  McpOAuthStartResult,
  McpPolicyPatch,
  McpPreview,
  McpRuntimeSnapshot,
  McpScope,
  McpSnapshot,
  McpSyncPeerResult,
  McpTemplate,
  RemotePeerSummary,
  WorkbenchProject,
} from '../../types'
import { McpAddDialog } from './McpAddDialog'
import { McpDetailView, type McpDetailFocusIntent } from './McpDetailView'
import { McpDiscoverView } from './McpDiscoverView'
import { McpSyncModal, type McpSyncTargetHost } from './McpSyncModal'
import { McpAgentSharePill, McpInkSwitch } from './mcp-controls'
import {
  computeAgentPickerPatch,
  formatItemSubtitle,
  formatMcpAgentName,
  formatQuietRowStatus,
  getEffectiveAgentInfo,
  getMcpFilterCounts,
  getNativeSourceAgentIds,
  mcpBrandVisual,
  needsAttention,
  sortMcpItemsStably,
} from './mcp-helpers'

type McpSubTab = 'installed' | 'discover'
type InstalledFilter = 'all' | 'active' | 'from_agents' | 'attention'

interface McpCenterViewProps {
  agents?: AcpAgentInfo[]
  projects?: WorkbenchProject[]
  peers?: RemotePeerSummary[]
  localPlatform?: string
  onOpenWorkspaceApp?: (appId: string) => void
  onOpenMarketplace?: () => void
  onRequestConfirm?: (req: ConfirmRequest) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const EMPTY_SNAPSHOT: McpSnapshot = {
  schemaVersion: 2,
  hostId: 'local',
  revision: 0,
  summary: { total: 0, hidden: 0, enabled: 0, pending: 0 },
  items: [],
  catalog: [],
  agentCapabilities: [],
  sourceErrors: [],
  migration: { version: 2, legacyIds: {}, pending: [] },
}

function makeClientRequestId(): string {
  const bytes = new Uint8Array(8)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return `mcp_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

export function McpCenterView({
  agents = [],
  projects = [],
  peers = [],
  localPlatform = 'darwin',
  onOpenWorkspaceApp,
  onOpenMarketplace,
  onRequestConfirm,
  onToast,
}: McpCenterViewProps) {
  const { t, isEn } = useDesktopI18n()
  const [hostId, setHostId] = useState<string>('local')
  const [subTab, setSubTab] = useState<McpSubTab>('installed')
  const [listFilter, setListFilter] = useState<InstalledFilter>('all')
  const [includeHidden, setIncludeHidden] = useState(false)
  const [query, setQuery] = useState('')

  const [snapshot, setSnapshot] = useState<McpSnapshot>(EMPTY_SNAPSHOT)
  const [runtimeSnap, setRuntimeSnap] = useState<McpRuntimeSnapshot | null>(null)
  const [relinkDrafts, setRelinkDrafts] = useState<Record<string, string>>({})
  const [hostProjects, setHostProjects] = useState<Array<Pick<WorkbenchProject, 'id' | 'name'>>>(projects)
  const [hostAgents, setHostAgents] = useState<AcpAgentInfo[]>(agents)
  const [google, setGoogle] = useState<GoogleStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [checkingId, setCheckingId] = useState<string | null>(null)
  const [oauthBusyId, setOauthBusyId] = useState<string | null>(null)
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null)
  const [focusIntent, setFocusIntent] = useState<McpDetailFocusIntent | null>(null)
  const [addDialogState, setAddDialogState] = useState<{ open: boolean; mode: 'remote' | 'manual' | 'paste' }>({
    open: false,
    mode: 'remote',
  })
  const [syncModalState, setSyncModalState] = useState<{
    open: boolean
    item: McpInstanceView | null
    syncing: boolean
    oauthBusyHostId: string | null
    results: McpSyncPeerResult[] | null
  }>({
    open: false,
    item: null,
    syncing: false,
    oauthBusyHostId: null,
    results: null,
  })
  const [showRuntimeModal, setShowRuntimeModal] = useState(false)

  const hostRef = useRef(hostId)
  hostRef.current = hostId
  const includeHiddenRef = useRef(includeHidden)
  includeHiddenRef.current = includeHidden
  const snapshotSeqRef = useRef(0)
  const focusSeqRef = useRef(0)
  const pendingSelectAfterSwitchRef = useRef<string | null>(null)

  const onlinePeers = useMemo(() => peers.filter((p) => !p.revoked && p.online), [peers])
  const isRemoteHost = hostId !== 'local'

  const triggerFocusIntent = useCallback((instanceId: string, action: 'credentials' | 'custom_oauth') => {
    setSelectedInstanceId(instanceId)
    setFocusIntent({ instanceId, action, seq: ++focusSeqRef.current })
  }, [])

  const resetHostOverlayState = useCallback(() => {
    setSelectedInstanceId(null)
    setFocusIntent(null)
    setAddDialogState((prev) => (prev.open ? { ...prev, open: false } : prev))
    setSyncModalState((prev) =>
      prev.open ? { open: false, item: null, syncing: false, oauthBusyHostId: null, results: null } : prev,
    )
    setShowRuntimeModal(false)
    setRelinkDrafts({})
  }, [])

  const switchHost = useCallback(
    (nextHostId: string, selectInstanceAfterLoad?: string | null) => {
      if (nextHostId === hostRef.current) {
        if (selectInstanceAfterLoad) {
          setSubTab('installed')
          setSelectedInstanceId(selectInstanceAfterLoad)
        }
        return
      }
      pendingSelectAfterSwitchRef.current = selectInstanceAfterLoad || null
      resetHostOverlayState()
      // P1-09: Immediately clear previous host snapshot so stale actions cannot target the wrong host
      setSnapshot(EMPTY_SNAPSHOT)
      setRuntimeSnap(null)
      setGoogle(null)
      setLoadError(null)
      setLoading(true)
      setHostId(nextHostId)
    },
    [resetHostOverlayState],
  )

  useEffect(() => {
    if (hostId === 'local') {
      setHostProjects(projects)
      setHostAgents(agents)
    }
  }, [agents, hostId, projects])

  // P1-09: If the active remote host disconnects, close open modals/forms and notify instead of silently targeting local
  useEffect(() => {
    if (hostId !== 'local' && !onlinePeers.some((p) => p.hostId === hostId)) {
      resetHostOverlayState()
      setSnapshot(EMPTY_SNAPSHOT)
      setRuntimeSnap(null)
      setGoogle(null)
      setHostId('local')
      onToast('info', t('远程设备已离线，已切回本机', 'Remote device went offline — switched back to this device'))
    }
  }, [hostId, onToast, onlinePeers, resetHostOverlayState, t])

  // P2-04: Escape closes only the topmost overlay
  useEffect(() => {
    if (!showRuntimeModal) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        setShowRuntimeModal(false)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [showRuntimeModal])

  useEffect(() => {
    if (!selectedInstanceId) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !addDialogState.open && !syncModalState.open && !showRuntimeModal) {
        setSelectedInstanceId(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [addDialogState.open, selectedInstanceId, showRuntimeModal, syncModalState.open])

  const loadSnapshot = useCallback(
    async (forceRefresh = false, targetHost = hostRef.current, showHidden = includeHiddenRef.current) => {
      const seq = ++snapshotSeqRef.current
      setLoading(true)
      setLoadError(null)
      try {
        const method = forceRefresh ? 'mcp.refresh' : 'mcp.list'
        const tasks: Array<Promise<unknown>> = [
          workspaceRpc<McpSnapshot>(targetHost, method, { includeHidden: showHidden }),
          workspaceRpc<McpRuntimeSnapshot>(targetHost, 'mcp.runtime', {}).catch(() => null),
          rpc<{ google: GoogleStatus }>('google.status', targetHost === 'local' ? {} : { hostId: targetHost }).catch(
            () => null,
          ),
        ]
        if (targetHost !== 'local') {
          tasks.push(
            workspaceRpc<{ projects?: Array<Pick<WorkbenchProject, 'id' | 'name'>> }>(targetHost, 'projects.list', {}).catch(() => null),
            rpc<{ agents?: AcpAgentInfo[] }>('peers.agents', { hostId: targetHost }).catch(() => null),
          )
        }
        const results = await Promise.all(tasks)
        if (hostRef.current !== targetHost || snapshotSeqRef.current !== seq) return
        const snapRes = results[0] as McpSnapshot
        const rtRes = results[1] as McpRuntimeSnapshot | null
        const gRes = results[2] as { google: GoogleStatus } | null
        if (snapRes && Array.isArray(snapRes.items)) {
          setSnapshot(snapRes)
          if (pendingSelectAfterSwitchRef.current) {
            const want = pendingSelectAfterSwitchRef.current
            pendingSelectAfterSwitchRef.current = null
            if (snapRes.items.some((i) => i.id === want)) {
              setSubTab('installed')
              setSelectedInstanceId(want)
            }
          }
        }
        setRuntimeSnap(rtRes && rtRes.hub ? rtRes : null)
        setGoogle(gRes?.google || null)
        if (targetHost !== 'local') {
          const pRes = results[3] as { projects?: Array<Pick<WorkbenchProject, 'id' | 'name'>> } | null
          const aRes = results[4] as { agents?: AcpAgentInfo[] } | null
          setHostProjects(pRes?.projects || [])
          setHostAgents(aRes?.agents || [])
        }
      } catch (err) {
        if (hostRef.current !== targetHost || snapshotSeqRef.current !== seq) return
        const msg = err instanceof Error ? err.message : String(err)
        setLoadError(msg)
      } finally {
        if (hostRef.current === targetHost && snapshotSeqRef.current === seq) {
          setLoading(false)
        }
      }
    },
    [],
  )

  useEffect(() => {
    void loadSnapshot(false, hostId, includeHidden)
  }, [hostId, includeHidden, loadSnapshot])

  useEffect(() => {
    return subscribeEvents(
      (ev) => {
        const raw = ev as {
          channel?: string
          hostId?: string
          event?: { channel?: string; hostId?: string; google?: GoogleStatus }
          google?: GoogleStatus
        }
        if (raw.channel === 'mcp:changed' && hostRef.current === 'local') {
          void loadSnapshot(false, 'local', includeHiddenRef.current)
        } else if (
          raw.channel === 'peer:event' &&
          raw.hostId === hostRef.current &&
          raw.event?.channel === 'mcp:changed'
        ) {
          void loadSnapshot(false, hostRef.current, includeHiddenRef.current)
        } else if (raw.channel === 'google:updated' && raw.google) {
          const evHost = raw.hostId || 'local'
          if (hostRef.current === evHost) setGoogle(raw.google)
        } else if (
          raw.channel === 'peer:event' &&
          raw.hostId === hostRef.current &&
          raw.event?.channel === 'google:updated' &&
          raw.event.google
        ) {
          setGoogle(raw.event.google)
        }
      },
      () => {},
    )
  }, [loadSnapshot])

  const handleMutationError = useCallback(
    (title: string, err: unknown, targetHost = hostRef.current) => {
      if (hostRef.current !== targetHost) return
      if (err instanceof BridgeError && err.code === 'REVISION_CONFLICT') {
        onToast('info', t('配置已在其他位置更新，已自动刷新', 'Configuration changed elsewhere — refreshed'))
        void loadSnapshot(true, targetHost)
        return
      }
      onToast('error', title, err instanceof Error ? err.message : String(err))
    },
    [loadSnapshot, onToast, t],
  )

  const upsertLocalItem = useCallback((updated: McpInstanceView, targetHost: string) => {
    if (hostRef.current !== targetHost) return
    setSnapshot((prev) => {
      const idx = prev.items.findIndex((i) => i.id === updated.id)
      const nextItems =
        idx >= 0 ? prev.items.map((i, k) => (k === idx ? updated : i)) : [updated, ...prev.items]
      return { ...prev, items: nextItems }
    })
  }, [])

  const installedAgents = useMemo(() => hostAgents.filter((a) => a.installed), [hostAgents])
  const allInstalledAgentIds = useMemo(() => installedAgents.map((a) => a.id), [installedAgents])

  const handleUpdatePolicy = useCallback(
    async (instanceId: string, patch: McpPolicyPatch, expectedRevision: number) => {
      const targetHost = hostRef.current
      setBusyId(instanceId)
      try {
        const updated = await workspaceRpc<McpInstanceView>(targetHost, 'mcp.updatePolicy', {
          instanceId,
          patch,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        upsertLocalItem(updated, targetHost)
      } catch (err) {
        handleMutationError(t('更新策略失败', 'Failed to update policy'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [handleMutationError, t, upsertLocalItem],
  )

  const handleSetEnabled = useCallback(
    async (instanceId: string, enabled: boolean, expectedRevision: number) => {
      const targetHost = hostRef.current
      setBusyId(instanceId)
      try {
        const updated = await workspaceRpc<McpInstanceView>(targetHost, 'mcp.setEnabled', {
          instanceId,
          enabled,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        upsertLocalItem(updated, targetHost)
      } catch (err) {
        handleMutationError(t('切换状态失败', 'Failed to toggle MCP'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [handleMutationError, t, upsertLocalItem],
  )

  // P1-07: Atomically set BOTH shareWithOtherAgents: true AND agents: { mode: 'all' }
  const handleShareAllInstance = useCallback(
    async (target: McpInstanceView) => {
      const targetHost = hostRef.current
      setBusyId(target.id)
      try {
        const patch = computeAgentPickerPatch(target, allInstalledAgentIds, { type: 'all' })
        const updated = await workspaceRpc<McpInstanceView>(targetHost, 'mcp.updatePolicy', {
          instanceId: target.id,
          patch,
          expectedRevision: target.policy.revision,
          clientRequestId: makeClientRequestId(),
        })
        upsertLocalItem(updated, targetHost)
        if (hostRef.current === targetHost) {
          onToast('success', t('已共享给全部智能体', 'Shared across all agents'))
        }
      } catch (err) {
        handleMutationError(t('更新共享状态失败', 'Failed to update sharing'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [allInstalledAgentIds, handleMutationError, onToast, t, upsertLocalItem],
  )

  const handleShareAllFromAgents = useCallback(
    async (targets: McpInstanceView[]) => {
      if (targets.length === 0) return
      const targetHost = hostRef.current
      setBusyId('share_all')
      try {
        let count = 0
        for (const target of targets) {
          if (hostRef.current !== targetHost) return
          const patch = computeAgentPickerPatch(target, allInstalledAgentIds, { type: 'all' })
          const updated = await workspaceRpc<McpInstanceView>(targetHost, 'mcp.updatePolicy', {
            instanceId: target.id,
            patch,
            expectedRevision: target.policy.revision,
            clientRequestId: makeClientRequestId(),
          })
          upsertLocalItem(updated, targetHost)
          count++
        }
        if (hostRef.current === targetHost) {
          onToast('success', t(`已将 ${count} 个 MCP 共享给全部智能体`, `Shared ${count} MCP server(s) across all agents`))
        }
      } catch (err) {
        handleMutationError(t('批量共享失败', 'Failed to share all servers'), err, targetHost)
        if (hostRef.current === targetHost) void loadSnapshot(true, targetHost)
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [allInstalledAgentIds, handleMutationError, loadSnapshot, onToast, t, upsertLocalItem],
  )

  // Local + Remote OAuth Start (always routed via local desktop bridge so loopback callback works for remote peers)
  const handleStartOAuth = useCallback(
    async (
      instanceId: string,
      opts?: { clientId?: string; clientSecret?: string; clearCustomClient?: boolean; force?: boolean; expectedRevision?: number },
    ) => {
      const targetHost = hostRef.current
      setOauthBusyId(instanceId)
      try {
        const res = await rpc<McpOAuthStartResult>('mcp.oauthStart', {
          ...(targetHost !== 'local' ? { hostId: targetHost } : {}),
          instanceId,
          ...opts,
          clientRequestId: makeClientRequestId(),
        })
        if (res.status === 'redirect' && res.url) {
          openExternalUrl(res.url)
          if (hostRef.current === targetHost) {
            onToast(
              'info',
              targetHost !== 'local'
                ? t('已打开本机浏览器代办远程授权，完成后令牌将自动保存在目标主机', 'Opened browser for remote OAuth — tokens will be saved on the target host')
                : t('已打开浏览器授权页，完成后将自动同步', 'Opened browser for OAuth — status updates automatically'),
            )
          }
        } else if (res.status === 'authorized') {
          if (hostRef.current === targetHost) {
            onToast('success', t('OAuth 授权有效，已连接', 'OAuth authorized and connected'))
          }
        } else if (hostRef.current === targetHost) {
          onToast('success', t('该服务无需额外登录，已连接', 'No additional login required — connected'))
        }
        if (hostRef.current === targetHost) await loadSnapshot(false, targetHost)
      } catch (err) {
        if (hostRef.current === targetHost && err instanceof BridgeError && err.code === 'MCP_OAUTH_DCR_REQUIRED') {
          triggerFocusIntent(instanceId, 'custom_oauth')
        }
        handleMutationError(t('发起 OAuth 授权失败', 'Failed to start OAuth sign-in'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setOauthBusyId(null)
      }
    },
    [handleMutationError, loadSnapshot, onToast, t, triggerFocusIntent],
  )

  // P2-02: Fetch active OAuth authorization URL on demand from local-only RPC instead of persisting it in snapshots
  const handleReopenOAuthUrl = useCallback(
    async (instanceId: string) => {
      const targetHost = hostRef.current
      try {
        const res = await rpc<{ url: string | null }>('mcp.oauthUrl', {
          ...(targetHost !== 'local' ? { hostId: targetHost } : {}),
          instanceId,
        })
        if (res?.url) {
          openExternalUrl(res.url)
        } else if (hostRef.current === targetHost) {
          onToast('info', t('当前授权链接已失效，请重新点击授权登录', 'Authorization link expired — please start sign-in again'))
          void loadSnapshot(false, targetHost)
        }
      } catch (err) {
        handleMutationError(t('获取授权页链接失败', 'Could not re-open authorization page'), err, targetHost)
      }
    },
    [handleMutationError, loadSnapshot, onToast, t],
  )

  const handleCancelOAuth = useCallback(
    async (instanceId: string, flowId?: string | null) => {
      const targetHost = hostRef.current
      setOauthBusyId(instanceId)
      try {
        await rpc('mcp.oauthCancel', {
          ...(targetHost !== 'local' ? { hostId: targetHost } : {}),
          instanceId,
          ...(flowId ? { flowId } : {}),
          clientRequestId: makeClientRequestId(),
        })
        if (hostRef.current === targetHost) await loadSnapshot(false, targetHost)
      } catch (err) {
        handleMutationError(t('取消授权失败', 'Failed to cancel sign-in'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setOauthBusyId(null)
      }
    },
    [handleMutationError, loadSnapshot, t],
  )

  const handleSignOutOAuth = useCallback(
    async (instanceId: string, expectedRevision?: number) => {
      const targetHost = hostRef.current
      setOauthBusyId(instanceId)
      try {
        await rpc('mcp.oauthSignOut', {
          ...(targetHost !== 'local' ? { hostId: targetHost } : {}),
          instanceId,
          ...(typeof expectedRevision === 'number' ? { expectedRevision } : {}),
          clientRequestId: makeClientRequestId(),
        })
        if (hostRef.current === targetHost) {
          await loadSnapshot(false, targetHost)
          onToast(
            'info',
            targetHost !== 'local'
              ? t('已断开目标主机的 OAuth 授权并清理令牌', 'Disconnected OAuth and removed tokens on target host')
              : t('已断开 OAuth 授权并清理本机令牌', 'Disconnected OAuth and removed local tokens'),
          )
        }
      } catch (err) {
        handleMutationError(t('断开授权失败', 'Failed to disconnect OAuth'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setOauthBusyId(null)
      }
    },
    [handleMutationError, loadSnapshot, onToast, t],
  )

  // P1-11: Return boolean so McpDetailView clears drafts ONLY when backend save succeeds
  const handleSetSecret = useCallback(
    async (
      instanceId: string,
      key: string,
      value: string,
      target: 'env' | 'headers',
      expectedRevision: number,
    ): Promise<boolean> => {
      const targetHost = hostRef.current
      setBusyId(instanceId)
      try {
        const updated = await workspaceRpc<McpInstanceView>(targetHost, 'mcp.setSecret', {
          instanceId,
          key,
          value,
          target,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        upsertLocalItem(updated, targetHost)
        if (hostRef.current === targetHost) {
          onToast(
            'success',
            targetHost !== 'local'
              ? t(`已保存 ${key}（目标主机 0600）`, `Saved ${key} on target host (mode 0600)`)
              : t(`已保存 ${key}（本机 0600）`, `Saved ${key} locally (mode 0600)`),
          )
        }
        return true
      } catch (err) {
        handleMutationError(t('保存密钥失败', 'Failed to save secret'), err, targetHost)
        return false
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [handleMutationError, onToast, t, upsertLocalItem],
  )

  const handleCheck = useCallback(
    async (instanceId: string) => {
      const targetHost = hostRef.current
      setCheckingId(instanceId)
      try {
        const res = await workspaceRpc<McpHealth>(targetHost, 'mcp.check', {
          instanceId,
          clientRequestId: makeClientRequestId(),
        })
        if (hostRef.current !== targetHost) return
        await loadSnapshot(false, targetHost)
        if (hostRef.current !== targetHost) return
        if (res.status === 'connected') {
          onToast('success', t(`连接正常 · 发现 ${res.tools.length} 个工具`, `Connected · ${res.tools.length} tools`))
        } else {
          onToast('info', res.error || t('检测完成，请查看右侧详情', 'Check completed — review inspector'))
        }
      } catch (err) {
        handleMutationError(t('检测连接失败', 'Connection check failed'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setCheckingId(null)
      }
    },
    [handleMutationError, loadSnapshot, onToast, t],
  )

  const handleForget = useCallback(
    async (instanceId: string, expectedRevision: number) => {
      const targetHost = hostRef.current
      setBusyId(instanceId)
      try {
        await workspaceRpc<McpInstanceView>(targetHost, 'mcp.forget', {
          instanceId,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        if (hostRef.current !== targetHost) return
        if (!includeHiddenRef.current && selectedInstanceId === instanceId) {
          setSelectedInstanceId(null)
        }
        await loadSnapshot(false, targetHost)
        if (hostRef.current === targetHost) {
          onToast('info', t('已从列表隐藏（不影响原 Agent 配置）', 'Hidden from list (native agent config untouched)'))
        }
      } catch (err) {
        handleMutationError(t('隐藏失败', 'Failed to hide'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [handleMutationError, loadSnapshot, onToast, selectedInstanceId, t],
  )

  const handleUnhide = useCallback(
    async (instanceId: string, expectedRevision: number) => {
      const targetHost = hostRef.current
      setBusyId(instanceId)
      try {
        const updated = await workspaceRpc<McpInstanceView>(targetHost, 'mcp.unhide', {
          instanceId,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        upsertLocalItem(updated, targetHost)
        if (hostRef.current === targetHost) {
          onToast('success', t('已恢复显示', 'Restored to list'))
        }
      } catch (err) {
        handleMutationError(t('恢复失败', 'Failed to restore'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [handleMutationError, onToast, t, upsertLocalItem],
  )

  const doRemove = useCallback(
    async (item: McpInstanceView) => {
      const targetHost = hostRef.current
      setBusyId(item.id)
      try {
        await workspaceRpc<{ ok: true }>(targetHost, 'mcp.remove', {
          instanceId: item.id,
          expectedRevision: item.policy.revision,
          clientRequestId: makeClientRequestId(),
        })
        if (hostRef.current !== targetHost) return
        if (selectedInstanceId === item.id) setSelectedInstanceId(null)
        await loadSnapshot(false, targetHost)
        if (hostRef.current === targetHost) {
          onToast('info', t(`已删除「${item.name}」`, `Deleted "${item.name}"`))
        }
      } catch (err) {
        handleMutationError(t('删除失败', 'Failed to delete'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [handleMutationError, loadSnapshot, onToast, selectedInstanceId, t],
  )

  const handleRemove = useCallback(
    async (item: McpInstanceView) => {
      if (onRequestConfirm) {
        onRequestConfirm({
          title: t(`删除 MCP「${item.name}」`, `Delete MCP "${item.name}"`),
          description: t('将删除 hsocial 托管的配置、本地密钥与 OAuth 令牌，此操作不可恢复。', 'Deletes this hsocial-managed configuration, stored secrets, and OAuth tokens.'),
          danger: true,
          confirmLabel: t('删除', 'Delete'),
          onConfirm: () => doRemove(item),
        })
        return
      }
      await doRemove(item)
    },
    [doRemove, onRequestConfirm, t],
  )

  const handlePreviewAdd = useCallback(
    (input: {
      rawInput: string
      name?: string
      description?: string
      env?: Record<string, string>
      headers?: Record<string, string>
      authMode?: McpAuthMode
      expectedTransport?: 'http' | 'stdio'
    }) => workspaceRpc<McpPreview>(hostRef.current, 'mcp.previewAdd', input),
    [],
  )

  const handleConfirmCustomAdd = useCallback(
    async (input: {
      rawInput: string
      name?: string
      description?: string
      env?: Record<string, string>
      headers?: Record<string, string>
      authMode?: McpAuthMode
      expectedTransport?: 'http' | 'stdio'
      agents?: McpScope
      forceNew?: boolean
      confirm?: boolean
      startOAuth?: boolean
      oauthClient?: { clientId: string; clientSecret?: string }
    }) => {
      const targetHost = hostRef.current
      const { startOAuth, oauthClient, ...rpcPayload } = input
      try {
        const res = await workspaceRpc<{ item: McpInstanceView }>(targetHost, 'mcp.add', {
          ...rpcPayload,
          clientRequestId: makeClientRequestId(),
        })
        if (hostRef.current !== targetHost) return res.item
        await loadSnapshot(false, targetHost)
        if (hostRef.current !== targetHost) return res.item
        setSubTab('installed')
        setListFilter('all')
        setSelectedInstanceId(res.item.id)
        if (startOAuth && res.item.actions.canOAuth) {
          void handleStartOAuth(res.item.id, { ...oauthClient, expectedRevision: res.item.policy.revision })
        } else {
          onToast('success', t(`已添加 ${res.item.name}`, `Added ${res.item.name}`))
        }
        return res.item
      } catch (err) {
        handleMutationError(t('添加 MCP 失败', 'Failed to add MCP'), err, targetHost)
        return null
      }
    },
    [handleMutationError, handleStartOAuth, loadSnapshot, onToast, t],
  )

  const doAddTemplate = useCallback(
    async (
      tpl: McpTemplate,
      opts?: { env?: Record<string, string>; agents?: McpScope; forceNew?: boolean; startOAuth?: boolean },
    ) => {
      const targetHost = hostRef.current
      setBusyId(`tpl:${tpl.id}`)
      try {
        const res = await workspaceRpc<{ item: McpInstanceView }>(targetHost, 'mcp.add', {
          catalogId: tpl.id,
          ...(opts?.env && Object.keys(opts.env).length > 0 ? { env: opts.env } : {}),
          ...(opts?.agents ? { agents: opts.agents } : {}),
          ...(opts?.forceNew ? { forceNew: true } : {}),
          confirm: true,
          clientRequestId: makeClientRequestId(),
        })
        if (hostRef.current !== targetHost) return
        await loadSnapshot(false, targetHost)
        if (hostRef.current !== targetHost) return
        setSubTab('installed')
        setListFilter('all')
        setSelectedInstanceId(res.item.id)
        if (opts?.startOAuth && res.item.actions.canOAuth) {
          await handleStartOAuth(res.item.id, { expectedRevision: res.item.policy.revision })
        } else {
          onToast('success', t(`已添加 ${tpl.name}`, `Added ${tpl.enName}`))
        }
      } catch (err) {
        handleMutationError(t(`添加 ${tpl.name} 失败`, `Failed to add ${tpl.enName}`), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [handleMutationError, handleStartOAuth, loadSnapshot, onToast, t],
  )

  // P0-07: Require explicit confirmation before installing non-trusted community/marketplace templates
  const handleAddTemplate = useCallback(
    async (
      tpl: McpTemplate,
      opts?: { env?: Record<string, string>; agents?: McpScope; forceNew?: boolean; startOAuth?: boolean },
    ) => {
      if (!tpl.trusted && onRequestConfirm) {
        onRequestConfirm({
          title: t(`添加第三方服务「${tpl.name}」？`, `Add third-party server "${tpl.enName}"?`),
          description: t(
            `此服务来自社区或第三方市场（${tpl.author}），并非内置验签官方目录。确认后将在当前主机安装并启用。`,
            `This server comes from a community/marketplace source (${tpl.author}), outside the built-in official catalog. Confirm to install.`,
          ),
          confirmLabel: t('确认添加', 'Confirm & Add'),
          onConfirm: () => doAddTemplate(tpl, opts),
        })
        return
      }
      await doAddTemplate(tpl, opts)
    },
    [doAddTemplate, onRequestConfirm, t],
  )

  const itemById = useMemo(() => new Map(snapshot.items.map((i) => [i.id, i])), [snapshot.items])

  const handleConfirmMigration = useCallback(
    async (legacyId: string, decision: 'share' | 'keep_native' | 'relink' | 'dismiss', instanceId?: string) => {
      const targetHost = hostRef.current
      setBusyId(`mig:${legacyId}`)
      try {
        const linked = instanceId ? itemById.get(instanceId) : null
        await workspaceRpc(targetHost, 'mcp.confirmMigration', {
          legacyId,
          decision,
          ...(instanceId ? { instanceId } : {}),
          ...(linked ? { expectedRevision: linked.policy.revision } : {}),
          clientRequestId: makeClientRequestId(),
        })
        if (hostRef.current === targetHost) await loadSnapshot(false, targetHost)
      } catch (err) {
        handleMutationError(t('迁移确认失败', 'Migration confirmation failed'), err, targetHost)
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [handleMutationError, itemById, loadSnapshot, t],
  )

  // Google Suite RPCs (Local AND Remote hosts)
  const handleGoogleSignIn = useCallback(
    async (serviceIds?: GoogleServiceId[]) => {
      const targetHost = hostRef.current
      setBusyId('google')
      try {
        const res = await rpc<{ url?: string; google?: GoogleStatus }>('google.signIn', {
          ...(targetHost !== 'local' ? { hostId: targetHost } : {}),
          ...(serviceIds && serviceIds.length > 0 ? { serviceIds } : {}),
        })
        if (res.url) {
          openExternalUrl(res.url)
          if (hostRef.current === targetHost && targetHost !== 'local') {
            onToast('info', t('已打开本机浏览器为远程主机代办 Google 授权', 'Opened browser to authorize Google for remote host'))
          }
        }
        if (res.google && hostRef.current === targetHost) {
          setGoogle(res.google)
        }
      } catch (err) {
        if (hostRef.current === targetHost) {
          onToast('error', t('打不开 Google 登录', 'Could not open Google sign-in'), err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [onToast, t],
  )

  const handleGoogleSetServices = useCallback(
    async (serviceIds: GoogleServiceId[]) => {
      const targetHost = hostRef.current
      setBusyId('google')
      try {
        const res = await rpc<{ google: GoogleStatus }>('google.setServices', {
          ...(targetHost !== 'local' ? { hostId: targetHost } : {}),
          serviceIds,
        })
        if (hostRef.current === targetHost && res?.google) {
          setGoogle(res.google)
        }
      } catch (err) {
        if (hostRef.current === targetHost) {
          onToast('error', t('更新 Google 服务列表失败', 'Could not update Google services'), err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (hostRef.current === targetHost) setBusyId(null)
      }
    },
    [onToast, t],
  )

  const handleGoogleSignOut = useCallback(async () => {
    const targetHost = hostRef.current
    setBusyId('google')
    try {
      const res = await rpc<{ google: GoogleStatus }>(
        'google.signOut',
        targetHost !== 'local' ? { hostId: targetHost } : {},
      )
      if (hostRef.current === targetHost && res?.google) {
        setGoogle(res.google)
      }
    } catch (err) {
      if (hostRef.current === targetHost) {
        onToast('error', t('退出 Google 失败', 'Could not sign out'), err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (hostRef.current === targetHost) setBusyId(null)
    }
  }, [onToast, t])

  // Cross-Device Sync Modal Actions
  const hostOptions = useMemo(
    () => [
      { hostId: 'local', name: t('本机', 'This device'), platform: localPlatform, headless: false, transport: null as string | null },
      ...onlinePeers.map((p) => ({
        hostId: p.hostId,
        name: p.name,
        platform: p.platform,
        headless: Boolean(p.headless),
        transport: p.transport || null,
      })),
    ],
    [localPlatform, onlinePeers, t],
  )

  const currentHostName = useMemo(
    () => hostOptions.find((h) => h.hostId === hostId)?.name || hostId,
    [hostId, hostOptions],
  )

  const syncTargets = useMemo<McpSyncTargetHost[]>(
    () => hostOptions.filter((h) => h.hostId !== hostId),
    [hostId, hostOptions],
  )

  const canSyncToDevices = syncTargets.length > 0

  const openSyncModal = useCallback((item: McpInstanceView) => {
    setSyncModalState({
      open: true,
      item,
      syncing: false,
      oauthBusyHostId: null,
      results: null,
    })
  }, [])

  const handleSyncToPeers = useCallback(
    async (opts: { targetHostIds: string[]; includePolicy: boolean; includeDisabledTools: boolean }) => {
      const targetItem = syncModalState.item
      if (!targetItem) return
      const sourceHost = hostRef.current
      setSyncModalState((prev) => ({ ...prev, syncing: true }))
      try {
        const res = await rpc<{ results: McpSyncPeerResult[] }>('mcp.syncToPeers', {
          instanceId: targetItem.id,
          sourceHostId: sourceHost,
          targetHostIds: opts.targetHostIds,
          includePolicy: opts.includePolicy,
          includeDisabledTools: opts.includeDisabledTools,
          clientRequestId: makeClientRequestId(),
        })
        if (hostRef.current !== sourceHost) return
        const results = Array.isArray(res?.results) ? res.results : []
        setSyncModalState((prev) => ({ ...prev, syncing: false, results }))
        const okCount = results.filter((r) => r.ok).length
        if (okCount > 0) {
          onToast('success', t(`已同步到 ${okCount}/${results.length} 台设备`, `Synced to ${okCount}/${results.length} device(s)`))
        }
      } catch (err) {
        if (hostRef.current !== sourceHost) return
        setSyncModalState((prev) => ({ ...prev, syncing: false }))
        onToast('error', t('跨设备同步失败', 'Device sync failed'), err instanceof Error ? err.message : String(err))
      }
    },
    [onToast, syncModalState.item, t],
  )

  const handleSyncModalRemoteOAuth = useCallback(
    async (targetHostId: string, targetInstanceId: string) => {
      setSyncModalState((prev) => ({ ...prev, oauthBusyHostId: targetHostId }))
      try {
        const res = await rpc<{
          status: 'redirect' | 'authorized' | 'no_auth_required'
          url: string | null
        }>('mcp.oauthStart', {
          ...(targetHostId !== 'local' ? { hostId: targetHostId } : {}),
          instanceId: targetInstanceId,
          clientRequestId: makeClientRequestId(),
        })
        if (res.status === 'redirect' && res.url) {
          openExternalUrl(res.url)
          onToast('info', t('已打开本机浏览器为目标设备代办 OAuth 授权', 'Opened browser to authorize OAuth for target device'))
        } else {
          onToast('success', t('目标设备已授权连接', 'Target device authorized'))
        }
      } catch (err) {
        onToast('error', t('发起远程代办授权失败', 'Remote OAuth failed'), err instanceof Error ? err.message : String(err))
      } finally {
        setSyncModalState((prev) => ({ ...prev, oauthBusyHostId: null }))
      }
    },
    [onToast, t],
  )

  const capMap = useMemo(
    () => new Map(snapshot.agentCapabilities.map((c) => [c.agentId, c])),
    [snapshot.agentCapabilities],
  )
  const agentNameMap = useMemo(() => new Map(hostAgents.map((a) => [a.id, a.name])), [hostAgents])

  const counts = useMemo(() => getMcpFilterCounts(snapshot.items, google), [google, snapshot.items])

  const unsharedExternalItems = useMemo(
    () =>
      snapshot.items.filter(
        (item) => item.owner === 'agent' && !item.policy.hidden && !item.policy.shareWithOtherAgents && item.actions.canShare,
      ),
    [snapshot.items],
  )

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = snapshot.items.filter((item) => {
      if (listFilter === 'active' && (item.policy.mode === 'disabled' || item.policy.hidden)) return false
      if (listFilter === 'from_agents' && item.owner !== 'agent') return false
      if (listFilter === 'attention' && !needsAttention(item, item.id === 'google' ? google : null)) return false
      if (!q) return true
      return [
        item.name,
        item.label,
        item.description,
        item.publisher,
        item.displayTarget,
        item.authMode,
        ...item.sources.map((s) => `${s.agentName || ''} ${s.nativeName} ${s.label}`),
      ]
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
    return sortMcpItemsStably(filtered)
  }, [google, listFilter, query, snapshot.items])

  const selectedItem = useMemo(
    () => snapshot.items.find((i) => i.id === selectedInstanceId) || null,
    [selectedInstanceId, snapshot.items],
  )

  const buildShareOptions = useCallback(
    (item: McpInstanceView) => {
      const ids = new Set(installedAgents.map((a) => a.id))
      const combined: Array<{ id: string; name: string }> = installedAgents.map((a) => ({ id: a.id, name: a.name }))
      for (const b of item.bindings) {
        if (!ids.has(b.agentId)) {
          ids.add(b.agentId)
          combined.push({ id: b.agentId, name: formatMcpAgentName(b.agentId, agentNameMap.get(b.agentId)) })
        }
      }
      const nativeIds = new Set(getNativeSourceAgentIds(item))
      const bindingMap = new Map(item.bindings.map((b) => [b.agentId, b]))
      const effective = getEffectiveAgentInfo(item, combined, isEn)
      return {
        allIds: combined.map((a) => a.id),
        effective,
        options: combined.map((ag) => {
          const cap = capMap.get(ag.id)
          const binding = bindingMap.get(ag.id)
          const unsupported = cap?.supportsSessionMcp === false || binding?.mode === 'unsupported'
          return {
            id: ag.id,
            name: ag.name,
            isNative: nativeIds.has(ag.id),
            unsupported,
            selected: !unsupported && (effective.isAll || effective.agentIds.includes(ag.id)),
          }
        }),
      }
    },
    [agentNameMap, capMap, installedAgents, isEn],
  )

  return (
    <div className="relative flex h-full min-h-0 overflow-hidden" style={{ background: 'var(--bg-app)' }}>
      {/* Main Scrollable Workspace Pane */}
      <div className="min-w-0 flex-1 overflow-y-auto px-6 py-6">
        <div className={`mx-auto space-y-5 pb-10 ${selectedItem ? 'max-w-[820px]' : 'max-w-[980px]'}`}>
          {/* Top Header */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-[22px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
                MCP
              </h2>

              {hostOptions.length > 1 && (
                <div
                  className="flex items-center gap-0.5 rounded-[9px] border p-0.5"
                  style={{ background: 'var(--segment-track)', borderColor: 'var(--segment-track-border)' }}
                >
                  {hostOptions.map((h) => {
                    const active = hostId === h.hostId
                    return (
                      <button
                        key={h.hostId}
                        type="button"
                        onClick={() => switchHost(h.hostId)}
                        className="flex h-[26px] items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition"
                        style={{
                          background: active ? 'var(--segment-thumb)' : 'transparent',
                          color: active ? 'var(--segment-text-active)' : 'var(--segment-text)',
                          boxShadow: active ? 'var(--segment-thumb-shadow)' : undefined,
                        }}
                      >
                        <OsGlyph size={12.5} platform={h.platform} headless={h.headless} />
                        <span className="max-w-[110px] truncate">{h.name}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search
                  size={13.5}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
                  style={{ color: 'var(--text-tertiary)' }}
                />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('搜索 MCP…', 'Search MCP…')}
                  className="hs-input h-8.5 w-[170px] pr-2.5 pl-8 text-[12.5px] sm:w-[210px]"
                />
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={() => void loadSnapshot(true)}
                title={t('重新扫描当前主机各 Agent MCP 配置', 'Rescan MCP configs on this host')}
                className="hs-btn-surface flex h-8.5 w-8.5 items-center justify-center"
              >
                {loading ? <Loader2 size={13.5} className="animate-spin" /> : <RefreshCw size={13.5} />}
              </button>

              <button
                type="button"
                onClick={() => setAddDialogState({ open: true, mode: 'remote' })}
                className="hs-btn-primary flex h-8.5 items-center gap-1.5 px-3.5 text-[12.5px]"
              >
                <Plus size={14} />
                <span>{t('添加 MCP', 'Add MCP')}</span>
              </button>
            </div>
          </div>

          {/* Primary Navigation Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="inline-flex items-center rounded-[9px] border p-0.5"
              style={{ background: 'var(--segment-track)', borderColor: 'var(--segment-track-border)' }}
            >
              {([
                { id: 'installed', label: t('我的服务', 'My Servers'), count: counts.all },
                { id: 'discover', label: t('官方连接与目录', 'Official Directory'), count: null },
              ] as const).map((tab) => {
                const active = subTab === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setSubTab(tab.id)
                      if (tab.id === 'discover') setSelectedInstanceId(null)
                    }}
                    className="inline-flex h-[28px] items-center gap-1.5 rounded-[7px] px-3.5 text-[12.5px] font-medium transition"
                    style={{
                      background: active ? 'var(--segment-thumb)' : 'transparent',
                      color: active ? 'var(--segment-text-active)' : 'var(--segment-text)',
                      boxShadow: active ? 'var(--segment-thumb-shadow)' : undefined,
                    }}
                  >
                    <span>{tab.label}</span>
                    {tab.count !== null && tab.count > 0 && (
                      <span className="tabular text-[11px] opacity-65">{tab.count}</span>
                    )}
                  </button>
                )
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {snapshot.summary.hidden > 0 && subTab === 'installed' && (
                <button
                  type="button"
                  onClick={() => setIncludeHidden((prev) => !prev)}
                  className="hs-btn-ghost flex !h-7 items-center gap-1 !px-2.5 text-[11.5px]"
                >
                  {includeHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  <span>
                    {includeHidden
                      ? t('收起已隐藏', 'Hide archived')
                      : t(`已隐藏 (${snapshot.summary.hidden})`, `Hidden (${snapshot.summary.hidden})`)}
                  </span>
                </button>
              )}

              {runtimeSnap && (
                <button
                  type="button"
                  onClick={() => setShowRuntimeModal(true)}
                  title={t('查看 McpHub 运行状态与统计', 'Inspect McpHub runtime stats')}
                  className="hs-btn-ghost flex !h-7 items-center gap-1.5 !px-2.5 text-[11.5px]"
                >
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{ background: runtimeSnap.watcherActive ? 'var(--success)' : 'var(--text-tertiary)' }}
                  />
                  <span>{t('运行状态', 'Runtime')}</span>
                </button>
              )}
            </div>
          </div>

          {/* Load Error Banner */}
          {loadError && (
            <div
              className="flex items-center justify-between gap-3 rounded-[11px] border px-4 py-3 text-[12.5px]"
              style={{
                background: 'var(--danger-tint)',
                borderColor: 'var(--danger-border)',
                color: 'var(--danger)',
              }}
            >
              <div className="flex items-center gap-2">
                <AlertCircle size={14.5} />
                <span>{loadError}</span>
              </div>
              <button type="button" onClick={() => void loadSnapshot(true)} className="shrink-0 font-medium underline">
                {t('重试', 'Retry')}
              </button>
            </div>
          )}

          {/* Legacy Migration Review Banner */}
          {snapshot.migration.pending.length > 0 && (
            <div
              className="space-y-2.5 rounded-[12px] border p-4"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
            >
              <div>
                <div className="text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t(
                    `${snapshot.migration.pending.length} 条旧版配置待确认`,
                    `${snapshot.migration.pending.length} legacy MCP item(s) awaiting review`,
                  )}
                </div>
                <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t(
                    '确认这些历史导入的 MCP 是继续共享给全部智能体，还是仅保留原 Agent 使用。',
                    'Choose whether to keep sharing these legacy items or keep them native-only.',
                  )}
                </p>
              </div>
              <div className="space-y-1.5">
                {snapshot.migration.pending.slice(0, 6).map((row) => {
                  const target = row.instanceId ? itemById.get(row.instanceId) : null
                  const isRowBusy = busyId === `mig:${row.legacyId}`
                  return (
                    <div
                      key={row.legacyId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[9px] border px-3 py-2 text-[12px]"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                          {target?.name || row.legacyId}
                        </span>
                        <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                          {row.migrationState === 'matched'
                            ? t('匹配现有配置', 'Matched native config')
                            : row.migrationState === 'drifted'
                              ? t('原配置已变化', 'Source drifted')
                              : t('原配置已删除', 'Source removed')}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {row.instanceId && row.migrationState === 'matched' && (
                          <>
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => void handleConfirmMigration(row.legacyId, 'share', row.instanceId || undefined)}
                              className="hs-btn-surface !h-7 px-2.5 text-[11.5px]"
                            >
                              {t('继续共享', 'Keep Sharing')}
                            </button>
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => void handleConfirmMigration(row.legacyId, 'keep_native', row.instanceId || undefined)}
                              className="hs-btn-ghost !h-7 !px-2.5 text-[11.5px]"
                            >
                              {t('仅原 Agent', 'Native Only')}
                            </button>
                          </>
                        )}
                        {row.migrationState !== 'matched' && snapshot.items.length > 0 && (
                          <div className="flex items-center gap-1">
                            <select
                              aria-label={t('选择重关联目标', 'Select relink target')}
                              value={relinkDrafts[row.legacyId] ?? row.instanceId ?? snapshot.items[0]?.id ?? ''}
                              onChange={(e) => setRelinkDrafts((prev) => ({ ...prev, [row.legacyId]: e.target.value }))}
                              className="hs-input h-7 max-w-[160px] px-2 text-[11.5px]"
                            >
                              {snapshot.items.map((cand) => (
                                <option key={cand.id} value={cand.id}>
                                  {cand.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => {
                                const picked = relinkDrafts[row.legacyId] ?? row.instanceId ?? snapshot.items[0]?.id
                                if (picked) void handleConfirmMigration(row.legacyId, 'relink', picked)
                              }}
                              className="hs-btn-surface !h-7 px-2.5 text-[11.5px]"
                            >
                              {t('重关联', 'Relink')}
                            </button>
                          </div>
                        )}
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => void handleConfirmMigration(row.legacyId, 'dismiss')}
                          className="hs-btn-ghost !h-7 !px-2 text-[11.5px]"
                        >
                          {t('忽略', 'Dismiss')}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Source Config Parse / Read Errors */}
          {snapshot.sourceErrors.length > 0 && (
            <details
              className="rounded-[11px] border px-4 py-2.5 text-[12px]"
              style={{ background: 'var(--warning-tint)', borderColor: 'var(--border-subtle)', color: 'var(--warning)' }}
            >
              <summary className="flex cursor-pointer list-none items-center gap-2 font-medium">
                <AlertTriangle size={13.5} />
                <span>
                  {t(
                    `${snapshot.sourceErrors.length} 个外部配置文件无法解析`,
                    `${snapshot.sourceErrors.length} external config file(s) could not be parsed`,
                  )}
                </span>
              </summary>
              <div className="mt-2 space-y-1 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                {snapshot.sourceErrors.map((err) => (
                  <div key={err.id} className="flex items-center justify-between gap-2">
                    <span className="font-mono-code truncate">{err.label}</span>
                    <span className="shrink-0 uppercase">{err.status}</span>
                  </div>
                ))}
              </div>
            </details>
          )}

          {/* ==================== TAB 1: UNIFIED MY SERVERS ==================== */}
          {subTab === 'installed' && (
            <div className="space-y-4">
              {/* Calm Filter Bar + Optional Batch Share CTA */}
              {snapshot.items.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {([
                      { id: 'all', label: t('全部', 'All'), count: counts.all, show: true },
                      { id: 'active', label: t('已启用', 'Enabled'), count: counts.active, show: true },
                      { id: 'from_agents', label: t('来自其他 Agent', 'From Agents'), count: counts.fromAgents, show: counts.fromAgents > 0 },
                      { id: 'attention', label: t('需处理', 'Needs Action'), count: counts.attention, show: counts.attention > 0 || listFilter === 'attention' },
                    ] as const)
                      .filter((f) => f.show)
                      .map((pill) => {
                        const active = listFilter === pill.id
                        return (
                          <button
                            key={pill.id}
                            type="button"
                            onClick={() => setListFilter(pill.id)}
                            className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] font-medium transition"
                            style={{
                              background: active ? 'var(--fill-ink)' : 'var(--bg-surface)',
                              borderColor: active ? 'var(--fill-ink)' : 'var(--border-subtle)',
                              color: active ? 'var(--on-fill)' : 'var(--text-secondary)',
                            }}
                          >
                            {pill.id === 'attention' && (
                              <span
                                className="inline-block h-1.5 w-1.5 rounded-full"
                                style={{ background: active ? 'var(--on-fill)' : 'var(--warning)' }}
                              />
                            )}
                            <span>{pill.label}</span>
                            <span className="tabular text-[11px] opacity-70">{pill.count}</span>
                          </button>
                        )
                      })}
                  </div>

                  {unsharedExternalItems.length > 0 && (
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleShareAllFromAgents(unsharedExternalItems)}
                      title={t('把从其他 Agent 扫描到的 MCP 一键共享给所有智能体', 'Share all discovered external MCPs with all agents')}
                      className="hs-btn-surface inline-flex h-7 items-center gap-1.5 px-2.5 text-[11.5px]"
                    >
                      {busyId === 'share_all' ? (
                        <Loader2 size={11.5} className="animate-spin" />
                      ) : (
                        <Share2 size={11.5} />
                      )}
                      <span>
                        {t(
                          `一键共享 ${unsharedExternalItems.length} 个其他 Agent 的 MCP`,
                          `Share ${unsharedExternalItems.length} discovered MCP(s)`,
                        )}
                      </span>
                    </button>
                  )}
                </div>
              )}

              {/* Unified Stable MCP List (zero teleporting, direct inline agent sharing & OAuth sign-in) */}
              {visibleItems.length === 0 ? (
                <div
                  className="flex flex-col items-center rounded-[14px] border px-6 py-12 text-center"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <div
                    className="flex h-11 w-11 items-center justify-center rounded-[12px]"
                    style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                  >
                    {loading ? <Loader2 size={20} className="animate-spin" /> : <PlugZap size={20} />}
                  </div>
                  <div className="mt-3 text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {loading
                      ? t(`正在加载 ${currentHostName} 的 MCP 配置…`, `Loading MCP servers on ${currentHostName}…`)
                      : listFilter !== 'all'
                        ? t('当前筛选下没有 MCP 服务', 'No MCP servers match this filter')
                        : snapshot.items.length === 0
                          ? t('还没有配置任何 MCP', 'No MCP servers configured yet')
                          : t('没有匹配的 MCP 服务', 'No matching MCP servers')}
                  </div>
                  {!loading && (
                    <>
                      <p className="mt-1 max-w-[420px] text-[12.5px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                        {listFilter !== 'all'
                          ? t('切换筛选条件查看其他已配置服务。', 'Switch filters to view other configured servers.')
                          : t(
                              '可从「官方连接与目录」一键 OAuth 连接 Google、Notion、Linear、Figma、GitHub 等服务，或点击右上角「+ 添加 MCP」自定义接入。',
                              'Connect official OAuth servers (Google, Notion, Linear, Figma, GitHub) from Official Directory, or click "+ Add MCP".',
                            )}
                      </p>
                      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                        {listFilter !== 'all' ? (
                          <button
                            type="button"
                            onClick={() => setListFilter('all')}
                            className="hs-btn-surface !h-8 px-3.5 text-[12.5px]"
                          >
                            {t('查看全部', 'Show all')}
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => setSubTab('discover')}
                              className="hs-btn-primary inline-flex h-8.5 items-center gap-1.5 px-4 text-[12.5px]"
                            >
                              <span>{t('浏览官方 OAuth 连接目录', 'Browse Official Directory')}</span>
                              <ArrowRight size={13.5} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setAddDialogState({ open: true, mode: 'remote' })}
                              className="hs-btn-surface inline-flex h-8.5 items-center gap-1.5 px-3.5 text-[12.5px]"
                            >
                              <Plus size={13.5} />
                              <span>{t('添加自定义', 'Add Custom')}</span>
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div
                  className="divide-y rounded-[12px] border"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  {visibleItems.map((item) => {
                    const vis = mcpBrandVisual(item.catalogId || item.id, item.name)
                    const subtitle = formatItemSubtitle(item, isEn)
                    const status = formatQuietRowStatus(item, item.id === 'google' ? google : null, isEn)
                    const enabled = item.policy.mode !== 'disabled'
                    const isSelected = selectedInstanceId === item.id
                    const isBusy = busyId === item.id || busyId === 'share_all' || (item.id === 'google' && busyId === 'google')
                    const isOAuthBusy = oauthBusyId === item.id
                    const isUnsharedExternal = item.owner === 'agent' && !item.policy.shareWithOtherAgents && item.actions.canShare
                    const share = buildShareOptions(item)
                    const itemOAuth = item.oauth
                    const dotColor =
                      status.tone === 'ok'
                        ? 'var(--success)'
                        : status.tone === 'warn'
                          ? 'var(--warning)'
                          : status.tone === 'danger'
                            ? 'var(--danger)'
                            : null

                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => setSelectedInstanceId((prev) => (prev === item.id ? null : item.id))}
                        onKeyDown={(e) => {
                          // P2-04: Only handle keyboard activation when focus is directly on the row itself
                          if (e.target !== e.currentTarget) return
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setSelectedInstanceId(item.id)
                          }
                        }}
                        className={`grid cursor-pointer items-center gap-3 px-4 py-3 transition ${
                          selectedItem
                            ? 'grid-cols-[minmax(0,1.4fr)_auto] md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_auto]'
                            : 'grid-cols-[minmax(0,1.4fr)_auto] sm:grid-cols-[minmax(0,1.35fr)_minmax(0,1.05fr)_minmax(125px,0.95fr)_auto]'
                        }`}
                        style={{
                          borderColor: 'var(--border-subtle)',
                          background: isSelected ? 'var(--bg-selected)' : undefined,
                          opacity: item.policy.hidden ? 0.58 : 1,
                        }}
                      >
                        {/* Col 1: Icon + Name + Origin/Auth Subtitle */}
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] text-[12px] font-bold"
                            style={{ background: vis.bg, color: vis.fg }}
                          >
                            {vis.glyph}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                                {item.name}
                              </span>
                              {selectedItem && dotColor && (
                                <span
                                  className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{ background: dotColor }}
                                  title={status.label}
                                />
                              )}
                              {item.policy.hidden && (
                                <span
                                  className="shrink-0 rounded px-1.5 py-0.2 text-[10px]"
                                  style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                                >
                                  {t('已隐藏', 'Hidden')}
                                </span>
                              )}
                            </div>
                            <div className="truncate text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                              {subtitle}
                            </div>
                          </div>
                        </div>

                        {/* Col 2: Interactive Inline Agent Sharing Control */}
                        <div className={selectedItem ? 'hidden min-w-0 md:flex' : 'hidden min-w-0 sm:flex'}>
                          <McpAgentSharePill
                            label={share.effective.label}
                            agentIds={share.effective.agentIds}
                            isAll={share.effective.isAll}
                            isNone={item.policy.agents.mode === 'none'}
                            isUnsharedExternal={isUnsharedExternal}
                            options={share.options}
                            disabled={isBusy || !item.actions.canEditPolicy}
                            onSelectAll={() =>
                              void handleUpdatePolicy(
                                item.id,
                                computeAgentPickerPatch(item, share.allIds, { type: 'all' }),
                                item.policy.revision,
                              )
                            }
                            onSelectNone={() =>
                              void handleUpdatePolicy(
                                item.id,
                                computeAgentPickerPatch(item, share.allIds, { type: 'none' }),
                                item.policy.revision,
                              )
                            }
                            onToggleAgent={(agentId) =>
                              void handleUpdatePolicy(
                                item.id,
                                computeAgentPickerPatch(item, share.allIds, { type: 'toggle', agentId }),
                                item.policy.revision,
                              )
                            }
                          />
                        </div>

                        {/* Col 3: Honest Status + Direct OAuth / Configure Action (collapses cleanly when Inspector is open) */}
                        {!selectedItem && (
                          <div className="hidden items-center gap-2 sm:flex">
                            <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px]">
                              {status.action === 'oauth_cancel' || itemOAuth?.state === 'refreshing' ? (
                                <Loader2 size={11.5} className="shrink-0 animate-spin" style={{ color: 'var(--warning)' }} />
                              ) : dotColor ? (
                                <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dotColor }} />
                              ) : null}
                              <span
                                className="truncate"
                                style={{
                                  color:
                                    status.tone === 'off'
                                      ? 'var(--text-tertiary)'
                                      : status.tone === 'danger'
                                        ? 'var(--danger)'
                                        : 'var(--text-secondary)',
                                }}
                              >
                                {status.label}
                              </span>
                            </span>

                            {status.action === 'oauth_signin' && (
                              <button
                                type="button"
                                disabled={isOAuthBusy}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleStartOAuth(item.id, { expectedRevision: item.policy.revision })
                                }}
                                className="hs-btn-primary inline-flex h-6.5 shrink-0 items-center gap-1 !px-2.5 text-[11px]"
                              >
                                {isOAuthBusy ? <Loader2 size={11} className="animate-spin" /> : <ExternalLink size={10.5} />}
                                <span>{isRemoteHost ? t('代办授权', 'Authorize') : t('授权登录', 'Sign in')}</span>
                              </button>
                            )}

                            {status.action === 'oauth_cancel' && (
                              <button
                                type="button"
                                disabled={isOAuthBusy}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleCancelOAuth(item.id, itemOAuth?.flowId)
                                }}
                                className="hs-btn-ghost !h-6.5 shrink-0 !px-2 text-[11px]"
                              >
                                {t('取消', 'Cancel')}
                              </button>
                            )}

                            {status.action === 'configure' && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  triggerFocusIntent(item.id, 'credentials')
                                }}
                                className="hs-btn-surface h-6.5 shrink-0 px-2.5 text-[11px]"
                              >
                                {t('去配置', 'Configure')}
                              </button>
                            )}

                            {status.action === 'google_signin' && google?.available && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleGoogleSignIn()
                                }}
                                className="hs-btn-primary inline-flex h-6.5 shrink-0 items-center gap-1 !px-2.5 text-[11px]"
                              >
                                <ExternalLink size={10.5} />
                                <span>{isRemoteHost ? t('代办连接', 'Authorize') : t('连接', 'Connect')}</span>
                              </button>
                            )}
                          </div>
                        )}

                        {/* Col 4: Quick Device Sync Icon + Primary Toggle */}
                        <div className="flex shrink-0 items-center justify-end gap-1.5">
                          {!selectedItem && canSyncToDevices && item.transport !== 'builtin' && !item.policy.hidden && (
                            <button
                              type="button"
                              aria-label={t(`同步 ${item.name} 到其他设备`, `Sync ${item.name} to other devices`)}
                              title={t('同步到其他配对设备', 'Sync to other paired devices')}
                              onClick={(e) => {
                                e.stopPropagation()
                                openSyncModal(item)
                              }}
                              className="hs-icon-btn !h-7 !w-7"
                            >
                              <Laptop size={13} />
                            </button>
                          )}

                          {item.policy.hidden && item.actions.canForget ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={(e) => {
                                e.stopPropagation()
                                void handleUnhide(item.id, item.policy.revision)
                              }}
                              className="hs-btn-surface h-7 px-2.5 text-[11.5px]"
                            >
                              {t('恢复', 'Restore')}
                            </button>
                          ) : (
                            <McpInkSwitch
                              checked={enabled}
                              disabled={isBusy || !item.actions.canToggle}
                              ariaLabel={t(`开关 ${item.name}`, `Toggle ${item.name}`)}
                              onToggle={() => void handleSetEnabled(item.id, !enabled, item.policy.revision)}
                            />
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {/* Subtle Guided Entry Footer to Official OAuth Directory */}
              {snapshot.items.length > 0 && (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border px-4 py-3 text-[12px]"
                  style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                >
                  <span style={{ color: 'var(--text-secondary)' }}>
                    {t(
                      '需要接入 Google 全家桶、Notion、Linear、Figma、GitHub、Supabase 等官方 OAuth 服务？',
                      'Want to connect official OAuth services like Google Suite, Notion, Linear, Figma, or GitHub?',
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSubTab('discover')}
                    className="inline-flex shrink-0 items-center gap-1 font-medium transition hover:underline"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <span>{t('打开官方连接目录', 'Open Official Directory')}</span>
                    <ArrowRight size={13} />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ==================== TAB 2: OFFICIAL DIRECTORY ==================== */}
          {subTab === 'discover' && (
            <McpDiscoverView
              templates={snapshot.catalog}
              categories={snapshot.categories}
              items={snapshot.items}
              agents={hostAgents}
              google={google}
              isRemoteHost={isRemoteHost}
              query={query}
              busyId={busyId || oauthBusyId}
              onManageInstance={(instanceId) => {
                setSubTab('installed')
                setSelectedInstanceId(instanceId)
              }}
              onShareAllInstance={handleShareAllInstance}
              onAddTemplate={handleAddTemplate}
              onStartOAuth={(instanceId) => handleStartOAuth(instanceId)}
              onGoogleSignIn={handleGoogleSignIn}
              onGoogleSignOut={handleGoogleSignOut}
              onOpenCustomAdd={(mode = 'remote') => setAddDialogState({ open: true, mode })}
            />
          )}
        </div>
      </div>

      {/* Docked Right Inspector Pane (desktop side-by-side; responsive slide-over on narrow viewports) */}
      {selectedItem && (
        <>
          <div
            className="fixed inset-0 z-30 lg:hidden"
            style={{ background: 'var(--scrim)' }}
            onClick={() => setSelectedInstanceId(null)}
          />
          <aside
            className="fixed top-0 right-0 bottom-0 z-40 w-[min(420px,92vw)] border-l shadow-[var(--shadow-drawer)] lg:static lg:z-auto lg:w-[400px] lg:shrink-0 lg:shadow-none"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
            }}
          >
            <McpDetailView
              item={selectedItem}
              agents={hostAgents}
              agentCapabilities={snapshot.agentCapabilities}
              projects={hostProjects}
              google={google}
              isRemoteHost={isRemoteHost}
              canSyncToDevices={canSyncToDevices}
              busy={busyId === selectedItem.id || (selectedItem.id === 'google' && busyId === 'google')}
              checking={checkingId === selectedItem.id}
              oauthBusy={oauthBusyId === selectedItem.id}
              focusIntent={focusIntent}
              onClose={() => setSelectedInstanceId(null)}
              onOpenSyncModal={openSyncModal}
              onOpenDirectoryQuery={(q) => {
                setQuery(q)
                setSubTab('discover')
                setSelectedInstanceId(null)
              }}
              onUpdatePolicy={handleUpdatePolicy}
              onSetEnabled={handleSetEnabled}
              onSetSecret={handleSetSecret}
              onCheck={handleCheck}
              onForget={handleForget}
              onUnhide={handleUnhide}
              onRemove={handleRemove}
              onStartOAuth={handleStartOAuth}
              onReopenOAuthUrl={handleReopenOAuthUrl}
              onCancelOAuth={handleCancelOAuth}
              onSignOutOAuth={handleSignOutOAuth}
              onGoogleSignIn={handleGoogleSignIn}
              onGoogleSetServices={handleGoogleSetServices}
              onGoogleSignOut={handleGoogleSignOut}
              onOpenRuntime={runtimeSnap ? () => setShowRuntimeModal(true) : undefined}
              onManageApp={(pluginId) => {
                setSelectedInstanceId(null)
                if (onOpenWorkspaceApp) onOpenWorkspaceApp(pluginId)
                else onOpenMarketplace?.()
              }}
            />
          </aside>
        </>
      )}

      {/* Guided 3-Mode Add Custom MCP Dialog */}
      <McpAddDialog
        open={addDialogState.open}
        initialMode={addDialogState.mode}
        isRemoteHost={isRemoteHost}
        agents={hostAgents}
        onClose={() => setAddDialogState((prev) => ({ ...prev, open: false }))}
        onPreview={handlePreviewAdd}
        onConfirmAdd={handleConfirmCustomAdd}
        onManageExisting={(instanceId) => {
          setSubTab('installed')
          setSelectedInstanceId(instanceId)
        }}
      />

      {/* Cross-Device MCP Sync Modal */}
      <McpSyncModal
        open={syncModalState.open}
        item={syncModalState.item}
        sourceHostName={currentHostName}
        targets={syncTargets}
        syncing={syncModalState.syncing}
        oauthBusyHostId={syncModalState.oauthBusyHostId}
        results={syncModalState.results}
        onClose={() =>
          setSyncModalState({ open: false, item: null, syncing: false, oauthBusyHostId: null, results: null })
        }
        onSync={handleSyncToPeers}
        onStartRemoteOAuth={handleSyncModalRemoteOAuth}
        onSwitchToHost={(targetHostId, targetInstanceId) => {
          switchHost(targetHostId, targetInstanceId)
        }}
      />

      {/* Lightweight Runtime Status Modal */}
      {showRuntimeModal && runtimeSnap && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'var(--scrim)' }}
          onClick={() => setShowRuntimeModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('MCP 运行状态', 'MCP Runtime Status')}
            className="w-full max-w-[560px] overflow-hidden rounded-[16px] border"
            style={{
              background: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              boxShadow: 'var(--shadow-modal)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center gap-2">
                <Activity size={15} style={{ color: 'var(--text-secondary)' }} />
                <h4 className="text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t('MCP 运行状态', 'MCP Runtime Status')}
                </h4>
              </div>
              <button type="button" onClick={() => setShowRuntimeModal(false)} className="hs-icon-btn !h-7.5 !w-7.5">
                <X size={14} />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-[10px] border p-3" style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}>
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>{t('已连接上游', 'Connected')}</div>
                  <div className="tabular mt-0.5 text-[18px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {runtimeSnap.hub.connected}
                    <span className="text-[12px] font-normal" style={{ color: 'var(--text-tertiary)' }}> / {runtimeSnap.hub.upstreams}</span>
                  </div>
                </div>
                <div className="rounded-[10px] border p-3" style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}>
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>{t('活动进程', 'Processes')}</div>
                  <div className="tabular mt-0.5 text-[18px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {runtimeSnap.hub.activeProcesses}
                  </div>
                </div>
                <div className="rounded-[10px] border p-3" style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}>
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>{t('配置监听', 'Watcher')}</div>
                  <div className="mt-1 flex items-center gap-1.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                    <span
                      className="inline-block h-1.5 w-1.5 rounded-full"
                      style={{ background: runtimeSnap.watcherActive ? 'var(--success)' : 'var(--text-tertiary)' }}
                    />
                    <span>{runtimeSnap.watcherActive ? t(`${runtimeSnap.watchedDirs} 个目录`, `${runtimeSnap.watchedDirs} dirs`) : t('手动刷新', 'Manual')}</span>
                  </div>
                </div>
              </div>

              {runtimeSnap.agentStats.length > 0 && (
                <div className="overflow-hidden rounded-[10px] border" style={{ borderColor: 'var(--border-subtle)' }}>
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr className="border-b" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}>
                        <th className="px-3.5 py-2 font-medium" style={{ color: 'var(--text-tertiary)' }}>{t('智能体', 'Agent')}</th>
                        <th className="px-2.5 py-2 text-center font-medium" style={{ color: 'var(--text-tertiary)' }}>{t('原生', 'Native')}</th>
                        <th className="px-2.5 py-2 text-center font-medium" style={{ color: 'var(--text-tertiary)' }}>{t('托管/共享', 'Managed')}</th>
                        <th className="px-2.5 py-2 text-center font-medium" style={{ color: 'var(--text-tertiary)' }}>{t('停用', 'Off')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                      {runtimeSnap.agentStats.map((st) => (
                        <tr key={st.agentId}>
                          <td className="px-3.5 py-2">
                            <div className="flex items-center gap-2">
                              <AgentMark agentId={st.agentId} size={13.5} />
                              <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                                {formatMcpAgentName(st.agentId)}
                              </span>
                            </div>
                          </td>
                          <td className="tabular px-2.5 py-2 text-center" style={{ color: 'var(--text-secondary)' }}>{st.nativeCount}</td>
                          <td className="tabular px-2.5 py-2 text-center font-medium" style={{ color: 'var(--success)' }}>{st.managedCount}</td>
                          <td className="tabular px-2.5 py-2 text-center" style={{ color: 'var(--text-tertiary)' }}>{st.disabledCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
