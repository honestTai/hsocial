import { ArrowUpRight, ChevronDown, ChevronUp, Columns2, Grid2x2, Loader2, Send, ShieldAlert, Square } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SplitPaneLayout, SplitPaneSlot } from '../../../app/useSplitMonitor'
import { AgentMark } from '../../../components/AgentMark'
import { rpc } from '../../../lib/api'
import { inspectPermissionDetails, type PermissionEntry } from '../../../lib/approval-guard'
import { useDesktopI18n } from '../../../lib/i18n'
import type { AcpSessionDetail, AcpSessionSummary, RemotePeerSummary } from '../../../types'

interface SessionOption {
  key: string
  hostId: string
  hostName: string
  session: AcpSessionSummary
  running: boolean
  canApprove: boolean
}

interface SplitMonitorViewProps {
  layout: SplitPaneLayout
  slots: SplitPaneSlot[]
  localSessions: AcpSessionSummary[]
  localRunningIds: Set<string>
  remotePeers: RemotePeerSummary[]
  peerSessionsByHost: Record<string, AcpSessionSummary[]>
  peerRunningIdsByHost: Record<string, string[]>
  onChangeLayout: (layout: SplitPaneLayout) => void
  onAssignSlot: (slotIndex: number, hostId: string, sessionId: string | null) => void
  onFocusSession: (hostId: string, sessionId: string) => void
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
  return out.slice(-8)
}

