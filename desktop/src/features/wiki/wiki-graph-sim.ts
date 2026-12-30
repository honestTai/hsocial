import type { WikiGraphData, WikiGraphEdge, WikiGraphNode } from '../../types'

export interface LiveGraphNode extends WikiGraphNode {
  x: number
  y: number
  vx: number
  vy: number
  /** Pinned world coordinates while user is dragging this node. */
  fx: number | null
  fy: number | null
  /** Display radius in world px derived from degree. */
  radius: number
  /** Deterministic phase for subtle living ambient drift. */
  phase: number
  /** Deterministic cluster index (-1 for untagged/missing). */
  clusterIdx: number
  /** Smoothly interpolated visual focus intensity [0..1]. */
  highlight: number
  /** Smoothly interpolated hover pop scale [0..1]. */
  hoverMix: number
}

export interface LiveGraphEdge extends WikiGraphEdge {
  /** Signed curvature ratio (0 = straight, +/-0.14 = gentle organic arc). */
  curvature: number
  /** Whether reverse edge exists in the graph. */
  bidirectional: boolean
  /** Deterministic particle phase offset [0..1]. */
  flowOffset: number
  /** Particle traversal speed in cycles/sec. */
  flowSpeed: number
}

export interface LiveGraphSimulation {
  nodes: LiveGraphNode[]
  edges: LiveGraphEdge[]
  nodeById: Map<string, LiveGraphNode>
  neighborsById: Map<string, Set<string>>
  alpha: number
  alphaTarget: number
  alphaDecay: number
  linkDistance: number
  repulsion: number
  gravity: number
  /** Monotonic elapsed simulation time in seconds (drives ambient drift & edge flow). */
  time: number
}

export interface GraphCamera {
  x: number
  y: number
  zoom: number
}

export interface BezierCurveGeometry {
  sx: number
  sy: number
  cx: number
  cy: number
  tx: number
  ty: number
  length: number
}

const LIGHT_CLUSTER_TONES = [
  '#18181b', // studio ink
  '#3f3f46', // deep graphite
  '#52525b', // neutral slate
  '#475569', // cool architectural slate
  '#57534e', // warm stone ink
  '#334155', // steel charcoal
] as const

const DARK_CLUSTER_TONES = [
  '#e4e4e7',
  '#d4d4d8',
  '#a1a1aa',
  '#94a3b8',
  '#cbd5e1',
  '#a8a29e',
] as const

