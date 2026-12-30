import { AlertCircle, Check, ChevronDown, GitMerge, WifiOff } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AgentMark } from '../../../components/AgentMark'
import { OsGlyph } from '../../../components/OsGlyph'
import { formatCollabDuration } from '../../../lib/collab-view'
import { useDesktopI18n } from '../../../lib/i18n'
import { useSharedSecondTick } from '../../../lib/live-clock'
import {
  partitionHostGroupWorkers,
  resolveWorkflowVisualStatus,
  shouldUseDirectTopology,
  type WorkflowGraphSnapshot,
  type WorkflowHostGroup,
  type WorkflowHostGroupPartition,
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

function portToneClass(status: WorkflowVisualStatus, scope: 'local' | 'device'): string {
  if (status === 'running') {
    return scope === 'local' ? 'ks-wf-port-running-local' : 'ks-wf-port-running-device'
  }
  return `ks-wf-port-${status}`
}

type WorkerPortMode = 'vertical' | 'left' | 'right'

const WorkerNodeCard = memo(function WorkerNodeCard({
  node,
  selected,
  dimmed,
  grouped,
  sharedHost,
  portMode,
  onSelect,
  onHover,
}: {
  node: WorkflowNode
  selected: boolean
  dimmed: boolean
  grouped: boolean
  sharedHost: boolean
  portMode: WorkerPortMode
  onSelect: (key: string) => void
  onHover: (key: string | null) => void
}) {
  const { isEn, t } = useDesktopI18n()
  const visualStatus = resolveWorkflowVisualStatus(node)
  const running = visualStatus === 'running'
  const now = useSharedSecondTick(running)
  const startedMs = running && node.startedAt ? Date.parse(node.startedAt) : NaN
  const liveSec = running && Number.isFinite(startedMs) ? Math.max(0, Math.floor((now - startedMs) / 1000)) : 0
  const durText = !running ? formatCollabDuration(node.durationMs, isEn) : ''

  const isLocal = node.scope === 'local'
  // Inside a Host Group, hostName & transport live in the group header so every card shows
  // its full task/role title cleanly without repeating host names across sibling cards.
  const promoteRemoteRole = !isLocal && (grouped || sharedHost) && Boolean(node.role || node.title)
  const primaryLabel = isLocal
    ? (node.role || node.title || node.agentLabel)
    : grouped
      ? (node.role || node.title || node.agentLabel)
      : promoteRemoteRole
        ? (node.role || node.title)
        : node.hostName

  const subParts = grouped
    ? [node.agentLabel, node.modelLabel || null, durText || null].filter(Boolean)
    : isLocal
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

  const portTone = portToneClass(visualStatus, node.scope)

  return (
    <button
      type="button"
      onClick={() => onSelect(node.key)}
      onMouseEnter={() => onHover(node.key)}
      onMouseLeave={() => onHover(null)}
      aria-pressed={selected}
      data-wf-node={node.key}
      title={`${node.hostName} · ${node.agentLabel}${node.modelLabel ? ` (${node.modelLabel})` : ''} · ${node.role || node.title}`}
      className={`group relative flex w-full min-w-0 flex-col rounded-[9px] border px-2.5 py-2 text-left transition-all duration-150 hover:-translate-y-[1px] ${
        visualStatus === 'queued' ? 'border-dashed' : ''
      } ${visualStatus === 'offline' ? 'opacity-75' : ''} ${dimmed ? 'opacity-45' : ''}`}
      style={{
        background: 'var(--bg-card)',
        borderColor,
        boxShadow: selected
          ? '0 0 0 2.5px var(--accent-soft), var(--shadow-card)'
          : 'var(--shadow-card)',
      }}
    >
      {portMode === 'vertical' ? (
        <>
          <span className={`ks-wf-port ks-wf-port-top ${portTone}`} data-wf-port={`node-in:${node.key}`} aria-hidden="true" />
          <span className={`ks-wf-port ks-wf-port-bottom ${portTone}`} data-wf-port={`node-out:${node.key}`} aria-hidden="true" />
        </>
      ) : portMode === 'right' ? (
        <span className={`ks-wf-port ks-wf-port-right ${portTone}`} data-wf-port={`node-spine:${node.key}`} aria-hidden="true" />
      ) : (
        <span className={`ks-wf-port ks-wf-port-left ${portTone}`} data-wf-port={`node-spine:${node.key}`} aria-hidden="true" />
      )}

      <div className="flex min-w-0 items-center justify-between gap-1.5">
        <span className="flex min-w-0 items-center gap-1.5">
          {grouped || isLocal || promoteRemoteRole ? (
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
        ) : !grouped && promoteRemoteRole ? (
          <OsGlyph
            platform={node.platform}
            headless={node.headless}
            size={11}
            style={{ color: 'var(--text-tertiary)' }}
          />
        ) : !grouped ? (
          <AgentMark agentId={node.agentId} size={11} />
        ) : null}
        <span className="tabular truncate">{subParts.join(' · ')}</span>
      </div>

      {!grouped && !isLocal && !promoteRemoteRole && node.role && (
        <div className="mt-0.5 truncate text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
          {node.role}
        </div>
      )}
    </button>
  )
})

interface MeasuredEdgeSpec {
  id: string
  d: string
  status: WorkflowVisualStatus
  scope: 'local' | 'device'
  isReturn?: boolean
  highlight?: boolean
  dim?: boolean
}

interface MeasuredSvgLayer {
  width: number
  height: number
  edges: MeasuredEdgeSpec[]
}

function safeCssEscape(raw: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(raw)
  }
  return raw.replace(/([^\w-])/g, '\\$1')
}

