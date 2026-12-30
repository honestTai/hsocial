import type { WikiGraphData, WikiGraphEdge, WikiGraphNode } from '../../types'

export interface PositionedGraphNode extends WikiGraphNode {
  x: number
  y: number
  vx: number
  vy: number
}

export interface ForceGraphLayout {
  width: number
  height: number
  nodes: PositionedGraphNode[]
  edges: WikiGraphEdge[]
  neighborsById: Map<string, Set<string>>
}

export interface GraphFilterOptions {
  query?: string
  tag?: string | null
  showMissing?: boolean
  focusSlug?: string | null
  hopLimit?: 'all' | 1 | 2
}

/**
 * Filters a Wiki graph by missing-node toggle, tag, text search, and optional
 * k-hop BFS neighborhood around `focusSlug`, preserving edges between visible nodes.
 */
export function filterGraphSubgraph(
  graph: WikiGraphData | null,
  options: GraphFilterOptions = {},
): WikiGraphData | null {
  if (!graph) return null
  const showMissing = options.showMissing !== false
  const tag = options.tag?.trim() || null
  const q = (options.query || '').trim().toLowerCase()
  const hopLimit = options.hopLimit ?? 'all'

  const baseNodes = graph.nodes.filter((n) => (showMissing ? true : !n.missing))
  const baseIds = new Set(baseNodes.map((n) => n.id))
  const baseEdges = graph.edges.filter((e) => baseIds.has(e.source) && baseIds.has(e.target))

  const adj = new Map<string, Set<string>>()
  for (const n of baseNodes) adj.set(n.id, new Set())
  for (const e of baseEdges) {
    adj.get(e.source)?.add(e.target)
    adj.get(e.target)?.add(e.source)
  }

  let allowedIds = new Set<string>(baseIds)

  if (hopLimit !== 'all' && options.focusSlug && baseIds.has(options.focusSlug)) {
    const visited = new Set<string>([options.focusSlug])
    let frontier = [options.focusSlug]
    for (let depth = 0; depth < hopLimit; depth++) {
      const next: string[] = []
      for (const cur of frontier) {
        for (const nb of adj.get(cur) || []) {
          if (!visited.has(nb)) {
            visited.add(nb)
            next.push(nb)
          }
        }
      }
      frontier = next
      if (frontier.length === 0) break
    }
    allowedIds = visited
  }

  if (tag) {
    const matched = new Set<string>()
    for (const n of baseNodes) {
      if (!allowedIds.has(n.id)) continue
      if (n.tags.includes(tag)) matched.add(n.id)
    }
    allowedIds = matched
  }

  if (q) {
    const matched = new Set<string>()
    for (const n of baseNodes) {
      if (!allowedIds.has(n.id)) continue
      const hit =
        n.title.toLowerCase().includes(q) ||
        n.id.toLowerCase().includes(q) ||
        n.tags.some((tg) => tg.toLowerCase().includes(q))
      if (hit) matched.add(n.id)
    }
    // Keep 1-hop neighbors of matched nodes so graph context stays legible
    const expanded = new Set<string>(matched)
    for (const id of matched) {
      for (const nb of adj.get(id) || []) {
        if (allowedIds.has(nb)) expanded.add(nb)
      }
    }
    allowedIds = expanded
  }

  const nodes = baseNodes.filter((n) => allowedIds.has(n.id))
  const edges = baseEdges.filter((e) => allowedIds.has(e.source) && allowedIds.has(e.target))
  return { vaultId: graph.vaultId, nodes, edges }
}

