import {
  ArrowUpRight,
  Columns2,
  Grid2x2,
  Network,
  PanelRightOpen,
  Send,
  ShieldAlert,
  Square,
} from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MonitorScope, MonitorViewMode, SplitPaneLayout, SplitPaneSlot } from '../../../app/useSplitMonitor'
import { AgentMark } from '../../../components/AgentMark'
import { BrandOrbitLoader } from '../../../components/BrandOrbitLoader'
import { OsGlyph } from '../../../components/OsGlyph'
import { rpc } from '../../../lib/api'
import { inspectPermissionDetails, type PermissionEntry } from '../../../lib/approval-guard'
import type { CollabHostContext, CollabJumpTarget } from '../../../lib/collab-view'
import { useDesktopI18n } from '../../../lib/i18n'
import type {
  AcpAgentInfo,
  AcpSessionDetail,
  AcpSessionSummary,
  CollabMeta,
  LocalHostInfo,
  RemotePeerSummary,
} from '../../../types'
import { HsocialMarkdownProse } from '../markdown/MarkdownDocument'
import { WorkflowStatusBadge } from '../workflow/WorkflowGraphCanvas'
import { FloatingMiniTopology } from './FloatingMiniTopology'
import { LiveNodeInspectorDrawer } from './LiveNodeInspectorDrawer'
import { LiveTopologyCanvas } from './LiveTopologyCanvas'
import type { Offset2D } from './live-topology-layout'
import {
  buildLiveTopologySnapshot,
  isHiddenMonitorSession,
  type LiveTopologyNode,
  type LiveTopologyStatus,
} from './live-topology-model'

interface SessionOption {
  key: string
  hostId: string
  hostName: string
  platform?: string
  headless?: boolean
  session: AcpSessionSummary
  running: boolean
  canApprove: boolean
}

