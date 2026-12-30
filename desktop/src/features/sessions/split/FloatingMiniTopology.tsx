import { ChevronDown, Maximize2, Network } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { AgentMark } from '../../../components/AgentMark'
import { OsGlyph } from '../../../components/OsGlyph'
import { useDesktopI18n } from '../../../lib/i18n'
import {
  computeFitViewport,
  computeTopologyEdges,
  HEADER_H,
  layoutLiveTopology,
  resolveTopologyGeometry,
  type Offset2D,
} from './live-topology-layout'
import type { LiveTopologyNode, LiveTopologySnapshot, LiveTopologyStatus } from './live-topology-model'

export interface FloatingMiniTopologyProps {
  snapshot: LiveTopologySnapshot
  /** Session keys currently mounted in the visible split panes (`${hostId}:${sessionId}`). */
  visibleSplitKeys: ReadonlySet<string>
  selectedKey: string | null
  deviceOffsets?: Readonly<Record<string, Offset2D>>
  nodeOffsets?: Readonly<Record<string, Offset2D>>
  /** Container width of the Split View stage for adaptive sizing & auto-collapse on narrow panes. */
  stageWidth: number
  onSelectNode: (node: LiveTopologyNode) => void
  onExpandToCanvas: () => void
}

function miniEdgeClass(status: LiveTopologyStatus, kind: 'local_delegate' | 'cross_device'): string {
  if (status === 'waiting') return 'ks-wf-edge-waiting'
  if (status === 'error') return 'ks-wf-edge-error'
  if (status === 'running') {
    return kind === 'local_delegate' ? 'ks-wf-edge-active ks-wf-edge-active-warm' : 'ks-wf-edge-active'
  }
  return 'ks-wf-edge-done'
}

function MiniSpinner({ scope }: { scope: 'local' | 'device' }) {
  return (
    <span
      className="ks-wf-sq-spinner shrink-0"
      style={{ color: scope === 'local' ? 'var(--fox-ink)' : 'var(--accent)' }}
      aria-hidden="true"
    >
      <span className="ks-wf-sq-spinner-beam" />
      <span className="ks-wf-sq-spinner-core" />
    </span>
  )
}

/**
 * Adaptive top-right floating PiP Live Topology overlay displayed while in Split View.
 * Automatically adapts dimensions to the split stage width & graph aspect ratio,
 * shows real-time animated edges, Agent marks, OS icons, and existing square spinners,
 * and lets users click any node to inspect or expand straight back to the full Topology Canvas.
 */
const EMPTY_OFFSETS: Readonly<Record<string, Offset2D>> = {}

