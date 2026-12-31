import {
  AlertCircle,
  Archive,
  ArrowUpRight,
  ChevronRight,
  GitBranch,
  RefreshCw,
  Send,
  ShieldAlert,
  Square,
} from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AgentMark } from '../../../components/AgentMark'
import { AgentQuestionCard } from '../../../components/AgentQuestionCard'
import { BrandOrbitLoader } from '../../../components/BrandOrbitLoader'
import { CollabProbePill, CollabRelayGroup } from '../../../components/CollabRelayCard'
import { OsGlyph } from '../../../components/OsGlyph'
import { SmoothCollapse } from '../../../components/SmoothCollapse'
import { ThinkingBars, ThoughtText, ToolGroup } from '../../../components/TurnSteps'
import { rpc, subscribeEventChannels } from '../../../lib/api'
import {
  DESKTOP_SUBSCRIPTION_CLIENT_ID,
  formatCollabDuration,
  isRichCollabAction,
  type CollabHostContext,
  type CollabJumpTarget,
} from '../../../lib/collab-view'
import { inspectPermissionDetails } from '../../../lib/approval-guard'
import { useDesktopI18n } from '../../../lib/i18n'
import { groupSteps, summarizeTools } from '../../../lib/step-format'
import type { AcpEntry, AcpSessionDetail, CollabMeta } from '../../../types'
import { HsocialMarkdownProse } from '../markdown/MarkdownDocument'
import type { WorkflowNode } from './workflow-model'

type InspectorThoughtEntry = {
  id: string
  kind: 'thought'
  text: string
  at: string
  streaming?: boolean
  startedAt?: number
  durationMs?: number
}
type InspectorToolEntry = Extract<AcpEntry, { kind: 'tool' }>
type InspectorStepEntry = InspectorThoughtEntry | InspectorToolEntry
type InspectorPlainEntry =
  | {
      id: string
      kind: 'user' | 'assistant' | 'error'
      text: string
      at: string
      streaming?: boolean
    }
  | Extract<AcpEntry, { kind: 'permission' }>
  | Extract<AcpEntry, { kind: 'question' }>

type InspectorBlock =
  | { kind: 'steps'; id: string; entries: InspectorStepEntry[]; turnFinished: boolean }
  | { kind: 'entry'; entry: InspectorPlainEntry }

function buildInspectorBlocks(entries: readonly AcpEntry[], running: boolean): InspectorBlock[] {
  const blocks: InspectorBlock[] = []
  let pendingSteps: InspectorStepEntry[] = []

  const flushSteps = (turnFinished: boolean) => {
    if (pendingSteps.length === 0) return
    blocks.push({
      kind: 'steps',
      id: pendingSteps[0].id,
      entries: pendingSteps,
      turnFinished,
    })
    pendingSteps = []
  }

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.kind === 'compaction') continue
    if (entry.kind === 'thought') {
      pendingSteps.push({
        id: entry.id,
        kind: 'thought',
        text: entry.text,
        at: entry.at,
        streaming: entry.streaming,
        startedAt: entry.startedAt,
        durationMs: entry.durationMs,
      })
      continue
    }
    if (entry.kind === 'tool') {
      pendingSteps.push(entry)
      continue
    }
    flushSteps(true)
    blocks.push({ kind: 'entry', entry: entry as InspectorPlainEntry })
  }

  flushSteps(!running)
  return blocks
}

