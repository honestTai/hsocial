import { LocateFixed, Network, RotateCcw, ShieldAlert, ZoomIn, ZoomOut } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BrandOrbitLoader } from '../../../components/BrandOrbitLoader'
import { OsGlyph } from '../../../components/OsGlyph'
import { useDesktopI18n } from '../../../lib/i18n'
import { WorkflowStatusBadge } from '../workflow/WorkflowGraphCanvas'
import {
  computeFitViewport,
  computeTopologyEdges,
  HEADER_H,
  layoutLiveTopology,
  resolveTopologyGeometry,
  type Offset2D,
  type ResolvedDeviceGeometry,
  type ResolvedNodeGeometry,
  type RoutedEdgePath,
} from './live-topology-layout'
import {
  computeRelatedNodeKeys,
  type LiveTopologyNode,
  type LiveTopologySnapshot,
  type LiveTopologyStatus,
} from './live-topology-model'

const MIN_CANVAS_SCALE = 0.01
const MAX_CANVAS_SCALE = 1.75

function clampZoomScale(raw: number): number {
  return Math.max(MIN_CANVAS_SCALE, Math.min(MAX_CANVAS_SCALE, Number(raw.toFixed(4))))
}

export interface LiveTopologyCanvasProps {
  snapshot: LiveTopologySnapshot
  selectedKey: string | null
  /** Changing this key (e.g. scope/filter switch or detail drawer open/close) re-centers & fits the topology cleanly. */
  fitTriggerKey?: string
  deviceOffsets?: Readonly<Record<string, Offset2D>>
  nodeOffsets?: Readonly<Record<string, Offset2D>>
  onChangeDeviceOffsets?: (updater: (prev: Record<string, Offset2D>) => Record<string, Offset2D>) => void
  onChangeNodeOffsets?: (updater: (prev: Record<string, Offset2D>) => Record<string, Offset2D>) => void
  onResetOffsets?: () => void
  onSelectNode: (node: LiveTopologyNode) => void
  onOpenFullSession: (hostId: string, sessionId: string) => void
  onShowRecent?: () => void
}

function edgeToneClass(status: LiveTopologyStatus, kind: 'local_delegate' | 'cross_device'): string {
  if (status === 'waiting') return 'ks-wf-edge-waiting'
  if (status === 'error') return 'ks-wf-edge-error'
  if (status === 'running') {
    return kind === 'local_delegate' ? 'ks-wf-edge-active ks-wf-edge-active-warm' : 'ks-wf-edge-active'
  }
  return 'ks-wf-edge-done'
}

function portToneClass(status: LiveTopologyStatus, hostId: string): string {
  if (status === 'waiting') return 'ks-wf-port-waiting'
  if (status === 'error') return 'ks-wf-port-error'
  if (status === 'running') {
    return hostId === 'local' ? 'ks-wf-port-running-local' : 'ks-wf-port-running-device'
  }
  return 'ks-wf-port-done'
}

function planProgressLabel(node: LiveTopologyNode, isEn: boolean): string | null {
  const entries = node.session.plan?.entries
  if (!entries || entries.length === 0) return null
  const done = entries.filter((e) => e.status === 'completed').length
  return isEn ? `Step ${done}/${entries.length}` : `步骤 ${done}/${entries.length}`
}

function formatUpdatedAgo(iso: string, isEn: boolean): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (diffSec < 60) return isEn ? 'Just now' : '刚刚'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return isEn ? `${mins}m ago` : `${mins} 分钟前`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return isEn ? `${hrs}h ago` : `${hrs} 小时前`
  const days = Math.floor(hrs / 24)
  return isEn ? `${days}d ago` : `${days} 天前`
}

function sessionSubtitleText(node: LiveTopologyNode, isEn: boolean): string {
  if (node.status === 'waiting') {
    return isEn
      ? `${node.waitingCount} pending approval / question — click to inspect`
      : `${node.waitingCount} 项待审批 / 提问 · 点击打开详情核验`
  }
  if (node.session.activeCollab) {
    const c = node.session.activeCollab
    const target = c.targetTitle || c.role || c.targetHostName
    if (target) {
      return isEn ? `Collaborating with ${target}` : `正在协作：${target}`
    }
  }
  if (node.status === 'running') {
    const activePlan = node.session.plan?.entries.find((e) => e.status === 'in_progress')
    if (activePlan?.content) return activePlan.content
    return isEn ? 'Agent turn in progress…' : 'Agent 正在执行当前轮次…'
  }
  if (node.status === 'error') {
    return isEn ? 'Last turn ended with an error' : '上一轮执行出现异常'
  }
  const ago = formatUpdatedAgo(node.updatedAt, isEn)
  return ago ? (isEn ? `Updated ${ago}` : `更新于 ${ago}`) : (isEn ? 'Idle' : '空闲')
}