const SplitMonitorPaneCard = memo(function SplitMonitorPaneCard({
  slotIndex,
  slot,
  options,
  hostPeer,
  draftText,
  onChangeDraft,
  onClearDraftIfUnchanged,
  onAssignSlot,
  onFocusSession,
  onToast,
}: {
  slotIndex: number
  slot: SplitPaneSlot
  options: SessionOption[]
  hostPeer: RemotePeerSummary | null
  draftText: string
  onChangeDraft: (sessionKey: string, text: string) => void
  onClearDraftIfUnchanged: (sessionKey: string, expectedDraft: string) => void
  onAssignSlot: (slotIndex: number, hostId: string, sessionId: string | null) => void
  onFocusSession: (hostId: string, sessionId: string) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}) {
  const { t } = useDesktopI18n()
  const [detail, setDetail] = useState<AcpSessionDetail | null>(null)
  const [running, setRunning] = useState(false)
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [approvingId, setApprovingId] = useState<string | null>(null)
  const [expandedApprovalId, setExpandedApprovalId] = useState<string | null>(null)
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

  const fetchOnce = useCallback(async (token: number) => {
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
      setDetail(res?.session ?? null)
      setRunning(Boolean(res?.running))
    } catch {
      // Keep last known snapshot on transient poll errors
    }
  }, [hostOffline, slot.hostId, slot.sessionId])

  // Single-flight serialized polling with adaptive cadence (2.5s active, 6s idle),
  // automatic pause while window is hidden, and unified post-action trailing refresh.
  useEffect(() => {
    const token = ++pollTokenRef.current
    setDetail(null)
    setRunning(false)
    setExpandedApprovalId(null)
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
      // Only clear draft if the user has not kept typing while the send was in flight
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
  const slotValue = slot.sessionId ? `${slot.hostId}::${slot.sessionId}` : ''
  const slotInOptions = Boolean(selectedOption)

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
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{
            background: hostOffline
              ? 'var(--text-disabled)'
              : pendingApprovals.length > 0
                ? 'var(--fox)'
                : isLive
                  ? 'var(--success)'
                  : 'var(--border-strong)',
          }}
        />
        {selectedOption && <AgentMark agentId={selectedOption.session.agentId} size={13} />}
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
          <button
            type="button"
            onClick={() => onFocusSession(slot.hostId, slot.sessionId!)}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-[6px] border px-2 py-0.5 text-[11px] transition hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
          >
            <span>{t('进入', 'Focus')}</span>
            <ArrowUpRight size={11} />
          </button>
        )}
      </div>

      {/* Pending approval strip: shows verifiable command detail only; blocks blind/truncated approvals */}
      {pendingApprovals.length > 0 && (
        <div
          className="shrink-0 border-b px-3 py-2"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
        >
          {pendingApprovals.slice(0, 1).map((entry) => {
            const check = inspectPermissionDetails(entry)
            const isExpanded = expandedApprovalId === entry.id
            const canClickApprove = canApprove && check.verifiable
            const busy = approvingId === entry.id
            return (
              <div key={entry.id} className="space-y-1.5 text-[11.5px]">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                      <ShieldAlert size={13} style={{ color: 'var(--fox)' }} className="shrink-0" />
                      <span className="font-medium">
                        {t('等待写入审批', 'Write approval required')}
                        {pendingApprovals.length > 1 ? ` (${pendingApprovals.length})` : ''}
                      </span>
                      {check.verifiable && check.text.length > 72 && (
                        <button
                          type="button"
                          onClick={() => setExpandedApprovalId(isExpanded ? null : entry.id)}
                          className="inline-flex items-center gap-0.5 text-[10.5px] underline"
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          <span>{isExpanded ? t('收起', 'Less') : t('完整命令', 'Full')}</span>
                          {isExpanded ? <ChevronUp size={10.5} /> : <ChevronDown size={10.5} />}
                        </button>
                      )}
                    </div>
                    <pre
                      className={`font-mono-code mt-1 rounded-[6px] border px-2 py-1 text-[11px] leading-snug ${
                        isExpanded ? 'max-h-[140px] overflow-auto whitespace-pre-wrap break-all' : 'truncate'
                      }`}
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

      {/* Message Tail */}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2.5 text-[12px]">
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
          <div className="flex h-full items-center justify-center gap-1.5" style={{ color: 'var(--text-tertiary)' }}>
            <Loader2 size={13} className="animate-spin" />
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
              <div className="mb-0.5 text-[10px] font-medium uppercase" style={{ color: 'var(--text-tertiary)' }}>
                {m.role === 'user'
                  ? t('指令', 'Prompt')
                  : m.role === 'error'
                    ? t('错误', 'Error')
                    : selectedOption?.session.agentId || 'Agent'}
              </div>
              <div className="line-clamp-4 whitespace-pre-wrap leading-relaxed">{m.text}</div>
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
            {sending ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
          </button>
        </div>
      )}
    </div>
  )
})

export const SplitMonitorView = memo(function SplitMonitorView({
  layout,
  slots,
  localSessions,
  localRunningIds,
  remotePeers,
  peerSessionsByHost,
  peerRunningIdsByHost,
  onChangeLayout,
  onAssignSlot,
  onFocusSession,
  onToast,
}: SplitMonitorViewProps) {
  const { t } = useDesktopI18n()
  const [draftsBySession, setDraftsBySession] = useState<Record<string, string>>({})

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

  const peerByHostId = useMemo(
    () => new Map(remotePeers.map((p) => [p.hostId, p])),
    [remotePeers],
  )

  const options = useMemo<SessionOption[]>(() => {
    const out: SessionOption[] = []
    for (const s of localSessions) {
      if (s.archived) continue
      out.push({
        key: `local:${s.id}`,
        hostId: 'local',
        hostName: t('本机', 'Local'),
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
        if (s.archived) continue
        out.push({
          key: `${peer.hostId}:${s.id}`,
          hostId: peer.hostId,
          hostName: peer.name,
          session: s,
          running: runSet.has(s.id),
          canApprove,
        })
      }
    }
    return out
  }, [localRunningIds, localSessions, peerRunningIdsByHost, peerSessionsByHost, remotePeers, t])

  const visibleSlots = slots.slice(0, layout === 4 ? 4 : 2)

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden" style={{ background: 'var(--bg-app)' }}>
      <header
        className="flex h-11 shrink-0 items-center justify-between gap-3 border-b px-4"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-2">
          <Columns2 size={14.5} style={{ color: 'var(--text-primary)' }} />
          <span className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t('多会话并排监控', 'Multi-Session Split Monitor')}
          </span>
          <span className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
            {t('支持跨设备实时监控、就地审批与快捷追问', 'Monitor, approve & steer sessions across devices')}
          </span>
        </div>

        <div className="hs-seg inline-flex">
          <button
            type="button"
            onClick={() => onChangeLayout(1)}
            className="hs-seg-btn !inline-flex !items-center !gap-1 !px-2 !py-0.5 !text-[11.5px]"
          >
            <Square size={11} />
            <span>{t('单屏', 'Single')}</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeLayout(2)}
            className={`hs-seg-btn !inline-flex !items-center !gap-1 !px-2 !py-0.5 !text-[11.5px] ${layout === 2 ? 'hs-seg-btn-active' : ''}`}
          >
            <Columns2 size={11} />
            <span>{t('2 分屏', '2 Split')}</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeLayout(4)}
            className={`hs-seg-btn !inline-flex !items-center !gap-1 !px-2 !py-0.5 !text-[11.5px] ${layout === 4 ? 'hs-seg-btn-active' : ''}`}
          >
            <Grid2x2 size={11} />
            <span>{t('4 宫格', '4 Grid')}</span>
          </button>
        </div>
      </header>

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
              draftText={sKey ? draftsBySession[sKey] ?? '' : ''}
              onChangeDraft={handleChangeDraft}
              onClearDraftIfUnchanged={handleClearDraftIfUnchanged}
              onAssignSlot={onAssignSlot}
              onFocusSession={onFocusSession}
              onToast={onToast}
            />
          )
        })}
      </div>
    </div>
  )
})