function hashStr(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function pickClusterTone(clusterIdx: number, isDark: boolean): string | null {
  if (clusterIdx < 0) return null
  const palette = isDark ? DARK_CLUSTER_TONES : LIGHT_CLUSTER_TONES
  return palette[clusterIdx % palette.length]
}

export function computeNodeRadius(degree: number, missing?: boolean): number {
  if (missing) return 5.4
  return Math.max(5.8, Math.min(13.5, 5.6 + Math.sqrt(Math.max(0, degree)) * 1.95))
}

/**
 * Builds a live force-directed simulation centered around world origin (0, 0).
 * Starts slightly contracted when `bloom` is enabled so nodes visibly blossom
 * into an organic equilibrium with real spring momentum on open or reset.
 */
export function createLiveGraphSim(
  graph: WikiGraphData | null,
  options: {
    activeSlug?: string | null
    compact?: boolean
    bloom?: boolean
    seed?: number
    previousNodes?: Map<string, { x: number; y: number; vx: number; vy: number }>
  } = {},
): LiveGraphSimulation {
  if (!graph || graph.nodes.length === 0) {
    return {
      nodes: [],
      edges: [],
      nodeById: new Map(),
      neighborsById: new Map(),
      alpha: 0,
      alphaTarget: 0,
      alphaDecay: 0.024,
      linkDistance: options.compact ? 76 : 128,
      repulsion: options.compact ? 1900 : 5400,
      gravity: 0.036,
      time: 0,
    }
  }

  const count = graph.nodes.length
  const compact = Boolean(options.compact)
  const seed = options.seed ?? 0
  const bloom = options.bloom !== false

  const sorted = [...graph.nodes].sort((a, b) => {
    if (a.id === options.activeSlug) return -1
    if (b.id === options.activeSlug) return 1
    return b.degree - a.degree || a.id.localeCompare(b.id)
  })

  const linkDistance = compact
    ? Math.max(78, Math.min(118, 122 - Math.sqrt(count) * 4.5))
    : count <= 18
      ? 215
      : count <= 50
        ? 170
        : 128

  const repulsion = compact
    ? linkDistance * linkDistance * 1.15
    : linkDistance * linkDistance * (count <= 24 ? 1.85 : 1.35)

  const goldenAngle = Math.PI * (3 - Math.sqrt(5))
  const initialSpread = (bloom ? 0.34 : 0.95) * linkDistance * Math.sqrt(Math.max(1, count) * 0.72)

  const nodes: LiveGraphNode[] = sorted.map((n, i) => {
    const prev = options.previousNodes?.get(n.id)
    const h = hashStr(`${n.id}:${seed}`)
    const angle = i * goldenAngle + ((h % 360) / 360 - 0.5) * 0.25 + seed * 0.7
    const r = i === 0 && count > 1 ? (bloom ? 4 : 0) : initialSpread * Math.sqrt((i + 0.6) / count)
    const primaryTag = n.tags.find((tg) => tg !== 'sync-conflict')
    const clusterIdx = n.missing || !primaryTag ? -1 : hashStr(primaryTag.toLowerCase()) % LIGHT_CLUSTER_TONES.length

    return {
      ...n,
      x: prev ? prev.x : Math.cos(angle) * r,
      y: prev ? prev.y : Math.sin(angle) * r,
      vx: prev ? prev.vx * 0.3 : bloom ? Math.cos(angle) * 1.4 : 0,
      vy: prev ? prev.vy * 0.3 : bloom ? Math.sin(angle) * 1.4 : 0,
      fx: null,
      fy: null,
      radius: computeNodeRadius(n.degree, n.missing),
      phase: ((h % 628) / 100),
      clusterIdx,
      highlight: 0,
      hoverMix: 0,
    }
  })

  const nodeById = new Map<string, LiveGraphNode>()
  const neighborsById = new Map<string, Set<string>>()
  for (const n of nodes) {
    nodeById.set(n.id, n)
    neighborsById.set(n.id, new Set())
  }

  const validRawEdges = graph.edges.filter((e) => e.source !== e.target && nodeById.has(e.source) && nodeById.has(e.target))
  const edgePairSet = new Set(validRawEdges.map((e) => `${e.source}\0${e.target}`))
  const edges: LiveGraphEdge[] = validRawEdges.map((e) => {
    neighborsById.get(e.source)?.add(e.target)
    neighborsById.get(e.target)?.add(e.source)
    const bidirectional = edgePairSet.has(`${e.target}\0${e.source}`)
    const h = hashStr(`${e.source}->${e.target}`)
    const sign = bidirectional ? 1 : h % 2 === 0 ? 1 : -1
    const curvature = bidirectional ? 0.125 : sign * (0.045 + ((h % 4) * 0.011))
    return {
      ...e,
      curvature,
      bidirectional,
      flowOffset: (h % 1000) / 1000,
      flowSpeed: 0.14 + ((h >>> 8) % 90) / 1000, // 0.14–0.23 cycles/s
    }
  })

  const sim: LiveGraphSimulation = {
    nodes,
    edges,
    nodeById,
    neighborsById,
    alpha: bloom ? 1.0 : 0.35,
    alphaTarget: 0,
    alphaDecay: compact ? 0.026 : 0.018,
    linkDistance,
    repulsion,
    gravity: compact ? 0.026 : 0.014,
    time: 0,
  }

  // Run a brief warm-up so nodes don't start piled on top of each other,
  // while retaining lively residual alpha so the opening bloom is smooth & organic.
  const warmupSteps = bloom ? 28 : 110
  for (let i = 0; i < warmupSteps; i++) {
    stepLiveGraphSim(sim, 1 / 60, { advanceTime: false })
  }
  if (bloom) {
    // Re-energize slightly so the user sees a lush ~1.2s outward settle on open
    sim.alpha = Math.max(sim.alpha, 0.78)
  }

  return sim
}

/**
 * Advances the live force-directed simulation by one frame (`dt` in seconds).
 * Uses spatial hashing above 90 nodes so large graphs stay silky at 60fps.
 */
export function stepLiveGraphSim(
  sim: LiveGraphSimulation,
  dt: number,
  options: { advanceTime?: boolean; paused?: boolean } = {},
): void {
  const clampedDt = Math.min(Math.max(dt, 0.004), 0.04)
  if (options.advanceTime !== false && !options.paused) {
    sim.time += clampedDt
  }

  const count = sim.nodes.length
  if (count === 0) return

  // Cool alpha exponentially toward alphaTarget
  sim.alpha += (sim.alphaTarget - sim.alpha) * Math.min(1, sim.alphaDecay * (clampedDt * 60))
  if (sim.alpha < 0.002 && sim.alphaTarget === 0) {
    sim.alpha = 0
    return
  }

  const alpha = sim.alpha
  const nodes = sim.nodes
  const edges = sim.edges
  const k = sim.linkDistance
  const repulsion = sim.repulsion
  const minCollisionGap = k * 0.48
  const useGrid = count > 90
  const cutoff = Math.max(k * 3.4, 340)
  const cutoffSq = cutoff * cutoff

  // 1. Pairwise Coulomb repulsion + soft collision separation
  if (useGrid) {
    const cellSize = cutoff
    const cells = new Map<number, number[]>()
    const cellKey = (gx: number, gy: number) => ((gx + 2048) << 12) ^ (gy + 2048)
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
            applyRepulsion(a, nodes[j], repulsion, cutoffSq, minCollisionGap, alpha)
          }
        }
      }
    }
  } else {
    for (let i = 0; i < count; i++) {
      const a = nodes[i]
      for (let j = i + 1; j < count; j++) {
        applyRepulsion(a, nodes[j], repulsion, cutoffSq, minCollisionGap, alpha)
      }
    }
  }

  // 2. Elastic Hooke spring attraction along wikilink edges
  const springK = 0.044
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]
    const a = sim.nodeById.get(e.source)
    const b = sim.nodeById.get(e.target)
    if (!a || !b) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const dist = Math.hypot(dx, dy) || 0.01
    const targetDist = k + (a.radius + b.radius) * 1.15
    const force = (dist - targetDist) * springK * alpha
    const fx = (dx / dist) * force
    const fy = (dy / dist) * force
    if (a.fx === null) {
      a.vx += fx
      a.vy += fy
    }
    if (b.fx === null) {
      b.vx -= fx
      b.vy -= fy
    }
  }

  // 3. Centering gravity + velocity integration with silky damping
  const damping = 0.84
  const maxStep = 28
  for (let i = 0; i < count; i++) {
    const n = nodes[i]
    if (n.fx !== null && n.fy !== null) {
      n.vx = (n.fx - n.x) * 0.45
      n.vy = (n.fy - n.y) * 0.45
      n.x = n.fx
      n.y = n.fy
      continue
    }
    // Hubs gravitate slightly closer to center than leaf nodes
    const hubPull = sim.gravity * (1 + Math.min(n.degree, 8) * 0.06) * alpha
    n.vx = (n.vx - n.x * hubPull) * damping
    n.vy = (n.vy - n.y * hubPull) * damping
    const mag = Math.hypot(n.vx, n.vy)
    if (mag > maxStep) {
      n.vx = (n.vx / mag) * maxStep
      n.vy = (n.vy / mag) * maxStep
    }
    n.x += n.vx
    n.y += n.vy
  }
}

