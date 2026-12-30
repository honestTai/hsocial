import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  FilePlus2,
  FileText,
  GripHorizontal,
  LocateFixed,
  Maximize2,
  Network,
  Pause,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useDesktopI18n } from '../../lib/i18n'
import type { WikiGraphData } from '../../types'
import { WikiSelect } from './WikiControls'
import { filterGraphSubgraph } from './graph-layout'
import { WikiLiveGraphCanvas, type WikiLiveGraphHandle } from './WikiLiveGraphCanvas'
import type { LiveGraphNode } from './wiki-graph-sim'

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

/**
 * Full-screen living force-directed knowledge graph modal.
 * Powered by a 60fps HiDPI physics canvas with curved flowing wikilinks,
 * elastic spring dragging, pointer-anchored zoom, and a draggable inspector card.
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
  const [motionPaused, setMotionPaused] = useState(false)

  // Start without harsh spotlight dimming so the full flowing network is legible on open;
  // hover previews neighborhood live, and clicking any node opens its detail card.
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [zoomPct, setZoomPct] = useState(100)
  const [nodesMeta, setNodesMeta] = useState<{
    nodeById: Map<string, LiveGraphNode>
    neighborsById: Map<string, Set<string>>
  }>({ nodeById: new Map(), neighborsById: new Map() })

  // Draggable offset for the floating right node inspector card
  const [inspectorOffset, setInspectorOffset] = useState({ x: 0, y: 0 })
  const cardDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null)

  const graphRef = useRef<WikiLiveGraphHandle | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const prevOpenRef = useRef(false)

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current
    prevOpenRef.current = open
    if (justOpened) {
      setFocusedId(null)
      setInspectorOffset({ x: 0, y: 0 })
    }
  }, [open])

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

  const selectedNode = focusedId ? nodesMeta.nodeById.get(focusedId) ?? null : null
  const selectedNeighbors = useMemo(() => {
    if (!selectedNode) return []
    const ids = nodesMeta.neighborsById.get(selectedNode.id)
    if (!ids) return []
    return [...ids]
      .map((id) => nodesMeta.nodeById.get(id))
      .filter((n): n is LiveGraphNode => Boolean(n))
      .sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title))
  }, [nodesMeta.neighborsById, nodesMeta.nodeById, selectedNode])

  const handleSelectNode = useCallback((slug: string | null) => {
    setFocusedId(slug)
  }, [])

  const handleOpenNode = useCallback(
    (slug: string, missing?: boolean) => {
      if (missing && !canWrite) return
      onOpenNode(slug, missing)
      onClose()
    },
    [canWrite, onClose, onOpenNode],
  )

  const handleZoomChange = useCallback((z: number) => {
    setZoomPct(Math.round(z * 100))
  }, [])

  const handleNodesMetaChange = useCallback(
    (meta: { nodeById: Map<string, LiveGraphNode>; neighborsById: Map<string, Set<string>> }) => {
      setNodesMeta(meta)
    },
    [],
  )

  const handleCardPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    cardDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: inspectorOffset.x,
      origY: inspectorOffset.y,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handleCardPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = cardDragRef.current
    if (!drag) return
    setInspectorOffset({
      x: drag.origX + (e.clientX - drag.startX),
      y: drag.origY + (e.clientY - drag.startY),
    })
  }

  const handleCardPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    cardDragRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  if (!open) return null

  const totalNodes = filtered?.nodes.length ?? 0
  const totalEdges = filtered?.edges.length ?? 0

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
        className="flex min-h-[46px] shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Network size={15} className="shrink-0" style={{ color: 'var(--text-primary)' }} />
          <span className="truncate text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t('知识关系图谱', 'Knowledge Graph')}
          </span>
          <span className="hidden truncate text-[11.5px] sm:inline" style={{ color: 'var(--text-tertiary)' }}>
            · {vaultName} · {totalNodes} {t('节点', 'nodes')} · {totalEdges} {t('连线', 'links')}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Search filter */}
          <div
            className="flex h-[28px] w-[176px] items-center gap-1.5 rounded-[7px] border px-2"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card-soft)' }}
          >
            <Search size={12} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />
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
                className="shrink-0 rounded p-0.5 hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-tertiary)' }}
              >
                <X size={11} />
              </button>
            )}
          </div>

          {/* Tag selector */}
          {tags.length > 0 && (
            <WikiSelect
              size="sm"
              value={selectedTag || ''}
              onChange={(e) => setSelectedTag(e.target.value || null)}
              aria-label={t('按标签筛选图谱', 'Filter graph by tag')}
              wrapperClassName="w-[132px]"
            >
              <option value="">{t('全部标签', 'All tags')}</option>
              {tags.map((tg) => (
                <option key={tg.tag} value={tg.tag}>
                  #{tg.tag} ({tg.count})
                </option>
              ))}
            </WikiSelect>
          )}

          {/* Hop neighborhood filter */}
          <div className="hs-seg inline-flex shrink-0">
            {(['all', 1, 2] as const).map((hop) => (
              <button
                key={String(hop)}
                type="button"
                onClick={() => setHopLimit(hop)}
                className={`hs-seg-btn !h-[24px] !px-2 !text-[11px] ${hopLimit === hop ? 'hs-seg-btn-active' : ''}`}
              >
                {hop === 'all' ? t('全部', 'All') : hop === 1 ? t('1 跳', '1-hop') : t('2 跳', '2-hop')}
              </button>
            ))}
          </div>

          {/* Show missing toggle */}
          <label
            className="inline-flex h-[28px] shrink-0 cursor-pointer select-none items-center gap-1.5 whitespace-nowrap rounded-[7px] border px-2 text-[11px]"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            <input
              type="checkbox"
              checked={showMissing}
              onChange={(e) => setShowMissing(e.target.checked)}
              className="h-3 w-3 shrink-0 accent-[var(--fill-ink)]"
            />
            <span>{t('待建双链', 'Missing')}</span>
          </label>

          {/* Zoom & camera controls */}
          <div
            className="flex h-[28px] shrink-0 items-center rounded-[7px] border"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
          >
            <button
              type="button"
              onClick={() => graphRef.current?.zoomBy(1 / 1.2)}
              className="inline-flex h-full items-center px-1.5 hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
              title={t('缩小', 'Zoom out')}
            >
              <ZoomOut size={12.5} />
            </button>
            <span className="min-w-[40px] text-center text-[11px] tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
              {zoomPct}%
            </span>
            <button
              type="button"
              onClick={() => graphRef.current?.zoomBy(1.2)}
              className="inline-flex h-full items-center px-1.5 hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
              title={t('放大', 'Zoom in')}
            >
              <ZoomIn size={12.5} />
            </button>
            <button
              type="button"
              onClick={() => graphRef.current?.focusNode(focusedId || activeSlug)}
              className="inline-flex h-full items-center border-l px-1.5 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              title={t('定位当前节点', 'Focus active node')}
            >
              <LocateFixed size={12.5} />
            </button>
            <button
              type="button"
              onClick={() => {
                setLayoutSeed((n) => n + 1)
                graphRef.current?.fitView()
              }}
              className="inline-flex h-full items-center border-l px-1.5 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              title={t('重新布局并适配视野', 'Re-layout & fit view')}
            >
              <RotateCcw size={12.5} />
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px] border transition hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
            title={t('关闭图谱 (Esc)', 'Close graph (Esc)')}
            aria-label={t('关闭图谱 (Esc)', 'Close graph (Esc)')}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {/* Main Living 60fps Canvas + Floating Controls */}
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
          <WikiLiveGraphCanvas
            ref={graphRef}
            graph={filtered}
            activeSlug={activeSlug}
            focusedId={focusedId}
            paused={motionPaused}
            rightInset={selectedNode ? 290 : 0}
            layoutSeed={layoutSeed}
            onSelectNode={handleSelectNode}
            onOpenNode={handleOpenNode}
            onZoomChange={handleZoomChange}
            onNodesMetaChange={handleNodesMetaChange}
          />
        )}

        {/* Bottom-left minimal kinetic controls & restrained legend */}
        <div
          className="absolute bottom-3.5 left-4 flex flex-wrap items-center gap-2 rounded-[9px] border px-2.5 py-1.5 text-[11px] backdrop-blur-sm"
          style={{
            borderColor: 'var(--border-subtle)',
            background: 'color-mix(in srgb, var(--bg-card) 90%, transparent)',
            color: 'var(--text-tertiary)',
            boxShadow: 'var(--shadow-card)',
          }}
        >
          <button
            type="button"
            onClick={() => setMotionPaused((v) => !v)}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-[6px] border px-2 py-0.5 text-[11px] font-medium transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: 'var(--border-default)',
              color: motionPaused ? 'var(--text-tertiary)' : 'var(--text-primary)',
              background: 'var(--bg-card)',
            }}
            title={motionPaused ? t('恢复流动动画', 'Resume live motion') : t('暂停流动动画', 'Pause live motion')}
          >
            {motionPaused ? <Play size={10.5} /> : <Pause size={10.5} />}
            <span>{motionPaused ? t('已暂停', 'Paused') : t('流动中', 'Live')}</span>
          </button>

          <button
            type="button"
            onClick={() => graphRef.current?.rebloom()}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-[6px] border px-2 py-0.5 text-[11px] font-medium transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
              background: 'var(--bg-card)',
            }}
            title={t('重新触发布局弹性舒展动画', 'Trigger organic spring bloom')}
          >
            <Sparkles size={10.5} />
            <span>{t('舒展', 'Bloom')}</span>
          </button>

          <span className="h-3 w-px" style={{ background: 'var(--border-subtle)' }} />

          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full" style={{ background: 'var(--fox)' }} />
            <span>{t('当前词条', 'Active')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full border border-dashed" style={{ borderColor: 'var(--text-tertiary)' }} />
            <span>{t('待建双链', 'Missing')}</span>
          </span>
          <span className="hidden whitespace-nowrap md:inline">
            · {t('拖动节点可带动整网弹性流动 · 双击打开词条', 'Drag any node to ripple the network · Double-click to open')}
          </span>
        </div>

        {/* Right Floating Selected Node Inspector (draggable by header!) */}
        {selectedNode && (
          <aside
            className="absolute right-4 top-4 flex max-h-[calc(100%-32px)] w-[276px] flex-col overflow-hidden rounded-[11px] border"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-card)',
              boxShadow: 'var(--shadow-card-hover)',
              transform: `translate3d(${inspectorOffset.x}px, ${inspectorOffset.y}px, 0)`,
            }}
          >
            <div
              className="cursor-grab border-b px-3.5 py-3 active:cursor-grabbing"
              style={{ borderColor: 'var(--border-subtle)' }}
              onPointerDown={handleCardPointerDown}
              onPointerMove={handleCardPointerMove}
              onPointerUp={handleCardPointerUp}
              onPointerCancel={handleCardPointerUp}
            >
              <div className="mb-1.5 flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                  <GripHorizontal size={11} />
                  <span>{t('词条节点', 'Node')}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setFocusedId(null)}
                  className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-tertiary)' }}
                  aria-label={t('取消选中节点', 'Deselect node')}
                >
                  <X size={12.5} />
                </button>
              </div>
              <div className="min-w-0">
                <div className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {selectedNode.title}
                </div>
                <div className="font-mono-code mt-0.5 truncate text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                  {selectedNode.id}.md
                </div>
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
                onClick={() => handleOpenNode(selectedNode.id, selectedNode.missing)}
                className="mt-3 inline-flex h-[30px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[7px] px-3 text-[12px] font-medium transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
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
                      onClick={() => {
                        setFocusedId(nb.id)
                        graphRef.current?.focusNode(nb.id)
                      }}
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