function hashString(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * Deterministic force-directed layout engine (golden-angle spiral seed + damped
 * Coulomb repulsion + Hooke spring attraction + gentle centering gravity).
 * Pure TypeScript, zero DOM dependency, smooth and repeatable across renders.
 */
export function computeForceGraphLayout(
  graph: WikiGraphData | null,
  options: { width?: number; height?: number; iterations?: number; activeSlug?: string | null } = {},
): ForceGraphLayout {
  const width = options.width ?? 960
  const height = options.height ?? 620
  const cx = width / 2
  const cy = height / 2

  if (!graph || graph.nodes.length === 0) {
    return { width, height, nodes: [], edges: [], neighborsById: new Map() }
  }

  const sorted = [...graph.nodes].sort((a, b) => {
    if (a.id === options.activeSlug) return -1
    if (b.id === options.activeSlug) return 1
    return b.degree - a.degree || a.id.localeCompare(b.id)
  })

  const count = sorted.length
  const goldenAngle = Math.PI * (3 - Math.sqrt(5))
  const spread = Math.min(width, height) * 0.34

  const nodes: PositionedGraphNode[] = sorted.map((node, i) => {
    if (i === 0 && count > 1) {
      return { ...node, x: cx, y: cy, vx: 0, vy: 0 }
    }
    const r = count <= 1 ? 0 : spread * Math.sqrt((i + 0.5) / count)
    const jitter = ((hashString(node.id) % 100) / 100 - 0.5) * 0.14
    const angle = i * goldenAngle + jitter
    return {
      ...node,
      x: cx + Math.cos(angle) * r,
      y: cy + Math.sin(angle) * r,
      vx: 0,
      vy: 0,
    }
  })

  const nodeIndex = new Map<string, number>()
  const neighborsById = new Map<string, Set<string>>()
  nodes.forEach((n, idx) => {
    nodeIndex.set(n.id, idx)
    neighborsById.set(n.id, new Set())
  })

  const edges = graph.edges.filter((e) => nodeIndex.has(e.source) && nodeIndex.has(e.target))
  for (const e of edges) {
    neighborsById.get(e.source)?.add(e.target)
    neighborsById.get(e.target)?.add(e.source)
  }

  const iterations = options.iterations ?? (count > 300 ? 45 : count > 120 ? 68 : count > 45 ? 105 : 135)
  const area = width * height
  const k = Math.max(46, Math.min(130, Math.sqrt(area / Math.max(count, 1)) * 0.72))
  const repulsion = k * k * 0.85
  const springStrength = 0.048
  const gravity = 0.022
  const damping = 0.82
  const pad = 44
  const useGrid = count > 80
  const cutoffDist = Math.max(k * 2.6, 150)
  const cutoffSq = cutoffDist * cutoffDist

  for (let step = 0; step < iterations; step++) {
    const temp = 1 - step / (iterations + 8)
    const maxDisp = Math.max(2, 24 * temp)

    if (useGrid) {
      // Spatial hash grid reduces large-graph (1k-2k nodes) repulsion from O(N^2) to near-linear.
      const cellSize = cutoffDist
      const cells = new Map<number, number[]>()
      const cellKey = (gx: number, gy: number) => ((gx + 1024) << 12) ^ (gy + 1024)
      for (let i = 0; i < count; i++) {
        const gx = Math.floor(nodes[i].x / cellSize)
        const gy = Math.floor(nodes[i].y / cellSize)
        const key = cellKey(gx, gy)
        let bucket = cells.get(key)
        if (!bucket) {
          bucket = []
          cells.set(key, bucket)
        }
        bucket.push(i)
      }
      for (let i = 0; i < count; i++) {
        const a = nodes[i]
        const gx = Math.floor(a.x / cellSize)
        const gy = Math.floor(a.y / cellSize)
        for (let ox = -1; ox <= 1; ox++) {
          for (let oy = -1; oy <= 1; oy++) {
            const bucket = cells.get(cellKey(gx + ox, gy + oy))
            if (!bucket) continue
            for (let bi = 0; bi < bucket.length; bi++) {
              const j = bucket[bi]
              if (j <= i) continue
              const b = nodes[j]
              const dx = a.x - b.x
              const dy = a.y - b.y
              const distSq = dx * dx + dy * dy + 0.01
              if (distSq > cutoffSq) continue
              const dist = Math.sqrt(distSq)
              const force = Math.min(repulsion / distSq, 14)
              const fx = (dx / dist) * force
              const fy = (dy / dist) * force
              a.vx += fx
              a.vy += fy
              b.vx -= fx
              b.vy -= fy
            }
          }
        }
      }
    } else {
      for (let i = 0; i < count; i++) {
        const a = nodes[i]
        for (let j = i + 1; j < count; j++) {
          const b = nodes[j]
          const dx = a.x - b.x
          const dy = a.y - b.y
          const distSq = dx * dx + dy * dy + 0.01
          if (distSq > 260_000) continue
          const dist = Math.sqrt(distSq)
          const force = Math.min(repulsion / distSq, 14)
          const fx = (dx / dist) * force
          const fy = (dy / dist) * force
          a.vx += fx
          a.vy += fy
          b.vx -= fx
          b.vy -= fy
        }
      }
    }

    // Spring attraction along edges
    for (const e of edges) {
      const ai = nodeIndex.get(e.source)
      const bi = nodeIndex.get(e.target)
      if (ai === undefined || bi === undefined) continue
      const a = nodes[ai]
      const b = nodes[bi]
      const dx = b.x - a.x
      const dy = b.y - a.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.01
      const delta = dist - k
      const force = delta * springStrength
      const fx = (dx / dist) * force
      const fy = (dy / dist) * force
      a.vx += fx
      a.vy += fy
      b.vx -= fx
      b.vy -= fy
    }

    // Gentle center pull & bounded integration
    for (let i = 0; i < count; i++) {
      const n = nodes[i]
      n.vx = (n.vx + (cx - n.x) * gravity) * damping
      n.vy = (n.vy + (cy - n.y) * gravity) * damping
      const mag = Math.sqrt(n.vx * n.vx + n.vy * n.vy)
      if (mag > maxDisp) {
        n.vx = (n.vx / mag) * maxDisp
        n.vy = (n.vy / mag) * maxDisp
      }
      n.x = Math.max(pad, Math.min(width - pad, n.x + n.vx))
      n.y = Math.max(pad, Math.min(height - pad, n.y + n.vy))
    }
  }

  for (const n of nodes) {
    n.vx = 0
    n.vy = 0
  }

  return { width, height, nodes, edges, neighborsById }
}

/**
 * Relaxes immediate neighbors softly when the user drags a single node,
 * keeping connected springs responsive without re-running a full layout.
 */
export function relaxDraggedGraph(
  nodes: PositionedGraphNode[],
  edges: WikiGraphEdge[],
  draggedId: string,
  target: { x: number; y: number },
  bounds: { width: number; height: number },
): PositionedGraphNode[] {
  const pad = 28
  const next = nodes.map((n) =>
    n.id === draggedId
      ? {
          ...n,
          x: Math.max(pad, Math.min(bounds.width - pad, target.x)),
          y: Math.max(pad, Math.min(bounds.height - pad, target.y)),
        }
      : { ...n },
  )
  const byId = new Map(next.map((n) => [n.id, n]))
  const dragged = byId.get(draggedId)
  if (!dragged) return next

  const restLen = 92
  for (const e of edges) {
    const otherId = e.source === draggedId ? e.target : e.target === draggedId ? e.source : null
    if (!otherId) continue
    const other = byId.get(otherId)
    if (!other) continue
    const dx = dragged.x - other.x
    const dy = dragged.y - other.y
    const dist = Math.sqrt(dx * dx + dy * dy) || 0.01
    if (dist > restLen * 1.45) {
      const pull = Math.min((dist - restLen) * 0.08, 12)
      other.x = Math.max(pad, Math.min(bounds.width - pad, other.x + (dx / dist) * pull))
      other.y = Math.max(pad, Math.min(bounds.height - pad, other.y + (dy / dist) * pull))
    }
  }
  return next
}
