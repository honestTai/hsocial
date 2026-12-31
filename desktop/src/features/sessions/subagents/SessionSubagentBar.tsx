import {
  AlertCircle,
  ArrowUpLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  Columns2,
  GitBranch,
  Search,
  X,
} from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { AgentMark } from '../../../components/AgentMark'
import { BrandOrbitLoader } from '../../../components/BrandOrbitLoader'
import { OsGlyph } from '../../../components/OsGlyph'
import type { RemoteLinkedSession } from '../../../lib/collab-view'
import { useDesktopI18n } from '../../../lib/i18n'
import type { AcpSessionSummary, RemoteOriginRef } from '../../../types'
import type { WorkflowNode } from '../workflow/workflow-model'
import { partitionSubagentBar } from './subagent-bar-model'

interface SessionSubagentBarProps {
  executionHostId?: string
  parentSession: AcpSessionSummary | null
  childSessions: readonly AcpSessionSummary[]
  remoteOrigin?: RemoteOriginRef | null
  canJumpToRemoteOrigin?: boolean
  onJumpToRemoteOrigin?: () => void
  remoteLinkedSessions?: readonly RemoteLinkedSession[]
  onOpenRemoteSession?: (hostId: string, sessionId: string, meta?: { hostName?: string; platform?: string }) => void
  runningSessionIds?: ReadonlySet<string>
  onSelectSession?: (sessionId: string) => void
  workflowSplitOpen?: boolean
  workflowWorkers?: readonly WorkflowNode[]
  workflowNodeCount?: number
  workflowRunningCount?: number
  onToggleWorkflowSplit?: () => void
  onInspectWorkflowNode?: (hostId: string, sessionId: string) => void
  onSelectWorkflowNodeKey?: (nodeKey: string) => void
}

interface UnifiedCollabItem {
  key: string
  scope: 'local' | 'device'
  hostId: string
  hostName?: string
  platform?: string
  headless?: boolean
  sessionId: string | null
  agentId: string
  modelLabel?: string
  native?: boolean
  title: string
  role?: string | null
  running: boolean
  waiting: boolean
  failed: boolean
  offline: boolean
  done: boolean
  updatedAt: string
}

type UnifiedFilterTab = 'all' | 'active' | 'device' | 'local'

/**
 * Restrained single-row information aggregation & view strip for SessionView.
 * Strictly dedicated to read/navigation/view controls: origin/parent breadcrumb,
 * one unified searchable local + cross-device summary popover, quiet live status
 * callouts, and the right-side Workflow Split view toggle.
 * Outbound actions (delegating sub-agents, reporting to parent) live in the bottom composer dock.
 */