const InspectorStepsBlock = memo(function InspectorStepsBlock({
  entries,
  turnFinished,
  hostCtx,
  onSelectChildNode,
  onJumpCollabTarget,
  onOpenHostSession,
}: {
  entries: InspectorStepEntry[]
  turnFinished: boolean
  hostCtx: CollabHostContext
  onSelectChildNode?: (hostId: string, sessionId: string) => void
  onJumpCollabTarget?: (target: CollabJumpTarget, collab: CollabMeta) => void
  onOpenHostSession?: (hostId: string, sessionId: string, meta?: { hostName?: string; platform?: string }) => void
}) {
  const { isEn, t } = useDesktopI18n()
  const steps = useMemo(() => groupSteps(entries), [entries])
  const toolSteps = useMemo(() => steps.flatMap((s) => (s.kind === 'tools' ? s.tools : [])), [steps])
  const hasRunning = toolSteps.some((s) => s.status === 'running') || entries.some((e) => e.kind === 'thought' && e.streaming)
  const [manualOpen, setManualOpen] = useState<boolean | null>(null)
  // Keep steps expanded by default in the node inspector so detailed agent process is immediately readable!
  const isOpen = manualOpen ?? true

  const summary = useMemo(() => {
    const parts: string[] = []
    if (entries.some((e) => e.kind === 'thought')) {
      parts.push(isEn ? 'Reasoning' : '思考过程')
    }
    if (toolSteps.length > 0) {
      parts.push(summarizeTools(toolSteps, isEn))
    }
    return parts.join(' · ') || (isEn ? 'Execution steps' : '执行步骤')
  }, [entries, isEn, toolSteps])

  if (steps.length === 0) return null

  // Pure tool-only step blocks already render a self-contained ToolGroup card (with its own
  // collapsible summary header for >= 3 calls). Avoid wrapping it in a duplicate outer toggle.
  if (steps.length === 1 && steps[0].kind === 'tools') {
    return <ToolGroup tools={steps[0].tools} />
  }

  const handleNestedJump = (target: CollabJumpTarget, collab: CollabMeta) => {
    if (target.kind === 'session' && onSelectChildNode) {
      onSelectChildNode(target.hostId, target.sessionId)
      return
    }
    onJumpCollabTarget?.(target, collab)
  }

  return (
    <div className="my-1.5">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setManualOpen(!isOpen)}
        className="inline-flex max-w-full items-center gap-1.5 rounded-[7px] px-1.5 py-1 text-left text-[12px] transition hover:bg-[var(--bg-hover)]"
        style={{ color: 'var(--thread-muted)' }}
      >
        <span className="flex w-3.5 shrink-0 items-center justify-center">
          {hasRunning && !turnFinished ? (
            <ThinkingBars />
          ) : (
            <ChevronRight
              size={13}
              className={`transition-transform duration-200 ease-out ${isOpen ? 'rotate-90' : ''}`}
            />
          )}
        </span>
        <span className="truncate font-medium">{summary}</span>
      </button>

      <SmoothCollapse open={isOpen} unmountOnExit>
        <div className="ks-step-rail mt-1 space-y-2">
          {steps.map((step) => {
            if (step.kind === 'tools') {
              return <ToolGroup key={step.id} tools={step.tools} />
            }
            if (step.kind === 'collab') {
              if (!isRichCollabAction(step.collab)) {
                return <CollabProbePill key={step.id} collab={step.collab} />
              }
              return (
                <CollabRelayGroup
                  key={step.id}
                  collabs={[step.collab]}
                  hostCtx={hostCtx}
                  compact
                  onJump={handleNestedJump}
                  onOpenSession={onOpenHostSession}
                />
              )
            }
            const e = step.entry
            if (e.kind === 'thought') {
              return (
                <ThoughtText key={e.id} streaming={Boolean(e.streaming)} length={e.text.length}>
                  {e.text.trim()}
                </ThoughtText>
              )
            }
            return null
          })}
        </div>
      </SmoothCollapse>
    </div>
  )
})

export interface WorkflowNodeInspectorProps {
  node: WorkflowNode
  activeSessionHostId: string
  hostCtx: CollabHostContext
  /** When embedded inside a drawer whose top chrome already displays host/project metadata, avoid repeating it. */
  hideHostMeta?: boolean
  onArchiveNode?: (node: WorkflowNode) => Promise<void> | void
  onDelegateSubAgent?: () => void
  onOpenFullSession?: (hostId: string, sessionId: string, meta?: { hostName?: string; platform?: string }) => void
  onSelectChildNode?: (hostId: string, sessionId: string) => void
  onJumpCollabTarget?: (target: CollabJumpTarget, collab: CollabMeta) => void
  onPreviewFile?: (target: string) => void
  onCopyText?: (text: string, label: string) => void
  onRunCommand?: (command: string) => Promise<boolean>
}

let nextInspectorSubscribeEpoch = 0

/**
 * Reusable Live Agent Process Inspector & Direct Follow-Up Panel.
 * Streams full thoughts, tool steps, permissions, questions, and Markdown replies for any
 * local sub-agent or paired remote device session, and sends follow-up prompts directly
 * without switching devices or leaving the parent conversation.
 */
