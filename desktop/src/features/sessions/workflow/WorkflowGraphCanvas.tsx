import { AlertCircle, Check, ChevronDown, GitMerge, WifiOff } from 'lucide-react'
import { memo, useMemo } from 'react'
import { AgentMark } from '../../../components/AgentMark'
import { OsGlyph } from '../../../components/OsGlyph'
import { formatCollabDuration } from '../../../lib/collab-view'
import { useDesktopI18n } from '../../../lib/i18n'
import { useSharedSecondTick } from '../../../lib/live-clock'
import {
  resolveWorkflowVisualStatus,
  type WorkflowGraphSnapshot,
  type WorkflowNode,
  type WorkflowVisualStatus,
} from './workflow-model'

/** Concentric tiny rounded-square spinner matching RuntimeIconTile geometry. */
function MiniSquareSpinner() {
  return (
    <span className="ks-wf-sq-spinner" aria-hidden="true">
      <span className="ks-wf-sq-spinner-beam" />
      <span className="ks-wf-sq-spinner-core" />
    </span>
  )
}

/**
 * Restrained 6-state semantic status pill shared across topology cards,
 * root/join summaries, and multi-node high-density rows.
 */
export const WorkflowStatusBadge = memo(function WorkflowStatusBadge({
  visualStatus,
  scope = 'device',
  liveSec,
  customLabel,
}: {
  visualStatus: WorkflowVisualStatus
  scope?: 'local' | 'device'
  liveSec?: number
  customLabel?: string
}) {
  const { t } = useDesktopI18n()

  if (visualStatus === 'waiting') {
    return (
      <span
        className="inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full px-1.5 text-[10px] font-semibold"
        style={{ background: 'var(--warning-soft)', color: 'var(--warning)' }}
      >
        <span className="ks-live-orb ks-live-orb-warm" aria-hidden="true" />
        <span>{customLabel ?? t('待确认', 'Waiting')}</span>
      </span>
    )
  }

  if (visualStatus === 'running') {
    const isLocal = scope === 'local'
    const label = customLabel ?? t('运行中', 'Live')
    return (
      <span
        className="tabular inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full px-1.5 text-[10px] font-semibold"
        style={{
          background: isLocal ? 'var(--fox-soft)' : 'var(--accent-soft)',
          color: isLocal ? 'var(--fox-ink)' : 'var(--accent)',
        }}
      >
        <MiniSquareSpinner />
        <span>{liveSec && liveSec > 0 ? `${label} ${liveSec}s` : label}</span>
      </span>
    )
  }

  if (visualStatus === 'error') {
    return (
      <span
        className="inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full px-1.5 text-[10px] font-semibold"
        style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
      >
        <AlertCircle size={10.5} strokeWidth={2.3} aria-hidden="true" />
        <span>{customLabel ?? t('异常', 'Error')}</span>
      </span>
    )
  }

  if (visualStatus === 'queued') {
    return (
      <span
        className="inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full border border-dashed px-1.5 text-[10px] font-medium"
        style={{
          background: 'var(--bg-subtle)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-secondary)',
        }}
      >
        <span>{customLabel ?? t('排队中', 'Queued')}</span>
      </span>
    )
  }

  if (visualStatus === 'offline') {
    return (
      <span
        className="inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full px-1.5 text-[10px] font-medium"
        style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
      >
        <WifiOff size={9.5} aria-hidden="true" />
        <span>{customLabel ?? t('离线', 'Offline')}</span>
      </span>
    )
  }

  return (
    <span
      className="inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded-full px-1.5 text-[10px] font-medium"
      style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
    >
      <Check size={9.5} strokeWidth={2.6} aria-hidden="true" />
      <span>{customLabel ?? t('已完成', 'Done')}</span>
    </span>
  )
})

