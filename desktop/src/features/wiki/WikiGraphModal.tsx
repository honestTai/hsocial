import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  FilePlus2,
  FileText,
  LocateFixed,
  Maximize2,
  Network,
  RotateCcw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useDesktopI18n } from '../../lib/i18n'
import type { WikiGraphData } from '../../types'
import {
  computeForceGraphLayout,
  filterGraphSubgraph,
  relaxDraggedGraph,
  type PositionedGraphNode,
} from './graph-layout'

interface WikiGraphModalProps {
  open: boolean
  vaultName: string
  canWrite?: boolean
  graph: WikiGraphData | null
  activeSlug: string | null
  tags: Array<{ tag: string; count: number }>
  onClose: () => void
  onOpenNode: (slug: string, missing?: boolean) => void
}

const CANVAS_W = 1120
const CANVAS_H = 680

/**
 * Full-screen interactive force-directed knowledge graph.
 * Restrained monochrome studio canvas with zoom, pan, live node dragging,
 * neighborhood dimming, tag/search filtering, and direct jump/create actions.
 */
export function WikiGraphModal({
  open,
  vaultName,
  canWrite = true,
  graph,
  activeSlug,
  tags,
  onClose,
  onOpenNode,
}: WikiGraphModalProps) {
  const { t } = useDesktopI18n()
  const [query, setQuery] = useState('')
  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const [showMissing, setShowMissing] = useState(true)
  const [hopLimit, setHopLimit] = useState<'all' | 1 | 2>('all')
  const [layoutSeed, setLayoutSeed] = useState(0)

  const [focusedId, setFocusedId] = useState<string | null>(activeSlug)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })

  const svgRef = useRef<SVGSVGElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const pendingMoveRef = useRef<{ clientX: number; clientY: number } | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const prevOpenRef = useRef(false)
  const prevActiveSlugRef = useRef<string | null>(activeSlug)
  const dragRef = useRef<
    | { kind: 'pan'; startSvgX: number; startSvgY: number; origX: number; origY: number }
    | { kind: 'node'; id: string; startX: number; startY: number; moved: boolean }
    | null
  >(null)

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [])

  // Initialize focus only when opening the modal or when the active Wiki page genuinely changes.
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current
    const activeChanged = activeSlug !== prevActiveSlugRef.current
    prevOpenRef.current = open
    prevActiveSlugRef.current = activeSlug
    if (open && (justOpened || activeChanged)) {
      setFocusedId(activeSlug)
    }
  }, [activeSlug, open])

  // Escape-key dismissal kept isolated from focus state so parent re-renders never reset node focus.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  const hopFocus = hopLimit === 'all' ? null : focusedId || activeSlug
  const filtered = useMemo(
    () =>
      open
        ? filterGraphSubgraph(graph, {
            query,
            tag: selectedTag,
            showMissing,
            focusSlug: hopFocus,
            hopLimit,
          })
        : null,
    [graph, hopFocus, hopLimit, open, query, selectedTag, showMissing],
  )

  const computed = useMemo(
    () =>
      computeForceGraphLayout(filtered, {
        width: CANVAS_W,
        height: CANVAS_H,
        activeSlug,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeSlug, filtered, layoutSeed],
  )

  const [nodes, setNodes] = useState<PositionedGraphNode[]>(computed.nodes)
  useEffect(() => {
    setNodes(computed.nodes)
  }, [computed.nodes])

  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  const highlightId = hoveredId ?? focusedId
  const highlightNeighbors = useMemo(() => {
    if (!highlightId) return null
    return computed.neighborsById.get(highlightId) ?? new Set<string>()
  }, [computed.neighborsById, highlightId])

  const selectedNode = focusedId ? nodeById.get(focusedId) ?? null : null
  const selectedNeighbors = useMemo(() => {
    if (!selectedNode) return []
    const ids = computed.neighborsById.get(selectedNode.id)
    if (!ids) return []
    return [...ids]
      .map((id) => nodeById.get(id))
      .filter((n): n is PositionedGraphNode => Boolean(n))
      .sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title))
  }, [computed.neighborsById, nodeById, selectedNode])

  const clientToSvgPoint = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current
    if (!svg) return { x: CANVAS_W / 2, y: CANVAS_H / 2 }
    const ctm = typeof svg.getScreenCTM === 'function' ? svg.getScreenCTM() : null
    if (ctm && typeof DOMPoint !== 'undefined') {
      const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse())
      return { x: pt.x, y: pt.y }
    }
    const rect = svg.getBoundingClientRect()
    return {
      x: ((clientX - rect.left) / Math.max(rect.width, 1)) * CANVAS_W,
      y: ((clientY - rect.top) / Math.max(rect.height, 1)) * CANVAS_H,
    }
  }, [])

  const clientToCanvas = useCallback(
    (clientX: number, clientY: number) => {
      const { x: sx, y: sy } = clientToSvgPoint(clientX, clientY)
      return {
        x: (sx - CANVAS_W / 2 - pan.x) / zoom + CANVAS_W / 2,
        y: (sy - CANVAS_H / 2 - pan.y) / zoom + CANVAS_H / 2,
      }
    },
    [clientToSvgPoint, pan.x, pan.y, zoom],
  )

  const handleWheel = useCallback((e: React.WheelEvent<SVGSVGElement>) => {
    const factor = e.deltaY < 0 ? 1.12 : 0.89
    setZoom((prev) => Math.max(0.35, Math.min(2.8, Number((prev * factor).toFixed(3)))))
  }, [])

  const handleCanvasPointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0) return
      const pt = clientToSvgPoint(e.clientX, e.clientY)
      dragRef.current = { kind: 'pan', startSvgX: pt.x, startSvgY: pt.y, origX: pan.x, origY: pan.y }
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    [clientToSvgPoint, pan.x, pan.y],
  )

  const handleNodePointerDown = useCallback((e: React.PointerEvent<SVGGElement>, id: string) => {
    if (e.button !== 0) return
    e.stopPropagation()
    dragRef.current = { kind: 'node', id, startX: e.clientX, startY: e.clientY, moved: false }
    svgRef.current?.setPointerCapture(e.pointerId)
  }, [])

  const flushPointerMove = useCallback(() => {
    rafRef.current = null
    const drag = dragRef.current
    const move = pendingMoveRef.current
    pendingMoveRef.current = null
    if (!drag || !move) return
    if (drag.kind === 'pan') {
      const pt = clientToSvgPoint(move.clientX, move.clientY)
      setPan({
        x: drag.origX + (pt.x - drag.startSvgX),
        y: drag.origY + (pt.y - drag.startSvgY),
      })
      return
    }
    const dist = Math.hypot(move.clientX - drag.startX, move.clientY - drag.startY)
    if (dist > 3) drag.moved = true
    if (!drag.moved) return
    const pos = clientToCanvas(move.clientX, move.clientY)
    setNodes((prev) =>
      relaxDraggedGraph(prev, computed.edges, drag.id, pos, { width: CANVAS_W, height: CANVAS_H }),
    )
  }, [clientToCanvas, clientToSvgPoint, computed.edges])

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!dragRef.current) return
      pendingMoveRef.current = { clientX: e.clientX, clientY: e.clientY }
      if (rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(flushPointerMove)
      }
    },
    [flushPointerMove],
  )

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
      if (pendingMoveRef.current) {
        flushPointerMove()
      }
      const drag = dragRef.current
      dragRef.current = null
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
      if (drag?.kind === 'node' && !drag.moved) {
        setFocusedId(drag.id)
      }
    },
    [flushPointerMove],
  )

  const handlePointerCancel = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    pendingMoveRef.current = null
    dragRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }, [])

  const resetView = useCallback(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [])

  const centerOnFocused = useCallback(() => {
    if (!selectedNode) {
      resetView()
      return
    }
    setZoom(1.25)
    setPan({
      x: (CANVAS_W / 2 - selectedNode.x) * 1.25,
      y: (CANVAS_H / 2 - selectedNode.y) * 1.25,
    })
  }, [resetView, selectedNode])

  if (!open) return null

  const totalNodes = nodes.length
  const totalEdges = computed.edges.length
  const showAllLabels = totalNodes <= 36 || zoom >= 1.25

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col"
      style={{ background: 'var(--bg-app)' }}
      role="dialog"
      aria-modal="true"
      aria-label={t('知识库拓扑关系图谱', 'Wiki Knowledge Graph')}
    >
      {/* Top Studio Control Bar */}
      <header
        className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Network size={15} style={{ color: 'var(--text-primary)' }} />
          <span className="truncate text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t('知识关系图谱', 'Knowledge Graph')}
          </span>
          <span className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
            · {vaultName} · {totalNodes} {t('节点', 'nodes')} · {totalEdges} {t('连线', 'links')}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {/* Search filter */}
          <div
            className="flex h-7.5 w-[180px] items-center gap-1.5 rounded-[7px] border px-2"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card-soft)' }}
          >
            <Search size={12} style={{ color: 'var(--text-tertiary)' }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('筛选词条或标签…', 'Filter nodes or tags…')}
              className="min-w-0 flex-1 bg-transparent text-[11.5px] outline-none"
              style={{ color: 'var(--text-primary)' }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-tertiary)' }}
              >
                <X size={11} />
              </button>
            )}
          </div>

          {/* Tag selector */}
          {tags.length > 0 && (
            <select
              value={selectedTag || ''}
              onChange={(e) => setSelectedTag(e.target.value || null)}
              className="h-7.5 max-w-[130px] rounded-[7px] border px-2 text-[11.5px] outline-none"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-card-soft)',
                color: 'var(--text-secondary)',
              }}
            >
              <option value="">{t('全部标签', 'All tags')}</option>
              {tags.map((tg) => (
                <option key={tg.tag} value={tg.tag}>
                  #{tg.tag} ({tg.count})
                </option>
              ))}
            </select>
          )}

          {/* Hop neighborhood filter */}
          <div className="hs-seg inline-flex">
            {(['all', 1, 2] as const).map((hop) => (
              <button
                key={String(hop)}
                type="button"
                onClick={() => setHopLimit(hop)}
                className={`hs-seg-btn !px-2 !py-0.5 !text-[11px] ${hopLimit === hop ? 'hs-seg-btn-active' : ''}`}
              >
                {hop === 'all' ? t('全部', 'All') : hop === 1 ? t('1 跳', '1-hop') : t('2 跳', '2-hop')}
              </button>
            ))}
          </div>

          {/* Show missing toggle */}
          <label
            className="flex cursor-pointer select-none items-center gap-1.5 rounded-[7px] border px-2 py-1 text-[11px]"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            <input
              type="checkbox"
              checked={showMissing}
              onChange={(e) => setShowMissing(e.target.checked)}
              className="h-3 w-3 accent-neutral-800"
            />
            <span>{t('待建双链', 'Missing')}</span>
          </label>

          {/* Zoom controls */}
          <div
            className="flex items-center rounded-[7px] border"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
          >
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.35, Number((z / 1.18).toFixed(2))))}
              className="p-1.5 hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
              title={t('缩小', 'Zoom out')}
            >
              <ZoomOut size={12.5} />
            </button>
            <span className="min-w-[40px] text-center text-[11px] tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.8, Number((z * 1.18).toFixed(2))))}
              className="p-1.5 hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
              title={t('放大', 'Zoom in')}
            >
              <ZoomIn size={12.5} />
            </button>
            <button
              type="button"
              onClick={centerOnFocused}
              className="border-l p-1.5 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              title={t('定位当前节点', 'Focus active node')}
            >
              <LocateFixed size={12.5} />
            </button>
            <button
              type="button"
              onClick={() => {
                resetView()
                setLayoutSeed((n) => n + 1)
              }}
              className="border-l p-1.5 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              title={t('重置视图与布局', 'Reset view & layout')}
            >
              <RotateCcw size={12.5} />
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-[7px] border p-1.5 transition hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
            title={t('关闭图谱 (Esc)', 'Close graph (Esc)')}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {/* Main Interactive Canvas + Floating Node Inspector */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {totalNodes === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center" style={{ color: 'var(--text-tertiary)' }}>
            <Maximize2 size={24} strokeWidth={1.5} />
            <div className="text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t('当前筛选条件下暂无可展示的图谱节点', 'No graph nodes match the current filter')}
            </div>
            <div className="text-[11.5px]">
              {t('在词条正文中使用 [[词条名]] 建立双链后，这里会自动形成知识拓扑网络', 'Link pages with [[wikilinks]] to build the knowledge topology')}
            </div>
          </div>
        ) : (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
            className="h-full w-full cursor-grab select-none active:cursor-grabbing"
            onWheel={handleWheel}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
          >
            <defs>
              <pattern id="hs-wiki-dot-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                <circle cx="1" cy="1" r="0.85" fill="var(--border-default)" opacity="0.55" />
              </pattern>
            </defs>
            <rect x="0" y="0" width={CANVAS_W} height={CANVAS_H} fill="url(#hs-wiki-dot-grid)" />

            <g
              transform={`translate(${CANVAS_W / 2 + pan.x}, ${CANVAS_H / 2 + pan.y}) scale(${zoom}) translate(${-CANVAS_W / 2}, ${-CANVAS_H / 2})`}
            >
              {/* Edges */}
              {computed.edges.map((edge, idx) => {
                const from = nodeById.get(edge.source)
                const to = nodeById.get(edge.target)
                if (!from || !to) return null
                const isDirect =
                  Boolean(highlightId) && (edge.source === highlightId || edge.target === highlightId)
                const dimmed = Boolean(highlightId) && !isDirect
                return (
                  <line
                    key={`${edge.source}->${edge.target}:${idx}`}
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke={isDirect ? 'var(--text-primary)' : 'var(--border-strong)'}
                    strokeWidth={isDirect ? 1.4 / Math.sqrt(zoom) : 0.9 / Math.sqrt(zoom)}
                    strokeOpacity={dimmed ? 0.12 : isDirect ? 0.72 : 0.42}
                  />
                )
              })}

              {/* Nodes */}
              {nodes.map((node) => {
                const isFocused = node.id === focusedId
                const isActivePage = node.id === activeSlug
                const isConflict = node.tags.includes('sync-conflict')
                const isNeighbor = Boolean(highlightNeighbors?.has(node.id))
                const isHighlighted = !highlightId || node.id === highlightId || isNeighbor
                const baseR = Math.max(5, Math.min(10.5, 4.8 + Math.sqrt(node.degree) * 1.45))
                const r = isFocused ? baseR + 1.5 : baseR
                const showLabel =
                  isFocused ||
                  node.id === hoveredId ||
                  isNeighbor ||
                  showAllLabels ||
                  node.degree >= 4

                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    className="cursor-pointer"
                    opacity={isHighlighted ? 1 : 0.18}
                    onPointerDown={(e) => handleNodePointerDown(e, node.id)}
                    onPointerEnter={() => setHoveredId(node.id)}
                    onPointerLeave={() => setHoveredId((cur) => (cur === node.id ? null : cur))}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      if (node.missing && !canWrite) return
                      onOpenNode(node.id, node.missing)
                      onClose()
                    }}
                  >
                    {(isFocused || isConflict) && (
                      <circle
                        r={r + 4}
                        fill="none"
                        stroke={isConflict ? 'var(--danger)' : 'var(--fox)'}
                        strokeWidth={1.2}
                        strokeOpacity={0.55}
                      />
                    )}
                    <circle
                      r={r}
                      fill={
                        node.missing
                          ? 'var(--bg-card)'
                          : isFocused || isActivePage
                            ? 'var(--fox)'
                            : isNeighbor
                              ? 'var(--text-primary)'
                              : 'var(--text-tertiary)'
                      }
                      stroke={
                        isConflict
                          ? 'var(--danger)'
                          : node.missing
                            ? 'var(--text-secondary)'
                            : 'var(--bg-card)'
                      }
                      strokeWidth={node.missing ? 1.3 : 1.5}
                      strokeDasharray={node.missing ? '2.5 1.8' : undefined}
                    />
                    {showLabel && (
                      <text
                        y={r + 12}
                        textAnchor="middle"
                        fontSize={isFocused ? 11 : 10}
                        fontWeight={isFocused ? 600 : 400}
                        fill={
                          isFocused
                            ? 'var(--text-primary)'
                            : node.missing
                              ? 'var(--text-tertiary)'
                              : 'var(--text-secondary)'
                        }
                      >
                        {node.title.length > 22 ? `${node.title.slice(0, 21)}…` : node.title}
                      </text>
                    )}
                  </g>
                )
              })}
            </g>
          </svg>
        )}

        {/* Bottom-left minimal legend */}
        <div
          className="pointer-events-none absolute bottom-3 left-4 flex items-center gap-3 rounded-[8px] border px-2.5 py-1.5 text-[11px]"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)', color: 'var(--text-tertiary)' }}
        >
          <span>{t('滚轮缩放 · 拖动画布平移 · 拖动节点调整 · 双击打开词条', 'Wheel to zoom · Drag canvas to pan · Drag node · Double-click to open')}</span>
        </div>

        {/* Right Floating Selected Node Inspector */}
        {selectedNode && (
          <aside
            className="absolute right-4 top-4 flex max-h-[calc(100%-32px)] w-[272px] flex-col overflow-hidden rounded-[11px] border shadow-sm"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card)' }}
          >
            <div className="border-b px-3.5 py-3" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {selectedNode.title}
                  </div>
                  <div className="font-mono-code mt-0.5 truncate text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    {selectedNode.id}.md
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setFocusedId(null)}
                  className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  <X size={12.5} />
                </button>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                <span>{selectedNode.degree} {t('条关联', 'links')}</span>
                {selectedNode.missing && (
                  <span
                    className="rounded border border-dashed px-1.5 py-0.2"
                    style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                  >
                    {t('待建词条', 'Missing page')}
                  </span>
                )}
                {selectedNode.tags.includes('sync-conflict') && (
                  <span
                    className="inline-flex items-center gap-1 rounded border px-1.5 py-0.2"
                    style={{ borderColor: 'var(--danger-border)', color: 'var(--danger)' }}
                  >
                    <AlertTriangle size={10} />
                    <span>{t('同步冲突副本', 'Sync conflict')}</span>
                  </span>
                )}
              </div>

              {selectedNode.tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {selectedNode.tags.map((tg) => (
                    <button
                      key={tg}
                      type="button"
                      onClick={() => setSelectedTag((cur) => (cur === tg ? null : tg))}
                      className="rounded-full border px-1.5 py-0.2 text-[10px] hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      #{tg}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                disabled={Boolean(selectedNode.missing && !canWrite)}
                title={
                  selectedNode.missing && !canWrite
                    ? t('当前远端设备为只读，无法新建词条', 'Read-only host — cannot create page')
                    : undefined
                }
                onClick={() => {
                  if (selectedNode.missing && !canWrite) return
                  onOpenNode(selectedNode.id, selectedNode.missing)
                  onClose()
                }}
                className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-[7px] px-3 py-1.5 text-[12px] font-medium transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
              >
                {selectedNode.missing ? <FilePlus2 size={13} /> : <FileText size={13} />}
                <span>
                  {selectedNode.missing
                    ? canWrite
                      ? t('新建此词条', 'Create page')
                      : t('只读设备无法新建', 'Read-only (cannot create)')
                    : t('打开词条正文', 'Open page')}
                </span>
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5">
              <div className="mb-1.5 text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                {t('直接相连词条', 'Connected pages')} ({selectedNeighbors.length})
              </div>
              {selectedNeighbors.length === 0 ? (
                <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t('该节点为孤立词条', 'No direct links yet')}
                </div>
              ) : (
                <div className="space-y-1">
                  {selectedNeighbors.map((nb) => (
                    <button
                      key={nb.id}
                      type="button"
                      onClick={() => setFocusedId(nb.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-[6px] px-2 py-1 text-left text-[11.5px] transition hover:bg-[var(--bg-hover)]"
                      style={{ color: nb.missing ? 'var(--text-tertiary)' : 'var(--text-primary)' }}
                    >
                      <span className="truncate">{nb.title}</span>
                      <span className="shrink-0 text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                        {nb.missing ? t('待建', 'new') : nb.degree}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}
