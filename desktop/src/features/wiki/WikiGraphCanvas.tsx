import { memo, useMemo } from 'react'
import { useDesktopI18n } from '../../lib/i18n'
import type { WikiGraphData } from '../../types'
import { WikiLiveGraphCanvas } from './WikiLiveGraphCanvas'

interface WikiGraphCanvasProps {
  graph: WikiGraphData | null
  activeSlug: string | null
  onSelectNode: (slug: string, missing?: boolean) => void
}

/**
 * Embedded living force-directed neighborhood preview for the Wiki right inspector.
 * Automatically resizes and reflows smoothly when the user drags the right panel wider.
 */
export const WikiGraphCanvas = memo(function WikiGraphCanvas({
  graph,
  activeSlug,
  onSelectNode,
}: WikiGraphCanvasProps) {
  const { t } = useDesktopI18n()

  // Cap compact preview to active node + direct neighbors + top hubs (max 32 nodes) for readability
  const compactGraph = useMemo<WikiGraphData | null>(() => {
    if (!graph || graph.nodes.length === 0) return null
    if (graph.nodes.length <= 32) return graph
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]))
    const activeNeighbors = new Set<string>()
    if (activeSlug) {
      for (const e of graph.edges) {
        if (e.source === activeSlug) activeNeighbors.add(e.target)
        if (e.target === activeSlug) activeNeighbors.add(e.source)
      }
    }
    const picked: typeof graph.nodes = []
    const pickedIds = new Set<string>()
    const add = (id: string) => {
      if (pickedIds.has(id) || picked.length >= 32) return
      const node = nodeById.get(id)
      if (!node) return
      pickedIds.add(id)
      picked.push(node)
    }
    if (activeSlug) {
      add(activeSlug)
      for (const id of activeNeighbors) add(id)
    }
    const rest = [...graph.nodes].sort((a, b) => b.degree - a.degree)
    for (const n of rest) add(n.id)
    return {
      vaultId: graph.vaultId,
      nodes: picked,
      edges: graph.edges.filter((e) => pickedIds.has(e.source) && pickedIds.has(e.target)),
    }
  }, [activeSlug, graph])

  if (!compactGraph || compactGraph.nodes.length === 0) {
    return (
      <div
        className="flex h-[220px] items-center justify-center rounded-[10px] border border-dashed px-4 text-center text-[11.5px]"
        style={{ borderColor: 'var(--border-default)', color: 'var(--text-tertiary)' }}
      >
        {t('使用 [[页面名]] 建立双链后显示图谱', 'Add [[wikilinks]] to visualize connections')}
      </div>
    )
  }

  return (
    <div
      className="flex min-h-[260px] flex-1 flex-col overflow-hidden rounded-[10px] border"
      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
    >
      <div className="min-h-[230px] flex-1">
        <WikiLiveGraphCanvas
          graph={compactGraph}
          activeSlug={activeSlug}
          compact
          onOpenNode={(slug, missing) => onSelectNode(slug, missing)}
        />
      </div>
      <div
        className="flex shrink-0 items-center justify-between border-t px-2.5 py-1.5 text-[10.5px]"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)', background: 'var(--bg-card-soft)' }}
      >
        <span>
          {t(
            `${graph?.nodes.length ?? 0} 节点 · ${graph?.edges.length ?? 0} 链接`,
            `${graph?.nodes.length ?? 0} nodes · ${graph?.edges.length ?? 0} links`,
          )}
        </span>
        <span>{t('拖动节点 · 点击打开', 'Drag node · Click to open')}</span>
      </div>
    </div>
  )
})