const WorkerNodeCard = memo(function WorkerNodeCard({
  node,
  selected,
  sharedHost,
  onSelect,
}: {
  node: WorkflowNode
  selected: boolean
  sharedHost: boolean
  onSelect: (key: string) => void
}) {
  const { isEn, t } = useDesktopI18n()
  const visualStatus = resolveWorkflowVisualStatus(node)
  const running = visualStatus === 'running'
  const now = useSharedSecondTick(running)
  const startedMs = running && node.startedAt ? Date.parse(node.startedAt) : NaN
  const liveSec = running && Number.isFinite(startedMs) ? Math.max(0, Math.floor((now - startedMs) / 1000)) : 0
  const durText = !running ? formatCollabDuration(node.durationMs, isEn) : ''

  const isLocal = node.scope === 'local'
  // When multiple remote nodes run on the same host (e.g. Codex + Antigravity on Mac),
  // promote the distinct role/agent name to the headline so sibling cards never collide.
  const promoteRemoteRole = !isLocal && sharedHost && Boolean(node.role)
  const primaryLabel = isLocal
    ? (node.role || node.title || node.agentLabel)
    : promoteRemoteRole
      ? node.role!
      : node.hostName

  const subParts = isLocal
    ? [node.agentLabel, node.modelLabel || null, durText || null].filter(Boolean)
    : promoteRemoteRole
      ? [node.hostName, node.transportLabel || null, node.agentLabel, node.modelLabel || null, durText || null].filter(Boolean)
      : [node.agentLabel, node.modelLabel || null, node.transportLabel || null, durText || null].filter(Boolean)

  const borderColor = selected
    ? 'var(--accent)'
    : visualStatus === 'waiting'
      ? 'var(--warning)'
      : visualStatus === 'error'
        ? 'var(--danger-border)'
        : 'var(--border-default)'

  return (
    <button
      type="button"
      onClick={() => onSelect(node.key)}
      aria-pressed={selected}
      title={`${node.hostName} · ${node.agentLabel}${node.modelLabel ? ` (${node.modelLabel})` : ''} · ${node.role || node.title}`}
      className={`group flex min-w-0 flex-col rounded-[10px] border px-2.5 py-2 text-left transition-all duration-150 hover:-translate-y-[1px] ${
        visualStatus === 'queued' ? 'border-dashed' : ''
      } ${visualStatus === 'offline' ? 'opacity-75' : ''}`}
      style={{
        background: 'var(--bg-card)',
        borderColor,
        boxShadow: selected
          ? '0 0 0 2.5px var(--accent-soft), var(--shadow-card)'
          : 'var(--shadow-card)',
      }}
    >
      <div className="flex min-w-0 items-center justify-between gap-1.5">
        <span className="flex min-w-0 items-center gap-1.5">
          {isLocal || promoteRemoteRole ? (
            <AgentMark agentId={node.agentId} size={13} />
          ) : (
            <OsGlyph
              platform={node.platform}
              headless={node.headless}
              size={12.5}
              style={{ color: 'var(--text-secondary)' }}
            />
          )}
          <span
            className="truncate text-[12px] font-semibold"
            style={{ color: visualStatus === 'error' ? 'var(--danger)' : 'var(--text-primary)' }}
          >
            {primaryLabel}
          </span>
        </span>
        <WorkflowStatusBadge
          visualStatus={visualStatus}
          scope={node.scope}
          liveSec={liveSec}
        />
      </div>

      <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
        {isLocal ? (
          <span
            className="shrink-0 rounded-[4px] px-1 py-0.2 text-[9.5px] font-medium"
            style={{
              background: 'var(--bg-subtle)',
              color: node.native ? 'var(--text-tertiary)' : 'var(--text-secondary)',
            }}
          >
            {node.native ? t('内置子代理', 'Built-in') : t('子智能体', 'Sub-agent')}
          </span>
        ) : promoteRemoteRole ? (
          <OsGlyph
            platform={node.platform}
            headless={node.headless}
            size={11}
            style={{ color: 'var(--text-tertiary)' }}
          />
        ) : (
          <AgentMark agentId={node.agentId} size={11} />
        )}
        <span className="tabular truncate">{subParts.join(' · ')}</span>
      </div>

      {!isLocal && !promoteRemoteRole && node.role && (
        <div className="mt-0.5 truncate text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
          {node.role}
        </div>
      )}
    </button>
  )
})

interface EdgeBranchSpec {
  visualStatus: WorkflowVisualStatus
  scope: 'local' | 'device'
}

const EDGE_PRIORITY: Record<WorkflowVisualStatus, number> = {
  waiting: 5,
  running: 4,
  error: 3,
  queued: 2,
  done: 1,
  offline: 0,
}