export const FloatingMiniTopology = memo(function FloatingMiniTopology({
  snapshot,
  visibleSplitKeys,
  selectedKey,
  deviceOffsets = EMPTY_OFFSETS,
  nodeOffsets = EMPTY_OFFSETS,
  stageWidth,
  onSelectNode,
  onExpandToCanvas,
}: FloatingMiniTopologyProps) {
  const { t } = useDesktopI18n()
  const isNarrow = stageWidth > 0 && stageWidth < 680
  const [manualCollapsed, setManualCollapsed] = useState<boolean | null>(null)
  const collapsed = manualCollapsed ?? isNarrow

  const baseLayout = useMemo(() => layoutLiveTopology(snapshot), [snapshot])
  const geometry = useMemo(
    () => resolveTopologyGeometry(baseLayout, deviceOffsets, nodeOffsets),
    [baseLayout, deviceOffsets, nodeOffsets],
  )
  const routedEdges = useMemo(
    () => computeTopologyEdges(snapshot.edges, geometry),
    [geometry, snapshot.edges],
  )

  const cardWidth = stageWidth >= 1120 ? 316 : stageWidth >= 820 ? 276 : 244
  const mapWidth = cardWidth - 2
  const wb = geometry.worldBounds
  const aspect = wb.width > 0 && wb.height > 0 ? wb.height / wb.width : 0.56
  const mapHeight = Math.round(Math.max(122, Math.min(192, mapWidth * aspect + 18)))

  const fit = useMemo(
    () =>
      computeFitViewport(wb, mapWidth, mapHeight, {
        minScale: 0.01,
        maxScale: 0.56,
        padding: 10,
      }),
    [mapHeight, mapWidth, wb],
  )

  if (snapshot.nodes.length === 0) return null

  const liveSummary =
    snapshot.waitingCount > 0
      ? t(`${snapshot.waitingCount} 待确认 · ${snapshot.runningCount} 运行中`, `${snapshot.waitingCount} waiting · ${snapshot.runningCount} live`)
      : snapshot.runningCount > 0
        ? t(`${snapshot.runningCount} 运行中 · ${snapshot.activeDeviceCount} 设备`, `${snapshot.runningCount} live · ${snapshot.activeDeviceCount} dev`)
        : t(`最近 ${snapshot.nodes.length} 会话`, `${snapshot.nodes.length} recent`)

  if (collapsed) {
    return (
      <div
        className="absolute right-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-full border py-1 pl-2.5 pr-1.5"
        style={{
          background: 'var(--bg-card)',
          borderColor: snapshot.waitingCount > 0 ? 'var(--warning)' : 'var(--border-default)',
          boxShadow: 'var(--shadow-card-hover)',
        }}
      >
        <button
          type="button"
          onClick={() => setManualCollapsed(false)}
          className="inline-flex items-center gap-1.5 text-[11.5px] font-medium"
          style={{ color: 'var(--text-primary)' }}
          title={t('展开右上角实时拓扑悬浮窗', 'Expand floating live topology')}
        >
          {snapshot.runningCount > 0 ? (
            <MiniSpinner scope="local" />
          ) : (
            <Network size={12.5} style={{ color: 'var(--text-secondary)' }} />
          )}
          <span>{t('实时拓扑', 'Topology')}</span>
          <span className="tabular text-[11px]" style={{ color: snapshot.waitingCount > 0 ? 'var(--warning)' : 'var(--text-tertiary)' }}>
            {liveSummary}
          </span>
        </button>
        <button
          type="button"
          onClick={onExpandToCanvas}
          title={t('切回全屏拓扑画布', 'Open full topology canvas')}
          aria-label={t('切回全屏拓扑画布', 'Open full topology canvas')}
          className="hs-icon-btn !h-5.5 !w-5.5"
        >
          <Maximize2 size={11} />
        </button>
      </div>
    )
  }

  return (
    <div
      aria-label={t('实时拓扑悬浮小窗', 'Floating live topology overview')}
      className="absolute right-3 top-3 z-20 overflow-hidden rounded-[11px] border"
      style={{
        width: cardWidth,
        background: 'var(--bg-card)',
        borderColor: 'var(--border-default)',
        boxShadow: 'var(--shadow-card-hover)',
      }}
    >
      {/* Floating Header */}
      <div
        className="flex h-[32px] items-center justify-between gap-2 border-b px-2.5"
        style={{ background: 'var(--bg-card-soft)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {snapshot.runningCount > 0 ? (
            <MiniSpinner scope="local" />
          ) : (
            <Network size={12} style={{ color: 'var(--text-secondary)' }} className="shrink-0" />
          )}
          <span className="truncate text-[11.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t('拓扑运转', 'Live Topology')}
          </span>
          <span
            className="tabular truncate text-[10.5px]"
            style={{ color: snapshot.waitingCount > 0 ? 'var(--warning)' : 'var(--text-tertiary)' }}
          >
            {liveSummary}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onExpandToCanvas}
            title={t('切回完整拓扑画布', 'Expand to full topology canvas')}
            aria-label={t('切回完整拓扑画布', 'Expand to full topology canvas')}
            className="hs-icon-btn !h-6 !w-6"
          >
            <Maximize2 size={11.5} />
          </button>
          <button
            type="button"
            onClick={() => setManualCollapsed(true)}
            title={t('收起为悬浮胶囊', 'Minimize floating topology')}
            aria-label={t('收起为悬浮胶囊', 'Minimize floating topology')}
            className="hs-icon-btn !h-6 !w-6"
          >
            <ChevronDown size={12.5} />
          </button>
        </div>
      </div>

      {/* Live Scaled Miniature Topology Stage */}
      <div
        className="ks-wf-dot-grid relative overflow-hidden"
        style={{ width: mapWidth, height: mapHeight }}
      >
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{
            transform: `translate3d(${fit.x}px, ${fit.y}px, 0) scale(${fit.scale})`,
          }}
        >
          {/* Mini Device Containers */}
          {geometry.devices.map((d) => (
            <div
              key={d.hostId}
              className="pointer-events-none absolute rounded-[14px] border"
              style={{
                left: d.x,
                top: d.y,
                width: d.width,
                height: d.height,
                background: 'var(--bg-card)',
                borderColor: 'var(--border-default)',
                zIndex: 1,
              }}
            >
              <div
                className="flex items-center gap-2 rounded-t-[13px] border-b px-3"
                style={{ height: HEADER_H, background: 'var(--bg-card-soft)', borderColor: 'var(--border-subtle)' }}
              >
                <OsGlyph platform={d.device.platform} headless={d.device.headless} size={18} style={{ color: 'var(--text-secondary)' }} />
                <span className="truncate text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {d.device.hostName}
                </span>
              </div>
            </div>
          ))}

          {/* Mini Interactive Session Cards */}
          {geometry.nodes.map((n) => {
            const { node } = n
            const inSplit = visibleSplitKeys.has(node.key)
            const isSel = selectedKey === node.key
            const borderColor = isSel
              ? 'var(--accent)'
              : node.status === 'waiting'
                ? 'var(--warning)'
                : inSplit
                  ? 'var(--border-strong)'
                  : 'var(--border-default)'

            return (
              <button
                key={node.key}
                type="button"
                onClick={() => onSelectNode(node)}
                title={`[${node.hostName}] ${node.agentLabel}${node.modelLabel ? ` · ${node.modelLabel}` : ''} — ${node.title}`}
                className="absolute flex flex-col justify-between rounded-[12px] border px-3.5 py-3 text-left transition hover:brightness-98"
                style={{
                  left: n.x,
                  top: n.y,
                  width: n.width,
                  height: n.height,
                  background: 'var(--bg-card)',
                  borderColor,
                  borderWidth: isSel || inSplit ? 2 : 1.5,
                  zIndex: 2,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <AgentMark agentId={node.agentId} size={22} />
                    <span className="truncate text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {node.agentLabel}
                    </span>
                  </span>
                  {node.status === 'running' ? (
                    <span
                      className="ks-wf-sq-spinner shrink-0"
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 4,
                        color: node.hostId === 'local' ? 'var(--fox-ink)' : 'var(--accent)',
                      }}
                      aria-hidden="true"
                    >
                      <span className="ks-wf-sq-spinner-beam" />
                      <span className="ks-wf-sq-spinner-core" style={{ inset: 3, borderRadius: 2.5 }} />
                    </span>
                  ) : (
                    <span
                      className="h-3.5 w-3.5 shrink-0 rounded-full"
                      style={{
                        background:
                          node.status === 'waiting'
                            ? 'var(--warning)'
                            : node.status === 'error'
                              ? 'var(--danger)'
                              : 'var(--success)',
                      }}
                    />
                  )}
                </div>
                <div className="truncate text-[16px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {node.title}
                </div>
                <div className="truncate text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
                  {node.projectName ? `${node.projectName} · ` : ''}
                  {node.roleLabel}
                </div>
              </button>
            )
          })}

          {/* Mini Animated SVG Edges */}
          {routedEdges.length > 0 && wb.width > 0 && wb.height > 0 && (
            <svg
              className="pointer-events-none absolute overflow-visible"
              style={{ left: wb.x, top: wb.y, width: wb.width, height: wb.height, zIndex: 3 }}
              viewBox={`${wb.x} ${wb.y} ${wb.width} ${wb.height}`}
              aria-hidden="true"
            >
              {routedEdges.map((item) => (
                <g key={item.id}>
                  <path d={item.d} className="ks-wf-edge ks-wf-edge-base" style={{ strokeWidth: 2.5 }} />
                  <path
                    d={item.d}
                    className={`ks-wf-edge ${miniEdgeClass(item.edge.status, item.edge.kind)}`}
                    style={{ strokeWidth: 3.2 }}
                  />
                </g>
              ))}
            </svg>
          )}
        </div>
      </div>
    </div>
  )
})