export interface SplitMonitorViewProps {
  layout: SplitPaneLayout
  viewMode: MonitorViewMode
  scope: MonitorScope
  slots: SplitPaneSlot[]
  localHost?: LocalHostInfo | null
  localSessions: AcpSessionSummary[]
  localRunningIds: Set<string>
  localAgents?: AcpAgentInfo[]
  botSessionIds?: ReadonlySet<string>
  remotePeers: RemotePeerSummary[]
  peerSessionsByHost: Record<string, AcpSessionSummary[]>
  peerRunningIdsByHost: Record<string, string[]>
  peerAgentsByHost?: Record<string, AcpAgentInfo[]>
  hostCtx?: CollabHostContext
  onChangeLayout: (layout: SplitPaneLayout) => void
  onChangeViewMode: (mode: MonitorViewMode) => void
  onChangeScope: (scope: MonitorScope) => void
  onAssignSlot: (slotIndex: number, hostId: string, sessionId: string | null) => void
  onFocusSession: (hostId: string, sessionId: string) => void
  onJumpCollabTarget?: (target: CollabJumpTarget, collab: CollabMeta) => void
  onPreviewFile?: (target: string) => void
  onCopyText?: (text: string, label: string) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

function lastEntryPreview(detail: AcpSessionDetail | null): Array<{ id: string; role: string; text: string }> {
  if (!detail || !Array.isArray(detail.entries)) return []
  const out: Array<{ id: string; role: string; text: string }> = []
  for (const entry of detail.entries.slice(-18)) {
    if (entry.kind === 'user') {
      const text = String(entry.text || '').trim()
      if (text) out.push({ id: entry.id, role: 'user', text })
    } else if (entry.kind === 'assistant') {
      const text = String(entry.text || '').trim()
      if (text) out.push({ id: entry.id, role: 'assistant', text })
    } else if (entry.kind === 'error') {
      const text = String(entry.text || '').trim()
      if (text) out.push({ id: entry.id, role: 'error', text })
    }
  }
  return out.slice(-6)
}

const SplitMonitorPaneCard = memo(function SplitMonitorPaneCard({
  slotIndex,
  slot,
  options,
  hostPeer,
  localHost,
  draftText,
  onChangeDraft,
  onClearDraftIfUnchanged,
  onAssignSlot,
  onInspectSession,
  onFocusSession,
  onPreviewFile,
  onCopyText,
  onToast,
}: {
  slotIndex: number
  slot: SplitPaneSlot
  options: SessionOption[]
  hostPeer: RemotePeerSummary | null
  localHost?: LocalHostInfo | null
  draftText: string
  onChangeDraft: (sessionKey: string, text: string) => void
  onClearDraftIfUnchanged: (sessionKey: string, expectedDraft: string) => void
  onAssignSlot: (slotIndex: number, hostId: string, sessionId: string | null) => void
  onInspectSession: (hostId: string, sessionId: string) => void
  onFocusSession: (hostId: string, sessionId: string) => void
  onPreviewFile?: (target: string) => void
  onCopyText?: (text: string, label: string) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}) {
  const { t } = useDesktopI18n()
  const [detail, setDetail] = useState<AcpSessionDetail | null>(null)
  const [running, setRunning] = useState(false)
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [approvingId, setApprovingId] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const sendingRef = useRef(false)
  const runningRef = useRef(false)
  const pollTokenRef = useRef(0)
  const fetchSeqRef = useRef(0)
  const requestRefreshRef = useRef<() => void>(() => {})
  runningRef.current = running

  const sessionKey = slot.sessionId ? `${slot.hostId}:${slot.sessionId}` : ''
  const hostOffline =
    slot.hostId !== 'local' && (!hostPeer || !hostPeer.online || Boolean(hostPeer.revoked))

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const selectedOption = useMemo(
    () => options.find((o) => o.hostId === slot.hostId && o.session.id === slot.sessionId) ?? null,
    [options, slot.hostId, slot.sessionId],
  )
  const canApprove =
    !hostOffline &&
    (slot.hostId === 'local' ||
      hostPeer?.grant === 'confirm_writes' ||
      hostPeer?.grant === 'full')

  const fetchOnce = useCallback(
    async (token: number) => {
      const targetHostId = slot.hostId
      const targetSessionId = slot.sessionId
      if (!targetSessionId || hostOffline) return
      const reqSeq = ++fetchSeqRef.current
      try {
        const remote = targetHostId !== 'local'
        const res = await rpc<{ session: AcpSessionDetail | null; running: boolean }>(
          remote ? 'peers.sessionDetail' : 'acp.getSession',
          remote ? { hostId: targetHostId, sessionId: targetSessionId } : { sessionId: targetSessionId },
        )
        if (!mountedRef.current || token !== pollTokenRef.current || reqSeq !== fetchSeqRef.current) return
        const nextRunning = Boolean(res?.running)
        runningRef.current = nextRunning
        setDetail(res?.session ?? null)
        setRunning(nextRunning)
      } catch {
        // Keep last known snapshot on transient poll errors
      }
    },
    [hostOffline, slot.hostId, slot.sessionId],
  )

  // Single-flight serialized polling with adaptive cadence (2.5s active, 6s idle)
  useEffect(() => {
    const token = ++pollTokenRef.current
    setDetail(null)
    setRunning(false)
    requestRefreshRef.current = () => {}
    if (!slot.sessionId || hostOffline) {
      setLoading(false)
      return
    }
    let cancelled = false
    let inFlight = false
    let trailingRefresh = false
    let initialized = false
    let timer: number | undefined
    const isHidden = () => typeof document !== 'undefined' && document.hidden
    setLoading(!isHidden())
    const schedule = (delayMs: number) => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => void run(false), delayMs)
    }
    const run = async (force: boolean) => {
      if (cancelled || !mountedRef.current || token !== pollTokenRef.current) return
      if (!force && isHidden()) return
      if (inFlight) {
        if (force) trailingRefresh = true
        return
      }
      if (timer !== undefined) {
        window.clearTimeout(timer)
        timer = undefined
      }
      inFlight = true
      try {
        await fetchOnce(token)
      } finally {
        inFlight = false
      }
      if (cancelled || !mountedRef.current || token !== pollTokenRef.current) return
      if (!initialized) {
        initialized = true
        setLoading(false)
      }
      if (trailingRefresh) {
        trailingRefresh = false
        void run(true)
        return
      }
      if (!isHidden()) {
        schedule(runningRef.current ? 2500 : 6000)
      }
    }
    requestRefreshRef.current = () => void run(true)
    const onVisibility = () => {
      if (cancelled || isHidden()) return
      void run(false)
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    if (!isHidden()) {
      void run(false)
    }
    return () => {
      cancelled = true
      pollTokenRef.current++
      requestRefreshRef.current = () => {}
      if (timer !== undefined) window.clearTimeout(timer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [fetchOnce, hostOffline, slot.hostId, slot.sessionId])

  const pendingApprovals = useMemo<PermissionEntry[]>(() => {
    if (!detail?.entries || hostOffline) return []
    const remote = slot.hostId !== 'local'
    return detail.entries.filter(
      (e): e is PermissionEntry =>
        e.kind === 'permission' && e.status === 'pending' && !(remote && e.localOnly),
    )
  }, [detail, hostOffline, slot.hostId])

  const handleDecision = async (entry: PermissionEntry, decision: 'allow_once' | 'reject') => {
    const targetHostId = slot.hostId
    const targetSessionId = slot.sessionId
    if (!targetSessionId || approvingId || hostOffline) return
    const check = inspectPermissionDetails(entry)
    if (decision === 'allow_once' && (!canApprove || !check.verifiable)) {
      onToast?.(
        'info',
        t('无法在分屏直接放行', 'Cannot approve inline'),
        !canApprove
          ? t('当前远端设备仅开放只读权限', 'Remote device grant is read-only')
          : check.truncated
            ? t('操作内容已截断，请进入完整会话核验后再放行', 'Command is truncated; inspect full session before approving')
            : t('缺少可核验的操作详情，请进入完整会话查看', 'Missing verifiable details; open full session to inspect'),
      )
      return
    }
    setApprovingId(entry.id)
    try {
      const remote = targetHostId !== 'local'
      const res = await rpc<{ ok?: boolean }>(remote ? 'peers.permission' : 'acp.permission', {
        ...(remote ? { hostId: targetHostId } : {}),
        sessionId: targetSessionId,
        permissionId: entry.id,
        decision,
      })
      if (res?.ok === false) {
        onToast?.('info', t('审批已处理或已过期', 'Approval already handled or expired'))
      }
      requestRefreshRef.current()
    } catch (err) {
      onToast?.('error', t('审批提交失败', 'Approval failed'), err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setApprovingId(null)
    }
  }

  const handleSend = async () => {
    const rawDraft = draftText
    const text = rawDraft.trim()
    const targetHostId = slot.hostId
    const targetSessionId = slot.sessionId
    const targetKey = sessionKey
    if (!text || !targetSessionId || hostOffline || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    try {
      const remote = targetHostId !== 'local'
      await rpc(remote ? 'peers.prompt' : 'acp.prompt', {
        ...(remote ? { hostId: targetHostId } : {}),
        sessionId: targetSessionId,
        text,
      })
      onClearDraftIfUnchanged(targetKey, rawDraft)
      if (mountedRef.current && targetHostId === slot.hostId && targetSessionId === slot.sessionId) {
        requestRefreshRef.current()
      }
    } catch (err) {
      onToast?.('error', t('发送失败', 'Failed to send'), err instanceof Error ? err.message : String(err))
    } finally {
      sendingRef.current = false
      if (mountedRef.current) setSending(false)
    }
  }

  const messages = useMemo(() => lastEntryPreview(detail), [detail])
  const isLive = !hostOffline && (running || Boolean(selectedOption?.running))
  const paneStatus: LiveTopologyStatus =
    pendingApprovals.length > 0 || (selectedOption?.session.pendingCount ?? 0) > 0
      ? 'waiting'
      : isLive
        ? 'running'
        : selectedOption?.session.failed
          ? 'error'
          : 'done'

  const slotValue = slot.sessionId ? `${slot.hostId}::${slot.sessionId}` : ''
  const slotInOptions = Boolean(selectedOption)
  const panePlatform = slot.hostId === 'local' ? localHost?.platform : hostPeer?.platform
  const paneHeadless = slot.hostId === 'local' ? localHost?.headless : hostPeer?.headless

  return (
    <div
      className="flex min-h-0 flex-col overflow-hidden rounded-[12px] border"
      style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card)' }}
    >
      {/* Pane Header */}
      <div
        className="flex shrink-0 items-center gap-2 border-b px-3 py-2"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
      >
        <OsGlyph platform={panePlatform} headless={paneHeadless} size={12.5} style={{ color: 'var(--text-secondary)' }} />
        {selectedOption && (
          <BrandOrbitLoader
            kind="agent"
            agentId={selectedOption.session.agentId}
            size={20}
            loading={paneStatus === 'running'}
            tone={slot.hostId === 'local' ? 'fox' : 'remote'}
          />
        )}
        <select
          value={slotValue}
          onChange={(e) => {
            const val = e.target.value
            if (!val) {
              onAssignSlot(slotIndex, 'local', null)
              return
            }
            const [hostId, sessionId] = val.split('::')
            onAssignSlot(slotIndex, hostId, sessionId)
          }}
          className="min-w-0 flex-1 truncate bg-transparent text-[12px] font-medium outline-none"
          style={{ color: 'var(--text-primary)' }}
        >
          <option value="">{t(`窗格 ${slotIndex + 1} · 选择要监控的会话…`, `Pane ${slotIndex + 1} · Pick a session…`)}</option>
          {slot.sessionId && !slotInOptions && (
            <option value={slotValue}>
              {`[${hostPeer?.name || slot.hostId}] ${slot.sessionId} (${t('离线/不可用', 'Offline')})`}
            </option>
          )}
          {options.map((opt) => (
            <option key={opt.key} value={`${opt.hostId}::${opt.session.id}`}>
              {`[${opt.hostName}] ${opt.session.title}${opt.running ? ' ●' : ''}`}
            </option>
          ))}
        </select>

        {slot.sessionId && !hostOffline && (
          <WorkflowStatusBadge
            visualStatus={paneStatus}
            scope={slot.hostId === 'local' ? 'local' : 'device'}
          />
        )}

        {slot.sessionId && !hostOffline && (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => onInspectSession(slot.hostId, slot.sessionId!)}
              title={t('在右侧抽屉查看完整执行步骤与详情', 'Inspect full steps & details')}
              className="hs-icon-btn !h-6 !w-6"
            >
              <PanelRightOpen size={12.5} />
            </button>
            <button
              type="button"
              onClick={() => onFocusSession(slot.hostId, slot.sessionId!)}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-[6px] border px-2 py-0.5 text-[11px] transition hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
            >
              <span>{t('进入', 'Focus')}</span>
              <ArrowUpRight size={11} />
            </button>
          </div>
        )}
      </div>

      {/* Pending approval strip */}
      {pendingApprovals.length > 0 && (
        <div
          className="shrink-0 border-b px-3 py-2"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
        >
          {pendingApprovals.slice(0, 1).map((entry) => {
            const check = inspectPermissionDetails(entry)
            const canClickApprove = canApprove && check.verifiable
            const busy = approvingId === entry.id
            return (
              <div key={entry.id} className="space-y-1.5 text-[11.5px]">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                      <ShieldAlert size={13} style={{ color: 'var(--warning)' }} className="shrink-0" />
                      <span className="font-medium">
                        {t('等待写入审批', 'Write approval required')}
                        {pendingApprovals.length > 1 ? ` (${pendingApprovals.length})` : ''}
                      </span>
                    </div>
                    <pre
                      className="font-mono-code mt-1 max-h-[140px] overflow-auto whitespace-pre-wrap break-all rounded-[6px] border px-2 py-1 text-[11px] leading-snug"
                      style={{
                        background: 'var(--bg-card)',
                        borderColor: 'var(--border-subtle)',
                        color: check.verifiable ? 'var(--text-primary)' : 'var(--danger)',
                      }}
                    >
                      {!check.verifiable
                        ? check.truncated
                          ? t('操作命令过长已截断，请进入完整会话核验后再审批', 'Command truncated — open full session to inspect before approving')
                          : t('缺少可核验的操作详情，请进入完整会话核验后再决定', 'Missing verifiable operation details — open full session to inspect')
                        : check.text}
                    </pre>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 pt-0.5">
                    {canApprove ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDecision(entry, 'reject')}
                          className="rounded-[6px] border px-2 py-0.5 text-[11px] disabled:opacity-45"
                          style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
                        >
                          {t('拒绝', 'Deny')}
                        </button>
                        {canClickApprove ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDecision(entry, 'allow_once')}
                            className="rounded-[6px] px-2 py-0.5 text-[11px] font-medium disabled:opacity-40"
                            style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
                          >
                            {t('放行', 'Approve')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => slot.sessionId && onFocusSession(slot.hostId, slot.sessionId)}
                            className="rounded-[6px] border px-2 py-0.5 text-[11px] font-medium"
                            style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)', background: 'var(--bg-card)' }}
                          >
                            {t('去核验', 'Inspect')}
                          </button>
                        )}
                      </>
                    ) : (
                      <span
                        className="rounded-full border px-2 py-0.5 text-[10.5px]"
                        style={{ borderColor: 'var(--border-default)', color: 'var(--text-tertiary)' }}
                      >
                        {t('只读设备', 'Read-only')}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Message Stream with Proper Markdown Rendering */}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2.5 text-[12.5px]">
        {!slot.sessionId ? (
          <div className="flex h-full items-center justify-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
            {t('从上方下拉选择任意设备上的会话', 'Select any local or remote session above')}
          </div>
        ) : hostOffline ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
            <span>{t('该窗格对应的远端设备当前离线或已撤销授权', 'Remote device for this pane is offline or revoked')}</span>
            <button
              type="button"
              onClick={() => onAssignSlot(slotIndex, 'local', null)}
              className="rounded-[6px] border px-2.5 py-1 text-[11px] hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
            >
              {t('清空此窗格', 'Clear pane')}
            </button>
          </div>
        ) : loading && messages.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2" style={{ color: 'var(--text-tertiary)' }}>
            <BrandOrbitLoader size="xs" tone={slot.hostId === 'local' ? 'fox' : 'remote'} />
            <span>{t('同步会话…', 'Syncing…')}</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
            {t('暂无消息记录', 'No messages yet')}
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className="rounded-[8px] border px-2.5 py-2"
              style={{
                borderColor: m.role === 'error' ? 'var(--danger-border)' : 'var(--border-subtle)',
                background: m.role === 'user' ? 'var(--message-user-bg)' : 'var(--bg-card)',
                color: m.role === 'error' ? 'var(--danger)' : 'var(--text-primary)',
              }}
            >
              <div className="mb-1 text-[10px] font-medium uppercase" style={{ color: 'var(--text-tertiary)' }}>
                {m.role === 'user'
                  ? t('指令', 'Prompt')
                  : m.role === 'error'
                    ? t('错误', 'Error')
                    : selectedOption?.session.agentId || 'Agent'}
              </div>
              {m.role === 'assistant' ? (
                <div className="max-h-[168px] overflow-hidden text-[12.5px]">
                  <HsocialMarkdownProse
                    text={m.text}
                    onCopy={onCopyText ? (txt) => onCopyText(txt, t('内容', 'Content')) : undefined}
                    onPreviewFile={onPreviewFile}
                  />
                </div>
              ) : (
                <div className="line-clamp-4 whitespace-pre-wrap leading-relaxed">{m.text}</div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Quick Reply Footer */}
      {slot.sessionId && !hostOffline && (
        <div className="flex shrink-0 items-center gap-1.5 border-t px-2.5 py-2" style={{ borderColor: 'var(--border-subtle)' }}>
          <input
            value={draftText}
            onChange={(e) => onChangeDraft(sessionKey, e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229 || sending) return
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void handleSend()
              }
            }}
            placeholder={
              canApprove
                ? t('快捷追问或引导…', 'Quick follow-up…')
                : t('只读模式快捷追问…', 'Read-only quick follow-up…')
            }
            className="min-w-0 flex-1 rounded-[7px] border bg-transparent px-2.5 py-1 text-[12px] outline-none"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
          <button
            type="button"
            disabled={sending || !draftText.trim()}
            onClick={() => void handleSend()}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] disabled:opacity-40"
            style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
            title={t('发送', 'Send')}
          >
            {sending ? (
              <BrandOrbitLoader size={14} tone={slot.hostId === 'local' ? 'fox' : 'remote'} />
            ) : (
              <Send size={12} />
            )}
          </button>
        </div>
      )}
    </div>
  )
})

export const SplitMonitorView = memo(function SplitMonitorView({
  layout,
  viewMode,
  scope,
  slots,
  localHost = null,
  localSessions,
  localRunningIds,
  localAgents = [],
  botSessionIds,
  remotePeers,
  peerSessionsByHost,
  peerRunningIdsByHost,
  peerAgentsByHost = {},
  hostCtx,
  onChangeLayout,
  onChangeViewMode,
  onChangeScope,
  onAssignSlot,
  onFocusSession,
  onJumpCollabTarget,
  onPreviewFile,
  onCopyText,
  onToast,
}: SplitMonitorViewProps) {
  const { isEn, t } = useDesktopI18n()
  const [draftsBySession, setDraftsBySession] = useState<Record<string, string>>({})
  const [deviceFilter, setDeviceFilter] = useState<string>('all')
  const [agentFilter, setAgentFilter] = useState<string>('all')
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null)
  const [deviceOffsets, setDeviceOffsets] = useState<Record<string, Offset2D>>({})
  const [nodeOffsets, setNodeOffsets] = useState<Record<string, Offset2D>>({})
  const workspaceStageRef = useRef<HTMLDivElement | null>(null)
  const splitStageRef = useRef<HTMLDivElement | null>(null)
  const [stageWidth, setStageWidth] = useState(1120)
  const [splitStageWidth, setSplitStageWidth] = useState(960)

  const handleResetOffsets = useCallback(() => {
    setDeviceOffsets({})
    setNodeOffsets({})
  }, [])

  const handleChangeDraft = useCallback((sessionKey: string, text: string) => {
    if (!sessionKey) return
    setDraftsBySession((prev) => ({ ...prev, [sessionKey]: text }))
  }, [])

  const handleClearDraftIfUnchanged = useCallback((sessionKey: string, expectedDraft: string) => {
    if (!sessionKey) return
    setDraftsBySession((prev) => {
      if ((prev[sessionKey] ?? '') !== expectedDraft) return prev
      return { ...prev, [sessionKey]: '' }
    })
  }, [])

  // Build live topology snapshot (auto-falls back to recent sessions when 0 running!)
  const snapshot = useMemo(
    () =>
      buildLiveTopologySnapshot({
        localHost,
        localSessions,
        localRunningIds,
        localAgents,
        botSessionIds,
        remotePeers,
        peerSessionsByHost,
        peerRunningIdsByHost,
        peerAgentsByHost,
        scope,
        deviceFilter,
        agentFilter,
        isEn,
      }),
    [
      agentFilter,
      botSessionIds,
      deviceFilter,
      isEn,
      localAgents,
      localHost,
      localRunningIds,
      localSessions,
      peerAgentsByHost,
      peerRunningIdsByHost,
      peerSessionsByHost,
      remotePeers,
      scope,
    ],
  )

  // Always keep an unfiltered live snapshot for the floating PiP mini-topology in Split View
  const liveMiniSnapshot = useMemo(
    () =>
      buildLiveTopologySnapshot({
        localHost,
        localSessions,
        localRunningIds,
        localAgents,
        botSessionIds,
        remotePeers,
        peerSessionsByHost,
        peerRunningIdsByHost,
        peerAgentsByHost,
        scope,
        deviceFilter: 'all',
        agentFilter: 'all',
        isEn,
      }),
    [
      botSessionIds,
      isEn,
      localAgents,
      localHost,
      localRunningIds,
      localSessions,
      peerAgentsByHost,
      peerRunningIdsByHost,
      peerSessionsByHost,
      remotePeers,
      scope,
    ],
  )

  // Reset stale filters if the filtered host or agent disappeared from available options
  useEffect(() => {
    if (deviceFilter !== 'all' && !snapshot.availableDevices.some((d) => d.hostId === deviceFilter)) {
      setDeviceFilter('all')
    }
  }, [deviceFilter, snapshot.availableDevices])

  useEffect(() => {
    if (agentFilter !== 'all' && !snapshot.availableAgents.some((a) => a.agentId === agentFilter)) {
      setAgentFilter('all')
    }
  }, [agentFilter, snapshot.availableAgents])

  // Observe unified monitor stage width synchronously before paint so LiveNodeInspectorDrawer sizes cleanly
  useLayoutEffect(() => {
    const el = workspaceStageRef.current
    if (!el) return
    const sync = () => {
      const w = Math.round(el.getBoundingClientRect().width)
      if (w > 0) setStageWidth((prev) => (Math.abs(prev - w) >= 4 ? w : prev))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', sync)
      return () => window.removeEventListener('resize', sync)
    }
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Observe Split View stage width independently so FloatingMiniTopology adapts even when the drawer is docked
  useEffect(() => {
    if (viewMode !== 'split') return
    const el = splitStageRef.current
    if (!el) return
    const sync = () => {
      const w = Math.round(el.getBoundingClientRect().width)
      if (w > 0) setSplitStageWidth((prev) => (Math.abs(prev - w) >= 4 ? w : prev))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', sync)
      return () => window.removeEventListener('resize', sync)
    }
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [viewMode])

  const peerByHostId = useMemo(
    () => new Map(remotePeers.map((p) => [p.hostId, p])),
    [remotePeers],
  )

  const options = useMemo<SessionOption[]>(() => {
    const out: SessionOption[] = []
    for (const s of localSessions) {
      if (isHiddenMonitorSession(s, botSessionIds)) continue
      out.push({
        key: `local:${s.id}`,
        hostId: 'local',
        hostName: localHost?.name || t('本机', 'Local'),
        platform: localHost?.platform,
        headless: localHost?.headless,
        session: s,
        running: localRunningIds.has(s.id),
        canApprove: true,
      })
    }
    for (const peer of remotePeers) {
      if (!peer.online || peer.revoked) continue
      const list = peerSessionsByHost[peer.hostId] || []
      const runSet = new Set(peerRunningIdsByHost[peer.hostId] || [])
      const canApprove = peer.grant === 'confirm_writes' || peer.grant === 'full'
      for (const s of list) {
        if (isHiddenMonitorSession(s)) continue
        out.push({
          key: `${peer.hostId}:${s.id}`,
          hostId: peer.hostId,
          hostName: peer.name,
          platform: peer.platform,
          headless: peer.headless,
          session: s,
          running: runSet.has(s.id),
          canApprove,
        })
      }
    }
    return out
  }, [
    botSessionIds,
    localHost?.headless,
    localHost?.name,
    localHost?.platform,
    localRunningIds,
    localSessions,
    peerRunningIdsByHost,
    peerSessionsByHost,
    remotePeers,
    t,
  ])

  // Lookup inspected node across active snapshot, mini snapshot, or any visible session option
  const selectedNode = useMemo<LiveTopologyNode | null>(() => {
    if (!selectedNodeKey) return null
    const found =
      snapshot.nodes.find((n) => n.key === selectedNodeKey) ??
      liveMiniSnapshot.nodes.find((n) => n.key === selectedNodeKey)
    if (found) return found
    // Fallback if user inspected a split pane session outside the recent/live window
    const opt = options.find((o) => o.key === selectedNodeKey)
    if (!opt) return null
    const single = buildLiveTopologySnapshot({
      localHost,
      localSessions: opt.hostId === 'local' ? [opt.session] : [],
      localRunningIds,
      localAgents,
      remotePeers: opt.hostId === 'local' ? [] : remotePeers.filter((p) => p.hostId === opt.hostId),
      peerSessionsByHost: opt.hostId === 'local' ? {} : { [opt.hostId]: [opt.session] },
      peerRunningIdsByHost,
      peerAgentsByHost,
      scope: 'recent',
      deviceFilter: 'all',
      agentFilter: 'all',
      isEn,
      recentLimit: 1,
    })
    return single.nodes[0] ?? null
  }, [
    isEn,
    liveMiniSnapshot.nodes,
    localAgents,
    localHost,
    localRunningIds,
    options,
    peerAgentsByHost,
    peerRunningIdsByHost,
    remotePeers,
    selectedNodeKey,
    snapshot.nodes,
  ])

  const effectiveHostCtx = useMemo<CollabHostContext>(
    () =>
      hostCtx ?? {
        executionHostId: 'local',
        localHost,
        remotePeers,
        localSessions,
        localRunningIds,
        peerSessionsByHost,
        peerRunningIdsByHost,
      },
    [hostCtx, localHost, localRunningIds, localSessions, peerRunningIdsByHost, peerSessionsByHost, remotePeers],
  )

  const visibleSlots = slots.slice(0, layout === 4 ? 4 : 2)
  const visibleSplitKeys = useMemo(
    () => new Set(visibleSlots.filter((s) => s.sessionId).map((s) => `${s.hostId}:${s.sessionId}`)),
    [visibleSlots],
  )

  const handleSelectNode = useCallback((node: LiveTopologyNode) => {
    setSelectedNodeKey(node.key)
  }, [])

  const handleInspectSession = useCallback((hostId: string, sessionId: string) => {
    setSelectedNodeKey(`${hostId}:${sessionId}`)
  }, [])

  const showDeviceChips = viewMode === 'topology' && snapshot.availableDevices.length > 1
  const showAgentChips = viewMode === 'topology' && snapshot.availableAgents.length > 1

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden" style={{ background: 'var(--bg-app)' }}>
      {/* Unified Restrained Monitor Toolbar */}
      <div
        className="flex min-h-[42px] shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3.5 py-1.5"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {/* Scope switcher */}
          <div className="hs-seg inline-flex" role="group" aria-label={t('监控范围', 'Monitor scope')}>
            <button
              type="button"
              onClick={() => onChangeScope('live')}
              className={`hs-seg-btn !h-[24px] !px-2.5 !text-[11.5px] ${scope === 'live' ? 'hs-seg-btn-active' : ''}`}
            >
              {t('运行中', 'Live')}
            </button>
            <button
              type="button"
              onClick={() => onChangeScope('recent')}
              className={`hs-seg-btn !h-[24px] !px-2.5 !text-[11.5px] ${scope === 'recent' ? 'hs-seg-btn-active' : ''}`}
            >
              {t('含最近活跃', 'Recent')}
            </button>
          </div>

          {/* Contextual Device Filter Chips */}
          {showDeviceChips && (
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setDeviceFilter('all')}
                className="h-[22px] rounded-full border px-2 text-[11px] font-medium transition"
                style={{
                  background: deviceFilter === 'all' ? 'var(--fill-ink)' : 'var(--bg-card)',
                  borderColor: deviceFilter === 'all' ? 'var(--fill-ink)' : 'var(--border-default)',
                  color: deviceFilter === 'all' ? 'var(--on-fill)' : 'var(--text-secondary)',
                }}
              >
                {t('全部设备', 'All devices')}
              </button>
              {snapshot.availableDevices.map((dev) => {
                const active = deviceFilter === dev.hostId
                return (
                  <button
                    key={dev.hostId}
                    type="button"
                    onClick={() => setDeviceFilter(active ? 'all' : dev.hostId)}
                    className="inline-flex h-[22px] items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition"
                    style={{
                      background: active ? 'var(--fill-ink)' : 'var(--bg-card)',
                      borderColor: active ? 'var(--fill-ink)' : 'var(--border-default)',
                      color: active ? 'var(--on-fill)' : 'var(--text-secondary)',
                    }}
                  >
                    <OsGlyph platform={dev.platform} headless={dev.headless} size={11} />
                    <span className="max-w-[110px] truncate">{dev.hostName}</span>
                    <span className="tabular opacity-70">{dev.count}</span>
                  </button>
                )
              })}
            </div>
          )}

          {/* Contextual Agent Filter Chips */}
          {showAgentChips && (
            <div className="flex flex-wrap items-center gap-1">
              {snapshot.availableAgents.map((ag) => {
                const active = agentFilter === ag.agentId
                return (
                  <button
                    key={ag.agentId}
                    type="button"
                    onClick={() => setAgentFilter(active ? 'all' : ag.agentId)}
                    className="inline-flex h-[22px] items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition"
                    style={{
                      background: active ? 'var(--fill-ink)' : 'var(--bg-card)',
                      borderColor: active ? 'var(--fill-ink)' : 'var(--border-default)',
                      color: active ? 'var(--on-fill)' : 'var(--text-secondary)',
                    }}
                  >
                    <AgentMark agentId={ag.agentId} size={11.5} />
                    <span>{ag.agentLabel}</span>
                    <span className="tabular opacity-70">{ag.count}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* View Mode Switcher: Topology Canvas (default) | 2 Split | 4 Grid | Single */}
        <div className="hs-seg inline-flex shrink-0" role="group" aria-label={t('监控视图模式', 'Monitor view mode')}>
          <button
            type="button"
            onClick={() => onChangeViewMode('topology')}
            className={`hs-seg-btn !inline-flex !items-center !gap-1 !px-2 !py-0.5 !text-[11.5px] ${
 viewMode === 'topology' ? 'hs-seg-btn-active' : ''
 }`}
          >
            <Network size={11.5} />
            <span>{t('拓扑画布', 'Topology')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onChangeViewMode('split')
              if (layout !== 2) onChangeLayout(2)
            }}
            className={`hs-seg-btn !inline-flex !items-center !gap-1 !px-2 !py-0.5 !text-[11.5px] ${
 viewMode === 'split' && layout === 2 ? 'hs-seg-btn-active' : ''
 }`}
          >
            <Columns2 size={11} />
            <span>{t('2 分屏', '2 Split')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onChangeViewMode('split')
              if (layout !== 4) onChangeLayout(4)
            }}
            className={`hs-seg-btn !inline-flex !items-center !gap-1 !px-2 !py-0.5 !text-[11.5px] ${
 viewMode === 'split' && layout === 4 ? 'hs-seg-btn-active' : ''
 }`}
          >
            <Grid2x2 size={11} />
            <span>{t('4 宫格', '4 Grid')}</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeLayout(1)}
            className="hs-seg-btn !inline-flex !items-center !gap-1 !px-2 !py-0.5 !text-[11.5px]"
          >
            <Square size={10.5} />
            <span>{t('单窗', 'Single')}</span>
          </button>
        </div>
      </div>

      {/* Workspace Stage + Right Slide-Out / Docked Detail Drawer */}
      <div ref={workspaceStageRef} className="@container relative flex min-h-0 flex-1 overflow-hidden">
        {viewMode === 'topology' ? (
          <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
            <LiveTopologyCanvas
              snapshot={snapshot}
              selectedKey={selectedNodeKey}
              fitTriggerKey={`${scope}|${deviceFilter}|${agentFilter}|${selectedNode ? 'open' : 'closed'}`}
              deviceOffsets={deviceOffsets}
              nodeOffsets={nodeOffsets}
              onChangeDeviceOffsets={setDeviceOffsets}
              onChangeNodeOffsets={setNodeOffsets}
              onResetOffsets={handleResetOffsets}
              onSelectNode={handleSelectNode}
              onOpenFullSession={onFocusSession}
              onShowRecent={scope === 'live' ? () => onChangeScope('recent') : undefined}
            />
          </div>
        ) : (
          <div ref={splitStageRef} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <div
              className={`grid min-h-0 flex-1 gap-3 p-3 ${
 layout === 4 ? 'grid-cols-1 grid-rows-4 md:grid-cols-2 md:grid-rows-2' : 'grid-cols-1 md:grid-cols-2'
 }`}
            >
              {visibleSlots.map((slot, idx) => {
                const sKey = slot.sessionId ? `${slot.hostId}:${slot.sessionId}` : ''
                return (
                  <SplitMonitorPaneCard
                    key={`${slot.slotId}:${slot.hostId}:${slot.sessionId ?? ''}`}
                    slotIndex={idx}
                    slot={slot}
                    options={options}
                    hostPeer={slot.hostId === 'local' ? null : peerByHostId.get(slot.hostId) ?? null}
                    localHost={localHost}
                    draftText={sKey ? draftsBySession[sKey] ?? '' : ''}
                    onChangeDraft={handleChangeDraft}
                    onClearDraftIfUnchanged={handleClearDraftIfUnchanged}
                    onAssignSlot={onAssignSlot}
                    onInspectSession={handleInspectSession}
                    onFocusSession={onFocusSession}
                    onPreviewFile={onPreviewFile}
                    onCopyText={onCopyText}
                    onToast={onToast}
                  />
                )
              })}
            </div>

            {/* Adaptive Top-Right Floating Live Topology Overlay during Split Mode */}
            <FloatingMiniTopology
              snapshot={liveMiniSnapshot}
              visibleSplitKeys={visibleSplitKeys}
              selectedKey={selectedNodeKey}
              deviceOffsets={deviceOffsets}
              nodeOffsets={nodeOffsets}
              stageWidth={splitStageWidth}
              onSelectNode={handleSelectNode}
              onExpandToCanvas={() => onChangeViewMode('topology')}
            />
          </div>
        )}

        {/* Right Detail Drawer (shared across Topology Canvas & Split View) */}
        <LiveNodeInspectorDrawer
          node={selectedNode}
          hostCtx={effectiveHostCtx}
          stageWidth={stageWidth}
          onClose={() => setSelectedNodeKey(null)}
          onOpenFullSession={onFocusSession}
          onSelectChildNode={(hid, sid) => setSelectedNodeKey(`${hid}:${sid}`)}
          onJumpCollabTarget={onJumpCollabTarget}
          onPreviewFile={onPreviewFile}
          onCopyText={onCopyText}
        />
      </div>
    </div>
  )
})