function applyRepulsion(
  a: LiveGraphNode,
  b: LiveGraphNode,
  repulsion: number,
  cutoffSq: number,
  minGap: number,
  alpha: number,
): void {
  let dx = a.x - b.x
  let dy = a.y - b.y
  let distSq = dx * dx + dy * dy
  if (distSq > cutoffSq) return
  if (distSq < 0.01) {
    dx = (a.phase - b.phase || 0.37) * 0.5
    dy = 0.41
    distSq = dx * dx + dy * dy
  }
  const dist = Math.sqrt(distSq)
  let force = Math.min(repulsion / (distSq + 120), 22) * alpha
  const minDist = a.radius + b.radius + minGap
  if (dist < minDist) {
    force += ((minDist - dist) / minDist) * 3.6 * alpha
  }
  const fx = (dx / dist) * force
  const fy = (dy / dist) * force
  if (a.fx === null) {
    a.vx += fx
    a.vy += fy
  }
  if (b.fx === null) {
    b.vx -= fx
    b.vy -= fy
  }
}

/**
 * Returns subtle living float offset for a node at `time` (seconds).
 * Applied strictly at render time so physics velocities stay calm and accurate.
 */
export function getNodeAmbientOffset(
  node: Pick<LiveGraphNode, 'phase' | 'fx'>,
  time: number,
  amplitude: number,
  freeze: boolean,
): { dx: number; dy: number } {
  if (freeze || node.fx !== null || amplitude <= 0) return { dx: 0, dy: 0 }
  return {
    dx: Math.sin(time * 0.85 + node.phase) * amplitude,
    dy: Math.cos(time * 0.68 + node.phase * 1.37) * amplitude,
  }
}

