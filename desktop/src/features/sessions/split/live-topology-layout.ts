import type { LiveTopologyDeviceGroup, LiveTopologyEdge, LiveTopologyNode, LiveTopologySnapshot } from './live-topology-model.ts'

export type Point2D = { x: number; y: number }
export type Offset2D = { dx: number; dy: number }
export type Rect2D = Point2D & { width: number; height: number }

export const CARD_W = 328
export const CARD_H = 158
export const WAITING_CARD_H = 188
export const HEADER_H = 44
export const PAD_X = 14
export const PAD_Y = 14
export const CARD_GAP = 14
export const FLAT_COL_GAP = 14
export const COLUMN_GAP = 48
export const DEVICE_GAP_X = 96
export const DEVICE_GAP_Y = 24
export const WORLD_MARGIN = 24

export interface NodeBaseLayout {
  key: string
  hostId: string
  node: LiveTopologyNode
  relX: number
  relY: number
  width: number
  height: number
}

export interface DeviceBaseLayout {
  hostId: string
  device: LiveTopologyDeviceGroup
  baseX: number
  baseY: number
  baseWidth: number
  baseHeight: number
  nodes: NodeBaseLayout[]
}

export interface BaseTopologyLayout {
  devices: DeviceBaseLayout[]
  nodes: NodeBaseLayout[]
}

export interface ResolvedNodeGeometry extends Rect2D {
  key: string
  hostId: string
  node: LiveTopologyNode
}

export interface ResolvedDeviceGeometry extends Rect2D {
  hostId: string
  device: LiveTopologyDeviceGroup
  nodes: ResolvedNodeGeometry[]
}

export interface ResolvedTopologyGeometry {
  devices: ResolvedDeviceGeometry[]
  nodes: ResolvedNodeGeometry[]
  nodeByKey: ReadonlyMap<string, ResolvedNodeGeometry>
  worldBounds: Rect2D
}

export interface RoutedEdgePath {
  id: string
  edge: LiveTopologyEdge
  d: string
  labelX: number
  labelY: number
  fromPort: Point2D
  toPort: Point2D
}

function measureDevice(device: LiveTopologyDeviceGroup): DeviceBaseLayout {
  const local = new Map(device.nodes.map(n => [n.key, n]))
  const flatCols = device.hasLocalHierarchy
    ? 3
    : device.nodes.length >= 7
      ? 3
      : device.nodes.length >= 4
        ? 2
        : 1
  const colGap = device.hasLocalHierarchy ? COLUMN_GAP : FLAT_COL_GAP
  const tops = Array<number>(flatCols).fill(HEADER_H + PAD_Y)
  let lastColumn = 0

  const nodes = device.nodes.map(node => {
    let column = 0
    if (device.hasLocalHierarchy) {
      let parent = node.parentKey
      // Deeper generations share the third column. The bound also handles cyclic summaries.
      while (parent && local.has(parent) && column < 2) {
        column++
        parent = local.get(parent)!.parentKey
      }
    } else if (flatCols > 1) {
      // Balance flat multi-session devices into landscape columns so auto-fit stays crisp & readable.
      for (let c = 1; c < flatCols; c++) {
        if (tops[c] < tops[column]) column = c
      }
    }
    lastColumn = Math.max(lastColumn, column)
    const height = node.status === 'waiting' ? WAITING_CARD_H : CARD_H
    const relX = PAD_X + column * (CARD_W + colGap)
    const relY = tops[column]
    tops[column] += height + CARD_GAP
    return { key: node.key, hostId: device.hostId, node, relX, relY, width: CARD_W, height }
  })

  const maxBottom = nodes.length > 0 ? Math.max(...tops) - CARD_GAP : HEADER_H + PAD_Y
  return {
    hostId: device.hostId,
    device,
    nodes,
    baseX: 0,
    baseY: 0,
    baseWidth: 2 * PAD_X + CARD_W + lastColumn * (CARD_W + colGap),
    baseHeight: maxBottom + PAD_Y,
  }
}

