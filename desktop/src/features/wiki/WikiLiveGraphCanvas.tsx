import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import type { WikiGraphData } from '../../types'
import {
  computeCurvedEdgeGeometry,
  computeGraphFitTransform,
  createLiveGraphSim,
  getNodeAmbientOffset,
  pickClusterTone,
  sampleQuadraticBezier,
  stepLiveGraphSim,
  type GraphCamera,
  type LiveGraphNode,
  type LiveGraphSimulation,
} from './wiki-graph-sim'

export interface WikiLiveGraphHandle {
  zoomBy: (factor: number) => void
  fitView: () => void
  focusNode: (slug: string | null) => void
  rebloom: () => void
}

interface WikiLiveGraphCanvasProps {
  graph: WikiGraphData | null
  activeSlug: string | null
  focusedId?: string | null
  /** Compact mode is used in the right sidebar inspector; full mode in the full-screen modal. */
  compact?: boolean
  /** When true, freezes ambient drift and edge particle flow (physics drag still works). */
  paused?: boolean
  /** Right-side inset in px (e.g. when a floating inspector card sits on the right). */
  rightInset?: number
  /** Incrementing re-seeds and re-blooms the force layout. */
  layoutSeed?: number
  onSelectNode?: (slug: string | null) => void
  onOpenNode?: (slug: string, missing?: boolean) => void
  onZoomChange?: (zoom: number) => void
  onNodesMetaChange?: (meta: {
    nodeById: Map<string, LiveGraphNode>
    neighborsById: Map<string, Set<string>>
  }) => void
  className?: string
}

interface CanvasThemeTokens {
  isDark: boolean
  bgApp: string
  bgCard: string
  textPrimary: string
  textSecondary: string
  textTertiary: string
  borderDefault: string
  borderStrong: string
  fox: string
  danger: string
}

function readThemeTokens(): CanvasThemeTokens {
  if (typeof window === 'undefined') {
    return {
      isDark: false,
      bgApp: '#ffffff',
      bgCard: '#ffffff',
      textPrimary: '#161618',
      textSecondary: '#52525b',
      textTertiary: '#71717a',
      borderDefault: 'rgba(0,0,0,0.1)',
      borderStrong: 'rgba(0,0,0,0.18)',
      fox: '#f2581b',
      danger: '#dc2626',
    }
  }
  const el = document.documentElement
  const cs = getComputedStyle(el)
  const pick = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback
  const isDark = el.getAttribute('data-theme') === 'dark'
  return {
    isDark,
    bgApp: pick('--bg-app', isDark ? '#131316' : '#ffffff'),
    bgCard: pick('--bg-card', isDark ? '#18181d' : '#ffffff'),
    textPrimary: pick('--text-primary', isDark ? '#ececef' : '#161618'),
    textSecondary: pick('--text-secondary', isDark ? '#a6a6ae' : '#52525b'),
    textTertiary: pick('--text-tertiary', isDark ? '#84848d' : '#71717a'),
    borderDefault: pick('--border-default', isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)'),
    borderStrong: pick('--border-strong', isDark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.18)'),
    fox: pick('--fox', isDark ? '#f96b32' : '#f2581b'),
    danger: pick('--danger', isDark ? '#f87171' : '#dc2626'),
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rad, y)
  ctx.arcTo(x + w, y, x + w, y + h, rad)
  ctx.arcTo(x + w, y + h, x, y + h, rad)
  ctx.arcTo(x, y + h, x, y, rad)
  ctx.arcTo(x, y, x + w, y, rad)
  ctx.closePath()
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  tx: number,
  ty: number,
  size: number,
  color: string,
  alpha: number,
) {
  const angle = Math.atan2(ty, tx)
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x - Math.cos(angle - 0.42) * size, y - Math.sin(angle - 0.42) * size)
  ctx.lineTo(x - Math.cos(angle + 0.42) * size, y - Math.sin(angle + 0.42) * size)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

/**
 * 60fps HiDPI interactive force-directed knowledge graph canvas.
 * Features organic opening bloom, real-time elastic spring dragging, curved
 * Bezier wikilinks with flowing directional comet particles, zero-collision
 * typography, and smooth pointer-anchored zoom & pan.
 */