/**
 * Computes a gentle quadratic Bezier edge trimmed cleanly to node perimeters
 * so lines never poke inside hollow/dashed nodes.
 */
export function computeCurvedEdgeGeometry(
  x1: number,
  y1: number,
  r1: number,
  x2: number,
  y2: number,
  r2: number,
  curvature: number,
): BezierCurveGeometry | null {
  const dx = x2 - x1
  const dy = y2 - y1
  const length = Math.hypot(dx, dy)
  if (length < r1 + r2 + 6) return null

  const ux = dx / length
  const uy = dy / length
  // Perpendicular unit normal
  const nx = -uy
  const ny = ux
  const bend = Math.min(44, length * curvature)

  const midX = (x1 + x2) * 0.5 + nx * bend
  const midY = (y1 + y2) * 0.5 + ny * bend

  // Trim along tangent toward control point for crisp radial connection
  const sdx = midX - x1
  const sdy = midY - y1
  const slen = Math.hypot(sdx, sdy) || 1
  const tdx = midX - x2
  const tdy = midY - y2
  const tlen = Math.hypot(tdx, tdy) || 1

  const startGap = r1 + 3.5
  const endGap = r2 + 4.5

  return {
    sx: x1 + (sdx / slen) * startGap,
    sy: y1 + (sdy / slen) * startGap,
    cx: midX,
    cy: midY,
    tx: x2 + (tdx / tlen) * endGap,
    ty: y2 + (tdy / tlen) * endGap,
    length,
  }
}

/** Evaluates position and unit tangent along a quadratic Bezier at `t` in [0, 1]. */
export function sampleQuadraticBezier(
  curve: BezierCurveGeometry,
  t: number,
): { x: number; y: number; tx: number; ty: number } {
  const u = 1 - t
  const x = u * u * curve.sx + 2 * u * t * curve.cx + t * t * curve.tx
  const y = u * u * curve.sy + 2 * u * t * curve.cy + t * t * curve.ty
  const ddx = 2 * u * (curve.cx - curve.sx) + 2 * t * (curve.tx - curve.cx)
  const ddy = 2 * u * (curve.cy - curve.sy) + 2 * t * (curve.ty - curve.cy)
  const mag = Math.hypot(ddx, ddy) || 1
  return { x, y, tx: ddx / mag, ty: ddy / mag }
}

/**
 * Computes a well-framed camera `{ x, y, zoom }` fitting all nodes inside
 * `(viewportW, viewportH)` with optional right-side inset for a floating inspector.
 */
export function computeGraphFitTransform(
  nodes: ReadonlyArray<Pick<LiveGraphNode, 'x' | 'y' | 'radius'>>,
  viewportW: number,
  viewportH: number,
  options: { padding?: number; rightInset?: number; minZoom?: number; maxZoom?: number } = {},
): GraphCamera {
  if (nodes.length === 0 || viewportW <= 0 || viewportH <= 0) {
    return { x: 0, y: 0, zoom: 1 }
  }
  const pad = options.padding ?? 72
  const rightInset = options.rightInset ?? 0
  const minZoom = options.minZoom ?? 0.35
  const maxZoom = options.maxZoom ?? 1.45

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const n of nodes) {
    const r = n.radius + 26
    if (n.x - r < minX) minX = n.x - r
    if (n.x + r > maxX) maxX = n.x + r
    if (n.y - r < minY) minY = n.y - r
    if (n.y + r > maxY) maxY = n.y + r
  }

  const graphW = Math.max(120, maxX - minX)
  const graphH = Math.max(100, maxY - minY)
  const availW = Math.max(140, viewportW - rightInset - pad * 2)
  const availH = Math.max(120, viewportH - pad * 2)
  const zoom = Math.max(minZoom, Math.min(maxZoom, Math.min(availW / graphW, availH / graphH)))
  const cx = (minX + maxX) * 0.5
  const cy = (minY + maxY) * 0.5

  // Shift center slightly left when right floating inspector is open
  const screenShiftX = -rightInset * 0.5
  return {
    x: -cx * zoom + screenShiftX,
    y: -cy * zoom,
    zoom,
  }
}
