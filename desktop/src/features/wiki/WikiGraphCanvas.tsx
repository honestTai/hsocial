import { memo, useMemo } from 'react'
import { useDesktopI18n } from '../../lib/i18n'
import type { WikiGraphData } from '../../types'

interface WikiGraphCanvasProps {
  graph: WikiGraphData | null
  activeSlug: string | null
  onSelectNode: (slug: string, missing?: boolean) => void
}

/**
 * Restrained monochrome hairline knowledge graph.
 * Focuses active node in center with linked neighbors on inner ring and remaining nodes on outer ring.
 */
export const WikiGraphCanvas = memo(function WikiGraphCanvas({
  graph,
  activeSlug,
  onSelectNode,
}: WikiGraphCanvasProps) {
  const { t } = useDesktopI18n()

  const layout = useMemo(() => {
    if (!graph || graph.nodes.length === 0) return null
    const width = 236
    const height = 220
    const cx = width / 2
    const cy = height / 2
    const maxNodes = 28
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]))
    const activeNeighborIds = new Set<string>()
    if (activeSlug) {
      for (const e of graph.edges) {
        if (e.source === activeSlug) activeNeighborIds.add(e.target)
        if (e.target === activeSlug) activeNeighborIds.add(e.source)
      }
    }
    // Always retain the active node and its direct 1-hop neighbors first before truncating.
    const prioritized: typeof graph.nodes = []
    const pickedIds = new Set<string>()
    const addNode = (id: string) => {
      if (pickedIds.has(id) || prioritized.length >= maxNodes) return
      const n = nodeById.get(id)
      if (!n) return
      pickedIds.add(id)
      prioritized.push(n)
    }
    if (activeSlug) {
      addNode(activeSlug)
      const neighborNodes = [...activeNeighborIds]
        .map((id) => nodeById.get(id))
        .filter((n): n is NonNullable<typeof n> => Boolean(n))
        .sort((a, b) => b.degree - a.degree)
      for (const n of neighborNodes) addNode(n.id)
    }
    const remaining = [...graph.nodes]
      .filter((n) => !pickedIds.has(n.id))
      .sort((a, b) => b.degree - a.degree)
    for (const n of remaining) {
      if (prioritized.length >= maxNodes) break
      addNode(n.id)
    }
    const visibleNodes = prioritized
    const idSet = pickedIds
    const visibleEdges = graph.edges.filter((e) => idSet.has(e.source) && idSet.has(e.target))

    const neighborIds = new Set<string>()
    if (activeSlug) {
      for (const e of visibleEdges) {
        if (e.source === activeSlug) neighborIds.add(e.target)
        if (e.target === activeSlug) neighborIds.add(e.source)
      }
    }

    const positions = new Map<string, { x: number; y: number }>()
    const focus = visibleNodes.find((n) => n.id === activeSlug) ?? visibleNodes[0]
    positions.set(focus.id, { x: cx, y: cy })

    const inner = visibleNodes.filter((n) => n.id !== focus.id && neighborIds.has(n.id))
    const outer = visibleNodes.filter((n) => n.id !== focus.id && !neighborIds.has(n.id))

    const placeRing = (list: typeof visibleNodes, radius: number, startAngle: number) => {
      list.forEach((node, idx) => {
        const angle = startAngle + (idx / Math.max(list.length, 1)) * Math.PI * 2
        positions.set(node.id, {
          x: cx + Math.cos(angle) * radius,
          y: cy + Math.sin(angle) * radius,
        })
      })
    }

    if (inner.length > 0) {
      placeRing(inner, outer.length > 0 ? 58 : 74, -Math.PI / 2)
      placeRing(outer, 94, -Math.PI / 2 + 0.35)
    } else {
      placeRing(outer, 78, -Math.PI / 2)
    }

    return { width, height, visibleNodes, visibleEdges, positions, neighborIds, focusId: focus.id }
  }, [graph, activeSlug])

  if (!layout) {
    return (
      <div className="flex h-[200px] items-center justify-center rounded-[10px] border border-dashed text-[11.5px]" style={{ borderColor: 'var(--border-default)', color: 'var(--text-tertiary)' }}>
        {t('使用 [[页面名]] 建立双链后显示图谱', 'Add [[wikilinks]] to visualize connections')}
      </div>
    )
  }

  return (
    <div className="rounded-[10px] border p-2" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}>
      <svg viewBox={`0 0 ${layout.width} ${layout.height}`} className="h-[220px] w-full select-none">
        {layout.visibleEdges.map((edge, idx) => {
          const from = layout.positions.get(edge.source)
          const to = layout.positions.get(edge.target)
          if (!from || !to) return null
          const isActive = edge.source === activeSlug || edge.target === activeSlug
          return (
            <line
              key={`${edge.source}-${edge.target}-${idx}`}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke={isActive ? 'var(--text-secondary)' : 'var(--border-strong)'}
              strokeWidth={isActive ? 1.35 : 0.9}
              strokeOpacity={isActive ? 0.72 : 0.45}
            />
          )
        })}
        {layout.visibleNodes.map((node) => {
          const pos = layout.positions.get(node.id)
          if (!pos) return null
          const isCurrent = node.id === activeSlug
          const isNeighbor = layout.neighborIds.has(node.id)
          const r = isCurrent ? 6.5 : isNeighbor ? 4.8 : 3.8
          return (
            <g
              key={node.id}
              className="cursor-pointer"
              onClick={() => onSelectNode(node.id, node.missing)}
            >
              <circle
                cx={pos.x}
                cy={pos.y}
                r={r}
                fill={
                  isCurrent
                    ? 'var(--fox)'
                    : node.missing
                      ? 'var(--bg-card)'
                      : isNeighbor
                        ? 'var(--text-primary)'
                        : 'var(--text-tertiary)'
                }
                stroke={node.missing ? 'var(--text-tertiary)' : 'var(--bg-card)'}
                strokeWidth={node.missing ? 1.2 : 1.5}
                strokeDasharray={node.missing ? '2 1.5' : undefined}
              />
              {(isCurrent || isNeighbor || layout.visibleNodes.length <= 10) && (
                <text
                  x={pos.x}
                  y={pos.y + r + 11}
                  textAnchor="middle"
                  fontSize={isCurrent ? '9.5' : '8.5'}
                  fontWeight={isCurrent ? '600' : '400'}
                  fill={isCurrent ? 'var(--text-primary)' : 'var(--text-secondary)'}
                >
                  {node.title.length > 14 ? `${node.title.slice(0, 13)}…` : node.title}
                </text>
              )}
              <title>{node.title}</title>
            </g>
          )
        })}
      </svg>
      <div className="mt-1 flex items-center justify-between px-1 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
        <span>{t(`${graph?.nodes.length ?? 0} 节点 · ${graph?.edges.length ?? 0} 链接`, `${graph?.nodes.length ?? 0} nodes · ${graph?.edges.length ?? 0} links`)}</span>
        <span>{t('点击节点跳转', 'Click to open')}</span>
      </div>
    </div>
  )
})