function FanEdgesSvg({
  branches,
  direction,
}: {
  branches: readonly EdgeBranchSpec[]
  direction: 'out' | 'in'
}) {
  const safeCount = Math.max(1, Math.min(branches.length, 4))
  const width = 360
  const height = 30
  const midX = width / 2

  const xs = Array.from({ length: safeCount }, (_, idx) => {
    if (safeCount === 1) return midX
    const step = width / safeCount
    return step * idx + step / 2
  })

  return (
    <svg
      className="h-[30px] w-full shrink-0 overflow-visible"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {xs.map((x, idx) => {
        const d =
          direction === 'out'
            ? `M ${midX} 0 C ${midX} ${height * 0.55}, ${x} ${height * 0.45}, ${x} ${height}`
            : `M ${x} 0 C ${x} ${height * 0.55}, ${midX} ${height * 0.45}, ${midX} ${height}`
        const spec = branches[idx] ?? { visualStatus: 'done' as const, scope: 'device' as const }
        const st = spec.visualStatus

        const baseClass =
          st === 'done'
            ? 'ks-wf-edge-done'
            : st === 'error'
              ? 'ks-wf-edge-error'
              : st === 'queued' || st === 'offline'
                ? 'ks-wf-edge-queued'
                : 'ks-wf-edge-base'

        return (
          <g key={idx}>
            <path d={d} className={baseClass} />
            {st === 'running' && (
              <path
                d={d}
                className={`ks-wf-edge-active ${spec.scope === 'local' ? 'ks-wf-edge-active-warm' : ''}`}
              />
            )}
            {st === 'waiting' && <path d={d} className="ks-wf-edge-waiting" />}
          </g>
        )
      })}
    </svg>
  )
}

export interface WorkflowGraphCanvasProps {
  graph: WorkflowGraphSnapshot
  /** Optional filtered/visible worker subset supplied by WorkflowCollabPane for large fan-outs. */
  visibleWorkers?: readonly WorkflowNode[]
  foldedDoneCount?: number
  onExpandFoldedDone?: () => void
  selectedKey: string | null
  onSelectNode: (key: string) => void
}

/**
 * Restrained dot-grid DAG Topology Canvas:
 * Orchestrator Root -> Flow-Colored Parallel Worker Nodes -> Join Summary.
 * Keeps the pure-white minimalist studio silhouette while surfacing distinct flow-state
 * colors across cards, status pills, and connecting Bezier branches.
 */