type DragSession =
  | { kind: 'pan'; pointerId: number; startClientX: number; startClientY: number; origX: number; origY: number }
  | {
      kind: 'device'
      pointerId: number
      hostId: string
      startClientX: number
      startClientY: number
      origDx: number
      origDy: number
      moved: boolean
    }
  | {
      kind: 'node'
      pointerId: number
      nodeKey: string
      node: LiveTopologyNode
      startClientX: number
      startClientY: number
      origDx: number
      origDy: number
      moved: boolean
    }

const DeviceZoneFrame = memo(function DeviceZoneFrame({
  resolved,
  dimmed,
  highlighted,
  dragging,
  onStartDeviceDrag,
}: {
  resolved: ResolvedDeviceGeometry
  dimmed: boolean
  highlighted: boolean
  dragging: boolean
  onStartDeviceDrag: (e: React.PointerEvent<HTMLDivElement>, hostId: string) => void
}) {
  const { t } = useDesktopI18n()
  const { device } = resolved

  const statParts: Array<{ key: string; text: string; color: string; bold?: boolean }> = []
  if (device.waitingCount > 0) {
    statParts.push({
      key: 'wait',
      text: t(`${device.waitingCount} 待确认`, `${device.waitingCount} waiting`),
      color: 'var(--warning)',
      bold: true,
    })
  }
  if (device.runningCount > 0) {
    statParts.push({
      key: 'run',
      text: t(`${device.runningCount} 运行中`, `${device.runningCount} live`),
      color: device.hostId === 'local' ? 'var(--fox-ink)' : 'var(--accent)',
      bold: true,
    })
  }
  if (device.errorCount > 0) {
    statParts.push({
      key: 'err',
      text: t(`${device.errorCount} 异常`, `${device.errorCount} err`),
      color: 'var(--danger)',
      bold: true,
    })
  }
  if (statParts.length === 0 && device.doneCount > 0) {
    statParts.push({
      key: 'done',
      text: t(`${device.doneCount} 最近活跃`, `${device.doneCount} recent`),
      color: 'var(--text-tertiary)',
    })
  }
  if (typeof device.cpuPercent === 'number' && Number.isFinite(device.cpuPercent)) {
    statParts.push({
      key: 'cpu',
      text: `CPU ${Math.round(device.cpuPercent)}%`,
      color: 'var(--text-tertiary)',
    })
  }

  return (
    <div
      data-topo-device={device.hostId}
      onPointerDown={(e) => onStartDeviceDrag(e, device.hostId)}
      className={`absolute select-none rounded-[12px] border transition-opacity duration-150 ${
 dragging ? 'cursor-grabbing' : 'cursor-grab'
 } ${dimmed ? 'opacity-45' : ''}`}
      style={{
        left: resolved.x,
        top: resolved.y,
        width: resolved.width,
        height: resolved.height,
        background: 'var(--bg-card)',
        borderColor: dragging
          ? 'var(--accent)'
          : highlighted
            ? 'var(--border-strong)'
            : 'var(--border-default)',
        outline: dragging ? '1px solid var(--accent)' : undefined,
        zIndex: dragging ? 2 : 1,
      }}
    >
      <div
        className="flex items-center justify-between gap-2 rounded-t-[11px] border-b px-3"
        style={{
          height: HEADER_H,
          background: 'var(--bg-card-soft)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <OsGlyph
            platform={device.platform}
            headless={device.headless}
            size={13}
            style={{ color: 'var(--text-secondary)' }}
          />
          <span
            className="truncate text-[12.5px] font-semibold"
            style={{ color: 'var(--text-primary)' }}
            title={device.hostName}
          >
            {device.hostName}
          </span>
          <span
            className="font-mono-code shrink-0 rounded-[5px] px-1.5 py-0.5 text-[10px]"
            style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
          >
            {device.transportLabel}
          </span>
        </div>

        <div className="tabular flex shrink-0 items-center gap-1.5 text-[11px]">
          {statParts.map((part, idx) => (
            <span key={part.key} className="inline-flex items-center gap-1.5">
              {idx > 0 && <span style={{ color: 'var(--text-disabled)' }}>·</span>}
              <span className={part.bold ? 'font-semibold' : 'font-normal'} style={{ color: part.color }}>
                {part.text}
              </span>
            </span>
          ))}
        </div>
      </div>
    </div>
  )
})

const TopologySessionCard = memo(function TopologySessionCard({
  resolved,
  selected,
  dimmed,
  dragging,
  parentDeviceDragging,
  onStartNodeDrag,
  onHover,
  onSelectNode,
}: {
  resolved: ResolvedNodeGeometry
  selected: boolean
  dimmed: boolean
  dragging: boolean
  parentDeviceDragging: boolean
  onStartNodeDrag: (e: React.PointerEvent<HTMLDivElement>, node: LiveTopologyNode) => void
  onHover: (key: string | null) => void
  onSelectNode: (node: LiveTopologyNode) => void
}) {
  const { isEn, t } = useDesktopI18n()
  const { node } = resolved
  const planText = planProgressLabel(node, isEn)
  const activity = sessionSubtitleText(node, isEn)
  const scope: 'local' | 'device' = node.hostId === 'local' ? 'local' : 'device'

  const borderColor = dragging || selected
    ? 'var(--accent)'
    : node.status === 'waiting'
      ? 'var(--warning)'
      : node.status === 'error'
        ? 'var(--danger-border)'
        : 'var(--border-default)'

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      data-topo-node={node.key}
      onPointerDown={(e) => onStartNodeDrag(e, node)}
      onMouseEnter={() => onHover(node.key)}
      onMouseLeave={() => onHover(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelectNode(node)
        }
      }}
      title={`${node.hostName} · ${node.agentLabel}${node.modelLabel ? ` (${node.modelLabel})` : ''} · ${node.title}`}
      className={`group absolute flex select-none flex-col justify-between rounded-[9px] border px-3 py-2.5 text-left transition-opacity duration-150 ${
 dragging ? 'cursor-grabbing' : 'cursor-grab'
 } ${dimmed ? 'opacity-35' : node.contextParent ? 'opacity-85' : ''}`}
      style={{
        left: resolved.x,
        top: resolved.y,
        width: resolved.width,
        height: resolved.height,
        background: 'var(--bg-card)',
        borderColor,
        outline: dragging || selected ? '1px solid var(--accent)' : undefined,
        zIndex: dragging ? 8 : parentDeviceDragging ? 7 : selected ? 6 : 5,
      }}
    >
      {/* Row 1: Agent brand mark + Agent name + Restrained WorkflowStatusBadge */}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <BrandOrbitLoader
            kind="agent"
            agentId={node.agentId}
            size={20}
            loading={node.status === 'running'}
            tone={scope === 'device' ? 'remote' : 'fox'}
          />
          <span className="truncate text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {node.agentLabel}
          </span>
        </span>

        <WorkflowStatusBadge
          visualStatus={node.status}
          scope={scope}
          customLabel={
            node.status === 'waiting'
              ? t('待确认', 'Waiting')
              : node.status === 'running'
                ? t('运行中', 'Live')
                : node.status === 'error'
                  ? t('异常', 'Error')
                  : node.contextParent
                    ? t('上游会话', 'Parent')
                    : t('已完成', 'Done')
          }
        />
      </div>

      {/* Row 2: Task title (up to 2 crisp lines so long titles stay readable) */}
      <div
        className="mt-1.5 line-clamp-2 text-[13.5px] font-semibold leading-[1.35]"
        style={{ color: node.status === 'error' ? 'var(--danger)' : 'var(--text-primary)' }}
      >
        {node.title}
      </div>

      {/* Row 3: Model tag + project · role · plan metadata */}
      <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
        {node.modelLabel && (
          <span
            className="max-w-[152px] shrink-0 truncate rounded-[4px] px-1.5 py-[1px] text-[10.5px] font-medium"
            style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
            title={node.modelLabel}
          >
            {node.modelLabel}
          </span>
        )}
        {node.projectName && <span className="max-w-[84px] shrink-0 truncate">{node.projectName}</span>}
        {node.projectName && <span className="shrink-0" style={{ color: 'var(--text-disabled)' }}>·</span>}
        <span className="min-w-0 truncate">{node.roleLabel}</span>
        {planText && (
          <>
            <span className="shrink-0" style={{ color: 'var(--text-disabled)' }}>·</span>
            <span className="tabular shrink-0">{planText}</span>
          </>
        )}
      </div>

      {/* Row 4: Live activity line or Waiting approval callout */}
      {node.status === 'waiting' ? (
        <div
          className="mt-2 flex items-center justify-between gap-2 rounded-[7px] border px-2.5 py-1.5"
          style={{
            borderColor: 'var(--warning)',
            background: 'var(--bg-card-soft)',
          }}
        >
          <span className="flex min-w-0 items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--warning)' }}>
            <ShieldAlert size={13} className="shrink-0" />
            <span className="truncate font-medium">
              {t(`${node.waitingCount} 项待核验审批/提问`, `${node.waitingCount} awaiting review`)}
            </span>
          </span>
          <span
            className="shrink-0 rounded-[5px] px-2 py-0.5 text-[10.5px] font-medium"
            style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
          >
            {t('去处理', 'Review')}
          </span>
        </div>
      ) : (
        <div
          className="font-mono-code mt-2 truncate rounded-[6px] border px-2.5 py-1 text-[11.5px]"
          style={{
            background: 'var(--bg-card-soft)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
          title={activity}
        >
          {activity}
        </div>
      )}
    </div>
  )
})

function renderTopologyEdges(
  routed: readonly RoutedEdgePath[],
  relatedKeys: ReadonlySet<string> | null,
  hoveredKey: string | null,
) {
  return routed.map((item) => {
    const { edge } = item
    const isRel = Boolean(relatedKeys && relatedKeys.has(edge.fromKey) && relatedKeys.has(edge.toKey))
    const dimCls = hoveredKey && !isRel ? ' ks-wf-edge-dim' : ''
    const hiCls = isRel ? ' ks-wf-edge-hi' : ''
    const toneCls = edgeToneClass(edge.status, edge.kind)
    const fromHost = edge.fromKey.split(':')[0] || 'local'
    const toHost = edge.toKey.split(':')[0] || 'local'

    return (
      <g key={item.id}>
        <path d={item.d} className={`ks-wf-edge ks-wf-edge-base${dimCls}`} />
        <path d={item.d} className={`ks-wf-edge ${toneCls}${dimCls}${hiCls}`} />
        <circle
          cx={item.fromPort.x}
          cy={item.fromPort.y}
          r={3.2}
          className={`ks-wf-port ${portToneClass(edge.status, fromHost)}`}
          style={{ fill: 'var(--bg-card)', strokeWidth: 1.5 }}
        />
        <circle
          cx={item.toPort.x}
          cy={item.toPort.y}
          r={3.2}
          className={`ks-wf-port ${portToneClass(edge.status, toHost)}`}
          style={{ fill: 'var(--bg-card)', strokeWidth: 1.5 }}
        />
      </g>
    )
  })
}

export const LiveTopologyCanvas = memo(function LiveTopologyCanvas({
  snapshot,
  selectedKey,
  fitTriggerKey,
  deviceOffsets: controlledDeviceOffsets,
  nodeOffsets: controlledNodeOffsets,
  onChangeDeviceOffsets,
  onChangeNodeOffsets,
  onResetOffsets,
  onSelectNode,
  onShowRecent,
}: LiveTopologyCanvasProps) {
  const { isEn, t } = useDesktopI18n()
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const [vpSize, setVpSize] = useState({ width: 0, height: 0 })
  const [viewport, setViewport] = useState({ scale: 1, x: 0, y: 0 })
  const [hasFitted, setHasFitted] = useState(false)
  const [localDeviceOffsets, setLocalDeviceOffsets] = useState<Record<string, Offset2D>>({})
  const [localNodeOffsets, setLocalNodeOffsets] = useState<Record<string, Offset2D>>({})
  const deviceOffsets = controlledDeviceOffsets ?? localDeviceOffsets
  const nodeOffsets = controlledNodeOffsets ?? localNodeOffsets
  const setDeviceOffsets = onChangeDeviceOffsets ?? setLocalDeviceOffsets
  const setNodeOffsets = onChangeNodeOffsets ?? setLocalNodeOffsets
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [panning, setPanning] = useState(false)

  const dragRef = useRef<DragSession | null>(null)
  const userViewportTouchedRef = useRef(false)
  const prevFitTriggerRef = useRef(fitTriggerKey)
  const viewportStateRef = useRef(viewport)
  viewportStateRef.current = viewport
  const deviceOffsetsRef = useRef(deviceOffsets)
  deviceOffsetsRef.current = deviceOffsets
  const nodeOffsetsRef = useRef(nodeOffsets)
  nodeOffsetsRef.current = nodeOffsets

  const baseLayout = useMemo(() => layoutLiveTopology(snapshot), [snapshot])
  const geometry = useMemo(
    () => resolveTopologyGeometry(baseLayout, deviceOffsets, nodeOffsets),
    [baseLayout, deviceOffsets, nodeOffsets],
  )
  const routedEdges = useMemo(
    () => computeTopologyEdges(snapshot.edges, geometry),
    [geometry, snapshot.edges],
  )

  const focusKey = hoveredKey ?? selectedKey
  const relatedKeys = useMemo(
    () => computeRelatedNodeKeys(focusKey, snapshot.nodes, snapshot.edges),
    [focusKey, snapshot.edges, snapshot.nodes],
  )

  const fitToViewport = useCallback(
    (bounds = geometry.worldBounds, size = vpSize) => {
      if (size.width <= 0 || size.height <= 0 || bounds.width <= 0 || bounds.height <= 0) return
      const pad = size.width < 520 ? 16 : 24
      const next = computeFitViewport(bounds, size.width, size.height, {
        minScale: MIN_CANVAS_SCALE,
        maxScale: 1,
        padding: pad,
      })
      setViewport(next)
      setHasFitted(true)
    },
    [geometry.worldBounds, vpSize],
  )

  // Measure viewport synchronously before first paint and keep synced on window / drawer resize.
  useLayoutEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      const w = Math.round(r.width)
      const h = Math.round(r.height)
      if (w > 0 && h > 0) {
        setVpSize((prev) => (Math.abs(prev.width - w) >= 2 || Math.abs(prev.height - h) >= 2 ? { width: w, height: h } : prev))
      }
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Auto-fit on mount, structure change, viewport resize, and explicit context switches (scope/filter/drawer toggle).
  const structureSig = useMemo(
    () => snapshot.devices.map((d) => `${d.hostId}:${d.nodes.map((n) => n.key).join(',')}`).join('|'),
    [snapshot.devices],
  )
  useLayoutEffect(() => {
    const triggerChanged = prevFitTriggerRef.current !== fitTriggerKey
    prevFitTriggerRef.current = fitTriggerKey
    if (triggerChanged) {
      userViewportTouchedRef.current = false
    }
    if (userViewportTouchedRef.current) return
    const el = viewportRef.current
    let size = vpSize
    if (el) {
      const r = el.getBoundingClientRect()
      const w = Math.round(r.width)
      const h = Math.round(r.height)
      if (w > 0 && h > 0) {
        size = { width: w, height: h }
      }
    }
    fitToViewport(geometry.worldBounds, size)
  }, [fitToViewport, fitTriggerKey, geometry.worldBounds, structureSig, vpSize])

  const handleAutoLayout = useCallback(() => {
    if (onResetOffsets) {
      onResetOffsets()
    } else {
      setLocalDeviceOffsets({})
      setLocalNodeOffsets({})
    }
    userViewportTouchedRef.current = false
    const cleanGeom = resolveTopologyGeometry(baseLayout, {}, {})
    fitToViewport(cleanGeom.worldBounds, vpSize)
  }, [baseLayout, fitToViewport, onResetOffsets, vpSize])

  const handleFit = useCallback(() => {
    userViewportTouchedRef.current = false
    fitToViewport(geometry.worldBounds, vpSize)
  }, [fitToViewport, geometry.worldBounds, vpSize])

  const handleZoomStep = useCallback(
    (direction: 1 | -1) => {
      userViewportTouchedRef.current = true
      setViewport((prev) => {
        const factor = direction > 0 ? 1.15 : 1 / 1.15
        const rawNext = clampZoomScale(prev.scale * factor)
        const nextScale = direction < 0 ? Math.min(prev.scale, rawNext) : Math.max(prev.scale, rawNext)
        if (nextScale === prev.scale) return prev
        const cx = vpSize.width / 2
        const cy = vpSize.height / 2
        const ratio = nextScale / prev.scale
        return {
          scale: nextScale,
          x: cx - (cx - prev.x) * ratio,
          y: cy - (cy - prev.y) * ratio,
        }
      })
    },
    [vpSize.height, vpSize.width],
  )

  // Attach native non-passive wheel listener so preventDefault reliably stops scroll and horizontal deltaY===0 is ignored.
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return
      e.preventDefault()
      userViewportTouchedRef.current = true
      const rect = el.getBoundingClientRect()
      const anchorX = e.clientX - rect.left
      const anchorY = e.clientY - rect.top
      const zoomIn = e.deltaY < 0
      const factor = zoomIn ? 1.1 : 0.91
      setViewport((prev) => {
        const rawNext = clampZoomScale(prev.scale * factor)
        const nextScale = zoomIn ? Math.max(prev.scale, rawNext) : Math.min(prev.scale, rawNext)
        if (nextScale === prev.scale) return prev
        const ratio = nextScale / prev.scale
        return {
          scale: nextScale,
          x: anchorX - (anchorX - prev.x) * ratio,
          y: anchorY - (anchorY - prev.y) * ratio,
        }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const handleStartDeviceDrag = useCallback((e: React.PointerEvent<HTMLDivElement>, hostId: string) => {
    if (e.button !== 0 || dragRef.current) return
    e.stopPropagation()
    const cur = deviceOffsetsRef.current[hostId] ?? { dx: 0, dy: 0 }
    dragRef.current = {
      kind: 'device',
      pointerId: e.pointerId,
      hostId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origDx: cur.dx,
      origDy: cur.dy,
      moved: false,
    }
    setDraggingId(`device:${hostId}`)
    viewportRef.current?.setPointerCapture(e.pointerId)
  }, [])

  const handleStartNodeDrag = useCallback((e: React.PointerEvent<HTMLDivElement>, node: LiveTopologyNode) => {
    if (e.button !== 0 || dragRef.current) return
    e.stopPropagation()
    const cur = nodeOffsetsRef.current[node.key] ?? { dx: 0, dy: 0 }
    dragRef.current = {
      kind: 'node',
      pointerId: e.pointerId,
      nodeKey: node.key,
      node,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origDx: cur.dx,
      origDy: cur.dy,
      moved: false,
    }
    viewportRef.current?.setPointerCapture(e.pointerId)
  }, [])

  const handleViewportPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || dragRef.current) return
    if ((e.target as HTMLElement | null)?.closest('[data-canvas-ui="1"]')) return
    const cur = viewportStateRef.current
    dragRef.current = {
      kind: 'pan',
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: cur.x,
      origY: cur.y,
    }
    setPanning(true)
    e.currentTarget.setPointerCapture(e.pointerId)
  }, [])

  const handleViewportPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const dxScreen = e.clientX - drag.startClientX
    const dyScreen = e.clientY - drag.startClientY

    if (drag.kind === 'pan') {
      if (Math.hypot(dxScreen, dyScreen) >= 3) userViewportTouchedRef.current = true
      setViewport((prev) => ({ ...prev, x: drag.origX + dxScreen, y: drag.origY + dyScreen }))
      return
    }

    const scale = viewportStateRef.current.scale || 1
    if (!drag.moved && Math.hypot(dxScreen, dyScreen) < 5) return
    if (!drag.moved) {
      drag.moved = true
      userViewportTouchedRef.current = true
      setDraggingId(drag.kind === 'device' ? `device:${drag.hostId}` : `node:${drag.nodeKey}`)
    }

    const nextOffset: Offset2D = {
      dx: Math.round(drag.origDx + dxScreen / scale),
      dy: Math.round(drag.origDy + dyScreen / scale),
    }

    if (drag.kind === 'device') {
      setDeviceOffsets((prev) => ({ ...prev, [drag.hostId]: nextOffset }))
    } else {
      setNodeOffsets((prev) => ({ ...prev, [drag.nodeKey]: nextOffset }))
    }
  }, [])

  const handleViewportPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== e.pointerId) return
      dragRef.current = null
      setPanning(false)
      setDraggingId(null)
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
      if (drag.kind === 'node' && !drag.moved) {
        onSelectNode(drag.node)
      }
    },
    [onSelectNode],
  )

  const handleViewportPointerCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    dragRef.current = null
    setPanning(false)
    setDraggingId(null)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }, [])

  const hasCustomOffsets = Object.keys(deviceOffsets).length > 0 || Object.keys(nodeOffsets).length > 0
  const wb = geometry.worldBounds
  const isEmpty = snapshot.nodes.length === 0

  // Clear any in-progress drag cleanly if the canvas becomes empty mid-drag (e.g. filter/update clears nodes).
  useEffect(() => {
    if (!isEmpty) return
    const activeDrag = dragRef.current
    dragRef.current = null
    setPanning(false)
    setDraggingId(null)
    if (activeDrag && viewportRef.current?.hasPointerCapture(activeDrag.pointerId)) {
      viewportRef.current.releasePointerCapture(activeDrag.pointerId)
    }
  }, [isEmpty])

  return (
    <div
      ref={viewportRef}
      onPointerDown={isEmpty ? undefined : handleViewportPointerDown}
      onPointerMove={isEmpty ? undefined : handleViewportPointerMove}
      onPointerUp={isEmpty ? handleViewportPointerCancel : handleViewportPointerUp}
      onPointerCancel={handleViewportPointerCancel}
      onDoubleClick={(e) => {
        if (isEmpty) return
        if ((e.target as HTMLElement | null)?.closest('[data-canvas-ui="1"], [data-topo-node], [data-topo-device]')) return
        handleFit()
      }}
      className={`ks-wf-dot-grid relative h-full w-full overflow-hidden ${isEmpty ? '' : panning ? 'cursor-grabbing' : 'cursor-grab'}`}
    >
      {isEmpty ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center">
          <div
            className="flex h-10 w-10 items-center justify-center rounded-[10px] border"
            style={{ background: 'var(--bg-card)', borderColor: 'var(--border-default)', color: 'var(--text-tertiary)' }}
          >
            <Network size={18} />
          </div>
          <div className="space-y-1">
            <div className="text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('当前筛选条件下暂无会话', 'No sessions match this filter')}
            </div>
            <div className="text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
              {t('有任意会话开始运行、等待审批，或切换到最近活跃会话时将自动呈现于此画布', 'Active, waiting, or recent sessions across paired devices appear here automatically')}
            </div>
          </div>
          {onShowRecent && (
            <button
              type="button"
              onClick={onShowRecent}
              className="rounded-[7px] border px-3 py-1.5 text-[12px] font-medium transition hover:bg-[var(--bg-hover)]"
              style={{ background: 'var(--bg-card)', borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
            >
              {t('查看最近活跃会话', 'Show recent sessions')}
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Subtle auto-fallback notice pill when 0 sessions are live */}
          {snapshot.fallbackToRecent && (
            <div
              data-canvas-ui="1"
              className="absolute left-1/2 top-3 z-10 inline-flex -translate-x-1/2 items-center gap-2 rounded-full border px-3 py-1 text-[11.5px]"
              style={{
                background: 'var(--bg-card)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: 'var(--text-disabled)' }} />
              <span>{t('当前无运行中会话 · 已自动回退展示最近活跃', 'No live sessions · Showing recently active')}</span>
            </div>
          )}

          {/* Zoomed / Panned World Layer */}
          <div
            className="absolute left-0 top-0 origin-top-left will-change-transform"
            style={{
              opacity: hasFitted ? 1 : 0,
              transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.scale})`,
            }}
          >
            {/* Outer Device Zone Frames (always zIndex 1..2, never obscuring edges zIndex 4 or cards zIndex 5..8) */}
            {geometry.devices.map((resolvedDevice) => {
              const hasRel = !relatedKeys || resolvedDevice.nodes.some((n) => relatedKeys.has(n.key))
              const isHl = Boolean(focusKey && resolvedDevice.nodes.some((n) => n.key === focusKey))
              return (
                <DeviceZoneFrame
                  key={resolvedDevice.hostId}
                  resolved={resolvedDevice}
                  dimmed={Boolean(hoveredKey && !hasRel)}
                  highlighted={isHl}
                  dragging={draggingId === `device:${resolvedDevice.hostId}`}
                  onStartDeviceDrag={handleStartDeviceDrag}
                />
              )
            })}

            {/* Dynamic World-Aligned SVG Bezier Edges (zIndex 4: above all device frames, cleanly behind active cards) */}
            {routedEdges.length > 0 && wb.width > 0 && wb.height > 0 && (
              <svg
                className="pointer-events-none absolute overflow-visible"
                style={{ left: wb.x, top: wb.y, width: wb.width, height: wb.height, zIndex: 4 }}
                viewBox={`${wb.x} ${wb.y} ${wb.width} ${wb.height}`}
                aria-hidden="true"
              >
                {renderTopologyEdges(routedEdges, relatedKeys, hoveredKey)}
              </svg>
            )}

            {/* Interactive Session Cards (zIndex 5..8: always above device frames) */}
            {geometry.nodes.map((resolvedNode) => (
              <TopologySessionCard
                key={resolvedNode.key}
                resolved={resolvedNode}
                selected={resolvedNode.key === selectedKey}
                dimmed={Boolean(hoveredKey && relatedKeys && !relatedKeys.has(resolvedNode.key))}
                dragging={draggingId === `node:${resolvedNode.key}`}
                parentDeviceDragging={draggingId === `device:${resolvedNode.hostId}`}
                onStartNodeDrag={handleStartNodeDrag}
                onHover={setHoveredKey}
                onSelectNode={onSelectNode}
              />
            ))}

            {/* Cross-Device Edge Label Pills (zIndex 9: exact auto-measured width, never sliced by sibling cards) */}
            {routedEdges.map((item) => {
              const edgeLabel =
                item.edge.kind === 'cross_device'
                  ? item.edge.label || (isEn ? 'Cross-device' : '跨设备协作')
                  : undefined
              if (!edgeLabel) return null
              const isRel = Boolean(relatedKeys && relatedKeys.has(item.edge.fromKey) && relatedKeys.has(item.edge.toKey))
              const dimmed = Boolean(hoveredKey && !isRel)
              return (
                <div
                  key={`label:${item.id}`}
                  className={`pointer-events-none absolute max-w-[172px] -translate-x-1/2 -translate-y-1/2 truncate rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium transition-opacity duration-150 ${
 dimmed ? 'opacity-25' : ''
 }`}
                  style={{
                    left: item.labelX,
                    top: item.labelY,
                    background: 'var(--bg-card)',
                    borderColor: isRel ? 'var(--border-strong)' : 'var(--border-default)',
                    color: 'var(--text-secondary)',
                    zIndex: 9,
                  }}
                >
                  {edgeLabel}
                </div>
              )
            })}
          </div>

          {/* Bottom-Right Minimal Studio Controls */}
          <div
            data-canvas-ui="1"
            className="absolute bottom-3.5 right-3.5 z-10 inline-flex items-center gap-0.5 rounded-[9px] border p-1"
            style={{
              background: 'var(--bg-card)',
              borderColor: 'var(--border-default)',
            }}
          >
            <button
              type="button"
              onClick={handleAutoLayout}
              disabled={!hasCustomOffsets}
              title={t('恢复自动拓扑排布', 'Reset dragged positions')}
              className="inline-flex h-6.5 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
              style={{ color: 'var(--text-secondary)' }}
            >
              <RotateCcw size={11.5} />
              <span>{t('自动整理', 'Reset')}</span>
            </button>
            <span className="mx-0.5 h-3.5 w-[1px]" style={{ background: 'var(--border-subtle)' }} />
            <button
              type="button"
              onClick={() => handleZoomStep(-1)}
              title={t('缩小', 'Zoom out')}
              aria-label={t('缩小', 'Zoom out')}
              className="hs-icon-btn !h-6.5 !w-6.5"
            >
              <ZoomOut size={12.5} />
            </button>
            <button
              type="button"
              onClick={() => {
                userViewportTouchedRef.current = true
                setViewport((prev) => ({ ...prev, scale: 1 }))
              }}
              title={t('重置为 100%', 'Reset zoom to 100%')}
              className="tabular h-6.5 min-w-[40px] rounded-[6px] px-1.5 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {Math.round(viewport.scale * 100)}%
            </button>
            <button
              type="button"
              onClick={() => handleZoomStep(1)}
              title={t('放大', 'Zoom in')}
              aria-label={t('放大', 'Zoom in')}
              className="hs-icon-btn !h-6.5 !w-6.5"
            >
              <ZoomIn size={12.5} />
            </button>
            <button
              type="button"
              onClick={handleFit}
              title={t('适应画布', 'Fit topology to view')}
              aria-label={t('适应画布', 'Fit topology to view')}
              className="inline-flex h-6.5 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <LocateFixed size={11.5} />
              <span>{t('适应', 'Fit')}</span>
            </button>
          </div>

          {/* Subtle interaction hint (bottom-left) */}
          <div
            data-canvas-ui="1"
            className="pointer-events-none absolute bottom-3.5 left-3.5 z-10 hidden items-center gap-2 rounded-full border px-2.5 py-1 text-[11px] @[640px]:inline-flex"
            style={{
              background: 'var(--bg-card)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-tertiary)',
            }}
          >
            <span>{t('点击卡片查看详情 · 拖动卡片或设备框调整排布', 'Click a card for details · Drag cards or device frames to arrange')}</span>
          </div>
        </>
      )}
    </div>
  )
})