export function layoutLiveTopology(snapshot: LiveTopologySnapshot): BaseTopologyLayout {
  const devices = snapshot.devices.map(measureDevice)
  const local = devices.find(d => d.hostId === 'local')
  const remote = devices.filter(d => d !== local)
  const count = remote.length <= 3 ? 1 : Math.ceil(Math.sqrt(remote.length))
  const widths = Array<number>(count).fill(0)
  remote.forEach((d, i) => { widths[i % count] = Math.max(widths[i % count], d.baseWidth) })
  const left = local ? local.baseWidth + DEVICE_GAP_X : 0
  let top = 0
  for (let i = 0; i < remote.length; i += count) {
    let x = left
    let rowHeight = 0
    remote.slice(i, i + count).forEach((d, col) => {
      d.baseX = x
      d.baseY = top
      x += widths[col] + DEVICE_GAP_X
      rowHeight = Math.max(rowHeight, d.baseHeight)
    })
    top += rowHeight + DEVICE_GAP_Y
  }
  return { devices, nodes: devices.flatMap(d => d.nodes) }
}

function bounds(rects: readonly Rect2D[], padX: number, padY: number, header = 0): Rect2D {
  if (!rects.length) return { x: 0, y: 0, width: 0, height: 0 }
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const rect of rects) {
    left = Math.min(left, rect.x)
    top = Math.min(top, rect.y)
    right = Math.max(right, rect.x + rect.width)
    bottom = Math.max(bottom, rect.y + rect.height)
  }
  return {
    x: left - padX, y: top - padY - header,
    width: right - left + 2 * padX, height: bottom - top + 2 * padY + header,
  }
}

const zero = { dx: 0, dy: 0 }

export function resolveTopologyGeometry(
  base: BaseTopologyLayout,
  deviceOffsets: Readonly<Record<string, Offset2D>>,
  nodeOffsets: Readonly<Record<string, Offset2D>>,
): ResolvedTopologyGeometry {
  const devices = base.devices.map(d => {
    const offset = deviceOffsets[d.hostId] ?? zero
    const x = d.baseX + offset.dx
    const y = d.baseY + offset.dy
    // Resolve all cards against the original origin. The moving frame never feeds back into drag math.
    const nodes = d.nodes.map(({ key, hostId, node, relX, relY, width, height }) => {
      const drag = nodeOffsets[key] ?? zero
      return { key, hostId, node, width, height, x: x + relX + drag.dx, y: y + relY + drag.dy }
    })
    if (nodes.length === 1) {
      const drag = nodeOffsets[nodes[0].key] ?? zero
      return {
        hostId: d.hostId, device: d.device, nodes, x: x + drag.dx, y: y + drag.dy,
        width: d.baseWidth, height: d.baseHeight,
      }
    }
    const frame = bounds(nodes, PAD_X, PAD_Y, HEADER_H)
    frame.width = Math.max(CARD_W + 2 * PAD_X, frame.width)
    frame.height = Math.max(HEADER_H + CARD_H + 2 * PAD_Y, frame.height)
    return { ...frame, hostId: d.hostId, device: d.device, nodes }
  })
  const nodes = devices.flatMap(d => d.nodes)
  return {
    devices, nodes, nodeByKey: new Map(nodes.map(n => [n.key, n])),
    worldBounds: bounds(devices, WORLD_MARGIN, WORLD_MARGIN),
  }
}

/**
 * Evaluate a horizontal symmetric cubic Bezier `M x0 y0 C midX y0, midX y1, x1 y1`
 * at the curve point whose X matches `targetX` so cross-device labels stay centered
 * inside the open inter-device channel rather than overlapping sibling cards.
 */