function relPortCenter(el: Element, rootRect: DOMRect): { x: number; y: number } {
  const r = el.getBoundingClientRect()
  return {
    x: r.left - rootRect.left + r.width / 2,
    y: r.top - rootRect.top + r.height / 2,
  }
}

function cubicVerticalPath(p1: { x: number; y: number }, p2: { x: number; y: number }): string {
  const dy = p2.y - p1.y
  const c = Math.max(16, Math.abs(dy) * 0.52)
  return `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} C ${p1.x.toFixed(1)} ${(p1.y + c).toFixed(1)}, ${p2.x.toFixed(1)} ${(p2.y - c).toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
}

function roundedBranchPath(spineX: number, startY: number, targetX: number, targetY: number): string {
  const dir = targetX >= spineX ? 1 : -1
  const dx = Math.abs(targetX - spineX)
  const dy = targetY - startY
  const r = Math.min(8, dx * 0.45, Math.abs(dy) * 0.45)
  if (r < 1.5) {
    return `M ${spineX.toFixed(1)} ${startY.toFixed(1)} L ${spineX.toFixed(1)} ${targetY.toFixed(1)} L ${targetX.toFixed(1)} ${targetY.toFixed(1)}`
  }
  const turnY = targetY - Math.sign(dy || 1) * r
  return `M ${spineX.toFixed(1)} ${startY.toFixed(1)} L ${spineX.toFixed(1)} ${turnY.toFixed(1)} Q ${spineX.toFixed(1)} ${targetY.toFixed(1)} ${(spineX + dir * r).toFixed(1)} ${targetY.toFixed(1)} L ${targetX.toFixed(1)} ${targetY.toFixed(1)}`
}

function stackedDispatchBusPath(
  rootOut: { x: number; y: number },
  busX: number,
  targetPt: { x: number; y: number },
): string {
  const midY = rootOut.y + 15
  const r = 7
  return [
    `M ${rootOut.x.toFixed(1)} ${rootOut.y.toFixed(1)}`,
    `L ${rootOut.x.toFixed(1)} ${(midY - r).toFixed(1)}`,
    `Q ${rootOut.x.toFixed(1)} ${midY.toFixed(1)} ${(rootOut.x - r).toFixed(1)} ${midY.toFixed(1)}`,
    `L ${(busX + r).toFixed(1)} ${midY.toFixed(1)}`,
    `Q ${busX.toFixed(1)} ${midY.toFixed(1)} ${busX.toFixed(1)} ${(midY + r).toFixed(1)}`,
    `L ${busX.toFixed(1)} ${(targetPt.y - r).toFixed(1)}`,
    `Q ${busX.toFixed(1)} ${targetPt.y.toFixed(1)} ${(busX + r).toFixed(1)} ${targetPt.y.toFixed(1)}`,
    `L ${targetPt.x.toFixed(1)} ${targetPt.y.toFixed(1)}`,
  ].join(' ')
}

function stackedConvergeBusPath(
  sourcePt: { x: number; y: number },
  busX: number,
  joinIn: { x: number; y: number },
): string {
  const midY = joinIn.y - 15
  const r = 7
  return [
    `M ${sourcePt.x.toFixed(1)} ${sourcePt.y.toFixed(1)}`,
    `L ${(busX - r).toFixed(1)} ${sourcePt.y.toFixed(1)}`,
    `Q ${busX.toFixed(1)} ${sourcePt.y.toFixed(1)} ${busX.toFixed(1)} ${(sourcePt.y + r).toFixed(1)}`,
    `L ${busX.toFixed(1)} ${(midY - r).toFixed(1)}`,
    `Q ${busX.toFixed(1)} ${midY.toFixed(1)} ${(busX - r).toFixed(1)} ${midY.toFixed(1)}`,
    `L ${(joinIn.x + r).toFixed(1)} ${midY.toFixed(1)}`,
    `Q ${joinIn.x.toFixed(1)} ${midY.toFixed(1)} ${joinIn.x.toFixed(1)} ${(midY + r).toFixed(1)}`,
    `L ${joinIn.x.toFixed(1)} ${joinIn.y.toFixed(1)}`,
  ].join(' ')
}

function renderEdgeSvgElements(edges: readonly MeasuredEdgeSpec[]) {
  return edges.map((edge) => {
    const dimCls = edge.dim ? ' ks-wf-edge-dim' : ''
    const hiCls = edge.highlight ? ' ks-wf-edge-hi' : ''
    if (edge.isReturn && edge.status === 'running') {
      return <path key={edge.id} d={edge.d} className={`ks-wf-edge ks-wf-edge-pending-return${dimCls}${hiCls}`} />
    }
    if (edge.status === 'running') {
      const warmCls = edge.scope === 'local' ? ' ks-wf-edge-active-warm' : ''
      return (
        <g key={edge.id}>
          <path d={edge.d} className={`ks-wf-edge ks-wf-edge-base${dimCls}`} />
          <path d={edge.d} className={`ks-wf-edge ks-wf-edge-active${warmCls}${dimCls}${hiCls}`} />
        </g>
      )
    }
    if (edge.status === 'waiting') {
      return <path key={edge.id} d={edge.d} className={`ks-wf-edge ks-wf-edge-waiting${dimCls}${hiCls}`} />
    }
    if (edge.status === 'error') {
      return <path key={edge.id} d={edge.d} className={`ks-wf-edge ks-wf-edge-error${dimCls}${hiCls}`} />
    }
    if (edge.status === 'queued' || edge.status === 'offline') {
      return <path key={edge.id} d={edge.d} className={`ks-wf-edge ks-wf-edge-queued${dimCls}${hiCls}`} />
    }
    return <path key={edge.id} d={edge.d} className={`ks-wf-edge ks-wf-edge-done${dimCls}${hiCls}`} />
  })
}

export interface WorkflowGraphCanvasProps {
  graph: WorkflowGraphSnapshot
  /** Optional filtered/visible worker subset supplied by WorkflowCollabPane for large fan-outs. */
  visibleWorkers?: readonly WorkflowNode[]
  /** When true, folds excess completed nodes inside each host group without hiding completed-only hosts. */
  collapseDone?: boolean
  /** Optional set of host group IDs explicitly expanded by the user while collapseDone is active. */
  expandedHostIds?: ReadonlySet<string>
  onExpandHost?: (hostGroupId: string) => void
  /** Legacy global folded count fallback when a caller folds outside host grouping. */
  foldedDoneCount?: number
  onExpandFoldedDone?: () => void
  selectedKey: string | null
  onSelectNode: (key: string) => void
}

/**
 * Restrained dot-grid Two-Level DAG Topology Canvas:
 * - <= 4 workers on a single host: lightweight direct 1-to-1 pixel-measured Bezier connectors
 * - Multi-device or 5+ workers: Device-Grouped Host Lanes with real 1-to-1 macro fan-out/fan-in
 *   (or zero-crossing Left/Right side buses on narrow split panes) and a real internal execution
 *   spine connecting every single worker card (dual-column central spine on wide hosts, left spine
 *   on narrow hosts).
 */
export const WorkflowGraphCanvas = memo(function WorkflowGraphCanvas({
  graph,
  visibleWorkers,
  collapseDone = false,
  expandedHostIds,
  onExpandHost,
  foldedDoneCount = 0,
  onExpandFoldedDone,
  selectedKey,
  onSelectNode,
}: WorkflowGraphCanvasProps) {
  const { t } = useDesktopI18n()
  const { root, join } = graph
  const workers = visibleWorkers ?? graph.workers

  const canvasRef = useRef<HTMLDivElement | null>(null)
  const [canvasWidth, setCanvasWidth] = useState(760)
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [macroLayer, setMacroLayer] = useState<MeasuredSvgLayer>({ width: 0, height: 0, edges: [] })
  const [spineLayers, setSpineLayers] = useState<Record<string, MeasuredSvgLayer>>({})
  const [localExpandedHosts, setLocalExpandedHosts] = useState<Set<string>>(() => new Set())

  const effectiveExpandedHosts = expandedHostIds ?? localExpandedHosts
  const handleExpandHost = useCallback(
    (hostGroupId: string) => {
      if (onExpandHost) {
        onExpandHost(hostGroupId)
      } else {
        setLocalExpandedHosts((prev) => {
          const next = new Set(prev)
          next.add(hostGroupId)
          return next
        })
      }
    },
    [onExpandHost],
  )

  const hostPartitions = useMemo<WorkflowHostGroupPartition[]>(
    () =>
      partitionHostGroupWorkers(workers, {
        collapseDone,
        selectedKey,
        expandedHostIds: effectiveExpandedHosts,
      }),
    [collapseDone, effectiveExpandedHosts, selectedKey, workers],
  )

  const groups = useMemo<WorkflowHostGroup[]>(
    () => hostPartitions.map((p) => p.group),
    [hostPartitions],
  )

  const isDirectMode = useMemo(
    () => shouldUseDirectTopology(groups, workers) && (workers.length <= 1 || canvasWidth >= 460),
    [canvasWidth, groups, workers],
  )

  // Count remote workers per host for direct-mode single-host title promotion
  const remoteHostCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const w of graph.workers) {
      if (w.scope === 'device') {
        counts.set(w.hostId, (counts.get(w.hostId) ?? 0) + 1)
      }
    }
    return counts
  }, [graph.workers])

  const stackLanes =
    !isDirectMode &&
    (canvasWidth < 680 || (groups.length >= 3 && canvasWidth < 840))

  const groupFlexWeights = useMemo(() => {
    return hostPartitions.map((p) =>
      p.visible.length >= 6 ? 2.15 : p.visible.length >= 3 ? 1.35 : 1,
    )
  }, [hostPartitions])
  const totalWeight = useMemo(
    () => groupFlexWeights.reduce((acc, v) => acc + v, 0) || 1,
    [groupFlexWeights],
  )

  const focusKey = hoveredKey ?? selectedKey
  const focusedHostGroupId = useMemo(() => {
    if (!focusKey) return null
    for (const p of hostPartitions) {
      if (p.visible.some((w) => w.key === focusKey)) return p.group.id
    }
    return null
  }, [focusKey, hostPartitions])

  const measureEdges = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rootRect = canvas.getBoundingClientRect()
    const W = Math.round(rootRect.width)
    const H = Math.round(rootRect.height)
    if (W <= 0 || H <= 0) return

    const rootPortEl = canvas.querySelector('[data-wf-port="root-out"]')
    const joinPortEl = canvas.querySelector('[data-wf-port="join-in"]')
    const nextMacroEdges: MeasuredEdgeSpec[] = []
    const nextSpines: Record<string, MeasuredSvgLayer> = {}

    if (rootPortEl) {
      const rootOut = relPortCenter(rootPortEl, rootRect)
      const joinIn = joinPortEl ? relPortCenter(joinPortEl, rootRect) : null

      if (isDirectMode) {
        for (const w of workers) {
          const inEl = canvas.querySelector(`[data-wf-port="node-in:${safeCssEscape(w.key)}"]`)
          const outEl = canvas.querySelector(`[data-wf-port="node-out:${safeCssEscape(w.key)}"]`)
          const vs = resolveWorkflowVisualStatus(w)
          const isHl = Boolean(focusKey && w.key === focusKey)
          const isDim = Boolean(hoveredKey && w.key !== hoveredKey)
          if (inEl) {
            nextMacroEdges.push({
              id: `direct-in:${w.key}`,
              d: cubicVerticalPath(rootOut, relPortCenter(inEl, rootRect)),
              status: vs,
              scope: w.scope,
              highlight: isHl,
              dim: isDim,
            })
          }
          if (outEl && joinIn) {
            nextMacroEdges.push({
              id: `direct-out:${w.key}`,
              d: cubicVerticalPath(relPortCenter(outEl, rootRect), joinIn),
              status: vs,
              scope: w.scope,
              isReturn: vs !== 'done',
              highlight: isHl,
              dim: isDim,
            })
          }
        }
      } else {
        const leftBusX = 18
        const rightBusX = W - 18

        for (const part of hostPartitions) {
          const g = part.group
          const escId = safeCssEscape(g.id)
          const hInEl = canvas.querySelector(`[data-wf-port="host-in:${escId}"]`)
          const hOutEl = canvas.querySelector(`[data-wf-port="host-out:${escId}"]`)
          const hBodyWrap = canvas.querySelector(`[data-wf-host-body-wrap="${escId}"]`)
          const hBodyEl = canvas.querySelector(`[data-wf-host-body="${escId}"]`)

          const isHostHl = Boolean(focusKey && focusedHostGroupId === g.id)
          const isHostDim = Boolean(hoveredKey && focusedHostGroupId !== g.id)

          if (hInEl) {
            const pIn = relPortCenter(hInEl, rootRect)
            nextMacroEdges.push({
              id: `macro-in:${g.id}`,
              d: stackLanes ? stackedDispatchBusPath(rootOut, leftBusX, pIn) : cubicVerticalPath(rootOut, pIn),
              status: g.aggregateStatus,
              scope: g.scope,
              highlight: isHostHl,
              dim: isHostDim,
            })
          }
          if (hOutEl && joinIn) {
            const pOut = relPortCenter(hOutEl, rootRect)
            const retStatus: WorkflowVisualStatus = g.converged ? 'done' : g.aggregateStatus
            nextMacroEdges.push({
              id: `macro-out:${g.id}`,
              d: stackLanes ? stackedConvergeBusPath(pOut, rightBusX, joinIn) : cubicVerticalPath(pOut, joinIn),
              status: retStatus,
              scope: g.scope,
              isReturn: !g.converged,
              highlight: isHostHl,
              dim: isHostDim,
            })
          }

          if (hBodyWrap && hBodyEl) {
            const bodyRect = hBodyWrap.getBoundingClientRect()
            const bW = Math.round(bodyRect.width)
            const bH = Math.round(bodyRect.height)
            if (bW > 0 && bH > 0) {
              const spineMode = hBodyEl.getAttribute('data-wf-spine-mode')
              const innerEdges: MeasuredEdgeSpec[] = []
              const visiblePts = part.visible
                .map((w) => {
                  const pEl = hBodyWrap.querySelector(`[data-wf-port="node-spine:${safeCssEscape(w.key)}"]`)
                  return pEl ? { worker: w, vs: resolveWorkflowVisualStatus(w), pt: relPortCenter(pEl, bodyRect) } : null
                })
                .filter((x): x is { worker: WorkflowNode; vs: WorkflowVisualStatus; pt: { x: number; y: number } } => x !== null)

              const foldPortEl = hBodyWrap.querySelector(`[data-wf-port="fold:${escId}"]`)
              const foldPt = foldPortEl ? relPortCenter(foldPortEl, bodyRect) : null

              const activePts = visiblePts.filter((t) => t.vs === 'running' || t.vs === 'waiting')
              const maxActiveY = activePts.length > 0 ? Math.max(...activePts.map((t) => t.pt.y)) : 0
              const trunkStatus: WorkflowVisualStatus = activePts.some((t) => t.vs === 'waiting')
                ? 'waiting'
                : activePts.length > 0
                  ? 'running'
                  : 'done'

              if (spineMode === 'dual') {
                const spineX = bW / 2
                const lastY = foldPt
                  ? foldPt.y
                  : visiblePts.length > 0
                    ? Math.max(...visiblePts.map((t) => t.pt.y))
                    : 18

                innerEdges.push({
                  id: `trunk-base:${g.id}`,
                  d: `M ${spineX.toFixed(1)} 0 L ${spineX.toFixed(1)} ${lastY.toFixed(1)}`,
                  status: 'done',
                  scope: g.scope,
                  dim: isHostDim,
                })
                if (maxActiveY > 0) {
                  innerEdges.push({
                    id: `trunk-active:${g.id}`,
                    d: `M ${spineX.toFixed(1)} 0 L ${spineX.toFixed(1)} ${maxActiveY.toFixed(1)}`,
                    status: trunkStatus,
                    scope: g.scope,
                    highlight: isHostHl,
                    dim: isHostDim,
                  })
                }
                if (!stackLanes && lastY < bH) {
                  innerEdges.push({
                    id: `trunk-exit:${g.id}`,
                    d: `M ${spineX.toFixed(1)} ${lastY.toFixed(1)} L ${spineX.toFixed(1)} ${bH.toFixed(1)}`,
                    status: g.converged ? 'done' : g.aggregateStatus,
                    scope: g.scope,
                    isReturn: !g.converged,
                    dim: isHostDim,
                  })
                }

                for (const item of visiblePts) {
                  const isCardHl = Boolean(focusKey && item.worker.key === focusKey)
                  const isCardDim = Boolean(hoveredKey && item.worker.key !== hoveredKey)
                  const startY = Math.max(0, item.pt.y - 14)
                  innerEdges.push({
                    id: `branch:${item.worker.key}`,
                    d: roundedBranchPath(spineX, startY, item.pt.x, item.pt.y),
                    status: item.vs,
                    scope: item.worker.scope,
                    highlight: isCardHl,
                    dim: isCardDim,
                  })
                }

                if (foldPt) {
                  innerEdges.push({
                    id: `fold-branch:${g.id}`,
                    d: `M ${spineX.toFixed(1)} ${lastY.toFixed(1)} L ${foldPt.x.toFixed(1)} ${foldPt.y.toFixed(1)}`,
                    status: 'done',
                    scope: g.scope,
                    dim: isHostDim,
                  })
                }
              } else {
                // Single-column Left Execution Spine
                const spineX = 16
                const lastY = foldPt
                  ? foldPt.y
                  : visiblePts.length > 0
                    ? Math.max(...visiblePts.map((t) => t.pt.y))
                    : 18

                innerEdges.push({
                  id: `trunk-base:${g.id}`,
                  d: `M ${spineX.toFixed(1)} 0 L ${spineX.toFixed(1)} ${lastY.toFixed(1)}`,
                  status: 'done',
                  scope: g.scope,
                  dim: isHostDim,
                })
                if (maxActiveY > 0) {
                  innerEdges.push({
                    id: `trunk-active:${g.id}`,
                    d: `M ${spineX.toFixed(1)} 0 L ${spineX.toFixed(1)} ${maxActiveY.toFixed(1)}`,
                    status: trunkStatus,
                    scope: g.scope,
                    highlight: isHostHl,
                    dim: isHostDim,
                  })
                }

                for (const item of visiblePts) {
                  const isCardHl = Boolean(focusKey && item.worker.key === focusKey)
                  const isCardDim = Boolean(hoveredKey && item.worker.key !== hoveredKey)
                  const startY = Math.max(0, item.pt.y - 14)
                  innerEdges.push({
                    id: `branch:${item.worker.key}`,
                    d: roundedBranchPath(spineX, startY, item.pt.x, item.pt.y),
                    status: item.vs,
                    scope: item.worker.scope,
                    highlight: isCardHl,
                    dim: isCardDim,
                  })
                }

                if (foldPt) {
                  innerEdges.push({
                    id: `fold-branch:${g.id}`,
                    d: roundedBranchPath(spineX, Math.max(0, foldPt.y - 12), foldPt.x, foldPt.y),
                    status: 'done',
                    scope: g.scope,
                    dim: isHostDim,
                  })
                }
              }

              nextSpines[g.id] = { width: bW, height: bH, edges: innerEdges }
            }
          }
        }
      }
    }

    setMacroLayer({ width: W, height: H, edges: nextMacroEdges })
    setSpineLayers(nextSpines)
  }, [focusKey, focusedHostGroupId, hostPartitions, hoveredKey, isDirectMode, stackLanes, workers])

  // Track canvas width via ResizeObserver for responsive side-by-side vs stacked & dual-spine switching
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const syncWidth = (w: number) => {
      const rounded = Math.round(w)
      if (rounded > 0) {
        setCanvasWidth((prev) => (Math.abs(prev - rounded) >= 2 ? rounded : prev))
      }
    }
    syncWidth(el.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') {
      const onWinResize = () => {
        syncWidth(el.getBoundingClientRect().width)
        measureEdges()
      }
      window.addEventListener('resize', onWinResize)
      return () => window.removeEventListener('resize', onWinResize)
    }
    let rafId = 0
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        syncWidth(entry.contentRect.width)
      }
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => measureEdges())
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [measureEdges])

  useLayoutEffect(() => {
    const rafId = requestAnimationFrame(() => measureEdges())
    return () => cancelAnimationFrame(rafId)
  }, [measureEdges, canvasWidth, workers, hostPartitions, foldedDoneCount])

  const localTotal = graph.workers.filter((w) => w.scope === 'local').length
  const remoteTotal = graph.workers.length - localTotal
  const hostCount = useMemo(
    () => new Set(graph.workers.map((w) => `${w.scope}:${w.hostId}`)).size,
    [graph.workers],
  )
  const rootSubParts = [
    root.agentLabel,
    root.modelLabel || null,
    hostCount > 1
      ? t(`${hostCount} 分组 · ${graph.workers.length} 节点`, `${hostCount} groups · ${graph.workers.length} nodes`)
      : t(`派发 ${graph.workers.length} 个节点`, `${graph.workers.length} node${graph.workers.length === 1 ? '' : 's'}`),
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
    <div
      ref={canvasRef}
      className="ks-wf-dot-grid relative flex flex-col items-center px-3.5 py-3.5"
    >
      {/* 1:1 Pixel-Measured Macro SVG Connector Layer (Zero Distortion, Real Port Anchors) */}
      {macroLayer.width > 0 && macroLayer.height > 0 && (
        <svg
          className="ks-wf-topo-svg"
          width={macroLayer.width}
          height={macroLayer.height}
          viewBox={`0 0 ${macroLayer.width} ${macroLayer.height}`}
          aria-hidden="true"
        >
          {renderEdgeSvgElements(macroLayer.edges)}
        </svg>
      )}

      <div className="relative z-[2] flex w-full flex-col items-center">
        {/* Root Orchestrator Node */}
        <div
          className="relative w-full max-w-[320px] rounded-[10px] border px-3 py-2"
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
          {workers.length > 0 && (
            <span
              className={`ks-wf-port ks-wf-port-bottom ${portToneClass(rootVisualStatus, 'local')}`}
              data-wf-port="root-out"
              aria-hidden="true"
            />
          )}
        </div>

        {/* Middle Tier: Direct 1-to-1 Small Graph OR Device-Grouped Two-Level Lanes */}
        {workers.length > 0 ? (
          isDirectMode ? (
            <>
              <div className="h-[36px] w-full shrink-0" aria-hidden="true" />
              <div
                className="grid w-full justify-center gap-2.5"
                style={{
                  gridTemplateColumns:
                    canvasWidth < 460 || workers.length === 1
                      ? 'minmax(0, 310px)'
                      : `repeat(${workers.length}, minmax(0, 260px))`,
                }}
              >
                {workers.map((node) => (
                  <WorkerNodeCard
                    key={node.key}
                    node={node}
                    selected={node.key === selectedKey}
                    dimmed={Boolean(hoveredKey && node.key !== hoveredKey)}
                    grouped={false}
                    sharedHost={node.scope === 'device' && (remoteHostCounts.get(node.hostId) ?? 0) > 1}
                    portMode="vertical"
                    onSelect={onSelectNode}
                    onHover={setHoveredKey}
                  />
                ))}
              </div>
            </>
          ) : (
            <>
              <div className={stackLanes ? 'h-[32px] w-full shrink-0' : 'h-[40px] w-full shrink-0'} aria-hidden="true" />
              <div
                className={
                  stackLanes
                    ? 'flex w-full flex-col gap-3.5 px-[22px]'
                    : 'flex w-full items-start justify-center gap-4'
                }
              >
                {hostPartitions.map((part, idx) => {
                  const g = part.group
                  const weight = groupFlexWeights[idx] ?? 1
                  const approxHostWidth = stackLanes
                    ? Math.max(240, canvasWidth - 72)
                    : Math.floor(((canvasWidth - 28 - (hostPartitions.length - 1) * 16) * weight) / totalWeight)
                  const useDualSpine = part.visible.length >= 5 && approxHostWidth >= 440
                  const spineLayer = spineLayers[g.id]
                  const hostDimmed = Boolean(hoveredKey && focusedHostGroupId !== g.id)
                  const hostHighlighted = Boolean(focusKey && focusedHostGroupId === g.id)

                  const hostTitle =
                    g.scope === 'local'
                      ? `${g.hostName} · ${t('本机子智能体', 'Local Sub-Agents')}`
                      : g.hostName

                  const countNodes: Array<{ key: string; text: string; color: string; bold?: boolean }> = []
                  if (g.waitingCount > 0) {
                    countNodes.push({
                      key: 'wait',
                      text: t(`${g.waitingCount} 待确认`, `${g.waitingCount} waiting`),
                      color: 'var(--warning)',
                      bold: true,
                    })
                  }
                  if (g.runningCount > 0) {
                    countNodes.push({
                      key: 'run',
                      text: t(`${g.runningCount} 运行中`, `${g.runningCount} live`),
                      color: g.scope === 'local' ? 'var(--fox-ink)' : 'var(--accent)',
                      bold: true,
                    })
                  }
                  if (g.errorCount > 0) {
                    countNodes.push({
                      key: 'err',
                      text: t(`${g.errorCount} 异常`, `${g.errorCount} err`),
                      color: 'var(--danger)',
                      bold: true,
                    })
                  }
                  if (g.doneCount > 0) {
                    countNodes.push({
                      key: 'done',
                      text: t(`${g.doneCount} 完成`, `${g.doneCount} done`),
                      color: 'var(--text-tertiary)',
                    })
                  }
                  if (g.offlineCount > 0) {
                    countNodes.push({
                      key: 'off',
                      text: t(`${g.offlineCount} 离线`, `${g.offlineCount} off`),
                      color: 'var(--text-tertiary)',
                    })
                  }

                  const inPortPos = stackLanes ? 'ks-wf-port-left-head' : 'ks-wf-port-top'
                  const outPortPos = stackLanes ? 'ks-wf-port-right-head' : 'ks-wf-port-bottom'
                  const outPortTone = g.converged
                    ? 'ks-wf-port-done'
                    : portToneClass(g.aggregateStatus, g.scope)

                  return (
                    <div
                      key={g.id}
                      data-wf-host-group={g.id}
                      className={`relative min-w-0 rounded-[11px] border transition-opacity duration-150 ${
                        hostDimmed ? 'opacity-55' : ''
                      }`}
                      style={{
                        flex: stackLanes ? undefined : `${weight} 1 0`,
                        width: stackLanes ? '100%' : undefined,
                        background: 'var(--bg-card)',
                        borderColor: hostHighlighted ? 'var(--border-strong)' : 'var(--border-default)',
                        boxShadow: 'var(--shadow-card)',
                      }}
                    >
                      <span
                        className={`ks-wf-port ${inPortPos} ${portToneClass(g.aggregateStatus, g.scope)}`}
                        data-wf-port={`host-in:${g.id}`}
                        aria-hidden="true"
                      />
                      <span
                        className={`ks-wf-port ${outPortPos} ${outPortTone}`}
                        data-wf-port={`host-out:${g.id}`}
                        aria-hidden="true"
                      />

                      {/* Restrained Neutral Host Group Header */}
                      <div
                        className="flex items-center justify-between gap-2 rounded-t-[10px] border-b px-3 py-2"
                        style={{
                          background: 'var(--bg-card-soft)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <OsGlyph
                            platform={g.platform}
                            headless={g.headless}
                            size={12.5}
                            style={{ color: 'var(--text-secondary)' }}
                          />
                          <span
                            className="truncate text-[12px] font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                            title={hostTitle}
                          >
                            {hostTitle}
                          </span>
                          {g.transportLabel && (
                            <span
                              className="font-mono-code shrink-0 rounded-[4px] px-1.5 py-0.2 text-[10px]"
                              style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                            >
                              {g.transportLabel}
                            </span>
                          )}
                        </div>
                        <div className="tabular flex shrink-0 items-center gap-1.5 text-[11px]">
                          {countNodes.map((cn, cIdx) => (
                            <span key={cn.key} className="inline-flex items-center gap-1.5">
                              {cIdx > 0 && <span style={{ color: 'var(--text-disabled)' }}>·</span>}
                              <span
                                className={cn.bold ? 'font-semibold' : 'font-normal'}
                                style={{ color: cn.color }}
                              >
                                {cn.text}
                              </span>
                            </span>
                          ))}
                        </div>
                      </div>

                      {/* Intra-Host Execution Spine + Worker Cards */}
                      <div className="relative p-2.5" data-wf-host-body-wrap={g.id}>
                        {spineLayer && spineLayer.width > 0 && spineLayer.height > 0 && (
                          <svg
                            className="ks-wf-spine-svg"
                            width={spineLayer.width}
                            height={spineLayer.height}
                            viewBox={`0 0 ${spineLayer.width} ${spineLayer.height}`}
                            aria-hidden="true"
                          >
                            {renderEdgeSvgElements(spineLayer.edges)}
                          </svg>
                        )}

                        <div
                          className={`relative z-[2] ${
                            useDualSpine ? 'ks-wf-host-body-dual' : 'ks-wf-host-body-single'
                          }`}
                          data-wf-host-body={g.id}
                          data-wf-spine-mode={useDualSpine ? 'dual' : 'single'}
                        >
                          {part.visible.map((node, wIdx) => {
                            const isLeft = wIdx % 2 === 0
                            const card = (
                              <WorkerNodeCard
                                key={node.key}
                                node={node}
                                selected={node.key === selectedKey}
                                dimmed={Boolean(hoveredKey && node.key !== hoveredKey)}
                                grouped
                                sharedHost={false}
                                portMode={useDualSpine ? (isLeft ? 'right' : 'left') : 'left'}
                                onSelect={onSelectNode}
                                onHover={setHoveredKey}
                              />
                            )
                            if (!useDualSpine) return card
                            return (
                              <div
                                key={node.key}
                                style={{ gridColumn: isLeft ? '1' : '3' }}
                                className="min-w-0"
                              >
                                {card}
                              </div>
                            )
                          })}

                          {part.foldedDone.length > 0 && (
                            <div
                              style={useDualSpine ? { gridColumn: '1 / -1' } : undefined}
                              className={useDualSpine ? 'mt-0.5' : undefined}
                            >
                              <button
                                type="button"
                                onClick={() => handleExpandHost(g.id)}
                                className="relative inline-flex h-[28px] w-full items-center justify-center gap-1.5 rounded-[8px] border border-dashed px-2.5 text-[11px] font-medium transition hover:bg-[var(--bg-hover)]"
                                style={{
                                  background: 'var(--bg-card-soft)',
                                  borderColor: 'var(--border-strong)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                <span
                                  className={`ks-wf-port ${
                                    useDualSpine ? 'ks-wf-port-top' : 'ks-wf-port-left'
                                  } ks-wf-port-done`}
                                  data-wf-port={`fold:${g.id}`}
                                  aria-hidden="true"
                                />
                                <Check size={11} style={{ color: 'var(--success)' }} />
                                <span>
                                  {t(
                                    `已折叠 ${part.foldedDone.length} 个已完成节点 · 展开全部 (${g.workers.length})`,
                                    `${part.foldedDone.length} completed folded · Show all (${g.workers.length})`,
                                  )}
                                </span>
                                <ChevronDown size={11} style={{ color: 'var(--text-tertiary)' }} />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </>
          )
        ) : (
          <div className="py-5 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
            {t('当前筛选条件下没有匹配的协作节点', 'No collaboration nodes match this filter')}
          </div>
        )}

        {/* Legacy global folded fallback pill if caller folded externally */}
        {!collapseDone && foldedDoneCount > 0 && onExpandFoldedDone && (
          <button
            type="button"
            onClick={onExpandFoldedDone}
            className="mt-2.5 inline-flex h-[26px] items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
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

        {/* Fan-in Macro Gap + Join Convergence Node */}
        {join && workers.length > 0 && (
          <>
            <div className={stackLanes ? 'h-[32px] w-full shrink-0' : 'h-[40px] w-full shrink-0'} aria-hidden="true" />
            <div
              className="relative w-full max-w-[320px] rounded-[10px] border px-3 py-2"
              style={{
                background: 'var(--bg-card)',
                borderColor: joinBorderColor,
                boxShadow: 'var(--shadow-card)',
              }}
            >
              <span
                className={`ks-wf-port ks-wf-port-top ${portToneClass(joinVisualStatus, 'device')}`}
                data-wf-port="join-in"
                aria-hidden="true"
              />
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
    </div>
  )
})