export const WorkflowGraphCanvas = memo(function WorkflowGraphCanvas({
  graph,
  visibleWorkers,
  foldedDoneCount = 0,
  onExpandFoldedDone,
  selectedKey,
  onSelectNode,
}: WorkflowGraphCanvasProps) {
  const { t } = useDesktopI18n()
  const { root, join } = graph
  const workers = visibleWorkers ?? graph.workers
  const visibleColumns = Math.min(Math.max(workers.length, 1), 4)

  // Count how many visible remote workers share each hostId so multi-agent remote hosts stay distinct
  const remoteHostCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const w of graph.workers) {
      if (w.scope === 'device') {
        counts.set(w.hostId, (counts.get(w.hostId) ?? 0) + 1)
      }
    }
    return counts
  }, [graph.workers])

  // Aggregate per-column branch flow state for crisp, non-tangled Bezier connectors
  const columnBranches = useMemo<EdgeBranchSpec[]>(() => {
    if (workers.length === 0) return []
    const cols: EdgeBranchSpec[] = Array.from({ length: visibleColumns }, () => ({
      visualStatus: 'done',
      scope: 'device',
    }))
    const bestScore = Array.from({ length: visibleColumns }, () => -1)

    workers.forEach((w, idx) => {
      const col = idx % visibleColumns
      const vs = resolveWorkflowVisualStatus(w)
      const score = EDGE_PRIORITY[vs]
      if (score > bestScore[col]) {
        bestScore[col] = score
        cols[col] = { visualStatus: vs, scope: w.scope }
      }
    })
    return cols
  }, [visibleColumns, workers])

  const localTotal = graph.workers.filter((w) => w.scope === 'local').length
  const remoteTotal = graph.workers.length - localTotal
  const rootSubParts = [
    root.agentLabel,
    root.modelLabel || null,
    t(`派发 ${graph.workers.length} 个节点`, `${graph.workers.length} node${graph.workers.length === 1 ? '' : 's'}`),
    localTotal > 0 && remoteTotal > 0
      ? t(`子智能体 ${localTotal} · 跨设备 ${remoteTotal}`, `${localTotal} sub-agent · ${remoteTotal} remote`)
      : null,
  ].filter(Boolean)

  const rootVisualStatus: WorkflowVisualStatus = root.status === 'running' ? 'running' : 'done'

  const joinVisualStatus: WorkflowVisualStatus = !join
    ? 'done'
    : join.status === 'waiting'
      ? 'waiting'
      : join.status === 'running'
        ? 'running'
        : join.status === 'error' || graph.errorCount > 0
          ? 'error'
          : join.status === 'offline'
            ? 'offline'
            : 'done'

  const joinBadgeLabel =
    joinVisualStatus === 'waiting'
      ? t('待确认', 'Waiting')
      : joinVisualStatus === 'running'
        ? t('汇聚中', 'Joining')
        : joinVisualStatus === 'error'
          ? graph.doneCount > 0
            ? t(`${graph.errorCount} 异常`, `${graph.errorCount} err`)
            : t('异常', 'Error')
          : joinVisualStatus === 'offline'
            ? graph.doneCount > 0
              ? t(`${graph.offlineCount} 离线`, `${graph.offlineCount} offline`)
              : t('离线', 'Offline')
            : t('已收敛', 'Merged')

  const joinBorderColor =
    joinVisualStatus === 'waiting'
      ? 'var(--warning)'
      : joinVisualStatus === 'error'
        ? 'var(--danger-border)'
        : joinVisualStatus === 'running'
          ? 'var(--accent-border)'
          : 'var(--border-default)'

  return (
    <div className="ks-wf-dot-grid flex flex-col items-center px-3.5 py-3">
      {/* Root Orchestrator Node */}
      <div
        className="w-full max-w-[296px] rounded-[10px] border px-3 py-2"
        style={{
          background: 'var(--bg-card)',
          borderColor: rootVisualStatus === 'running' ? 'var(--fox-border)' : 'var(--border-default)',
          boxShadow: 'var(--shadow-card)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <OsGlyph platform={root.platform} headless={root.headless} size={13} style={{ color: 'var(--text-secondary)' }} />
            <span className="truncate text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {root.hostName} · {t('主控编排', 'Orchestrator')}
            </span>
          </span>
          <WorkflowStatusBadge
            visualStatus={rootVisualStatus}
            scope="local"
            customLabel={rootVisualStatus === 'running' ? t('编排中', 'Orchestrating') : t('已完成', 'Done')}
          />
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
          <AgentMark agentId={root.agentId} size={11.5} />
          <span className="truncate">{rootSubParts.join(' · ')}</span>
        </div>
      </div>

      {/* Fan-out Flow-Colored Bezier Connectors */}
      {workers.length > 0 && <FanEdgesSvg branches={columnBranches} direction="out" />}

      {/* Worker Nodes Grid */}
      {workers.length > 0 ? (
        <div
          className="grid w-full gap-2"
          style={{
            gridTemplateColumns:
              workers.length === 1
                ? 'minmax(0, 276px)'
                : workers.length === 2
                  ? 'repeat(2, minmax(0, 1fr))'
                  : 'repeat(auto-fit, minmax(168px, 1fr))',
            justifyContent: workers.length === 1 ? 'center' : undefined,
          }}
        >
          {workers.map((node) => (
            <WorkerNodeCard
              key={node.key}
              node={node}
              selected={node.key === selectedKey}
              sharedHost={node.scope === 'device' && (remoteHostCounts.get(node.hostId) ?? 0) > 1}
              onSelect={onSelectNode}
            />
          ))}
        </div>
      ) : (
        <div className="py-5 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
          {t('当前筛选条件下没有匹配的协作节点', 'No collaboration nodes match this filter')}
        </div>
      )}

      {/* Quiet Folded Completed Pill for Large Multi-Node Fan-Outs */}
      {foldedDoneCount > 0 && onExpandFoldedDone && (
        <button
          type="button"
          onClick={onExpandFoldedDone}
          className="mt-2 inline-flex h-[26px] items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
          style={{
            background: 'var(--bg-card)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-secondary)',
          }}
        >
          <Check size={11.5} style={{ color: 'var(--success)' }} />
          <span>{t(`已折叠 ${foldedDoneCount} 个已完成节点 · 展开`, `${foldedDoneCount} completed nodes folded · Show`)}</span>
          <ChevronDown size={11.5} style={{ color: 'var(--text-tertiary)' }} />
        </button>
      )}

      {/* Fan-in Flow-Colored Connectors + Join Node */}
      {join && workers.length > 0 && (
        <>
          <FanEdgesSvg branches={columnBranches} direction="in" />
          <div
            className="w-full max-w-[296px] rounded-[10px] border px-3 py-2"
            style={{
              background: 'var(--bg-card)',
              borderColor: joinBorderColor,
              boxShadow: 'var(--shadow-card)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <GitMerge size={12.5} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />
                <span className="truncate text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {join.label}
                </span>
              </span>
              <WorkflowStatusBadge
                visualStatus={joinVisualStatus}
                scope="device"
                customLabel={joinBadgeLabel}
              />
            </div>
            <div className="mt-0.5 truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
              {join.summary}
            </div>
          </div>
        </>
      )}
    </div>
  )
})