function sampleHorizontalCurveAtX(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  targetX: number,
): Point2D {
  const span = x1 - x0
  if (Math.abs(span) < 1) return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }
  const ratio = (targetX - x0) / span
  if (ratio <= 0.04 || ratio >= 0.96) return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }
  // For symmetric control points at midX = (x0 + x1) / 2, normalized x(t) = 1.5t - 1.5t^2 + t^3 (monotonic on [0,1]).
  let lo = 0.04
  let hi = 0.96
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2
    const val = 1.5 * mid - 1.5 * mid * mid + mid * mid * mid
    if (val < ratio) lo = mid
    else hi = mid
  }
  const t = (lo + hi) / 2
  const xt = 1.5 * t - 1.5 * t * t + t * t * t
  const yt = 3 * t * t - 2 * t * t * t
  return {
    x: x0 + span * xt,
    y: y0 + (y1 - y0) * yt,
  }
}

export function computeTopologyEdges(edges: readonly LiveTopologyEdge[], geometry: ResolvedTopologyGeometry): RoutedEdgePath[] {
  const deviceByHost = new Map(geometry.devices.map(d => [d.hostId, d]))
  const paths: RoutedEdgePath[] = []
  for (const edge of edges) {
    const a = geometry.nodeByKey.get(edge.fromKey)
    const b = geometry.nodeByKey.get(edge.toKey)
    if (!a || !b || a === b) continue
    const ax = a.x + a.width / 2, ay = a.y + a.height / 2
    const bx = b.x + b.width / 2, by = b.y + b.height / 2
    const dx = bx - ax, dy = by - ay
    // Prefer facing side ports across columns, including long links to a lower device.
    const horizontal = Math.abs(dx) >= (a.width + b.width) / 2 ||
      (Math.abs(dy) < (a.height + b.height) / 2 && Math.abs(dx) >= Math.abs(dy))
    const sx = horizontal ? (dx >= 0 ? 1 : -1) : 0
    const sy = horizontal ? 0 : (dy >= 0 ? 1 : -1)
    const fromPort = { x: ax + sx * a.width / 2, y: ay + sy * a.height / 2 }
    const toPort = { x: bx - sx * b.width / 2, y: by - sy * b.height / 2 }
    const midX = (fromPort.x + toPort.x) / 2
    const midY = (fromPort.y + toPort.y) / 2
    const controls = horizontal ? `${midX} ${fromPort.y} ${midX} ${toPort.y}`
      : `${fromPort.x} ${midY} ${toPort.x} ${midY}`
    const d = `M ${fromPort.x} ${fromPort.y} C ${controls} ${toPort.x} ${toPort.y}`

    let labelX = midX
    let labelY = midY
    if (horizontal && edge.kind === 'cross_device') {
      const devA = deviceByHost.get(a.hostId)
      const devB = deviceByHost.get(b.hostId)
      if (devA && devB) {
        const leftDev = devA.x <= devB.x ? devA : devB
        const rightDev = leftDev === devA ? devB : devA
        if (leftDev.x + leftDev.width < rightDev.x) {
          const gutterX = (leftDev.x + leftDev.width + rightDev.x) / 2
          const pt = sampleHorizontalCurveAtX(fromPort.x, fromPort.y, toPort.x, toPort.y, gutterX)
          labelX = pt.x
          labelY = pt.y
        }
      }
    }

    paths.push({ id: edge.id, edge, d, labelX, labelY, fromPort, toPort })
  }
  return paths
}

/** Screen coordinates are world * scale + translation, including negative world origins. */
export function computeFitViewport(
  worldBounds: Rect2D, viewportWidth: number, viewportHeight: number,
  opts: { minScale?: number; maxScale?: number; padding?: number } = {},
): { scale: number; x: number; y: number } {
  const { x, y, width, height } = worldBounds
  const { minScale = 0.01, maxScale = 1, padding = 0 } = opts
  const fit = Math.min((viewportWidth - 2 * padding) / Math.max(1, width), (viewportHeight - 2 * padding) / Math.max(1, height))
  const scale = Math.min(maxScale, Math.max(minScale, fit))
  return { scale, x: viewportWidth / 2 - (x + width / 2) * scale, y: viewportHeight / 2 - (y + height / 2) * scale }
}