export const SessionSubagentBar = memo(function SessionSubagentBar({
  executionHostId = 'local',
  parentSession,
  childSessions,
  remoteOrigin = null,
  canJumpToRemoteOrigin = false,
  onJumpToRemoteOrigin,
  remoteLinkedSessions = [],
  onOpenRemoteSession,
  runningSessionIds,
  onSelectSession,
  workflowSplitOpen = false,
  workflowWorkers,
  workflowNodeCount = 0,
  workflowRunningCount = 0,
  onToggleWorkflowSplit,
  onInspectWorkflowNode,
  onSelectWorkflowNodeKey,
}: SessionSubagentBarProps) {
  const { t } = useDesktopI18n()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [filter, setFilter] = useState<UnifiedFilterTab>('all')
  const [query, setQuery] = useState('')
  const anchorRef = useRef<HTMLDivElement>(null)

  const localSummary = useMemo(
    () => partitionSubagentBar(childSessions, runningSessionIds),
    [childSessions, runningSessionIds],
  )

  // Unified, deduplicated list of both local sub-agents and cross-device linked sessions.
  // When workflowWorkers is supplied, build directly from its authoritative nodes so top bar
  // counts, drawer entries, and statuses (including offline/removed peers) stay 1:1 with the
  // right-hand workflow topology.
  const unifiedItems = useMemo<UnifiedCollabItem[]>(() => {
    const byKey = new Map<string, UnifiedCollabItem>()
    if (workflowWorkers) {
      const updatedAtByKey = new Map<string, string>()
      for (const cs of localSummary.ordered) {
        updatedAtByKey.set(`${executionHostId}:${cs.id}`, cs.updatedAt)
      }
      for (const rs of remoteLinkedSessions) {
        if (!updatedAtByKey.has(rs.key)) updatedAtByKey.set(rs.key, rs.updatedAt)
      }
      for (const w of workflowWorkers) {
        if (byKey.has(w.key)) continue
        const offline = !w.online || w.status === 'offline'
        const waiting = !offline && w.status === 'waiting'
        const running = !offline && w.status === 'running'
        const failed = !offline && w.status === 'error'
        const done = !offline && w.status === 'done'
        byKey.set(w.key, {
          key: w.key,
          scope: w.scope,
          hostId: w.hostId,
          hostName: w.scope === 'device' ? w.hostName : undefined,
          platform: w.platform,
          headless: w.headless,
          sessionId: w.sessionId,
          agentId: w.agentId,
          modelLabel: w.modelLabel,
          native: w.native,
          title: w.title,
          role: w.role || null,
          running,
          waiting,
          failed,
          offline,
          done,
          updatedAt: updatedAtByKey.get(w.key) || w.startedAt || '',
        })
      }
    } else {
      for (const cs of localSummary.ordered) {
        const childKey = `${executionHostId}:${cs.id}`
        const running = Boolean(runningSessionIds?.has(cs.id))
        const waiting = (cs.pendingCount ?? 0) > 0 || (cs.questionCount ?? 0) > 0
        const failed = Boolean(cs.failed)
        byKey.set(childKey, {
          key: childKey,
          scope: 'local',
          hostId: executionHostId,
          sessionId: cs.id,
          agentId: cs.agentId,
          title: cs.title,
          role: cs.delegateRole || null,
          running,
          waiting,
          failed,
          offline: false,
          done: !running && !waiting && !failed,
          updatedAt: cs.updatedAt,
        })
      }
      for (const rs of remoteLinkedSessions) {
        if (byKey.has(rs.key)) continue
        byKey.set(rs.key, {
          key: rs.key,
          scope: 'device',
          hostId: rs.hostId,
          hostName: rs.hostName,
          platform: rs.platform,
          headless: rs.headless,
          sessionId: rs.sessionId,
          agentId: rs.agentId,
          title: rs.title,
          role: rs.role || null,
          running: rs.running,
          waiting: rs.waiting,
          failed: rs.failed,
          offline: false,
          done: !rs.running && !rs.waiting && !rs.failed,
          updatedAt: rs.updatedAt,
        })
      }
    }
    return [...byKey.values()].sort((a, b) => {
      const rank = (x: UnifiedCollabItem) =>
        x.waiting ? 0 : x.running ? 1 : x.failed ? 2 : x.offline ? 3 : x.done ? 4 : 5
      const diff = rank(a) - rank(b)
      if (diff !== 0) return diff
      return b.updatedAt.localeCompare(a.updatedAt)
    })
  }, [executionHostId, localSummary.ordered, remoteLinkedSessions, runningSessionIds, workflowWorkers])

  const counts = useMemo(() => {
    let local = 0
    let device = 0
    let running = 0
    let waiting = 0
    let failed = 0
    let offline = 0
    let done = 0
    for (const item of unifiedItems) {
      if (item.scope === 'device') device++
      else local++
      if (item.waiting) waiting++
      else if (item.running) running++
      else if (item.failed) failed++
      else if (item.offline) offline++
      else if (item.done) done++
    }
    return { total: unifiedItems.length, local, device, running, waiting, failed, offline, done }
  }, [unifiedItems])

  const filteredItems = useMemo(() => {
    if (!drawerOpen) return []
    const q = query.trim().toLowerCase()
    return unifiedItems.filter((item) => {
      if (filter === 'active' && !item.running && !item.waiting) return false
      if (filter === 'device' && item.scope !== 'device') return false
      if (filter === 'local' && item.scope !== 'local') return false
      if (!q) return true
      return (
        item.title.toLowerCase().includes(q) ||
        (item.role?.toLowerCase().includes(q) ?? false) ||
        (item.hostName?.toLowerCase().includes(q) ?? false) ||
        (item.modelLabel?.toLowerCase().includes(q) ?? false) ||
        item.agentId.toLowerCase().includes(q)
      )
    })
  }, [drawerOpen, filter, query, unifiedItems])

  // Only surface compact inline live callouts when the right-hand workflow split is CLOSED
  // and at least one node is actively running or waiting for approval.
  const activeCallouts = useMemo(
    () => (workflowSplitOpen ? [] : unifiedItems.filter((i) => i.waiting || i.running).slice(0, 2)),
    [unifiedItems, workflowSplitOpen],
  )

  useEffect(() => {
    if (!drawerOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setDrawerOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setDrawerOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [drawerOpen])

  const displayNodeCount = workflowWorkers ? workflowWorkers.length : Math.max(workflowNodeCount, counts.total)
  const displayRunningCount = workflowWorkers ? workflowRunningCount : Math.max(workflowRunningCount, counts.running)

  if (!parentSession && !remoteOrigin && displayNodeCount === 0) return null

  const openNode = (item: UnifiedCollabItem) => {
    setDrawerOpen(false)
    if (!item.sessionId) {
      if (onSelectWorkflowNodeKey) {
        onSelectWorkflowNodeKey(item.key)
      } else if (!workflowSplitOpen) {
        onToggleWorkflowSplit?.()
      }
      return
    }
    if (onInspectWorkflowNode) {
      onInspectWorkflowNode(item.hostId, item.sessionId)
    } else if (item.scope === 'device') {
      onOpenRemoteSession?.(item.hostId, item.sessionId, { hostName: item.hostName, platform: item.platform })
    } else {
      onSelectSession?.(item.sessionId)
    }
  }

  const isRemoteExecutionHost = executionHostId !== 'local'
  const breakdownParts: string[] = []
  if (counts.local > 0) {
    breakdownParts.push(
      isRemoteExecutionHost
        ? t(`同机 ${counts.local}`, `${counts.local} on host`)
        : t(`本机 ${counts.local}`, `${counts.local} local`),
    )
  }
  if (counts.device > 0) breakdownParts.push(t(`跨设备 ${counts.device}`, `${counts.device} remote`))

  return (
    <div
      ref={anchorRef}
      data-select-none
      className="relative flex h-[40px] shrink-0 items-center justify-between gap-3 border-b px-5"
      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-app)' }}
    >
      {/* Left: clean origin breadcrumb + single unified collaboration summary trigger */}
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        {!parentSession && remoteOrigin && (
          canJumpToRemoteOrigin && onJumpToRemoteOrigin ? (
            <button
              type="button"
              onClick={onJumpToRemoteOrigin}
              className="inline-flex h-[26px] max-w-[240px] shrink-0 items-center gap-1.5 rounded-[7px] px-2 text-[12px] font-medium transition hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-primary)' }}
              title={
                remoteOrigin.sessionTitle
                  ? t(`返回「${remoteOrigin.hostName}」原会话：${remoteOrigin.sessionTitle}`, `Back to ${remoteOrigin.hostName}: ${remoteOrigin.sessionTitle}`)
                  : t(`返回发起设备「${remoteOrigin.hostName}」`, `Back to ${remoteOrigin.hostName}`)
              }
            >
              <ArrowUpLeft size={12.5} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />
              <OsGlyph platform={remoteOrigin.platform} headless={remoteOrigin.headless} size={12} style={{ color: 'var(--text-secondary)' }} />
              <span className="truncate">
                {remoteOrigin.sessionTitle
                  ? t(`来自 ${remoteOrigin.hostName} · ${remoteOrigin.sessionTitle}`, `From ${remoteOrigin.hostName} · ${remoteOrigin.sessionTitle}`)
                  : t(`来自 ${remoteOrigin.hostName}`, `From ${remoteOrigin.hostName}`)}
              </span>
            </button>
          ) : (
            <span
              className="inline-flex h-[26px] max-w-[220px] shrink-0 items-center gap-1.5 rounded-[7px] px-2 text-[12px]"
              style={{ color: 'var(--text-secondary)' }}
              title={t(`由配对设备「${remoteOrigin.hostName}」发起`, `Initiated by ${remoteOrigin.hostName}`)}
            >
              <OsGlyph platform={remoteOrigin.platform} headless={remoteOrigin.headless} size={12} style={{ color: 'var(--text-tertiary)' }} />
              <span className="truncate">
                {remoteOrigin.sessionTitle
                  ? t(`来自 ${remoteOrigin.hostName} · ${remoteOrigin.sessionTitle}`, `From ${remoteOrigin.hostName} · ${remoteOrigin.sessionTitle}`)
                  : t(`来自设备：${remoteOrigin.hostName}`, `From ${remoteOrigin.hostName}`)}
              </span>
            </span>
          )
        )}

        {parentSession && onSelectSession && (
          <button
            type="button"
            onClick={() => onSelectSession(parentSession.id)}
            className="inline-flex h-[26px] max-w-[200px] shrink-0 items-center gap-1 rounded-[7px] px-2 text-[12px] font-medium transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-primary)' }}
            title={parentSession.title}
          >
            <ArrowUpLeft size={12.5} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />
            <span className="truncate">{t(`父会话：${parentSession.title}`, `Parent: ${parentSession.title}`)}</span>
          </button>
        )}

        {(parentSession || remoteOrigin) && displayNodeCount > 0 && (
          <span aria-hidden="true" className="h-3.5 w-px shrink-0" style={{ background: 'var(--border-default)' }} />
        )}

        {displayNodeCount > 0 && (
          <button
            type="button"
            aria-expanded={drawerOpen}
            aria-haspopup="dialog"
            onClick={() => setDrawerOpen((v) => !v)}
            className="inline-flex h-[28px] max-w-full shrink-0 items-center gap-2 rounded-[7px] px-2 text-[12px] transition hover:bg-[var(--bg-hover)]"
            style={{
              background: drawerOpen ? 'var(--bg-selected)' : 'transparent',
              color: 'var(--text-primary)',
            }}
          >
            <GitBranch size={13} className="shrink-0" style={{ color: displayRunningCount > 0 ? 'var(--accent)' : 'var(--text-tertiary)' }} />
            <span className="font-semibold">
              {t(`协作节点 · ${displayNodeCount}`, `Nodes · ${displayNodeCount}`)}
            </span>

            {breakdownParts.length > 0 && (
              <span className="hidden text-[11.5px] sm:inline" style={{ color: 'var(--text-tertiary)' }}>
                {breakdownParts.join(' · ')}
              </span>
            )}

            <span className="inline-flex shrink-0 items-center gap-1 text-[11px]">
              {counts.waiting > 0 ? (
                <>
                  <BrandOrbitLoader size={14} tone="fox" />
                  <span style={{ color: 'var(--fox-ink)' }}>{t(`${counts.waiting} 待确认`, `${counts.waiting} waiting`)}</span>
                </>
              ) : displayRunningCount > 0 ? (
                <>
                  <BrandOrbitLoader size={14} tone="remote" />
                  <span className="tabular" style={{ color: 'var(--accent)' }}>{t(`${displayRunningCount} 运行中`, `${displayRunningCount} live`)}</span>
                </>
              ) : counts.failed > 0 ? (
                <>
                  <AlertCircle size={12} style={{ color: 'var(--danger)' }} />
                  <span style={{ color: 'var(--danger)' }}>{t(`${counts.failed} 异常`, `${counts.failed} failed`)}</span>
                </>
              ) : counts.offline > 0 ? (
                <>
                  <span
                    className="inline-block h-[6px] w-[6px] rounded-full"
                    style={{ background: 'var(--text-tertiary)' }}
                    aria-hidden="true"
                  />
                  <span style={{ color: 'var(--text-tertiary)' }}>{t(`${counts.offline} 离线`, `${counts.offline} offline`)}</span>
                </>
              ) : counts.done > 0 ? (
                <span
                  className="flex h-[15px] w-[15px] items-center justify-center rounded-full"
                  style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
                  aria-hidden="true"
                >
                  <Check size={9.5} strokeWidth={2.8} />
                </span>
              ) : null}
            </span>

            <ChevronDown
              size={12}
              className={`shrink-0 transition-transform duration-200 ease-out ${drawerOpen ? 'rotate-180' : ''}`}
              style={{ color: 'var(--text-tertiary)' }}
            />
          </button>
        )}

        {/* Quiet live status callouts only when split pane is closed and something needs attention */}
        {activeCallouts.length > 0 && (
          <div className="hidden min-w-0 items-center gap-1.5 overflow-hidden md:flex">
            <span aria-hidden="true" className="h-3.5 w-px shrink-0" style={{ background: 'var(--border-subtle)' }} />
            {activeCallouts.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => openNode(item)}
                className="inline-flex h-[24px] max-w-[200px] shrink items-center gap-1.5 rounded-[6px] px-2 text-[11.5px] transition hover:bg-[var(--bg-hover)]"
                style={{ background: 'var(--bg-card-soft)', color: 'var(--text-secondary)' }}
                title={`${item.hostName ? `${item.hostName} · ` : ''}${item.role || item.title}`}
              >
                <BrandOrbitLoader
                  size={14}
                  tone={item.waiting ? 'fox' : item.scope === 'device' ? 'remote' : 'fox'}
                />
                <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                  {item.scope === 'device' ? item.hostName : (item.role || item.title)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Right: pure view control (Workflow Split toggle) */}
      {onToggleWorkflowSplit && displayNodeCount > 0 && (
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            aria-pressed={workflowSplitOpen}
            onClick={onToggleWorkflowSplit}
            className="inline-flex h-[27px] shrink-0 items-center gap-1.5 rounded-[7px] px-2.5 text-[12px] font-medium transition hover:bg-[var(--bg-hover)]"
            style={{
              background: workflowSplitOpen ? 'var(--accent-soft)' : 'var(--bg-subtle)',
              color: workflowSplitOpen ? 'var(--accent)' : 'var(--text-secondary)',
            }}
            title={
              workflowSplitOpen
                ? t('收起右侧工作流拓扑与追问分栏', 'Hide side-by-side workflow pane')
                : t('展开左右分栏：查看工作流拓扑、详细 Agent 过程并直接追问', 'Open side-by-side workflow topology & follow-up pane')
            }
          >
            <Columns2 size={12.5} />
            <span>{t('拓扑分栏', 'Split')}</span>
          </button>
        </div>
      )}

      {/* Unified Searchable Popover Drawer (both Local Sub-Agents & Cross-Device Nodes) */}
      {drawerOpen && unifiedItems.length > 0 && (
        <div
          role="dialog"
          aria-label={t('全部协作节点', 'All collaboration nodes')}
          className="ks-picker-popover absolute top-[calc(100%+6px)] left-5 z-30 flex w-[min(460px,calc(100vw-32px))] flex-col overflow-hidden p-2.5"
        >
          <div className="flex items-center justify-between gap-2 pb-2">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'all', label: t(`全部 (${counts.total})`, `All (${counts.total})`) },
                  ...(counts.running + counts.waiting > 0
                    ? [{ id: 'active' as const, label: t(`进行中 (${counts.running + counts.waiting})`, `Active (${counts.running + counts.waiting})`) }]
                    : []),
                  ...(counts.device > 0
                    ? [{ id: 'device' as const, label: t(`跨设备 (${counts.device})`, `Remote (${counts.device})`) }]
                    : []),
                  ...(counts.local > 0
                    ? [
                        {
                          id: 'local' as const,
                          label: isRemoteExecutionHost
                            ? t(`同机 (${counts.local})`, `On host (${counts.local})`)
                            : t(`本机 (${counts.local})`, `Local (${counts.local})`),
                        },
                      ]
                    : []),
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className="h-[24px] rounded-[6px] px-2 text-[11px] font-medium transition"
                  style={{
                    background: filter === tab.id ? 'var(--bg-selected)' : 'transparent',
                    color: filter === tab.id ? 'var(--text-primary)' : 'var(--text-tertiary)',
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label={t('关闭协作节点列表', 'Close nodes list')}
              className="flex h-6 w-6 items-center justify-center rounded-[6px] hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <X size={13} />
            </button>
          </div>

          {unifiedItems.length >= 6 && (
            <div
              className="mb-2 flex items-center gap-1.5 rounded-[8px] border px-2 py-1"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-app)' }}
            >
              <Search size={12.5} style={{ color: 'var(--text-tertiary)' }} />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('筛选设备、角色或会话标题…', 'Filter by device, role, or title…')}
                className="min-w-0 flex-1 bg-transparent text-[12px] outline-none"
                style={{ color: 'var(--text-primary)' }}
              />
              {query && (
                <button type="button" onClick={() => setQuery('')} style={{ color: 'var(--text-tertiary)' }}>
                  <X size={12} />
                </button>
              )}
            </div>
          )}

          <div className="max-h-[320px] space-y-1 overflow-y-auto pr-0.5">
            {filteredItems.length === 0 ? (
              <div className="py-6 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                {t('没有匹配的协作节点', 'No matching nodes')}
              </div>
            ) : (
              filteredItems.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => openNode(item)}
                  className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition hover:bg-[var(--bg-hover)]"
                >
                  <AgentMark agentId={item.agentId} size={16} framed />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {item.scope === 'device' && item.hostName && (
                        <span
                          className="inline-flex shrink-0 items-center gap-1 rounded-[5px] px-1.5 py-0.2 text-[10px] font-medium"
                          style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                        >
                          <OsGlyph platform={item.platform} headless={item.headless} size={10} />
                          <span>{item.hostName}</span>
                        </span>
                      )}
                      {item.role && (
                        <span
                          className="shrink-0 rounded-[4px] px-1.5 py-0.2 text-[10px] font-medium"
                          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          {item.role}
                        </span>
                      )}
                      {item.native && (
                        <span
                          className="shrink-0 rounded-[4px] px-1.5 py-0.2 text-[10px] font-medium"
                          style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                        >
                          {t('内置', 'Built-in')}
                        </span>
                      )}
                      <span className="truncate text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                        {item.title}
                      </span>
                      {item.modelLabel && (
                        <span
                          className="hidden max-w-[120px] shrink-0 truncate text-[10.5px] sm:inline"
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          · {item.modelLabel}
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {item.waiting ? (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
                      >
                        {t('待确认', 'Waiting')}
                      </span>
                    ) : item.running ? (
                      <BrandOrbitLoader size={14} tone={item.scope === 'device' ? 'remote' : 'fox'} />
                    ) : item.failed ? (
                      <AlertCircle size={12.5} style={{ color: 'var(--danger)' }} />
                    ) : item.offline ? (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                        style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                      >
                        {t('离线', 'Offline')}
                      </span>
                    ) : item.done ? (
                      <span
                        className="flex h-[15px] w-[15px] items-center justify-center rounded-full"
                        style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
                      >
                        <Check size={9.5} strokeWidth={2.8} />
                      </span>
                    ) : null}
                    {item.sessionId && <ArrowUpRight size={12} style={{ color: 'var(--text-disabled)' }} />}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
})