export const WorkflowNodeInspector = memo(function WorkflowNodeInspector({
  node,
  hostCtx,
  hideHostMeta = false,
  onArchiveNode,
  onDelegateSubAgent,
  onOpenFullSession,
  onSelectChildNode,
  onJumpCollabTarget,
  onPreviewFile,
  onCopyText,
  onRunCommand,
}: WorkflowNodeInspectorProps) {
  const { isEn, t } = useDesktopI18n()
  const [detail, setDetail] = useState<AcpSessionDetail | null>(null)
  const [liveRunning, setLiveRunning] = useState(node.status === 'running')
  const [loading, setLoading] = useState(Boolean(!node.native && node.sessionId))
  const [loadError, setLoadError] = useState<string | null>(null)
  const [followUpText, setFollowUpText] = useState('')
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const stickBottomRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const activeNodeKeyRef = useRef<string>(node.key)
  activeNodeKeyRef.current = node.key
  const mountedRef = useRef(true)
  const eventVersionRef = useRef(0)
  const latestDetailStampRef = useRef<{ updatedAt: string; entryCount: number } | null>(null)
  const [subscribeFailed, setSubscribeFailed] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Atomically apply { session, running } snapshots so a slow HTTP fetch can never roll back
  // either the detail body or the running status after a newer live push event has landed.
  const applySnapshot = useCallback(
    (
      incoming: AcpSessionDetail | null | undefined,
      incomingRunning: boolean | undefined,
      opts: { isLivePush?: boolean; reqEventVersion?: number } = {},
    ) => {
      if (opts.isLivePush) {
        eventVersionRef.current++
        if (incoming) {
          latestDetailStampRef.current = {
            updatedAt: incoming.updatedAt || '',
            entryCount: incoming.entries?.length ?? 0,
          }
          setDetail(incoming)
        }
        if (typeof incomingRunning === 'boolean') {
          setLiveRunning(incomingRunning)
        }
        return
      }
      if (opts.reqEventVersion !== undefined && eventVersionRef.current !== opts.reqEventVersion) {
        return
      }
      if (incoming) {
        const prev = latestDetailStampRef.current
        const nextStamp = { updatedAt: incoming.updatedAt || '', entryCount: incoming.entries?.length ?? 0 }
        if (
          prev &&
          prev.updatedAt &&
          nextStamp.updatedAt &&
          nextStamp.updatedAt < prev.updatedAt
        ) {
          return
        }
        latestDetailStampRef.current = nextStamp
        setDetail(incoming)
      }
      if (typeof incomingRunning === 'boolean') {
        setLiveRunning(incomingRunning)
      }
    },
    [],
  )

  const isRemote = node.hostId !== 'local'
  const sessionId = node.native ? null : node.sessionId
  // Dedicated 'workflow-inspector' owner + monotonic epoch + expectedSessionId isolates live
  // streaming from App.tsx and prevents out-of-order A -> B -> A unsubscribe races.
  const canSubscribeRemote = !node.native && isRemote && node.online

  // Manage remote subscription lifecycle independently from manual refreshNonce so clicking
  // Refresh never tears down and re-creates the subscription.
  useEffect(() => {
    setSubscribeFailed(false)
    if (!canSubscribeRemote || !sessionId) return
    let active = true
    const subEpoch = ++nextInspectorSubscribeEpoch
    void rpc<{ applied?: boolean; stale?: boolean }>('peers.subscribe', {
      hostId: node.hostId,
      sessionId,
      owner: 'workflow-inspector',
      epoch: subEpoch,
      clientId: DESKTOP_SUBSCRIPTION_CLIENT_ID,
    })
      .then((res) => {
        if (active && res && res.applied === false && res.stale) {
          setSubscribeFailed(true)
        }
      })
      .catch(() => {
        if (active) setSubscribeFailed(true)
      })
    return () => {
      active = false
      const unsubEpoch = ++nextInspectorSubscribeEpoch
      void rpc('peers.subscribe', {
        hostId: node.hostId,
        sessionId: null,
        expectedSessionId: sessionId,
        owner: 'workflow-inspector',
        epoch: unsubEpoch,
        clientId: DESKTOP_SUBSCRIPTION_CLIENT_ID,
      }).catch(() => {})
    }
  }, [canSubscribeRemote, node.hostId, sessionId])

  // Subscribe to live push stream for the inspected node
  useEffect(() => {
    eventVersionRef.current = 0
    latestDetailStampRef.current = null
    setDetail(null)
    setLoadError(null)
    setSendError(null)
    setLiveRunning(node.online && node.status === 'running')
    stickBottomRef.current = true
    if (!sessionId) {
      setLoading(false)
      return
    }

    let cancelled = false
    const unsub = subscribeEventChannels(['acp:session', 'acp:session:deleted', 'peer:event'], (ev) => {
      if (cancelled) return
      if (!isRemote && ev.channel === 'acp:session' && ev.sessionId === sessionId) {
        applySnapshot(ev.session, Boolean(ev.running), { isLivePush: true })
        setLoading(false)
      } else if (!isRemote && ev.channel === 'acp:session:deleted' && ev.sessionId === sessionId) {
        applySnapshot(null, false, { isLivePush: true })
      } else if (isRemote && ev.channel === 'peer:event' && ev.hostId === node.hostId) {
        const inner = ev.event
        if (inner && typeof inner === 'object' && inner.channel === 'acp:session' && inner.sessionId === sessionId) {
          applySnapshot((inner.session as AcpSessionDetail | undefined) ?? null, Boolean(inner.running), { isLivePush: true })
          setLoading(false)
        }
      }
    })
    return () => {
      cancelled = true
      unsub()
    }
  }, [applySnapshot, isRemote, node.hostId, node.online, sessionId])

  // Initial fetch, manual refresh, and non-overlapping fallback poll if subscribe failed
  useEffect(() => {
    if (!sessionId) {
      setLoading(false)
      return
    }

    let cancelled = false
    const controller = new AbortController()
    let pollTimer: number | null = null

    const fetchDetail = async (silent = false) => {
      if (!silent) setLoading(true)
      const reqEventVersion = eventVersionRef.current
      try {
        const res = await rpc<{ session: AcpSessionDetail | null; running?: boolean }>(
          isRemote ? 'peers.sessionDetail' : 'acp.getSession',
          isRemote ? { hostId: node.hostId, sessionId } : { sessionId },
          controller.signal,
        )
        if (cancelled) return
        if (res?.session) {
          applySnapshot(res.session, res.running, { reqEventVersion })
          setLoadError(null)
        } else {
          if (typeof res?.running === 'boolean') {
            applySnapshot(null, res.running, { reqEventVersion })
          }
          if (!silent) {
            setLoadError(t('未找到该子会话记录，可能已被删除。', 'Session detail not found.'))
          }
        }
      } catch (err) {
        if (cancelled || controller.signal.aborted) return
        if (!silent) {
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
          if (subscribeFailed && canSubscribeRemote) {
            pollTimer = window.setTimeout(() => {
              void fetchDetail(true)
            }, 3000)
          }
        }
      }
    }

    void fetchDetail(refreshNonce > 0)

    return () => {
      cancelled = true
      controller.abort()
      if (pollTimer !== null) window.clearTimeout(pollTimer)
    }
  }, [applySnapshot, canSubscribeRemote, isRemote, node.hostId, refreshNonce, sessionId, subscribeFailed, t])

  // Sync live status transitions both ways (running -> done/error/offline must clear liveRunning)
  useEffect(() => {
    if (!node.online) {
      setLiveRunning(false)
    } else if (node.status === 'running') {
      setLiveRunning(true)
    } else if (node.status === 'done' || node.status === 'error') {
      setLiveRunning(false)
    }
  }, [node.online, node.status])

  const effectiveRunning = node.online && (liveRunning || node.status === 'running')
  const blocks = useMemo(
    () => buildInspectorBlocks(detail?.entries ?? [], effectiveRunning),
    [detail?.entries, effectiveRunning],
  )

  // Auto-stick to bottom during streaming unless user scrolled up
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !stickBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [blocks.length, detail?.updatedAt, effectiveRunning])

  const handleCopyCode = useCallback(
    (code: string) => {
      void navigator.clipboard?.writeText(code).catch(() => {})
      onCopyText?.(code, t('代码', 'Code'))
    },
    [onCopyText, t],
  )

  const handleSendFollowUp = useCallback(async () => {
    const text = followUpText.trim()
    if (!text || !sessionId || sending || !node.canFollowUp) return
    const targetNodeKey = node.key
    const preSendEventVersion = eventVersionRef.current
    setSending(true)
    setSendError(null)
    stickBottomRef.current = true
    try {
      await rpc(isRemote ? 'peers.prompt' : 'acp.prompt', {
        ...(isRemote && { hostId: node.hostId }),
        sessionId,
        text,
        clientRequestId: crypto.randomUUID(),
      })
      if (!mountedRef.current || activeNodeKeyRef.current !== targetNodeKey) return
      setFollowUpText((cur) => (cur.trim() === text ? '' : cur))
      if (eventVersionRef.current === preSendEventVersion) {
        setLiveRunning(true)
      }
      if (textareaRef.current && textareaRef.current.value.trim() === text) {
        textareaRef.current.style.height = 'auto'
      }
      const reqEventVersion = eventVersionRef.current
      const refreshed = await rpc<{ session: AcpSessionDetail | null; running?: boolean }>(
        isRemote ? 'peers.sessionDetail' : 'acp.getSession',
        isRemote ? { hostId: node.hostId, sessionId } : { sessionId },
      ).catch(() => null)
      if (!mountedRef.current || activeNodeKeyRef.current !== targetNodeKey) return
      if (refreshed) {
        applySnapshot(refreshed.session, refreshed.running, { reqEventVersion })
      }
    } catch (err) {
      if (!mountedRef.current || activeNodeKeyRef.current !== targetNodeKey) return
      setSendError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current && activeNodeKeyRef.current === targetNodeKey) setSending(false)
    }
  }, [applySnapshot, followUpText, isRemote, node.canFollowUp, node.hostId, node.key, sending, sessionId])

  const handleCancelNode = useCallback(async () => {
    if (node.native || !sessionId || !node.canStop || stopping) return
    const targetNodeKey = node.key
    setStopping(true)
    setSendError(null)
    try {
      await rpc(isRemote ? 'peers.cancel' : 'acp.cancel', isRemote ? { hostId: node.hostId, sessionId } : { sessionId })
      if (mountedRef.current && activeNodeKeyRef.current === targetNodeKey) {
        setLiveRunning(false)
      }
    } catch (err) {
      if (mountedRef.current && activeNodeKeyRef.current === targetNodeKey) {
        setSendError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (mountedRef.current && activeNodeKeyRef.current === targetNodeKey) {
        setStopping(false)
      }
    }
  }, [isRemote, node.canStop, node.hostId, node.key, node.native, sessionId, stopping])

  const handleArchive = useCallback(async () => {
    if (node.native || !sessionId || !node.canArchive || !onArchiveNode || archiving || effectiveRunning) return
    const targetNodeKey = node.key
    setArchiving(true)
    setSendError(null)
    try {
      await onArchiveNode(node)
    } catch (err) {
      if (mountedRef.current && activeNodeKeyRef.current === targetNodeKey) {
        setSendError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (mountedRef.current && activeNodeKeyRef.current === targetNodeKey) setArchiving(false)
    }
  }, [archiving, effectiveRunning, node, onArchiveNode, sessionId])

  const nativeDurationText = node.native && !effectiveRunning ? formatCollabDuration(node.durationMs, isEn) : ''

  const canApproveNode = node.canApprove ?? (!isRemote || node.canStop)

  const handlePermission = useCallback(
    (permissionId: string, decision: 'allow_once' | 'allow_always' | 'reject', localOnly?: boolean) => {
      if (!sessionId) return
      if (isRemote && localOnly) {
        setSendError(t('该审批仅限原设备本机处理', 'This approval can only be handled on the local device'))
        return
      }
      if (decision !== 'reject' && !canApproveNode) {
        setSendError(t('当前远端设备仅开放只读授权，不能批准写入操作', 'Remote device grant is read-only; write approvals are disabled'))
        return
      }
      const targetNodeKey = node.key
      setSendError(null)
      void rpc<{ ok?: boolean }>(isRemote ? 'peers.permission' : 'acp.permission', {
        ...(isRemote && { hostId: node.hostId }),
        sessionId,
        permissionId,
        decision,
      })
        .then((res) => {
          if (!mountedRef.current || activeNodeKeyRef.current !== targetNodeKey) return
          if (res?.ok === false) {
            setSendError(t('该审批请求已被处理或已过期', 'Approval already handled or expired'))
          }
          setRefreshNonce((n) => n + 1)
        })
        .catch((err) => {
          if (mountedRef.current && activeNodeKeyRef.current === targetNodeKey) {
            setSendError(err instanceof Error ? err.message : String(err))
          }
        })
    },
    [canApproveNode, isRemote, node.hostId, node.key, sessionId, t],
  )

  const handleAnswerQuestion = useCallback(
    (questionId: string, action: 'accept' | 'decline' | 'cancel', answers?: Record<string, unknown>) => {
      if (!sessionId) return
      if (!canApproveNode) {
        setSendError(t('当前远端设备仅开放只读授权，不能提交问题回复', 'Remote device grant is read-only; answering questions is disabled'))
        return
      }
      const targetNodeKey = node.key
      setSendError(null)
      void rpc<{ ok?: boolean }>(isRemote ? 'peers.answerQuestion' : 'acp.answerQuestion', {
        ...(isRemote && { hostId: node.hostId }),
        sessionId,
        questionId,
        action,
        answers: answers || {},
      })
        .then((res) => {
          if (!mountedRef.current || activeNodeKeyRef.current !== targetNodeKey) return
          if (res?.ok === false) {
            setSendError(t('该问题已被回答或已过期', 'Question already answered or expired'))
          }
          setRefreshNonce((n) => n + 1)
        })
        .catch((err) => {
          if (mountedRef.current && activeNodeKeyRef.current === targetNodeKey) {
            setSendError(err instanceof Error ? err.message : String(err))
          }
        })
    },
    [canApproveNode, isRemote, node.hostId, node.key, sessionId, t],
  )

  return (
    <div className="@container flex min-h-0 flex-1 flex-col" style={{ background: 'var(--bg-app)' }}>
      {/* Selected Node Metadata Strip — container-aware & strictly overflow-safe so badges never collide with action buttons */}
      <div
        data-select-none
        className={`flex shrink-0 flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5 px-3.5 py-2 ${
 hideHostMeta ? 'border-b' : 'border-y'
 }`}
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {!hideHostMeta && (
            <>
              <OsGlyph
                platform={node.platform}
                headless={node.headless}
                size={13}
                className="shrink-0"
                style={{ color: 'var(--text-secondary)' }}
              />
              <span
                className="max-w-[120px] shrink truncate text-[12px] font-semibold"
                style={{ color: 'var(--text-primary)' }}
                title={node.hostName}
              >
                {node.hostName}
              </span>
              <span className="shrink-0" style={{ color: 'var(--text-disabled)' }}>·</span>
            </>
          )}
          <span
            className="inline-flex min-w-0 max-w-[168px] shrink items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11.5px] font-medium"
            style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
            title={node.agentLabel}
          >
            <AgentMark agentId={node.agentId} size={12} />
            <span className="truncate">{node.agentLabel}</span>
          </span>
          {node.modelLabel && (
            <span
              className="min-w-0 max-w-[180px] shrink truncate rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
              title={node.modelLabel}
            >
              {node.modelLabel}
            </span>
          )}
          {node.native && (
            <span
              className="shrink-0 rounded-[5px] px-1.5 py-0.5 text-[10.5px] font-medium"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
            >
              {t('内置子代理', 'Built-in')}
            </span>
          )}
          {!hideHostMeta && node.transportLabel && !node.native && (
            <span
              className="font-mono-code hidden shrink-0 rounded px-1.5 py-0.5 text-[10.5px] @[520px]:inline"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
            >
              {node.transportLabel}
            </span>
          )}
          {effectiveRunning && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10.5px] font-medium"
              style={{
                background: isRemote ? 'var(--accent-soft)' : 'var(--fox-soft)',
                color: isRemote ? 'var(--accent)' : 'var(--fox-ink)',
              }}
            >
              <BrandOrbitLoader size={14} tone={isRemote ? 'remote' : 'fox'} />
              <span>{t('运行中', 'Live')}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {sessionId && effectiveRunning && node.canStop && (
            <button
              type="button"
              disabled={stopping}
              onClick={() => void handleCancelNode()}
              title={t('停止当前子智能体执行', 'Stop sub-agent execution')}
              aria-label={t('停止当前子智能体执行', 'Stop sub-agent execution')}
              className="inline-flex h-6.5 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:brightness-95 disabled:opacity-50"
              style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
            >
              {stopping ? (
                <BrandOrbitLoader size={14} tone="fox" />
              ) : (
                <Square size={9.5} fill="currentColor" />
              )}
              <span>{t('停止', 'Stop')}</span>
            </button>
          )}
          {sessionId && !effectiveRunning && node.canArchive && onArchiveNode && (
            <button
              type="button"
              disabled={archiving}
              onClick={() => void handleArchive()}
              title={t('归档并收纳该子智能体节点', 'Archive this sub-agent session')}
              aria-label={t('归档该子智能体节点', 'Archive sub-agent')}
              className="inline-flex h-6.5 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
              style={{ color: 'var(--text-secondary)' }}
            >
              {archiving ? (
                <BrandOrbitLoader size={14} tone="neutral" />
              ) : (
                <Archive size={11.5} />
              )}
              <span>{t('归档', 'Archive')}</span>
            </button>
          )}
          {sessionId && (
            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              title={t('刷新该节点详情', 'Refresh node session')}
              aria-label={t('刷新该节点详情', 'Refresh node session')}
              className="hs-icon-btn !h-6.5 !w-6.5 shrink-0"
            >
              {loading ? <BrandOrbitLoader size={14} tone={isRemote ? 'remote' : 'fox'} /> : <RefreshCw size={12.5} />}
            </button>
          )}
          {sessionId && onOpenFullSession && (
            <button
              type="button"
              onClick={() => onOpenFullSession(node.hostId, sessionId, { hostName: node.hostName, platform: node.platform })}
              title={t('全屏打开此会话', 'Open full session')}
              className="inline-flex h-6.5 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span>{t('全屏', 'Full')}</span>
              <ArrowUpRight size={11.5} />
            </button>
          )}
        </div>
      </div>

      {/* Detailed Agent Process Stream */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget
          stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36
        }}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5"
      >
        {node.native ? (
          <div className="space-y-3 py-2">
            <div
              className="rounded-[10px] border p-3.5 text-[12.5px]"
              style={{ background: 'var(--bg-card)', borderColor: 'var(--border-default)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {node.role || node.title}
                </span>
                <div className="flex items-center gap-1.5">
                  {node.modelLabel && (
                    <span
                      className="rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium"
                      style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                    >
                      {node.modelLabel}
                    </span>
                  )}
                  <span
                    className="tabular rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium"
                    style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                  >
                    {effectiveRunning
                      ? t('执行中', 'Running')
                      : node.status === 'error'
                        ? t('未完成', 'Failed')
                        : nativeDurationText
                          ? t(`已完成 · ${nativeDurationText}`, `Done · ${nativeDurationText}`)
                          : t('已完成', 'Done')}
                  </span>
                </div>
              </div>
              <p className="mt-1.5 text-[12px] leading-[1.55]" style={{ color: 'var(--text-secondary)' }}>
                {node.readOnlyReason ||
                  t(
                    '由代理内置子代理执行（仅观测状态）。如需实时查看过程、中断与追问，可点击下方改由工作台统一托管。',
                    'Ran inside the CLI built-in sub-agent runtime (read-only). Delegate via Workbench Sub-Agent for live streaming, stop, and follow-up.',
                  )}
              </p>
              {onDelegateSubAgent && (
                <button
                  type="button"
                  onClick={onDelegateSubAgent}
                  className="mt-2.5 inline-flex h-7 items-center gap-1.5 rounded-[7px] border px-2.5 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
                  style={{
                    background: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <GitBranch size={12} />
                  <span>{t('改用工作台子智能体派发', 'Delegate managed sub-agent')}</span>
                </button>
              )}
            </div>
          </div>
        ) : !sessionId ? (
          <div className="flex flex-col items-center justify-center py-12 text-center text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
            <BrandOrbitLoader size="sm" tone={isRemote ? 'remote' : 'fox'} className="mb-2" />
            <div>{t('节点会话正在建立中，稍后自动展示详细过程…', 'Node session is starting…')}</div>
          </div>
        ) : loading && !detail ? (
          <div className="space-y-3 py-6 opacity-70" aria-busy="true">
            <div className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
              <BrandOrbitLoader size="xs" tone={isRemote ? 'remote' : 'fox'} />
              <span>{t(`正在读取「${node.hostName}」详细执行过程…`, `Loading process from ${node.hostName}…`)}</span>
            </div>
            <div className="h-7 w-[68%] animate-pulse rounded-[9px]" style={{ background: 'var(--bg-subtle)' }} />
            <div className="h-10 w-full animate-pulse rounded-[9px]" style={{ background: 'var(--bg-subtle)' }} />
            <div className="h-16 w-[88%] animate-pulse rounded-[9px]" style={{ background: 'var(--bg-subtle)' }} />
          </div>
        ) : loadError && !detail ? (
          <div
            className="rounded-[10px] border p-3.5 text-[12.5px]"
            style={{ background: 'var(--danger-tint)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}
          >
            <div className="flex items-center gap-1.5 font-medium">
              <AlertCircle size={14} />
              <span>{t('暂时无法读取该节点详情', 'Unable to load node detail')}</span>
            </div>
            <div className="mt-1 text-[12px] opacity-90">{loadError}</div>
            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              className="mt-2 inline-flex h-7 items-center gap-1 rounded-[7px] border px-2.5 text-[11.5px] font-medium"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
            >
              <RefreshCw size={11.5} />
              <span>{t('重试', 'Retry')}</span>
            </button>
          </div>
        ) : blocks.length === 0 ? (
          <div className="py-10 text-center text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
            {effectiveRunning
              ? t('Agent 正在思考并准备执行第一步…', 'Agent is thinking and preparing the first step…')
              : t('该节点暂无消息记录，可在下方直接追问。', 'No entries yet. Send a follow-up below.')}
          </div>
        ) : (
          <div className="space-y-4">
            {blocks.map((block) => {
              if (block.kind === 'steps') {
                return (
                  <InspectorStepsBlock
                    key={block.id}
                    entries={block.entries}
                    turnFinished={block.turnFinished}
                    hostCtx={hostCtx}
                    onSelectChildNode={onSelectChildNode}
                    onJumpCollabTarget={onJumpCollabTarget}
                    onOpenHostSession={onOpenFullSession}
                  />
                )
              }

              const entry = block.entry
              if (entry.kind === 'user') {
                return (
                  <div key={entry.id} className="flex justify-end">
                    <div
                      className="max-w-[88%] rounded-[13px] rounded-br-[4px] border px-3 py-2 text-[12.5px] leading-[1.55] whitespace-pre-wrap [overflow-wrap:anywhere]"
                      style={{
                        background: 'var(--message-user-bg)',
                        borderColor: 'var(--message-user-border)',
                        color: 'var(--message-user-fg)',
                      }}
                    >
                      {entry.text}
                    </div>
                  </div>
                )
              }

              if (entry.kind === 'assistant') {
                return (
                  <div key={entry.id} data-select-text className="text-[13px] leading-[1.65]" style={{ color: 'var(--thread-ink)' }}>
                    <HsocialMarkdownProse
                      text={entry.text}
                      streaming={Boolean(entry.streaming)}
                      onCopy={handleCopyCode}
                      onPreviewFile={onPreviewFile}
                      onRunCommand={isRemote ? undefined : onRunCommand}
                    />
                  </div>
                )
              }

              if (entry.kind === 'error') {
                return (
                  <div
                    key={entry.id}
                    className="rounded-[9px] border px-3 py-2 text-[12px]"
                    style={{ background: 'var(--danger-tint)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}
                  >
                    {entry.text}
                  </div>
                )
              }

              if (entry.kind === 'permission') {
                const pending = entry.status === 'pending'
                return (
                  <div
                    key={entry.id}
                    className="rounded-[10px] border p-3 text-[12px]"
                    style={{
                      background: 'var(--bg-card)',
                      borderColor: pending ? 'var(--fox-border)' : 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center gap-1.5 font-semibold" style={{ color: pending ? 'var(--fox-ink)' : 'var(--text-secondary)' }}>
                      <ShieldAlert size={13.5} />
                      <span>{pending ? t('等待权限确认', 'Permission required') : t('权限请求已处理', 'Permission resolved')}</span>
                    </div>
                    {entry.command && (
                      <code className="font-mono-code mt-1.5 block rounded-[6px] px-2 py-1 text-[11px] break-all" style={{ background: 'var(--bg-code-block)', color: 'var(--text-secondary)' }}>
                        {entry.command}
                      </code>
                    )}
                    {pending && (() => {
                      const check = inspectPermissionDetails(entry)
                      const blockedLocalOnly = isRemote && Boolean(entry.localOnly)
                      const allowWriteDecision = !blockedLocalOnly && canApproveNode && check.verifiable
                      if (blockedLocalOnly) {
                        return (
                          <div className="mt-2 inline-flex rounded-full border px-2 py-0.5 text-[11px]" style={{ borderColor: 'var(--border-default)', color: 'var(--text-tertiary)' }}>
                            {t('仅限原设备本机审批', 'Local device approval only')}
                          </div>
                        )
                      }
                      return (
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                          {canApproveNode ? (
                            <>
                              <button
                                type="button"
                                disabled={!allowWriteDecision}
                                title={!check.verifiable ? t('缺少可核验详情或命令已截断，禁止直接放行', 'Unverifiable or truncated command') : undefined}
                                onClick={() => allowWriteDecision && handlePermission(entry.id, 'allow_once', entry.localOnly)}
                                className="hs-btn-primary h-7 px-2.5 text-[11.5px] disabled:opacity-40"
                              >
                                {t('允许一次', 'Allow once')}
                              </button>
                              <button
                                type="button"
                                disabled={!allowWriteDecision}
                                title={!check.verifiable ? t('缺少可核验详情或命令已截断，禁止直接放行', 'Unverifiable or truncated command') : undefined}
                                onClick={() => allowWriteDecision && handlePermission(entry.id, 'allow_always', entry.localOnly)}
                                className="hs-btn-surface h-7 px-2.5 text-[11.5px] disabled:opacity-40"
                              >
                                {t('始终允许', 'Allow always')}
                              </button>
                            </>
                          ) : (
                            <span
                              className="rounded-full border px-2 py-0.5 text-[11px]"
                              style={{ borderColor: 'var(--border-default)', color: 'var(--text-tertiary)' }}
                            >
                              {t('只读设备 · 不可放行', 'Read-only device')}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => handlePermission(entry.id, 'reject', entry.localOnly)}
                            className="hs-btn-ghost h-7 px-2.5 text-[11.5px]"
                          >
                            {t('拒绝', 'Reject')}
                          </button>
                        </div>
                      )
                    })()}
                  </div>
                )
              }

              if (entry.kind === 'question') {
                return (
                  <AgentQuestionCard
                    key={entry.id}
                    entry={entry}
                    disabled={!node.canFollowUp || !canApproveNode}
                    onSubmit={handleAnswerQuestion}
                  />
                )
              }

              return null
            })}

            {effectiveRunning && (
              <div className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                <ThinkingBars />
                <span>{t(`${node.agentLabel} 正在执行…`, `${node.agentLabel} is working…`)}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Direct Follow-Up Composer (no device switching required!) */}
      <div
        data-select-none
        className="shrink-0 border-t px-3.5 py-2.5"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
      >
        {sendError && (
          <div className="mb-2 flex items-center gap-1.5 rounded-[7px] px-2.5 py-1.5 text-[11.5px]" style={{ background: 'var(--danger-tint)', color: 'var(--danger)' }}>
            <AlertCircle size={12.5} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{sendError}</span>
          </div>
        )}

        {node.canFollowUp ? (
          <div
            className="flex items-end gap-2 rounded-[11px] border px-3 py-2 transition focus-within:border-[var(--border-strong)]"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
          >
            <textarea
              ref={textareaRef}
              rows={1}
              value={followUpText}
              onChange={(e) => {
                setFollowUpText(e.target.value)
                const el = e.currentTarget
                el.style.height = 'auto'
                el.style.height = `${Math.min(el.scrollHeight, 120)}px`
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleSendFollowUp()
                }
              }}
              placeholder={t(
                `直接向「${node.hostName} · ${node.agentLabel}」追问…`,
                `Follow up directly with ${node.hostName} · ${node.agentLabel}…`,
              )}
              aria-label={t('向当前节点追问', 'Follow up with selected node')}
              className="max-h-[120px] min-h-[22px] min-w-0 flex-1 resize-none bg-transparent text-[12.5px] leading-[1.5] outline-none placeholder:text-[var(--text-placeholder)]"
              style={{ color: 'var(--text-primary)' }}
            />

            {effectiveRunning && node.canStop && (
              <button
                type="button"
                disabled={stopping}
                onClick={() => void handleCancelNode()}
                title={t('停止当前节点执行', 'Stop node execution')}
                aria-label={t('停止当前节点执行', 'Stop node execution')}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] transition hover:brightness-95 disabled:opacity-50"
                style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
              >
                {stopping ? (
                  <BrandOrbitLoader size={14} tone="fox" />
                ) : (
                  <Square size={11} fill="currentColor" />
                )}
              </button>
            )}

            <button
              type="button"
              disabled={sending || !followUpText.trim()}
              onClick={() => void handleSendFollowUp()}
              title={t('发送追问 (Enter)', 'Send follow-up (Enter)')}
              aria-label={t('发送追问', 'Send follow-up')}
              className="hs-btn-primary flex h-7 shrink-0 items-center gap-1 px-2.5 text-[11.5px] disabled:opacity-40"
            >
              {sending ? (
                <BrandOrbitLoader size={14} tone={isRemote ? 'remote' : 'fox'} />
              ) : (
                <Send size={11.5} />
              )}
              <span>{t('追问', 'Send')}</span>
            </button>
          </div>
        ) : (
          <div
            className="rounded-[9px] px-3 py-2 text-[11.5px]"
            style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
          >
            {node.readOnlyReason || t('当前节点暂不可直接追问', 'Follow-up unavailable for this node')}
          </div>
        )}
      </div>
    </div>
  )
})