export const WikiLiveGraphCanvas = forwardRef<WikiLiveGraphHandle, WikiLiveGraphCanvasProps>(
  function WikiLiveGraphCanvas(
    {
      graph,
      activeSlug,
      focusedId = null,
      compact = false,
      paused = false,
      rightInset = 0,
      layoutSeed = 0,
      onSelectNode,
      onOpenNode,
      onZoomChange,
      onNodesMetaChange,
      className = '',
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null)
    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    const simRef = useRef<LiveGraphSimulation>(createLiveGraphSim(null, { compact }))
    const themeRef = useRef<CanvasThemeTokens>(readThemeTokens())
    const sizeRef = useRef({ w: compact ? 240 : 1080, h: compact ? 230 : 640, dpr: 1 })
    const cameraRef = useRef<GraphCamera>({ x: 0, y: 0, zoom: 1 })
    const targetCameraRef = useRef<GraphCamera>({ x: 0, y: 0, zoom: 1 })
    const lastReportedZoomRef = useRef<number>(1)
    const hoveredIdRef = useRef<string | null>(null)
    const activeSlugRef = useRef<string | null>(activeSlug)
    const focusedIdRef = useRef<string | null>(focusedId)
    const pausedRef = useRef<boolean>(paused)
    const rightInsetRef = useRef<number>(rightInset)
    const compactRef = useRef<boolean>(compact)
    const reducedMotionRef = useRef<boolean>(
      typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    )
    const lastClickRef = useRef<{ id: string; at: number } | null>(null)
    const autoFitPendingRef = useRef<boolean>(true)
    const dragRef = useRef<
      | { kind: 'pan'; startX: number; startY: number; origCamX: number; origCamY: number; moved: boolean }
      | { kind: 'node'; id: string; startX: number; startY: number; moved: boolean }
      | null
    >(null)

    const callbacksRef = useRef({ onSelectNode, onOpenNode, onZoomChange, onNodesMetaChange })
    callbacksRef.current = { onSelectNode, onOpenNode, onZoomChange, onNodesMetaChange }

    activeSlugRef.current = activeSlug
    focusedIdRef.current = focusedId
    pausedRef.current = paused
    rightInsetRef.current = rightInset
    compactRef.current = compact

    const screenToWorld = (sx: number, sy: number) => {
      const { w, h } = sizeRef.current
      const cam = cameraRef.current
      return {
        x: (sx - w / 2 - cam.x) / cam.zoom,
        y: (sy - h / 2 - cam.y) / cam.zoom,
      }
    }

    const worldToScreen = (wx: number, wy: number) => {
      const { w, h } = sizeRef.current
      const cam = cameraRef.current
      return {
        x: wx * cam.zoom + w / 2 + cam.x,
        y: wy * cam.zoom + h / 2 + cam.y,
      }
    }

    const fitCameraToGraph = (immediate = false) => {
      const { w, h } = sizeRef.current
      const sim = simRef.current
      if (sim.nodes.length === 0 || w < 20 || h < 20) return
      const fit = computeGraphFitTransform(sim.nodes, w, h, {
        padding: compactRef.current ? 26 : 84,
        rightInset: compactRef.current ? 0 : rightInsetRef.current,
        minZoom: compactRef.current ? 0.28 : 0.35,
        maxZoom: compactRef.current ? 1.45 : 1.75,
      })
      targetCameraRef.current = fit
      if (immediate) cameraRef.current = { ...fit }
    }

    useImperativeHandle(
      ref,
      () => ({
        zoomBy(factor: number) {
          const cur = targetCameraRef.current
          const nextZoom = Math.max(0.32, Math.min(3.0, cur.zoom * factor))
          const ratio = nextZoom / cur.zoom
          targetCameraRef.current = {
            x: cur.x * ratio,
            y: cur.y * ratio,
            zoom: nextZoom,
          }
        },
        fitView() {
          fitCameraToGraph(false)
        },
        focusNode(slug: string | null) {
          if (!slug) {
            fitCameraToGraph(false)
            return
          }
          const node = simRef.current.nodeById.get(slug)
          if (!node) {
            fitCameraToGraph(false)
            return
          }
          const nextZoom = Math.max(targetCameraRef.current.zoom, compactRef.current ? 1.15 : 1.25)
          const shiftX = compactRef.current ? 0 : -rightInsetRef.current * 0.45
          targetCameraRef.current = {
            x: -node.x * nextZoom + shiftX,
            y: -node.y * nextZoom,
            zoom: nextZoom,
          }
        },
        rebloom() {
          const sim = simRef.current
          if (sim.nodes.length === 0) return
          for (const n of sim.nodes) {
            n.x *= 0.45
            n.y *= 0.45
            const angle = Math.atan2(n.y, n.x) + n.phase * 0.25
            n.vx = Math.cos(angle) * 2.4
            n.vy = Math.sin(angle) * 2.4
          }
          sim.alpha = 1.0
          autoFitPendingRef.current = true
        },
      }),
      [],
    )

    // Rebuild simulation whenever filtered graph or seed changes
    useEffect(() => {
      const prevMap = new Map<string, { x: number; y: number; vx: number; vy: number }>()
      if (layoutSeed === 0 && simRef.current.nodes.length > 0) {
        for (const n of simRef.current.nodes) {
          prevMap.set(n.id, { x: n.x, y: n.y, vx: n.vx, vy: n.vy })
        }
      }
      const nextSim = createLiveGraphSim(graph, {
        activeSlug: activeSlugRef.current,
        compact,
        bloom: true,
        seed: layoutSeed,
        previousNodes: prevMap.size > 0 && layoutSeed === 0 ? prevMap : undefined,
      })
      simRef.current = nextSim
      autoFitPendingRef.current = true
      callbacksRef.current.onNodesMetaChange?.({
        nodeById: nextSim.nodeById,
        neighborsById: nextSim.neighborsById,
      })
    }, [compact, graph, layoutSeed])

    // Watch theme changes so canvas palette updates immediately on Light <-> Dark switch
    useEffect(() => {
      themeRef.current = readThemeTokens()
      const observer = new MutationObserver(() => {
        themeRef.current = readThemeTokens()
      })
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'class'],
      })
      return () => observer.disconnect()
    }, [])

    // ResizeObserver for crisp HiDPI rendering (and fluid response when dragging right inspector!)
    useEffect(() => {
      const container = containerRef.current
      const canvas = canvasRef.current
      if (!container || !canvas) return

      const updateSize = () => {
        const rect = container.getBoundingClientRect()
        const w = Math.max(1, Math.round(rect.width))
        const h = Math.max(1, Math.round(rect.height))
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
        sizeRef.current = { w, h, dpr }
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
        if (autoFitPendingRef.current || compactRef.current) {
          fitCameraToGraph(compactRef.current && simRef.current.alpha < 0.05)
        }
      }

      updateSize()
      const ro = new ResizeObserver(updateSize)
      ro.observe(container)
      return () => ro.disconnect()
    }, [])

    // Main 60fps physics & flowing canvas animation loop
    useEffect(() => {
      let rafId = 0
      let prevTs = performance.now()
      let fitFrameCountdown = 34

      const frame = (ts: number) => {
        rafId = window.requestAnimationFrame(frame)
        const dt = Math.min((ts - prevTs) / 1000, 0.05)
        prevTs = ts

        const sim = simRef.current
        const freezeAmbient = pausedRef.current || reducedMotionRef.current
        stepLiveGraphSim(sim, dt, { paused: freezeAmbient })

        // Auto-fit once initial bloom settles nicely so the spacious constellation fills the viewport
        if (autoFitPendingRef.current && sim.nodes.length > 0) {
          if (fitFrameCountdown > 0 && sim.alpha > 0.22) {
            fitFrameCountdown--
            if (fitFrameCountdown === 26) fitCameraToGraph(false)
          } else {
            fitCameraToGraph(false)
            autoFitPendingRef.current = false
            fitFrameCountdown = 34
          }
        }

        // Smooth camera interpolation
        const cam = cameraRef.current
        const tgt = targetCameraRef.current
        const camLerp = Math.min(1, dt * 11)
        cam.x += (tgt.x - cam.x) * camLerp
        cam.y += (tgt.y - cam.y) * camLerp
        cam.zoom += (tgt.zoom - cam.zoom) * camLerp

        if (Math.abs(cam.zoom - lastReportedZoomRef.current) > 0.015) {
          lastReportedZoomRef.current = cam.zoom
          callbacksRef.current.onZoomChange?.(cam.zoom)
        }

        const canvas = canvasRef.current
        if (!canvas) return
        const ctx = canvas.getContext('2d')
        if (!ctx) return

        const { w, h, dpr } = sizeRef.current
        const theme = themeRef.current
        const isCompact = compactRef.current
        const hoveredId = hoveredIdRef.current
        const activeId = activeSlugRef.current
        const focusedNodeId = focusedIdRef.current

        // Only aggressively spotlight-dim on active hover or explicit user click (NOT initial open!)
        const spotlightId = hoveredId ?? (isCompact ? null : focusedNodeId)
        const spotlightNeighbors = spotlightId ? sim.neighborsById.get(spotlightId) ?? new Set<string>() : null
        const activeNeighbors = activeId ? sim.neighborsById.get(activeId) ?? new Set<string>() : null

        // Smoothly interpolate node hover & highlight transitions
        const mixLerp = Math.min(1, dt * 12)
        const ambientAmp = freezeAmbient ? 0 : isCompact ? 1.15 : 2.1
        const renderPos = new Map<string, { x: number; y: number }>()

        const draggedNodeId = dragRef.current?.kind === 'node' ? dragRef.current.id : null
        for (let i = 0; i < sim.nodes.length; i++) {
          const n = sim.nodes[i]
          const isHover = n.id === hoveredId
          const isSpot =
            !spotlightId || n.id === spotlightId || Boolean(spotlightNeighbors?.has(n.id))
          n.hoverMix += ((isHover ? 1 : 0) - n.hoverMix) * mixLerp
          n.highlight += ((isSpot ? 1 : 0) - n.highlight) * mixLerp

          const freezeNode = freezeAmbient || isHover || n.id === draggedNodeId
          const off = getNodeAmbientOffset(n, sim.time, ambientAmp, freezeNode)
          renderPos.set(n.id, { x: n.x + off.dx, y: n.y + off.dy })
        }

        ctx.save()
        ctx.scale(dpr, dpr)

        // ── Layer 0: Studio Surface + World-anchored Dot Grid ────────────────
        ctx.fillStyle = isCompact ? theme.bgCard : theme.bgApp
        ctx.fillRect(0, 0, w, h)

        const gridSpacing = (isCompact ? 20 : 26) * cam.zoom
        if (gridSpacing >= 9) {
          const ox = ((w / 2 + cam.x) % gridSpacing + gridSpacing) % gridSpacing
          const oy = ((h / 2 + cam.y) % gridSpacing + gridSpacing) % gridSpacing
          ctx.fillStyle = theme.isDark ? 'rgba(255,255,255,0.065)' : 'rgba(15,23,42,0.075)'
          const dotR = Math.min(1.15, Math.max(0.65, 0.85 * Math.sqrt(cam.zoom)))
          for (let gx = ox; gx < w; gx += gridSpacing) {
            for (let gy = oy; gy < h; gy += gridSpacing) {
              ctx.beginPath()
              ctx.arc(gx, gy, dotR, 0, Math.PI * 2)
              ctx.fill()
            }
          }
        }

        // Apply world transform for edges, particles, and nodes
        ctx.save()
        ctx.translate(w / 2 + cam.x, h / 2 + cam.y)
        ctx.scale(cam.zoom, cam.zoom)

        const invSqrtZoom = 1 / Math.sqrt(Math.max(0.4, cam.zoom))
        const allowParticles = !freezeAmbient && sim.edges.length <= 260

        // ── Layer 1 & 2: Curved Bezier Edges + Flowing Directional Pulses ───
        for (let i = 0; i < sim.edges.length; i++) {
          const e = sim.edges[i]
          const a = sim.nodeById.get(e.source)
          const b = sim.nodeById.get(e.target)
          if (!a || !b) continue
          const pa = renderPos.get(a.id)
          const pb = renderPos.get(b.id)
          if (!pa || !pb) continue

          const curve = computeCurvedEdgeGeometry(
            pa.x,
            pa.y,
            a.radius + a.hoverMix * 2,
            pb.x,
            pb.y,
            b.radius + b.hoverMix * 2,
            e.curvature,
          )
          if (!curve) continue

          const isSpotEdge = Boolean(spotlightId) && (e.source === spotlightId || e.target === spotlightId)
          const isOutgoingSpot = Boolean(spotlightId) && e.source === spotlightId
          const isActiveEdge = !spotlightId && Boolean(activeId) && (e.source === activeId || e.target === activeId)
          const dimmed = Boolean(spotlightId) && !isSpotEdge

          let strokeColor: string
          let strokeAlpha: number
          let strokeWidth: number

          if (isSpotEdge) {
            strokeColor = isOutgoingSpot ? theme.fox : theme.textPrimary
            strokeAlpha = isOutgoingSpot ? 0.78 : 0.56
            strokeWidth = (isOutgoingSpot ? 1.65 : 1.35) * invSqrtZoom
          } else if (isActiveEdge) {
            strokeColor = theme.fox
            strokeAlpha = 0.34
            strokeWidth = 1.2 * invSqrtZoom
          } else if (dimmed) {
            strokeColor = theme.borderStrong
            strokeAlpha = theme.isDark ? 0.13 : 0.14
            strokeWidth = 0.85 * invSqrtZoom
          } else {
            strokeColor = theme.isDark ? 'rgba(166,166,174,0.34)' : 'rgba(82,82,91,0.22)'
            strokeAlpha = 1
            strokeWidth = 1.05 * invSqrtZoom
          }

          ctx.save()
          ctx.beginPath()
          ctx.moveTo(curve.sx, curve.sy)
          ctx.quadraticCurveTo(curve.cx, curve.cy, curve.tx, curve.ty)
          ctx.strokeStyle = strokeColor
          ctx.globalAlpha = strokeAlpha
          ctx.lineWidth = strokeWidth
          ctx.lineCap = 'round'
          if (a.missing || b.missing) {
            ctx.setLineDash([4 * invSqrtZoom, 3.5 * invSqrtZoom])
          }
          ctx.stroke()
          ctx.restore()

          // Subtle directional arrowhead on active hover/focus spotlight only (keeps resting graph ultra-clean)
          if (isSpotEdge && curve.length > 42) {
            const endPt = sampleQuadraticBezier(curve, 0.985)
            drawArrowHead(
              ctx,
              endPt.x,
              endPt.y,
              endPt.tx,
              endPt.ty,
              (isCompact ? 4.2 : 5.2) * invSqrtZoom,
              strokeColor,
              0.84,
            )
          }

          // Flowing silky comet particles gliding along curves ("流动起来")
          if (allowParticles && !dimmed && curve.length > 28) {
            const isEmphasized = isSpotEdge || isActiveEdge
            const particleCount = isSpotEdge ? 2 : 1
            const speedMul = isSpotEdge ? 1.55 : isActiveEdge ? 1.12 : 0.78
            const particleColor =
              isOutgoingSpot || isActiveEdge
                ? theme.fox
                : isSpotEdge
                  ? theme.textPrimary
                  : theme.isDark
                    ? '#a1a1aa'
                    : '#71717a'

            for (let p = 0; p < particleCount; p++) {
              const t = (sim.time * e.flowSpeed * speedMul + e.flowOffset + p / particleCount) % 1
              const fadeEdge = Math.sin(t * Math.PI) // smooth fade in at source, fade out at target
              if (fadeEdge <= 0.05) continue

              // Short glowing comet tail sampled along the exact quadratic Bezier
              const tailSpan = isSpotEdge ? 0.14 : isActiveEdge ? 0.11 : 0.08
              const tailStart = Math.max(0, t - tailSpan)
              const steps = 5
              ctx.save()
              ctx.strokeStyle = particleColor
              ctx.lineCap = 'round'
              for (let s = 0; s < steps; s++) {
                const t0 = tailStart + ((t - tailStart) * s) / steps
                const t1 = tailStart + ((t - tailStart) * (s + 1)) / steps
                const p0 = sampleQuadraticBezier(curve, t0)
                const p1 = sampleQuadraticBezier(curve, t1)
                const frac = (s + 1) / steps
                ctx.beginPath()
                ctx.moveTo(p0.x, p0.y)
                ctx.lineTo(p1.x, p1.y)
                ctx.lineWidth = (isSpotEdge ? 2.0 : isActiveEdge ? 1.6 : 1.2) * frac * invSqrtZoom
                ctx.globalAlpha = fadeEdge * frac * (isSpotEdge ? 0.68 : isActiveEdge ? 0.5 : 0.26)
                ctx.stroke()
              }

              // Crisp bright particle head
              const head = sampleQuadraticBezier(curve, t)
              const headR = (isSpotEdge ? 2.3 : isActiveEdge ? 1.9 : 1.4) * invSqrtZoom
              if (isEmphasized) {
                ctx.beginPath()
                ctx.arc(head.x, head.y, headR * 2.2, 0, Math.PI * 2)
                ctx.fillStyle = particleColor
                ctx.globalAlpha = fadeEdge * (isSpotEdge ? 0.24 : 0.16)
                ctx.fill()
              }
              ctx.beginPath()
              ctx.arc(head.x, head.y, headR, 0, Math.PI * 2)
              ctx.fillStyle = particleColor
              ctx.globalAlpha = fadeEdge * (isSpotEdge ? 0.92 : isActiveEdge ? 0.8 : 0.48)
              ctx.fill()
              ctx.restore()
            }
          }
        }

        // ── Layer 3: Studio Tactile Nodes + Active Breathing Ripple ──────────
        for (let i = 0; i < sim.nodes.length; i++) {
          const n = sim.nodes[i]
          const pos = renderPos.get(n.id)
          if (!pos) continue

          const isActive = n.id === activeId
          const isFocused = n.id === focusedNodeId
          const isHovered = n.id === hoveredId
          const isConflict = n.tags.includes('sync-conflict')
          const isNeighborOfActive = Boolean(activeNeighbors?.has(n.id))
          const dimmed = Boolean(spotlightId) && n.highlight < 0.5
          const nodeAlpha = spotlightId ? 0.28 + n.highlight * 0.72 : 1
          const r = n.radius + n.hoverMix * 2.2 + (isFocused && !isCompact ? 1.4 : 0)

          const clusterColor = pickClusterTone(n.clusterIdx, theme.isDark)
          const fillCol = n.missing
            ? isCompact
              ? theme.bgCard
              : theme.bgApp
            : isActive || isFocused
              ? theme.fox
              : clusterColor ?? (isNeighborOfActive ? theme.textPrimary : theme.textSecondary)

          ctx.save()
          ctx.globalAlpha = nodeAlpha

          // Gentle breathing radar ripple around the active page (calm, organic motion)
          if ((isActive || isFocused) && !freezeAmbient && !dimmed) {
            for (let ring = 0; ring < 2; ring++) {
              const p = (sim.time * 0.36 + ring * 0.5) % 1
              const rippleR = r + 3 + p * (isCompact ? 11 : 17)
              ctx.beginPath()
              ctx.arc(pos.x, pos.y, rippleR, 0, Math.PI * 2)
              ctx.strokeStyle = isConflict ? theme.danger : theme.fox
              ctx.lineWidth = 1.2 * invSqrtZoom
              ctx.globalAlpha = (1 - p) * (1 - p) * 0.34 * nodeAlpha
              ctx.stroke()
            }
            ctx.globalAlpha = nodeAlpha
          }

          // Subtle soft halo for hubs / hovered / active nodes
          if (!n.missing && (isHovered || isActive || isFocused || n.degree >= 4)) {
            ctx.beginPath()
            ctx.arc(pos.x, pos.y, r + (isHovered ? 5.5 : 3.8), 0, Math.PI * 2)
            ctx.fillStyle = isConflict ? theme.danger : fillCol
            ctx.globalAlpha = (isHovered ? 0.18 : isActive || isFocused ? 0.15 : 0.1) * nodeAlpha
            ctx.fill()
            ctx.globalAlpha = nodeAlpha
          }

          // Clean canvas knockout ring so curves never bleed into node body
          ctx.beginPath()
          ctx.arc(pos.x, pos.y, r + 1.8, 0, Math.PI * 2)
          ctx.fillStyle = isCompact ? theme.bgCard : theme.bgApp
          ctx.fill()

          // Node body
          ctx.beginPath()
          ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2)
          ctx.fillStyle = fillCol
          ctx.fill()

          if (n.missing) {
            ctx.strokeStyle = isConflict ? theme.danger : isHovered ? theme.textPrimary : theme.textTertiary
            ctx.lineWidth = 1.35 * invSqrtZoom
            ctx.setLineDash([2.6 * invSqrtZoom, 2.2 * invSqrtZoom])
            ctx.stroke()
            ctx.setLineDash([])
            // Subtle center pin dot inside missing node
            ctx.beginPath()
            ctx.arc(pos.x, pos.y, 1.5, 0, Math.PI * 2)
            ctx.fillStyle = theme.textTertiary
            ctx.fill()
          } else {
            // Subtle crisp rim & specular pin for tactile depth
            if (isConflict || isFocused || isHovered) {
              ctx.strokeStyle = isConflict ? theme.danger : isFocused || isActive ? theme.fox : theme.textPrimary
              ctx.lineWidth = 1.5 * invSqrtZoom
              ctx.stroke()
            }
            if (r >= 6.5) {
              ctx.beginPath()
              ctx.arc(pos.x - r * 0.28, pos.y - r * 0.28, r * 0.26, 0, Math.PI * 2)
              ctx.fillStyle = 'rgba(255,255,255,0.28)'
              ctx.fill()
            }
          }

          ctx.restore()
        }

        ctx.restore() // exit world transform -> draw crisp screen-space typography!

        // ── Layer 4: Zero-Collision Crisp Screen-Space Labels ────────────────
        const showAllLabels = isCompact
          ? sim.nodes.length <= 16
          : sim.nodes.length <= 42 || cam.zoom >= 1.15

        // Prioritize active, hovered, focused, neighbors, then highest degree
        const labelCandidates = [...sim.nodes].sort((a, b) => {
          const score = (x: LiveGraphNode) =>
            (x.id === hoveredId ? 1000 : 0) +
            (x.id === focusedNodeId ? 800 : 0) +
            (x.id === activeId ? 600 : 0) +
            (spotlightNeighbors?.has(x.id) ? 300 : 0) +
            x.degree
          return score(b) - score(a)
        })

        const placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = []
        const fontFamily = '-apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", "Segoe UI", sans-serif'

        for (let i = 0; i < labelCandidates.length; i++) {
          const n = labelCandidates[i]
          const pos = renderPos.get(n.id)
          if (!pos) continue

          const isHovered = n.id === hoveredId
          const isFocused = n.id === focusedNodeId
          const isActive = n.id === activeId
          const isNeighbor = Boolean(spotlightNeighbors?.has(n.id))
          const isPriority = isHovered || isFocused || isActive || isNeighbor

          if (!isPriority && !showAllLabels && n.degree < 4) continue

          const sp = worldToScreen(pos.x, pos.y)
          if (sp.x < -80 || sp.x > w + 80 || sp.y < -40 || sp.y > h + 40) continue

          const maxChars = isCompact ? 12 : isPriority ? 24 : 18
          const text = n.title.length > maxChars ? `${n.title.slice(0, maxChars - 1)}…` : n.title
          const fontSize = isCompact ? (isPriority ? 10.5 : 9.5) : isHovered || isFocused || isActive ? 12 : 11
          const fontWeight = isHovered || isFocused || isActive ? 600 : 450
          ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`
          const textW = ctx.measureText(text).width
          const rScreen = (n.radius + n.hoverMix * 2.2) * cam.zoom
          const padX = isHovered || isFocused || isActive ? 7 : 3
          const padY = isHovered || isFocused || isActive ? 3.5 : 1.5
          const boxW = textW + padX * 2
          const boxH = fontSize + padY * 2
          const lx = sp.x - boxW / 2
          const ly = sp.y + rScreen + (isCompact ? 5 : 7)

          // Prevent label-on-label overlaps (priority nodes always render)
          if (!isHovered && !isFocused && !isActive) {
            const overlaps = placedBoxes.some(
              (b) => lx < b.x2 + 4 && lx + boxW > b.x1 - 4 && ly < b.y2 + 2 && ly + boxH > b.y1 - 2,
            )
            if (overlaps) continue
          }
          placedBoxes.push({ x1: lx, y1: ly, x2: lx + boxW, y2: ly + boxH })

          const labelAlpha = spotlightId ? (isPriority ? 0.98 : 0.34) : 0.94

          ctx.save()
          ctx.globalAlpha = labelAlpha
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'

          if (isHovered || isFocused || isActive) {
            // Crisp studio floating pill so edges NEVER cut through priority labels
            drawRoundedRect(ctx, lx, ly, boxW, boxH, 6)
            ctx.fillStyle = theme.bgCard
            ctx.fill()
            ctx.strokeStyle = isHovered || isActive || isFocused ? theme.borderStrong : theme.borderDefault
            ctx.lineWidth = 0.85
            ctx.stroke()

            ctx.fillStyle = theme.textPrimary
            ctx.fillText(text, sp.x, ly + boxH / 2 + 0.5)
          } else {
            // Soft canvas-matched halo behind text so curves cleanly break beneath characters
            ctx.lineJoin = 'round'
            ctx.lineWidth = 4.5
            ctx.strokeStyle = isCompact ? theme.bgCard : theme.bgApp
            ctx.strokeText(text, sp.x, ly + boxH / 2 + 0.5)

            ctx.fillStyle = n.missing ? theme.textTertiary : theme.textSecondary
            ctx.fillText(text, sp.x, ly + boxH / 2 + 0.5)
          }

          ctx.restore()
        }

        ctx.restore()
      }

      rafId = window.requestAnimationFrame(frame)
      return () => window.cancelAnimationFrame(rafId)
    }, [])

    // Hit-test node in world coordinates (generous touch/mouse margin for effortless grabbing)
    const hitTestNode = (sx: number, sy: number): LiveGraphNode | null => {
      const world = screenToWorld(sx, sy)
      const sim = simRef.current
      const hitPad = 7 / Math.max(0.5, cameraRef.current.zoom)
      let best: LiveGraphNode | null = null
      let bestDist = Infinity
      for (let i = sim.nodes.length - 1; i >= 0; i--) {
        const n = sim.nodes[i]
        const d = Math.hypot(world.x - n.x, world.y - n.y)
        if (d <= n.radius + hitPad && d < bestDist) {
          best = n
          bestDist = d
        }
      }
      return best
    }

    // Native non-passive wheel listener for smooth pointer-anchored zoom without browser scroll interference
    useEffect(() => {
      const canvas = canvasRef.current
      if (!canvas) return
      const onWheel = (e: WheelEvent) => {
        if (compactRef.current) return
        e.preventDefault()
        const rect = canvas.getBoundingClientRect()
        const px = e.clientX - rect.left
        const py = e.clientY - rect.top
        const { w, h } = sizeRef.current
        const cur = targetCameraRef.current
        const factor = e.deltaY < 0 ? 1.13 : 1 / 1.13
        const nextZoom = Math.max(0.32, Math.min(3.0, cur.zoom * factor))
        const ratio = nextZoom / cur.zoom
        const dx = px - w / 2 - cur.x
        const dy = py - h / 2 - cur.y
        targetCameraRef.current = {
          x: cur.x - dx * (ratio - 1),
          y: cur.y - dy * (ratio - 1),
          zoom: nextZoom,
        }
      }
      canvas.addEventListener('wheel', onWheel, { passive: false })
      return () => canvas.removeEventListener('wheel', onWheel)
    }, [])

    const getLocalCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect()
      return { x: e.clientX - rect.left, y: e.clientY - rect.top }
    }

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.button !== 0) return
      const pt = getLocalCoords(e)
      const hit = hitTestNode(pt.x, pt.y)
      e.currentTarget.setPointerCapture(e.pointerId)

      if (hit) {
        const world = screenToWorld(pt.x, pt.y)
        hit.fx = world.x
        hit.fy = world.y
        // Re-heat physics smoothly so pulling one node elastically ripples the whole web!
        simRef.current.alpha = Math.max(simRef.current.alpha, 0.42)
        simRef.current.alphaTarget = 0.28
        dragRef.current = { kind: 'node', id: hit.id, startX: pt.x, startY: pt.y, moved: false }
      } else {
        dragRef.current = {
          kind: 'pan',
          startX: pt.x,
          startY: pt.y,
          origCamX: targetCameraRef.current.x,
          origCamY: targetCameraRef.current.y,
          moved: false,
        }
      }
    }

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const pt = getLocalCoords(e)
      const drag = dragRef.current

      if (drag) {
        const dist = Math.hypot(pt.x - drag.startX, pt.y - drag.startY)
        if (dist > 3.5) drag.moved = true

        if (drag.kind === 'pan') {
          const nx = drag.origCamX + (pt.x - drag.startX)
          const ny = drag.origCamY + (pt.y - drag.startY)
          targetCameraRef.current = { ...targetCameraRef.current, x: nx, y: ny }
          cameraRef.current = { ...cameraRef.current, x: nx, y: ny }
        } else {
          const node = simRef.current.nodeById.get(drag.id)
          if (node) {
            const world = screenToWorld(pt.x, pt.y)
            node.fx = world.x
            node.fy = world.y
            simRef.current.alpha = Math.max(simRef.current.alpha, 0.35)
          }
        }
        return
      }

      const hit = hitTestNode(pt.x, pt.y)
      hoveredIdRef.current = hit?.id ?? null
      e.currentTarget.style.cursor = hit ? 'pointer' : compactRef.current ? 'default' : 'grab'
    }

    const releaseDrag = (e: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
      const drag = dragRef.current
      dragRef.current = null
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
      if (!drag) return

      if (drag.kind === 'node') {
        const node = simRef.current.nodeById.get(drag.id)
        if (node) {
          node.fx = null
          node.fy = null
        }
        simRef.current.alphaTarget = 0
        if (!cancelled && !drag.moved && node) {
          if (compactRef.current) {
            callbacksRef.current.onOpenNode?.(node.id, node.missing)
          } else {
            const now = Date.now()
            const isDoubleClick =
              lastClickRef.current && lastClickRef.current.id === node.id && now - lastClickRef.current.at < 340
            lastClickRef.current = { id: node.id, at: now }
            if (isDoubleClick) {
              callbacksRef.current.onOpenNode?.(node.id, node.missing)
            } else {
              callbacksRef.current.onSelectNode?.(node.id)
            }
          }
        }
      } else if (!cancelled && !drag.moved && !compactRef.current) {
        // Clicking empty canvas clears spotlight so the whole flowing network shines
        callbacksRef.current.onSelectNode?.(null)
      }
    }

    return (
      <div ref={containerRef} className={`relative h-full w-full overflow-hidden ${className}`}>
        <canvas
          ref={canvasRef}
          className="block h-full w-full select-none touch-none"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => releaseDrag(e, false)}
          onPointerCancel={(e) => releaseDrag(e, true)}
          onPointerLeave={() => {
            if (!dragRef.current) hoveredIdRef.current = null
          }}
        />
      </div>
    )
  },
)
