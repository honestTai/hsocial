import {
  AlertCircle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpRight,
  CalendarClock,
  Check,
  Clock,
  CornerDownRight,
  FolderUp,
  Settings2,
  X,
} from 'lucide-react'
import { memo, useMemo } from 'react'
import {
  formatAgentShortName,
  formatCollabActionText,
  formatCollabDuration,
  formatModelShortName,
  mergeCollabTimeline,
  resolveCollabCardState,
  type CollabHostContext,
  type CollabJumpTarget,
} from '../lib/collab-view'
import { useDesktopI18n } from '../lib/i18n'
import { useSharedSecondTick } from '../lib/live-clock'
import type { CollabMeta } from '../types'
import { AgentMark } from './AgentMark'
import { BrandOrbitLoader } from './BrandOrbitLoader'
import { OsGlyph } from './OsGlyph'

export interface CollabRelayProps {
  hostCtx: CollabHostContext
  activeLiveCollabIds?: ReadonlySet<string>
  supersededCollabIds?: ReadonlySet<string>
  liveStartedAtById?: ReadonlyMap<string, string>
  liveRoleById?: ReadonlyMap<string, string | null>
  focusedTargetKey?: string | null
  onJump?: (target: CollabJumpTarget, collab: CollabMeta) => void
  onOpenSession?: (hostId: string, sessionId: string, meta?: { hostName?: string; platform?: string }) => void
}

export interface CollabRelayCardProps extends CollabRelayProps {
  collab: CollabMeta
  /** Compact single-row mode when collapsed or stacked inside a group */
  compact?: boolean
  /** Render flat without outer card border when inside CollabRelayGroup */
  embedded?: boolean
  /** Render as an indented child branch row under a shared parent header */
  treeChild?: boolean
  /** Whether this child is the last branch in the tree group */
  isLastChild?: boolean
}

/**
 * Minimalist fiber-optic comet conduit connecting Parent -> Child or Device A -> Device B.
 * Running: 1.5px hairline rail with a GPU-composited (transform + opacity) feathered micro-comet.
 * Waiting: hairline + understated amber exclamation badge.
 * Done: calm hairline + muted emerald check dot.
 */
