/**
 * Pure-TypeScript extensible Infinite Canvas viewport & annotation engine.
 * Designed as a reusable base for right-side visual inspection, image review,
 * pin/callout annotations, and future drawing/connector layers.
 */

export interface CanvasPoint {
  x: number
  y: number
}

export interface CanvasViewport {
  scale: number
  offsetX: number
  offsetY: number
}

export interface CanvasAnnotationPin {
  id: string
  /** Normalized coordinate [0..1] relative to the media box so pins stay anchored across zooms/resizes. */
  nx: number
  ny: number
  note: string
  createdAt: string
}

export interface CanvasLayerDescriptor {
  id: string
  label: string
  order: number
}

export const CANVAS_MIN_SCALE = 0.2
export const CANVAS_MAX_SCALE = 8
export const DEFAULT_CANVAS_VIEWPORT: CanvasViewport = { scale: 1, offsetX: 0, offsetY: 0 }

export function clampCanvasScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1
  return Math.max(CANVAS_MIN_SCALE, Math.min(CANVAS_MAX_SCALE, Number(scale.toFixed(4))))
}

/**
 * Zooms smoothly around a viewport-local anchor point `(anchorX, anchorY)` so the pixel
 * under the user's cursor stays pinned in place during wheel zoom.
 */
export function zoomViewportAtPoint(
  viewport: CanvasViewport,
  nextScaleRaw: number,
  anchorX: number,
  anchorY: number,
  containerWidth: number,
  containerHeight: number,
): CanvasViewport {
  const nextScale = clampCanvasScale(nextScaleRaw)
  if (nextScale === viewport.scale) return viewport
  const cx = containerWidth / 2
  const cy = containerHeight / 2
  const worldX = (anchorX - cx - viewport.offsetX) / viewport.scale
  const worldY = (anchorY - cy - viewport.offsetY) / viewport.scale
  return {
    scale: nextScale,
    offsetX: anchorX - cx - worldX * nextScale,
    offsetY: anchorY - cy - worldY * nextScale,
  }
}

export function panViewportBy(viewport: CanvasViewport, dx: number, dy: number): CanvasViewport {
  return {
    scale: viewport.scale,
    offsetX: viewport.offsetX + dx,
    offsetY: viewport.offsetY + dy,
  }
}

export function screenToWorld(
  viewport: CanvasViewport,
  screenX: number,
  screenY: number,
  containerWidth: number,
  containerHeight: number,
): CanvasPoint {
  return {
    x: (screenX - containerWidth / 2 - viewport.offsetX) / viewport.scale,
    y: (screenY - containerHeight / 2 - viewport.offsetY) / viewport.scale,
  }
}

export function worldToScreen(
  viewport: CanvasViewport,
  worldX: number,
  worldY: number,
  containerWidth: number,
  containerHeight: number,
): CanvasPoint {
  return {
    x: containerWidth / 2 + viewport.offsetX + worldX * viewport.scale,
    y: containerHeight / 2 + viewport.offsetY + worldY * viewport.scale,
  }
}

/**
 * Formats canvas pin annotations into a clean structured quote block ready for the chat composer.
 */
export function formatCanvasAnnotationsQuote(
  imageName: string,
  imageTarget: string,
  pins: readonly CanvasAnnotationPin[],
): string {
  const header = `图片批注：${imageName}${imageTarget && imageTarget !== imageName ? ` (${imageTarget})` : ''}`
  if (pins.length === 0) return header
  const rows = pins.map((pin, idx) => {
    const px = Math.round(pin.nx * 100)
    const py = Math.round(pin.ny * 100)
    return `${idx + 1}. [位置 ${px}%, ${py}%] ${pin.note.trim() || '(标记点)'}`
  })
  return `${header}\n${rows.join('\n')}`
}
