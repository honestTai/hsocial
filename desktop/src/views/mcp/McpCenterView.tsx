import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Eye,
  EyeOff,
  Loader2,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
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
  GoogleStatus,
  McpHealth,
  McpInstanceView,
  McpPolicyPatch,
  McpPreview,
  McpRuntimeSnapshot,
  McpScope,
  McpSnapshot,
  McpTemplate,
  RemotePeerSummary,
  WorkbenchProject,
} from '../../types'
import { McpAddDialog } from './McpAddDialog'
import { McpDetailView } from './McpDetailView'
import { McpDiscoverView } from './McpDiscoverView'
import { McpInkSwitch } from './mcp-controls'
import {
  formatItemSubtitle,
  formatMcpAgentName,
  formatQuietRowStatus,
  getEffectiveAgentInfo,
  mcpBrandVisual,
  needsAttention,
  partitionMcpItems,
} from './mcp-helpers'

type McpSubTab = 'installed' | 'discover'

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
  const [onlyAttention, setOnlyAttention] = useState(false)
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
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null)
  const [showAddDialog, setShowAddDialog] = useState(false)
  const [showRuntimeModal, setShowRuntimeModal] = useState(false)

  const hostRef = useRef(hostId)
  hostRef.current = hostId
  const includeHiddenRef = useRef(includeHidden)
  includeHiddenRef.current = includeHidden

  const onlinePeers = useMemo(() => peers.filter((p) => !p.revoked && p.online), [peers])
  const isRemoteHost = hostId !== 'local'

  useEffect(() => {
    if (hostId === 'local') {
      setHostProjects(projects)
      setHostAgents(agents)
    }
  }, [agents, hostId, projects])

  useEffect(() => {
    if (hostId !== 'local' && !onlinePeers.some((p) => p.hostId === hostId)) {
      setHostId('local')
      setSelectedInstanceId(null)
    }
  }, [hostId, onlinePeers])

  const loadSnapshot = useCallback(
    async (forceRefresh = false, targetHost = hostRef.current, showHidden = includeHiddenRef.current) => {
      setLoading(true)
      setLoadError(null)
      try {
        const method = forceRefresh ? 'mcp.refresh' : 'mcp.list'
        const tasks: Array<Promise<unknown>> = [
          workspaceRpc<McpSnapshot>(targetHost, method, { includeHidden: showHidden }),
          workspaceRpc<McpRuntimeSnapshot>(targetHost, 'mcp.runtime', {}).catch(() => null),
        ]
        if (targetHost === 'local') {
          tasks.push(rpc<{ google: GoogleStatus }>('google.status').catch(() => null))
        } else {
          tasks.push(
            workspaceRpc<{ projects?: Array<Pick<WorkbenchProject, 'id' | 'name'>> }>(targetHost, 'projects.list', {}).catch(() => null),
            rpc<{ agents?: AcpAgentInfo[] }>('peers.agents', { hostId: targetHost }).catch(() => null),
          )
        }
        const results = await Promise.all(tasks)
        if (hostRef.current !== targetHost) return
        const snapRes = results[0] as McpSnapshot
        const rtRes = results[1] as McpRuntimeSnapshot | null
        if (snapRes && Array.isArray(snapRes.items)) setSnapshot(snapRes)
        setRuntimeSnap(rtRes && rtRes.hub ? rtRes : null)
        if (targetHost === 'local') {
          const gRes = results[2] as { google: GoogleStatus } | null
          if (gRes?.google) setGoogle(gRes.google)
        } else {
          setGoogle(null)
          const pRes = results[2] as { projects?: Array<Pick<WorkbenchProject, 'id' | 'name'>> } | null
          const aRes = results[3] as { agents?: AcpAgentInfo[] } | null
          setHostProjects(pRes?.projects || [])
          setHostAgents(aRes?.agents || [])
        }
      } catch (err) {
        if (hostRef.current !== targetHost) return
        const msg = err instanceof Error ? err.message : String(err)
        setLoadError(msg)
      } finally {
        if (hostRef.current === targetHost) setLoading(false)
      }
    },
    [],
  )

  useEffect(() => {
    setSelectedInstanceId(null)
    void loadSnapshot(false, hostId, includeHidden)
  }, [hostId, includeHidden, loadSnapshot])

  useEffect(() => {
    return subscribeEvents(
      (ev) => {
        const raw = ev as {
          channel?: string
          hostId?: string
          event?: { channel?: string; hostId?: string }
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
        } else if (raw.channel === 'google:updated' && hostRef.current === 'local' && raw.google) {
          setGoogle(raw.google)
        }
      },
      () => {},
    )
  }, [loadSnapshot])

  const handleMutationError = useCallback(
    (title: string, err: unknown) => {
      if (err instanceof BridgeError && err.code === 'REVISION_CONFLICT') {
        onToast('info', t('配置已在其他位置更新，已自动刷新', 'Configuration changed elsewhere — refreshed'))
        void loadSnapshot(true)
        return
      }
      onToast('error', title, err instanceof Error ? err.message : String(err))
    },
    [loadSnapshot, onToast, t],
  )

  const upsertLocalItem = useCallback((updated: McpInstanceView) => {
    setSnapshot((prev) => {
      const idx = prev.items.findIndex((i) => i.id === updated.id)
      const nextItems =
        idx >= 0 ? prev.items.map((i, k) => (k === idx ? updated : i)) : [updated, ...prev.items]
      return { ...prev, items: nextItems }
    })
  }, [])

  const handleUpdatePolicy = useCallback(
    async (instanceId: string, patch: McpPolicyPatch, expectedRevision: number) => {
      setBusyId(instanceId)
      try {
        const updated = await workspaceRpc<McpInstanceView>(hostId, 'mcp.updatePolicy', {
          instanceId,
          patch,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        upsertLocalItem(updated)
      } catch (err) {
        handleMutationError(t('更新策略失败', 'Failed to update policy'), err)
      } finally {
        setBusyId(null)
      }
    },
    [handleMutationError, hostId, t, upsertLocalItem],
  )

  const handleSetEnabled = useCallback(
    async (instanceId: string, enabled: boolean, expectedRevision: number) => {
      setBusyId(instanceId)
      try {
        const updated = await workspaceRpc<McpInstanceView>(hostId, 'mcp.setEnabled', {
          instanceId,
          enabled,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        upsertLocalItem(updated)
      } catch (err) {
        handleMutationError(t('切换状态失败', 'Failed to toggle MCP'), err)
      } finally {
        setBusyId(null)
      }
    },
    [handleMutationError, hostId, t, upsertLocalItem],
  )

  const handleSetShare = useCallback(
    async (instanceId: string, share: boolean, expectedRevision: number) => {
      setBusyId(instanceId)
      try {
        const updated = await workspaceRpc<McpInstanceView>(hostId, 'mcp.setShare', {
          instanceId,
          shareWithOtherAgents: share,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        upsertLocalItem(updated)
        onToast(
          'success',
          share
            ? t('已纳入共享，全部智能体均可使用', 'Shared across your agents')
            : t('已恢复为仅原 Agent 使用', 'Restored to native agent only'),
        )
      } catch (err) {
        handleMutationError(t('更新共享状态失败', 'Failed to update sharing'), err)
      } finally {
        setBusyId(null)
      }
    },
    [handleMutationError, hostId, onToast, t, upsertLocalItem],
  )

  const handleAdoptAllDiscovered = useCallback(
    async (targets: McpInstanceView[]) => {
      if (targets.length === 0) return
      setBusyId('adopt_all')
      try {
        let count = 0
        for (const target of targets) {
          const updated = await workspaceRpc<McpInstanceView>(hostId, 'mcp.setShare', {
            instanceId: target.id,
            shareWithOtherAgents: true,
            expectedRevision: target.policy.revision,
            clientRequestId: makeClientRequestId(),
          })
          upsertLocalItem(updated)
          count++
        }
        onToast('success', t(`已将 ${count} 个 MCP 纳入共享`, `Shared ${count} MCP server(s)`))
      } catch (err) {
        handleMutationError(t('批量纳入失败', 'Failed to share all servers'), err)
        void loadSnapshot(true)
      } finally {
        setBusyId(null)
      }
    },
    [handleMutationError, hostId, loadSnapshot, onToast, t, upsertLocalItem],
  )

  const handleSetSecret = useCallback(
    async (
      instanceId: string,
      key: string,
      value: string,
      target: 'env' | 'headers',
      expectedRevision: number,
    ) => {
      setBusyId(instanceId)
      try {
        const updated = await workspaceRpc<McpInstanceView>(hostId, 'mcp.setSecret', {
          instanceId,
          key,
          value,
          target,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        upsertLocalItem(updated)
        onToast('success', t(`已保存 ${key}（本机 0600）`, `Saved ${key} locally (mode 0600)`))
      } catch (err) {
        handleMutationError(t('保存密钥失败', 'Failed to save secret'), err)
      } finally {
        setBusyId(null)
      }
    },
    [handleMutationError, hostId, onToast, t, upsertLocalItem],
  )

  const handleCheck = useCallback(
    async (instanceId: string) => {
      setCheckingId(instanceId)
      try {
        const res = await workspaceRpc<McpHealth>(hostId, 'mcp.check', {
          instanceId,
          clientRequestId: makeClientRequestId(),
        })
        await loadSnapshot(false)
        if (res.status === 'connected') {
          onToast('success', t(`连接正常 · 发现 ${res.tools.length} 个工具`, `Connected · ${res.tools.length} tools`))
        } else {
          onToast('info', res.error || t('检测完成，请查看详情', 'Check completed — review details'))
        }
      } catch (err) {
        handleMutationError(t('检测连接失败', 'Connection check failed'), err)
      } finally {
        setCheckingId(null)
      }
    },
    [handleMutationError, hostId, loadSnapshot, onToast, t],
  )

  const handleForget = useCallback(
    async (instanceId: string, expectedRevision: number) => {
      setBusyId(instanceId)
      try {
        await workspaceRpc<McpInstanceView>(hostId, 'mcp.forget', {
          instanceId,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        if (!includeHiddenRef.current && selectedInstanceId === instanceId) {
          setSelectedInstanceId(null)
        }
        await loadSnapshot(false)
        onToast('info', t('已从列表隐藏（不影响原 Agent 配置）', 'Hidden from list (native agent config untouched)'))
      } catch (err) {
        handleMutationError(t('隐藏失败', 'Failed to hide'), err)
      } finally {
        setBusyId(null)
      }
    },
    [handleMutationError, hostId, loadSnapshot, onToast, selectedInstanceId, t],
  )

  const handleUnhide = useCallback(
    async (instanceId: string, expectedRevision: number) => {
      setBusyId(instanceId)
      try {
        const updated = await workspaceRpc<McpInstanceView>(hostId, 'mcp.unhide', {
          instanceId,
          expectedRevision,
          clientRequestId: makeClientRequestId(),
        })
        upsertLocalItem(updated)
        onToast('success', t('已恢复显示', 'Restored to list'))
      } catch (err) {
        handleMutationError(t('恢复失败', 'Failed to restore'), err)
      } finally {
        setBusyId(null)
      }
    },
    [handleMutationError, hostId, onToast, t, upsertLocalItem],
  )

  const doRemove = useCallback(
    async (item: McpInstanceView) => {
      setBusyId(item.id)
      try {
        await workspaceRpc<{ ok: true }>(hostId, 'mcp.remove', {
          instanceId: item.id,
          expectedRevision: item.policy.revision,
          clientRequestId: makeClientRequestId(),
        })
        if (selectedInstanceId === item.id) setSelectedInstanceId(null)
        await loadSnapshot(false)
        onToast('info', t(`已删除「${item.name}」`, `Deleted "${item.name}"`))
      } catch (err) {
        handleMutationError(t('删除失败', 'Failed to delete'), err)
      } finally {
        setBusyId(null)
      }
    },
    [handleMutationError, hostId, loadSnapshot, onToast, selectedInstanceId, t],
  )

  const handleRemove = useCallback(
    async (item: McpInstanceView) => {
      if (onRequestConfirm) {
        onRequestConfirm({
          title: t(`删除 MCP「${item.name}」`, `Delete MCP "${item.name}"`),
          description: t('将删除 hsocial 托管的配置与本地密钥，此操作不可恢复。', 'Deletes this hsocial-managed configuration and its stored secrets.'),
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
    (input: { rawInput: string; name?: string; description?: string; env?: Record<string, string> }) =>
      workspaceRpc<McpPreview>(hostId, 'mcp.previewAdd', input),
    [hostId],
  )

  const handleConfirmCustomAdd = useCallback(
    async (input: {
      rawInput: string
      name?: string
      description?: string
      env?: Record<string, string>
      agents?: McpScope
      forceNew?: boolean
      confirm?: boolean
    }) => {
      try {
        const res = await workspaceRpc<{ item: McpInstanceView }>(hostId, 'mcp.add', {
          ...input,
          clientRequestId: makeClientRequestId(),
        })
        await loadSnapshot(false)
        setSubTab('installed')
        setSelectedInstanceId(res.item.id)
        onToast('success', t(`已添加 ${res.item.name}`, `Added ${res.item.name}`))
        return res.item
      } catch (err) {
        handleMutationError(t('添加 MCP 失败', 'Failed to add MCP'), err)
        return null
      }
    },
    [handleMutationError, hostId, loadSnapshot, onToast, t],
  )

  const handleAddTemplate = useCallback(
    async (tpl: McpTemplate, env?: Record<string, string>, forceNew = false) => {
      setBusyId(`tpl:${tpl.id}`)
      try {
        const res = await workspaceRpc<{ item: McpInstanceView }>(hostId, 'mcp.add', {
          catalogId: tpl.id,
          ...(env && Object.keys(env).length > 0 ? { env } : {}),
          ...(forceNew ? { forceNew: true } : {}),
          confirm: true,
          clientRequestId: makeClientRequestId(),
        })
        await loadSnapshot(false)
        setSubTab('installed')
        setSelectedInstanceId(res.item.id)
        onToast('success', t(`已安装 ${tpl.name}`, `Installed ${tpl.enName}`))
      } catch (err) {
        handleMutationError(t(`安装 ${tpl.name} 失败`, `Failed to install ${tpl.enName}`), err)
      } finally {
        setBusyId(null)
      }
    },
    [handleMutationError, hostId, loadSnapshot, onToast, t],
  )

  const handleConfirmMigration = useCallback(
    async (legacyId: string, decision: 'share' | 'keep_native' | 'relink' | 'dismiss', instanceId?: string) => {
      setBusyId(`mig:${legacyId}`)
      try {
        await workspaceRpc(hostId, 'mcp.confirmMigration', {
          legacyId,
          decision,
          ...(instanceId ? { instanceId } : {}),
          clientRequestId: makeClientRequestId(),
        })
        await loadSnapshot(false)
      } catch (err) {
        handleMutationError(t('迁移确认失败', 'Migration confirmation failed'), err)
      } finally {
        setBusyId(null)
      }
    },
    [handleMutationError, hostId, loadSnapshot, t],
  )

  const handleGoogleSignIn = useCallback(async () => {
    setBusyId('google')
    try {
      const res = await rpc<{ url: string }>('google.signIn')
      openExternalUrl(res.url)
    } catch (err) {
      onToast('error', t('打不开 Google 登录', 'Could not open Google sign-in'), err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }, [onToast, t])

  const handleGoogleSignOut = useCallback(async () => {
    setBusyId('google')
    try {
      const res = await rpc<{ google: GoogleStatus }>('google.signOut')
      setGoogle(res.google)
    } catch (err) {
      onToast('error', t('退出 Google 失败', 'Could not sign out'), err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }, [onToast, t])

  const installedAgents = useMemo(() => hostAgents.filter((a) => a.installed), [hostAgents])

  const stats = useMemo(() => {
    let attention = 0
    for (const it of snapshot.items) {
      if (needsAttention(it)) attention++
    }
    return {
      total: snapshot.summary.total,
      attention,
      hidden: snapshot.summary.hidden,
    }
  }, [snapshot.items, snapshot.summary])

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    return snapshot.items.filter((item) => {
      if (onlyAttention && !needsAttention(item)) return false
      if (!q) return true
      return [
        item.name,
        item.label,
        item.description,
        item.publisher,
        item.displayTarget,
        ...item.sources.map((s) => `${s.agentName || ''} ${s.nativeName} ${s.label}`),
      ]
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
  }, [onlyAttention, query, snapshot.items])

  const { installed: installedRows, discovered: discoveredRows } = useMemo(
    () => (onlyAttention ? { installed: filteredItems, discovered: [] } : partitionMcpItems(filteredItems)),
    [filteredItems, onlyAttention],
  )

  const selectedItem = useMemo(
    () => snapshot.items.find((i) => i.id === selectedInstanceId) || null,
    [selectedInstanceId, snapshot.items],
  )

  const itemById = useMemo(() => new Map(snapshot.items.map((i) => [i.id, i])), [snapshot.items])

  const hostOptions = useMemo(
    () => [
      { hostId: 'local', name: t('本机', 'This device'), platform: localPlatform, headless: false },
      ...onlinePeers.map((p) => ({ hostId: p.hostId, name: p.name, platform: p.platform, headless: Boolean(p.headless) })),
    ],
    [localPlatform, onlinePeers, t],
  )

  return (
    <div className="h-full overflow-y-auto px-6 py-7" style={{ background: 'var(--bg-app)' }}>
      {selectedItem ? (
        <McpDetailView
          item={selectedItem}
          agents={hostAgents}
          agentCapabilities={snapshot.agentCapabilities}
          projects={hostProjects}
          google={google}
          isRemoteHost={isRemoteHost}
          busy={busyId === selectedItem.id || (selectedItem.id === 'google' && busyId === 'google')}
          checking={checkingId === selectedItem.id}
          onBack={() => setSelectedInstanceId(null)}
          onUpdatePolicy={handleUpdatePolicy}
          onSetEnabled={handleSetEnabled}
          onSetSecret={handleSetSecret}
          onCheck={handleCheck}
          onForget={handleForget}
          onUnhide={handleUnhide}
          onRemove={handleRemove}
          onGoogleSignIn={handleGoogleSignIn}
          onGoogleSignOut={handleGoogleSignOut}
          onOpenRuntime={runtimeSnap ? () => setShowRuntimeModal(true) : undefined}
          onManageApp={(pluginId) => {
            setSelectedInstanceId(null)
            if (onOpenWorkspaceApp) onOpenWorkspaceApp(pluginId)
            else onOpenMarketplace?.()
          }}
        />
      ) : (
        <div className="mx-auto max-w-[920px] space-y-6 pb-8">
          {/* Top Header */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-[24px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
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
                        onClick={() => setHostId(h.hostId)}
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
                  className="hs-input h-8.5 w-[180px] pr-2.5 pl-8 text-[12.5px] sm:w-[220px]"
                />
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={() => void loadSnapshot(true)}
                title={t('重新扫描本机 MCP 配置', 'Rescan MCP configs')}
                className="hs-btn-surface flex h-8.5 w-8.5 items-center justify-center"
              >
                {loading ? <Loader2 size={13.5} className="animate-spin" /> : <RefreshCw size={13.5} />}
              </button>

              <button
                type="button"
                onClick={() => setShowAddDialog(true)}
                className="hs-btn-primary flex h-8.5 items-center gap-1.5 px-3.5 text-[12.5px]"
              >
                <Plus size={14} />
                <span>{t('添加自定义', 'Add Custom')}</span>
              </button>
            </div>
          </div>

          {/* Single Clean Navigation Row */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="inline-flex items-center rounded-[9px] border p-0.5"
              style={{ background: 'var(--segment-track)', borderColor: 'var(--segment-track-border)' }}
            >
              {([
                { id: 'installed', label: t('已安装', 'Installed') },
                { id: 'discover', label: t('推荐服务', 'Recommended') },
              ] as const).map((tab) => {
                const active = subTab === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSubTab(tab.id)}
                    className="h-[28px] rounded-[7px] px-3.5 text-[12.5px] font-medium transition"
                    style={{
                      background: active ? 'var(--segment-thumb)' : 'transparent',
                      color: active ? 'var(--segment-text-active)' : 'var(--segment-text)',
                      boxShadow: active ? 'var(--segment-thumb-shadow)' : undefined,
                    }}
                  >
                    {tab.label}
                  </button>
                )
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {stats.attention > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSubTab('installed')
                    setOnlyAttention((v) => !v)
                  }}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition"
                  style={{
                    background: onlyAttention ? 'var(--warning)' : 'var(--warning-tint)',
                    color: onlyAttention ? '#ffffff' : 'var(--warning)',
                  }}
                >
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{ background: onlyAttention ? '#ffffff' : 'var(--warning)' }}
                  />
                  <span>{t(`${stats.attention} 项需处理`, `${stats.attention} need attention`)}</span>
                </button>
              )}

              {stats.hidden > 0 && subTab === 'installed' && (
                <button
                  type="button"
                  onClick={() => setIncludeHidden((prev) => !prev)}
                  className="hs-btn-ghost flex !h-7 items-center gap-1 !px-2.5 text-[11.5px]"
                >
                  {includeHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  <span>
                    {includeHidden
                      ? t('收起已隐藏', 'Hide archived')
                      : t(`已隐藏 (${stats.hidden})`, `Hidden (${stats.hidden})`)}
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
                              onClick={() => void handleConfirmMigration(row.legacyId, 'share')}
                              className="hs-btn-surface !h-7 px-2.5 text-[11.5px]"
                            >
                              {t('继续共享', 'Keep Sharing')}
                            </button>
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => void handleConfirmMigration(row.legacyId, 'keep_native')}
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

          {/* ==================== TAB 1: INSTALLED + DISCOVERED ==================== */}
          {subTab === 'installed' && (
            <div className="space-y-8">
              {/* Primary Installed & Managed List */}
              {installedRows.length === 0 && discoveredRows.length === 0 ? (
                <div
                  className="flex flex-col items-center rounded-[14px] border px-6 py-12 text-center"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <div
                    className="flex h-11 w-11 items-center justify-center rounded-[12px]"
                    style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                  >
                    <PlugZap size={20} />
                  </div>
                  <div className="mt-3 text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {onlyAttention
                      ? t('当前没有需要处理的 MCP', 'All MCP servers look good')
                      : snapshot.items.length === 0
                        ? t('还没有已安装的 MCP', 'No MCP servers yet')
                        : t('没有匹配的 MCP 服务', 'No matching MCP servers')}
                  </div>
                  <p className="mt-1 max-w-[400px] text-[12.5px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                    {onlyAttention
                      ? t('所有已启用的服务都状态正常。', 'No missing keys or failed connections.')
                      : snapshot.items.length === 0
                        ? t('可以从「推荐服务」一键安装常用工具，或点击右上角「+ 添加自定义」。', 'Install popular servers from Recommended, or click "+ Add Custom".')
                        : t('试试换个关键词搜索。', 'Try a different search keyword.')}
                  </p>
                  {onlyAttention ? (
                    <button
                      type="button"
                      onClick={() => setOnlyAttention(false)}
                      className="hs-btn-surface mt-4 !h-8 px-3.5 text-[12.5px]"
                    >
                      {t('查看全部', 'Show all')}
                    </button>
                  ) : snapshot.items.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => setSubTab('discover')}
                      className="hs-btn-primary mt-4 flex h-8.5 items-center gap-1.5 px-4 text-[12.5px]"
                    >
                      <Plus size={13.5} />
                      <span>{t('浏览推荐服务', 'Browse Recommended')}</span>
                    </button>
                  ) : null}
                </div>
              ) : (
                <>
                  {installedRows.length > 0 && (
                    <div
                      className="divide-y overflow-hidden rounded-[12px] border"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      {installedRows.map((item) => {
                        const vis = mcpBrandVisual(item.catalogId || item.id, item.name)
                        const subtitle = formatItemSubtitle(item, isEn)
                        const agentInfo = getEffectiveAgentInfo(item, installedAgents, isEn)
                        const status = formatQuietRowStatus(item, item.id === 'google' ? google : null, isEn)
                        const enabled = item.policy.mode !== 'disabled'
                        const isBusy = busyId === item.id || (item.id === 'google' && busyId === 'google')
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
                            onClick={() => setSelectedInstanceId(item.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                setSelectedInstanceId(item.id)
                              }
                            }}
                            className="grid cursor-pointer grid-cols-[minmax(0,1.4fr)_auto] items-center gap-3 px-4 py-3.5 transition hover:bg-[var(--bg-hover)] sm:grid-cols-[minmax(0,1.45fr)_minmax(0,1.05fr)_minmax(110px,0.9fr)_auto]"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              opacity: item.policy.hidden ? 0.58 : 1,
                            }}
                          >
                            {/* Col 1 + 2: Icon + Name + Subtitle */}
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

                            {/* Col 3: Quiet Agent Icons + Summary */}
                            <div className="hidden min-w-0 items-center gap-2 sm:flex">
                              {agentInfo.agentIds.length > 0 && (
                                <span className="flex shrink-0 items-center gap-1">
                                  {agentInfo.agentIds.slice(0, 3).map((aid) => (
                                    <AgentMark key={aid} agentId={aid} size={13.5} />
                                  ))}
                                </span>
                              )}
                              <span className="truncate text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                                {agentInfo.label}
                              </span>
                            </div>

                            {/* Col 4: Calm Status + Optional Inline Action */}
                            <div className="hidden items-center gap-2 sm:flex">
                              <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px]">
                                {dotColor && (
                                  <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dotColor }} />
                                )}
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

                              {status.action === 'configure' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setSelectedInstanceId(item.id)
                                  }}
                                  className="hs-btn-surface h-6.5 shrink-0 px-2.5 text-[11.5px]"
                                >
                                  {t('去配置', 'Configure')}
                                </button>
                              )}
                              {status.action === 'google_signin' && !isRemoteHost && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void handleGoogleSignIn()
                                  }}
                                  className="hs-btn-surface h-6.5 shrink-0 px-2.5 text-[11.5px]"
                                >
                                  {t('连接', 'Connect')}
                                </button>
                              )}
                            </div>

                            {/* Col 5: Ink Switch (or Unhide when hidden) */}
                            <div className="flex shrink-0 items-center justify-end gap-2">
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

                  {/* Lower Section: Discovered in Other Agents (Kettu FoundShelf pattern) */}
                  {discoveredRows.length > 0 && (
                    <section className="space-y-3">
                      <div className="flex flex-wrap items-end justify-between gap-3">
                        <div>
                          <h3 className="text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {t('在其他 Agent 中发现', 'Found in other agents')}
                          </h3>
                          <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                            {t(
                              '已识别本机其他 Agent 的 MCP 配置，纳入后即可共享给全部智能体',
                              'Discovered from your local agent configs. Share once to make them available to every agent.',
                            )}
                          </p>
                        </div>

                        {discoveredRows.length > 1 && (
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => void handleAdoptAllDiscovered(discoveredRows)}
                            className="hs-btn-surface flex h-8 items-center gap-1.5 px-3 text-[12px]"
                          >
                            {busyId === 'adopt_all' && <Loader2 size={12} className="animate-spin" />}
                            <span>{t('全部纳入', 'Share All')}</span>
                          </button>
                        )}
                      </div>

                      <div
                        className="divide-y overflow-hidden rounded-[12px] border"
                        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                      >
                        {discoveredRows.map((item) => {
                          const vis = mcpBrandVisual(item.catalogId || item.id, item.name)
                          const agentInfo = getEffectiveAgentInfo(item, installedAgents, isEn)
                          const sourceLabel = item.sources[0]?.label || (!isRemoteHost ? item.displayTarget : '') || item.transport
                          const isBusy = busyId === item.id || busyId === 'adopt_all'

                          return (
                            <div
                              key={item.id}
                              role="button"
                              tabIndex={0}
                              onClick={() => setSelectedInstanceId(item.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault()
                                  setSelectedInstanceId(item.id)
                                }
                              }}
                              className="grid cursor-pointer grid-cols-[minmax(0,1.4fr)_auto] items-center gap-3 px-4 py-3.5 transition hover:bg-[var(--bg-hover)] sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_auto]"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              {/* Icon + Name + Config File Path */}
                              <div className="flex min-w-0 items-center gap-3">
                                <div
                                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] text-[12px] font-bold"
                                  style={{ background: vis.bg, color: vis.fg }}
                                >
                                  {vis.glyph}
                                </div>
                                <div className="min-w-0">
                                  <div className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                                    {item.name}
                                  </div>
                                  <div className="font-mono-code truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                                    {sourceLabel}
                                  </div>
                                </div>
                              </div>

                              {/* Source Agent */}
                              <div className="hidden min-w-0 items-center gap-2 sm:flex">
                                {agentInfo.agentIds.length > 0 && (
                                  <span className="flex shrink-0 items-center gap-1">
                                    {agentInfo.agentIds.slice(0, 3).map((aid) => (
                                      <AgentMark key={aid} agentId={aid} size={13.5} />
                                    ))}
                                  </span>
                                )}
                                <span className="truncate text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                                  {agentInfo.label}
                                </span>
                              </div>

                              {/* One-click Share button */}
                              <div className="flex shrink-0 justify-end">
                                <button
                                  type="button"
                                  disabled={isBusy || !item.actions.canShare}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void handleSetShare(item.id, true, item.policy.revision)
                                  }}
                                  className="hs-btn-surface flex h-7.5 items-center gap-1.5 px-3 text-[12px]"
                                >
                                  {busyId === item.id && <Loader2 size={12} className="animate-spin" />}
                                  <span>{t('纳入共享', 'Share')}</span>
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )}
                </>
              )}
            </div>
          )}

          {/* ==================== TAB 2: RECOMMENDED SERVERS ==================== */}
          {subTab === 'discover' && (
            <McpDiscoverView
              templates={snapshot.catalog}
              items={snapshot.items}
              google={google}
              isRemoteHost={isRemoteHost}
              query={query}
              busyId={busyId}
              onManageInstance={(instanceId) => {
                setSelectedInstanceId(instanceId)
              }}
              onShareInstance={async (instanceId, rev) => {
                await handleSetShare(instanceId, true, rev)
              }}
              onAddTemplate={handleAddTemplate}
              onGoogleSignIn={handleGoogleSignIn}
              onGoogleSignOut={handleGoogleSignOut}
            />
          )}
        </div>
      )}

      {/* Codex-style Dual-mode Add Custom MCP Modal */}
      <McpAddDialog
        open={showAddDialog}
        isRemoteHost={isRemoteHost}
        agents={hostAgents}
        onClose={() => setShowAddDialog(false)}
        onPreview={handlePreviewAdd}
        onConfirmAdd={handleConfirmCustomAdd}
        onManageExisting={(instanceId) => {
          setSelectedInstanceId(instanceId)
        }}
      />

      {/* Lightweight Runtime Status Modal (on-demand instead of top-level tab) */}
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