export const CollabSignalConduit = memo(function CollabSignalConduit({
  scope,
  direction,
  status,
  waiting = false,
  compact = false,
}: {
  scope: CollabMeta['scope']
  direction: CollabMeta['direction']
  status: CollabMeta['status']
  waiting?: boolean
  compact?: boolean
}) {
  const isDevice = scope === 'device'
  const running = status === 'running' && !waiting
  const errored = status === 'error'
  const flowClass =
    direction === 'inbound'
      ? 'ks-comet-in'
      : direction === 'sync'
        ? 'ks-comet-sync'
        : 'ks-comet-out'

  if (running) {
    return (
      <span
        className={`ks-conduit-rail relative inline-flex shrink-0 items-center overflow-hidden ${
 compact ? 'ks-conduit-compact w-[34px]' : 'w-[48px]'
 }`}
        aria-hidden="true"
      >
        <span className="ks-conduit-line" />
        <span
          className={`ks-conduit-comet ${isDevice ? 'ks-comet-cool' : 'ks-comet-warm'} ${flowClass}`}
        >
          <span className="ks-comet-tail" />
          <span className="ks-comet-head" />
        </span>
      </span>
    )
  }

  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 ${compact ? 'w-[34px]' : 'w-[48px]'}`}
      aria-hidden="true"
    >
      <span
        className="h-[1.5px] flex-1 rounded-full"
        style={{
          background: errored ? 'var(--danger-border)' : 'var(--border-default)',
        }}
      />
      {waiting ? (
        <span
          className="flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-full text-[10px] font-bold"
          style={{ background: 'var(--warning-soft)', color: 'var(--warning)' }}
        >
          !
        </span>
      ) : errored ? (
        <AlertCircle size={13} className="shrink-0" style={{ color: 'var(--danger)' }} />
      ) : (
        <span
          className="flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-full"
          style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
        >
          <Check size={9.5} strokeWidth={2.75} />
        </span>
      )}
    </span>
  )
})

function buildCollabDetailSegment(
  collab: CollabMeta,
  targetPrimary: string,
  resolvedTitle: string | null,
  actionText: string,
  waiting: boolean,
  liveRunning: boolean,
  errored: boolean,
  transportInterruptedLive: boolean,
  isEn: boolean,
): string | null {
  if (collab.action === 'send_attachment' && collab.summary && !errored) {
    return isEn ? `File · ${collab.summary}` : `文件 · ${collab.summary}`
  }
  if (collab.action === 'schedule' && collab.summary && !errored) return collab.summary

  const topic =
    collab.scope === 'device'
      ? collab.role || resolvedTitle || collab.summary || null
      : (collab.role && collab.role !== targetPrimary ? collab.role : null) ||
        (resolvedTitle && resolvedTitle !== targetPrimary ? resolvedTitle : null) ||
        collab.summary ||
        null

  if (transportInterruptedLive) {
    const liveNote =
      collab.action === 'get_session'
        ? (isEn ? 'Still running (poll interrupted)' : '仍在运行（状态查询中断）')
        : (isEn ? 'Still running (wait interrupted)' : '仍在运行（等待连接中断）')
    return topic ? `${topic} · ${liveNote}` : liveNote
  }

  if (errored) {
    const errText = collab.error || (isEn ? 'Failed' : '执行异常')
    const waitSuffix = waiting ? (isEn ? 'Waiting for approval' : '等待确认') : null
    return [topic, errText, waitSuffix].filter(Boolean).join(' · ')
  }

  const parts: string[] = []
  if (topic) parts.push(topic)

  if (waiting) {
    parts.push(isEn ? 'Waiting for approval' : '等待确认')
  } else if (collab.status === 'running') {
    if (!topic) parts.push(actionText)
  } else if (collab.action === 'get_session') {
    if (collab.timedOut) {
      parts.push(
        liveRunning
          ? (isEn ? 'Timed out (still running)' : '等待超时（仍在运行）')
          : (isEn ? 'Timed out earlier' : '当时等待超时'),
      )
    } else if (liveRunning) {
      parts.push(isEn ? 'Status check (running)' : '已查看状态（运行中）')
    } else if (collab.hasReply === true) {
      parts.push(isEn ? 'Collected result' : '已收回结论')
    } else {
      parts.push(isEn ? 'Checked status' : '已查看状态')
    }
  } else if (collab.action === 'start_session' || collab.action === 'send_message') {
    if (liveRunning) {
      parts.push(isEn ? 'Running in background' : '后台运行中')
    } else if (collab.action === 'start_session') {
      if (!topic) parts.push(actionText)
      else parts.push(isEn ? 'Done' : '已完成')
    } else if (!topic) {
      parts.push(actionText)
    }
  } else if (!topic) {
    parts.push(actionText)
  }

  return parts.length > 0 ? parts.join(' · ') : null
}

/**
 * Single minimalist streaming row for Multi-Agent (Parent -> Child) or Cross-Device collaboration.
 * Zero colored card gradients, zero nested border boxes, shared 1s clock (zero interval storms).
 */
export const CollabRelayCard = memo(function CollabRelayCard({
  collab: event,
  hostCtx,
  activeLiveCollabIds,
  supersededCollabIds,
  liveStartedAtById,
  liveRoleById,
  focusedTargetKey,
  compact = false,
  embedded = false,
  treeChild = false,
  isLastChild = false,
  onJump,
  onOpenSession,
}: CollabRelayCardProps) {
  const { isEn, t } = useDesktopI18n()
  const liveRole = liveRoleById?.get(event.id)
  const collab = liveRole === undefined || liveRole === event.role ? event : { ...event, role: liveRole }
  const isDevice = collab.scope === 'device'
  const resolved = resolveCollabCardState(collab, hostCtx, activeLiveCollabIds, supersededCollabIds)
  const { waiting, running, errored, transportInterruptedLive, historical } = resolved
  const focused = resolved.jump?.kind === 'session' && focusedTargetKey === `${resolved.jump.hostId}:${resolved.jump.sessionId}`
  const conduitStatus: CollabMeta['status'] = running ? 'running' : errored ? 'error' : 'done'
  const now = useSharedSecondTick(running)
  const startedMs = running ? Date.parse(liveStartedAtById?.get(collab.id) ?? collab.startedAt) : NaN
  const liveSec = running && Number.isFinite(startedMs) ? Math.max(0, Math.floor((now - startedMs) / 1000)) : 0
  const doneDur = formatCollabDuration(collab.durationMs, isEn, historical)
  const actionText = formatCollabActionText(historical ? { ...collab, targetStatus: 'idle' } : collab, isEn)

  const sourceLabel = isDevice
    ? collab.sourceHost.hostName || t('本机', 'This device')
    : formatAgentShortName(collab.sourceAgentId)

  const targetHostName = collab.targetHost?.hostName || t('远端设备', 'Remote device')
  const targetAgentLabel = resolved.agentId ? formatAgentShortName(resolved.agentId) : null
  const targetModelLabel = formatModelShortName(collab.targetModelId, collab.targetEffort)
  const targetPrimary = isDevice
    ? targetHostName
    : targetAgentLabel || collab.role || resolved.title || t('子智能体', 'Sub-agent')

  const detailSegment = buildCollabDetailSegment(
    collab,
    targetPrimary,
    activeLiveCollabIds && collab.role === undefined && resolved.role ? resolved.role : resolved.title,
    actionText,
    waiting,
    resolved.liveRunning,
    errored,
    transportInterruptedLive,
    isEn,
  )

  const jumpLabel = (() => {
    if (!resolved.jump) return null
    if (resolved.jump.kind === 'schedules') return t('查看定时', 'Schedules')
    if (resolved.jump.kind === 'transfers') return t('查看传输', 'Transfers')
    if (resolved.jump.kind === 'settings') return t('查看配置', 'Settings')
    if (waiting) return t('前往处理', 'Review')
    if (focused) return t('全屏查看', 'Open full')
    if (running) {
      return isDevice ? t('前往查看', 'Watch live') : t('实时查看', 'Watch live')
    }
    if (embedded) return t('查看', 'Open')
    return isDevice ? t('前往查看', 'Open') : t('查看子会话', 'Open')
  })()

  const jumpIcon = (() => {
    if (!resolved.jump) return null
    if (resolved.jump.kind === 'schedules') return <CalendarClock size={11.5} />
    if (resolved.jump.kind === 'transfers') return <FolderUp size={11.5} />
    if (resolved.jump.kind === 'settings') return <Settings2 size={11.5} />
    return <ArrowUpRight size={12} />
  })()

  const inner = (
    <div
      data-select-none
      className={`relative overflow-hidden ${
 treeChild
 ? 'py-2.5 pr-4 pl-3.5'
 : embedded
 ? 'px-4 py-2.5'
 : compact
 ? 'px-3.5 py-2.5'
 : 'px-4 py-3'
 }`}
      role={running ? 'status' : undefined}
    >
      <div className="flex min-w-0 items-center justify-between gap-3.5">
        {/* Left: Parent -> Child topology (either full inline or indented tree branch under parent header) */}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {treeChild ? (
            <span
              className={`ks-tree-elbow relative inline-flex h-[24px] w-[22px] shrink-0 items-center justify-end ${
 isLastChild ? 'ks-tree-elbow-last' : ''
 }`}
              aria-hidden="true"
            />
          ) : (
            <span
              className="inline-flex shrink-0 items-center gap-1.5 text-[12.5px] font-medium"
              style={{ color: 'var(--text-primary)' }}
              title={sourceLabel}
            >
              {isDevice ? (
                <OsGlyph
                  platform={collab.sourceHost.platform}
                  headless={collab.sourceHost.headless}
                  size={13.5}
                  style={{ color: 'var(--text-secondary)' }}
                />
              ) : (
                <AgentMark agentId={collab.sourceAgentId || 'codex'} size={14.5} />
              )}
              <span className="max-w-[144px] truncate">{sourceLabel}</span>
            </span>
          )}

          {/* Minimalist Animated Fiber-Optic Comet / Completed Conduit */}
          <CollabSignalConduit
            scope={collab.scope}
            direction={collab.direction}
            status={conduitStatus}
            waiting={waiting && !errored}
            compact={compact || treeChild}
          />

          {/* Target Child / Remote Node */}
          <span
            className="inline-flex shrink-0 items-center gap-1.5 text-[12.5px] font-semibold"
            style={{ color: errored ? 'var(--danger)' : 'var(--text-primary)' }}
            title={targetPrimary}
          >
            {isDevice ? (
              <OsGlyph
                platform={collab.targetHost?.platform}
                headless={collab.targetHost?.headless}
                size={13.5}
                style={{ color: 'var(--text-secondary)' }}
              />
            ) : (
              <AgentMark agentId={resolved.agentId || 'codex'} size={14.5} />
            )}
            <span className="max-w-[180px] truncate">{targetPrimary}</span>
            {!isDevice && targetModelLabel && (
              <span
                className="hidden max-w-[150px] truncate rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium sm:inline"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
              >
                {targetModelLabel}
              </span>
            )}
            {collab.native === true && (
              <span
                className="shrink-0 rounded-[4px] px-1.5 py-0.2 text-[10px] font-medium"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
              >
                {t('内置子代理', 'Built-in')}
              </span>
            )}
            {isDevice && resolved.agentId && (
              <>
                <span className="font-normal" style={{ color: 'var(--text-disabled)' }}>·</span>
                <span className="inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11.5px] font-medium" style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}>
                  <AgentMark agentId={resolved.agentId} size={12.5} />
                  <span>{targetAgentLabel}</span>
                </span>
              </>
            )}
          </span>

          {/* Inline muted detail text */}
          {detailSegment && (
            <span
              className="hidden min-w-0 flex-1 truncate text-[12px] sm:inline"
              style={{ color: errored ? 'var(--danger)' : 'var(--text-tertiary)' }}
              title={detailSegment}
            >
              <span className="mr-1.5" style={{ color: 'var(--text-disabled)' }}>·</span>
              {detailSegment}
            </span>
          )}
        </div>

        {/* Right: understated telemetry + neutral pill / ghost jump link */}
        <div className="flex shrink-0 items-center gap-2">
          {running ? (
            <span
              className="tabular inline-flex items-center gap-1.5 text-[11.5px]"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <BrandOrbitLoader size={14} tone={isDevice ? 'remote' : 'fox'} />
              <span>{liveSec > 0 ? `${liveSec}s` : t('进行中', 'Live')}</span>
            </span>
          ) : !waiting && doneDur ? (
            <span className="tabular text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              {doneDur}
            </span>
          ) : null}

          {!collab.native && resolved.jump && onJump && jumpLabel ? (
            <button
              type="button"
              aria-current={focused || undefined}
              title={
                focused
                  ? t('已在右侧分栏显示，点击全屏查看该会话', 'Already open in split pane — click to open full session')
                  : undefined
              }
              onClick={() => onJump(resolved.jump!, collab)}
              className={
                running || waiting
                  ? 'inline-flex h-[26px] shrink-0 items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium transition hover:brightness-95'
                  : 'inline-flex h-[24px] shrink-0 items-center gap-0.5 rounded-[6px] px-1.5 text-[12px] font-medium transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }
              style={
                running || waiting
                  ? {
                      background: 'var(--bg-subtle)',
                      color: 'var(--text-primary)',
                    }
                  : {
                      color: 'var(--text-secondary)',
                    }
              }
            >
              <span>{jumpLabel}</span>
              {jumpIcon}
            </button>
          ) : running && isDevice && collab.action === 'start_session' && !resolved.sessionId ? (
            <span
              className="inline-flex items-center gap-1 text-[11px]"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <Clock size={10.5} />
              <span>{t('建立中…', 'Starting…')}</span>
            </span>
          ) : null}
        </div>
      </div>

      {/* Narrow-viewport detail fallback */}
      {detailSegment && (
        <div
          className={`mt-1 truncate text-[11.5px] sm:hidden ${treeChild ? 'pl-[26px]' : ''}`}
          style={{ color: errored ? 'var(--danger)' : 'var(--text-tertiary)' }}
        >
          {detailSegment}
        </div>
      )}

      {/* Clickable chips when watching multiple sub-agents (never rendered for read-only native telemetry) */}
      {!collab.native && collab.targets && collab.targets.length > 0 && (
        <div className={`mt-2 flex flex-wrap items-center gap-1.5 ${treeChild ? 'pl-[26px]' : ''}`}>
          {collab.targets.map((tgt) => {
            const targetHostId = tgt.hostId || hostCtx.executionHostId
            return (
              <button
                key={`${targetHostId}:${tgt.sessionId}`}
                type="button"
                disabled={!onOpenSession}
                onClick={() => onOpenSession?.(targetHostId, tgt.sessionId, { hostName: tgt.hostName })}
                className="inline-flex h-[23px] max-w-[200px] items-center gap-1.5 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:brightness-95 disabled:cursor-default"
                style={{
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {tgt.agentId && <AgentMark agentId={tgt.agentId} size={11.5} />}
                <span className="truncate">{tgt.title}</span>
                {onOpenSession && <ArrowUpRight size={10.5} className="shrink-0 opacity-60" />}
              </button>
            )
          })}
        </div>
      )}

      {running && <span className={`ks-shimmer-bar ${isDevice ? 'ks-shimmer-cool' : 'ks-shimmer-warm'}`} aria-hidden="true" />}
    </div>
  )

  if (embedded) return inner

  return (
    <div
      className="ks-stream-card my-1.5"
      style={errored ? { borderColor: 'var(--danger-border)' } : undefined}
    >
      {inner}
    </div>
  )
})

/**
 * Unified pure-white hairline container that deduplicates lifecycle events for the same target
 * and renders parallel children in an explicit Parent -> Child tree layout (parent header +
 * indented branch rows with hairline L-connectors) so parent-child lineage is unmistakable.
 */
export const CollabRelayGroup = memo(function CollabRelayGroup({
  collabs,
  hostCtx,
  activeLiveCollabIds,
  supersededCollabIds,
  liveStartedAtById,
  liveRoleById,
  focusedTargetKey,
  compact = false,
  onJump,
  onOpenSession,
}: CollabRelayProps & { collabs: readonly CollabMeta[]; compact?: boolean }) {
  const cardProps = { hostCtx, activeLiveCollabIds, supersededCollabIds, liveStartedAtById, liveRoleById, focusedTargetKey, compact, onJump, onOpenSession }
  const { t } = useDesktopI18n()
  const merged = useMemo(() => mergeCollabTimeline(collabs, hostCtx, supersededCollabIds && { supersededCollabIds }),
    [collabs, hostCtx, supersededCollabIds])
  const { waitingCount, runningCount, errorCount } = useMemo(() => {
    let waiting = 0
    let running = 0
    let errored = 0
    for (const m of merged) {
      const state = resolveCollabCardState(m.collab, hostCtx, activeLiveCollabIds, supersededCollabIds)
      if (state.errored) errored++
      else if (state.waiting) waiting++
      else if (state.running) running++
    }
    return { waitingCount: waiting, runningCount: running, errorCount: errored }
  }, [merged, hostCtx, activeLiveCollabIds, supersededCollabIds])

  if (merged.length === 0) return null
  if (merged.length === 1) {
    return (
      <CollabRelayCard
        collab={merged[0].collab}
        {...cardProps}
      />
    )
  }

  const first = merged[0].collab
  const allSameScope = merged.every((m) => m.collab.scope === first.scope)
  const isDeviceGroup = allSameScope && first.scope === 'device'
  const sharedParentLabel = isDeviceGroup
    ? first.sourceHost.hostName || t('本机', 'This device')
    : formatAgentShortName(first.sourceAgentId)

  return (
    <div className="ks-stream-card my-2" style={{ borderColor: 'var(--border-default)' }}>
      {/* Explicit Parent Tree Header */}
      <div
        className="flex min-h-[38px] items-center justify-between gap-3 border-b px-4 py-2 text-[12px]"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isDeviceGroup ? (
            <OsGlyph
              platform={first.sourceHost.platform}
              headless={first.sourceHost.headless}
              size={13}
              style={{ color: 'var(--text-secondary)' }}
            />
          ) : (
            <AgentMark agentId={first.sourceAgentId || 'codex'} size={14} />
          )}
          <span className="truncate font-semibold" style={{ color: 'var(--text-primary)' }}>
            {sharedParentLabel}
          </span>
          <CornerDownRight size={11.5} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />
          <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
            {isDeviceGroup
              ? t(`跨设备并行协作 · ${merged.length} 项`, `Cross-device · ${merged.length} tasks`)
              : t(`并行委派 · ${merged.length} 个子智能体`, `Delegated · ${merged.length} sub-agents`)}
          </span>
        </div>
        {waitingCount > 0 ? (
          <span className="shrink-0 text-[11px] font-medium" style={{ color: 'var(--warning)' }}>
            {t(`${waitingCount} 待确认`, `${waitingCount} waiting`)}
          </span>
        ) : runningCount > 0 ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
            <BrandOrbitLoader size={14} tone={isDeviceGroup ? 'remote' : 'fox'} />
            <span>{t(`${runningCount} 运行中`, `${runningCount} active`)}</span>
          </span>
        ) : errorCount > 0 ? (
          <span className="shrink-0 text-[11px] font-medium" style={{ color: 'var(--danger)' }}>
            {t(`${errorCount} 异常`, `${errorCount} failed`)}
          </span>
        ) : (
          <span className="shrink-0 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
            {t('全部完成', 'All done')}
          </span>
        )}
      </div>

      {/* Indented Child Branch Rows */}
      <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
        {merged.map((item, idx) => (
          <div key={item.key} style={{ borderColor: 'var(--border-subtle)' }}>
            <CollabRelayCard
              collab={item.collab}
              {...cardProps}
              embedded
              treeChild
              isLastChild={idx === merged.length - 1}
            />
          </div>
        ))}
      </div>
    </div>
  )
})

/**
 * Lightweight 1-line row for fast cross-device discovery/probe calls
 * (`list_targets`, remote `list_agents` / `list_workspace` / `list_sessions`).
 */
export const CollabProbePill = memo(function CollabProbePill({ collab }: { collab: CollabMeta }) {
  const { isEn } = useDesktopI18n()
  const running = collab.status === 'running'
  const errored = collab.status === 'error'
  const dur = formatCollabDuration(collab.durationMs, isEn)

  return (
    <div className="flex min-h-[30px] items-center gap-2 rounded-[7px] px-2.5 py-1 text-[12px]">
      <ArrowLeftRight
        size={12.5}
        className="shrink-0"
        style={{
          color: errored ? 'var(--danger)' : running ? 'var(--accent)' : 'var(--text-tertiary)',
        }}
      />
      <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
        <OsGlyph platform={collab.sourceHost.platform} headless={collab.sourceHost.headless} size={11.5} />
        <span className="max-w-[96px] truncate">{collab.sourceHost.hostName}</span>
        {collab.targetHost && (
          <>
            <span style={{ color: 'var(--text-disabled)' }}>→</span>
            <OsGlyph platform={collab.targetHost.platform} headless={collab.targetHost.headless} size={11.5} />
            <span className="max-w-[116px] truncate" style={{ color: 'var(--text-primary)' }}>
              {collab.targetHost.hostName}
            </span>
          </>
        )}
      </span>
      <span className="min-w-0 flex-1 truncate" style={{ color: errored ? 'var(--danger)' : 'var(--text-tertiary)' }}>
        {formatCollabActionText(collab, isEn)}
      </span>
      {running ? (
        <BrandOrbitLoader size={14} tone="remote" />
      ) : dur ? (
        <span className="tabular shrink-0 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
          {dur}
        </span>
      ) : null}
    </div>
  )
})

export interface DeviceHopNotice {
  id: string
  fromHostId: string
  fromHostName: string
  fromPlatform?: string
  fromSessionId?: string
  toHostId: string
  toHostName: string
  toPlatform?: string
}

/**
 * Minimalist studio arrival strip shown at the top of SessionView after jumping
 * from Device 1 to Device 2, offering calm spatial orientation and a 1-click Return action.
 */
export const DeviceHopBanner = memo(function DeviceHopBanner({
  notice,
  onReturn,
  onDismiss,
}: {
  notice: DeviceHopNotice
  onReturn?: () => void
  onDismiss: () => void
}) {
  const { t } = useDesktopI18n()

  return (
    <div
      data-select-none
      className="ks-device-hop-banner flex shrink-0 items-center justify-center border-b px-4 py-1.5"
      style={{
        borderColor: 'var(--border-subtle)',
        background: 'var(--bg-card)',
      }}
      role="status"
    >
      <div className="flex w-full max-w-[var(--thread-max-w)] items-center justify-between gap-2 text-[12px]">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="inline-flex shrink-0 items-center gap-1.5 font-medium"
            style={{ color: 'var(--text-secondary)' }}
          >
            <OsGlyph platform={notice.fromPlatform} size={12.5} />
            <span className="max-w-[116px] truncate">{notice.fromHostName}</span>
          </span>
          <CollabSignalConduit scope="device" direction="outbound" status="running" compact />
          <span
            className="inline-flex shrink-0 items-center gap-1.5 font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            <OsGlyph platform={notice.toPlatform} size={12.5} style={{ color: 'var(--text-secondary)' }} />
            <span className="max-w-[136px] truncate">{notice.toHostName}</span>
          </span>
          <span className="hidden truncate sm:inline" style={{ color: 'var(--text-tertiary)' }}>
            · {t('已切换至跨设备会话', 'Switched to cross-device session')}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onReturn && notice.fromSessionId && (
            <button
              type="button"
              onClick={onReturn}
              className="inline-flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:brightness-95"
              style={{
                background: 'var(--bg-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <ArrowLeft size={11} />
              <span>{t(`返回 ${notice.fromHostName}`, `Back to ${notice.fromHostName}`)}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onDismiss}
            aria-label={t('关闭提示', 'Dismiss')}
            className="flex h-5.5 w-5.5 items-center justify-center rounded-[6px] transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-tertiary)' }}
          >
            <X size={12} />
          </button>
        </div>
      </div>
    </div>
  )
})
