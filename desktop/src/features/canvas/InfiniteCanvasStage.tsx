import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  CornerDownRight,
  LocateFixed,
  MapPin,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { useDesktopI18n } from '../../lib/i18n'
import { canonicalFileKey } from '../../lib/file-preview-utils'
import { pushSelectionQuote, type QuoteDeliveryStatus } from '../../lib/selection-quote'
import { canvasAnnotationScopeKey, useCanvasAnnotations } from './canvas-annotations-store'
import {
  clampCanvasScale,
  DEFAULT_CANVAS_VIEWPORT,
  formatCanvasAnnotationsQuote,
  panViewportBy,
  zoomViewportAtPoint,
  type CanvasAnnotationPin,
  type CanvasViewport,
} from './canvas-engine'

export interface SessionCanvasImageItem {
  target: string
  name: string
}

interface InfiniteCanvasStageProps {
  src: string
  name: string
  target: string
  /** Only active/visible canvas handles keyboard Prev/Next shortcuts. */
  active?: boolean
  hostId?: string
  sessionId?: string | null
  project?: { id: string; path?: string | null; worktreePath?: string | null; caseInsensitive?: boolean } | null
  /** Optional deduplicated list of images belonging to the current session for Prev/Next navigation. */
  sessionImages?: readonly SessionCanvasImageItem[]
  onSelectImageTarget?: (target: string) => void
  onQuoted?: (label: string, deliveryStatus?: QuoteDeliveryStatus) => void
}

/**
 * Extensible Infinite Canvas Stage for right-side visual inspection & annotation.
 * - Smooth wheel zoom anchored to cursor (20% – 800%) & rAF-coalesced drag-to-pan
 * - Built-in multi-image session carousel (Prev/Next buttons + active-only ArrowLeft/ArrowRight keys)
 * - Persistent session-scoped annotation pin layer surviving image flips, Topology switches & reloads
 * - Pure monochrome studio grid floor (zero neon/gradient clutter)
 */
export const InfiniteCanvasStage = memo(function InfiniteCanvasStage({
  src,
  name,
  target,
  active = true,
  hostId = 'local',
  sessionId = null,
  project = null,
  sessionImages = [],
  onSelectImageTarget,
  onQuoted,
}: InfiniteCanvasStageProps) {
  const { t } = useDesktopI18n()
  const [viewport, setViewport] = useState<CanvasViewport>(DEFAULT_CANVAS_VIEWPORT)
  const [annotateMode, setAnnotateMode] = useState(false)
  const [activePinId, setActivePinId] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const imgWrapRef = useRef<HTMLDivElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const pendingDeltaRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 })
  const panRef = useRef<{ lastX: number; lastY: number } | null>(null)

  const annotationScopeKey = canvasAnnotationScopeKey(hostId, sessionId, target, project)
  const { pins, persistError, addPin, updatePin: updatePinNote, removePin: removePinFromStore } =
    useCanvasAnnotations(annotationScopeKey)

  const targetKey = canonicalFileKey(target, project)
  const currentIndex = sessionImages.findIndex(
    (item) => item.target === target || (targetKey && canonicalFileKey(item.target, project) === targetKey),
  )
  const hasCarousel = sessionImages.length > 1 && currentIndex >= 0 && Boolean(onSelectImageTarget)

  // Reset viewport cleanly when switching images (annotations stay preserved per target)
  useEffect(() => {
    setViewport(DEFAULT_CANVAS_VIEWPORT)
    setActivePinId(null)
  }, [target])

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current)
    }
  }, [])

  const goPrev = useCallback(() => {
    if (!hasCarousel || !onSelectImageTarget) return
    const prevIdx = (currentIndex - 1 + sessionImages.length) % sessionImages.length
    onSelectImageTarget(sessionImages[prevIdx].target)
  }, [currentIndex, hasCarousel, onSelectImageTarget, sessionImages])

  const goNext = useCallback(() => {
    if (!hasCarousel || !onSelectImageTarget) return
    const nextIdx = (currentIndex + 1) % sessionImages.length
    onSelectImageTarget(sessionImages[nextIdx].target)
  }, [currentIndex, hasCarousel, onSelectImageTarget, sessionImages])

  // Keyboard ArrowLeft / ArrowRight image switching ONLY when this canvas tab is visible & active
  useEffect(() => {
    if (!active || !hasCarousel) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        goPrev()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        goNext()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, goNext, goPrev, hasCarousel])

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const stage = stageRef.current
    if (!stage) return
    const rect = stage.getBoundingClientRect()
    const anchorX = e.clientX - rect.left
    const anchorY = e.clientY - rect.top
    const factor = e.deltaY < 0 ? 1.14 : 0.88
    setViewport((prev) =>
      zoomViewportAtPoint(prev, prev.scale * factor, anchorX, anchorY, rect.width, rect.height),
    )
  }, [])

  const flushPan = useCallback(() => {
    rafRef.current = null
    const { dx, dy } = pendingDeltaRef.current
    pendingDeltaRef.current = { dx: 0, dy: 0 }
    if (dx === 0 && dy === 0) return
    setViewport((prev) => panViewportBy(prev, dx, dy))
  }, [])

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || annotateMode) return
      if ((e.target as HTMLElement | null)?.closest('[data-canvas-ui="1"]')) return
      panRef.current = { lastX: e.clientX, lastY: e.clientY }
      setDragging(true)
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    [annotateMode],
  )

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!panRef.current) return
      const dx = e.clientX - panRef.current.lastX
      const dy = e.clientY - panRef.current.lastY
      panRef.current = { lastX: e.clientX, lastY: e.clientY }
      pendingDeltaRef.current.dx += dx
      pendingDeltaRef.current.dy += dy
      if (rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(flushPan)
      }
    },
    [flushPan],
  )

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
        flushPan()
      }
      panRef.current = null
      setDragging(false)
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    },
    [flushPan],
  )

  const handleImageClickForPin = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!annotateMode) return
      const wrap = imgWrapRef.current
      if (!wrap) return
      const rect = wrap.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const nx = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width))
      const ny = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height))
      const pin: CanvasAnnotationPin = {
        id: `pin_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        nx,
        ny,
        note: '',
        createdAt: new Date().toISOString(),
      }
      addPin(pin)
      setActivePinId(pin.id)
    },
    [addPin, annotateMode],
  )

  const removePin = useCallback(
    (pinId: string) => {
      removePinFromStore(pinId)
      setActivePinId((cur) => (cur === pinId ? null : cur))
    },
    [removePinFromStore],
  )

  const handleQuoteImageOrPins = useCallback(() => {
    const text = formatCanvasAnnotationsQuote(name, target, pins)
    const label = `${t('图片', 'Image')} · ${name}`
    const quote = pushSelectionQuote({
      text,
      sourceLabel: label,
      sourceKind: 'image',
      sourcePath: target,
    })
    onQuoted?.(label, quote.deliveryStatus)
  }, [name, onQuoted, pins, t, target])

  const activePin = activePinId ? pins.find((p) => p.id === activePinId) ?? null : null
  const activePinIndex = activePin ? pins.findIndex((p) => p.id === activePin.id) : -1

  return (
    <div
      className="relative flex h-full w-full flex-col overflow-hidden select-none"
      style={{ background: 'var(--bg-app)' }}
      data-quotable-file={target}
      data-quotable-label={name}
      data-quotable-kind="image"
    >
      {/* Top Floating Canvas Toolbar */}
      <div
        data-canvas-ui="1"
        className="pointer-events-auto z-20 flex flex-wrap items-center justify-between gap-2 border-b px-2.5 py-1.5"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
      >
        {/* Left: Multi-Image Session Carousel */}
        <div className="flex items-center gap-1">
          {hasCarousel ? (
            <>
              <button
                type="button"
                onClick={goPrev}
                className="inline-flex h-6.5 items-center gap-0.5 rounded-[6px] border px-1.5 text-[11px] transition hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                title={t('上一张 (←)', 'Previous image (←)')}
              >
                <ChevronLeft size={13} />
                <span>{t('上一张', 'Prev')}</span>
              </button>
              <span
                className="min-w-[44px] text-center font-mono-code text-[11px] tabular-nums"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {currentIndex + 1} / {sessionImages.length}
              </span>
              <button
                type="button"
                onClick={goNext}
                className="inline-flex h-6.5 items-center gap-0.5 rounded-[6px] border px-1.5 text-[11px] transition hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                title={t('下一张 (→)', 'Next image (→)')}
              >
                <span>{t('下一张', 'Next')}</span>
                <ChevronRight size={13} />
              </button>
            </>
          ) : (
            <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
              {t('画布预览 · 滚轮缩放 · 拖动平移', 'Infinite canvas · Wheel zoom · Drag to pan')}
            </span>
          )}
        </div>

        {/* Right: Zoom + Annotate + Quote */}
        <div className="flex items-center gap-1.5">
          <div
            className="flex items-center rounded-[6px] border"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
          >
            <button
              type="button"
              onClick={() => setViewport((v) => ({ ...v, scale: clampCanvasScale(v.scale / 1.25) }))}
              className="p-1 hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
              title={t('缩小', 'Zoom out')}
            >
              <ZoomOut size={12} />
            </button>
            <button
              type="button"
              onClick={() => setViewport(DEFAULT_CANVAS_VIEWPORT)}
              className="min-w-[42px] px-1 text-center text-[11px] tabular-nums hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
              title={t('重置为适配视图', 'Fit & reset')}
            >
              {Math.round(viewport.scale * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setViewport((v) => ({ ...v, scale: clampCanvasScale(v.scale * 1.25) }))}
              className="p-1 hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
              title={t('放大', 'Zoom in')}
            >
              <ZoomIn size={12} />
            </button>
            <button
              type="button"
              onClick={() => setViewport(DEFAULT_CANVAS_VIEWPORT)}
              className="border-l p-1 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              title={t('居中复原', 'Center view')}
            >
              <LocateFixed size={12} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setAnnotateMode((v) => !v)}
            className="inline-flex h-6.5 items-center gap-1 rounded-[6px] border px-2 text-[11px] font-medium transition"
            style={
              annotateMode
                ? { background: 'var(--fill-ink)', color: 'var(--on-fill)', borderColor: 'var(--fill-ink)' }
                : { background: 'var(--bg-card)', color: 'var(--text-secondary)', borderColor: 'var(--border-default)' }
            }
            title={t('在图片上点击打点批注', 'Click image to place annotation pins')}
          >
            <MapPin size={11.5} />
            <span>
              {t('批注', 'Annotate')}
              {pins.length > 0 ? ` (${pins.length})` : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={handleQuoteImageOrPins}
            className="inline-flex h-6.5 items-center gap-1 rounded-[6px] border px-2 text-[11px] font-medium transition hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)', background: 'var(--bg-card)' }}
            title={pins.length > 0 ? t('将图片与批注引用到回复', 'Quote image & annotations to reply') : t('引用此图片到回复', 'Quote image to reply')}
          >
            <CornerDownRight size={11.5} />
            <span>{pins.length > 0 ? t('引用批注', 'Quote pins') : t('引用图片', 'Quote')}</span>
          </button>
        </div>
      </div>

      {/* Unpersisted Annotation Storage Warning (monochrome studio banner) */}
      {persistError && (
        <div
          data-canvas-ui="1"
          role="alert"
          className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[11px]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-card-soft)',
            color: 'var(--text-secondary)',
          }}
        >
          <AlertTriangle size={12.5} className="shrink-0" style={{ color: 'var(--text-primary)' }} />
          <span>
            {persistError.kind === 'read_failed'
              ? t(
                  '无法读取本地批注存储：已保护原有磁盘数据不覆盖，当前修改仅保存在内存中。',
                  'Could not read local annotation storage: existing saved pins were preserved; current edits remain in memory only.',
                )
              : persistError.kind === 'lock_unavailable'
                ? t(
                    '暂时无法获取跨窗口存储锁：为避免覆盖其他窗口的批注，当前修改仅保存在内存中。',
                    'Could not acquire cross-window storage lock: edits are kept in memory only to avoid overwriting another window.',
                  )
                : persistError.kind === 'storage_unavailable'
                  ? t(
                      '当前环境无法访问本地存储：批注仅保留在内存中（刷新或重启后会丢失）。',
                      'Local storage is unavailable in this environment: annotations are kept in memory only and will be lost on reload.',
                    )
                  : t(
                      '本地存储空间不足或不可写：批注尚未落盘，仅保留在当前内存中（重启后会丢失）。',
                      'Local storage unavailable or full: annotations are kept in memory only and may be lost on reload.',
                    )}
          </span>
        </div>
      )}

      {/* Infinite Canvas Viewport Floor */}
      <div
        ref={stageRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden ${
          annotateMode ? 'cursor-crosshair' : dragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        style={{
          backgroundImage: 'radial-gradient(var(--border-default) 0.9px, transparent 0.9px)',
          backgroundSize: `${Math.max(12, Math.round(22 * Math.min(2, Math.max(0.6, viewport.scale))))}px ${Math.max(12, Math.round(22 * Math.min(2, Math.max(0.6, viewport.scale))))}px`,
          backgroundPosition: `${viewport.offsetX}px ${viewport.offsetY}px`,
        }}
      >
        <div
          style={{
            transform: `translate3d(${viewport.offsetX}px, ${viewport.offsetY}px, 0) scale(${viewport.scale})`,
            transformOrigin: 'center center',
          }}
          className="relative flex max-h-[86%] max-w-[90%] items-center justify-center"
        >
          <div
            ref={imgWrapRef}
            onClick={handleImageClickForPin}
            className="relative inline-block"
          >
            <img
              src={src}
              alt={name}
              draggable={false}
              className="block max-h-[68vh] max-w-full rounded-[8px] border object-contain shadow-sm"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
            />

            {/* Extensible Annotation Pin Layer */}
            {pins.map((pin, idx) => {
              const selected = pin.id === activePinId
              return (
                <button
                  key={pin.id}
                  type="button"
                  data-canvas-ui="1"
                  onClick={(e) => {
                    e.stopPropagation()
                    setActivePinId(pin.id)
                  }}
                  style={{
                    left: `${pin.nx * 100}%`,
                    top: `${pin.ny * 100}%`,
                    transform: `translate(-50%, -50%) scale(${1 / Math.sqrt(Math.max(0.5, viewport.scale))})`,
                    background: selected ? 'var(--fox)' : 'var(--fill-ink)',
                    color: 'var(--on-fill)',
                    borderColor: 'var(--bg-card)',
                  }}
                  className="absolute flex h-5 w-5 items-center justify-center rounded-full border-2 text-[10px] font-semibold shadow transition hover:scale-110"
                  title={pin.note || t(`批注 #${idx + 1}`, `Pin #${idx + 1}`)}
                >
                  {idx + 1}
                </button>
              )
            })}
          </div>
        </div>

        {/* Active Pin Inline Editor */}
        {activePin && (
          <div
            data-canvas-ui="1"
            className="absolute right-3 bottom-3 z-20 flex w-[280px] flex-col gap-1.5 rounded-[10px] border p-2.5 shadow-md"
            style={{ background: 'var(--bg-card)', borderColor: 'var(--border-default)' }}
          >
            <div className="flex items-center justify-between text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              <span>
                {t(`批注 #${activePinIndex + 1}`, `Annotation #${activePinIndex + 1}`)} ·{' '}
                {Math.round(activePin.nx * 100)}%, {Math.round(activePin.ny * 100)}%
              </span>
              <button
                type="button"
                onClick={() => removePin(activePin.id)}
                className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-tertiary)' }}
                title={t('删除此批注', 'Remove annotation')}
              >
                <Trash2 size={12} />
              </button>
            </div>
            <input
              autoFocus
              value={activePin.note}
              onChange={(e) => updatePinNote(activePin.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') setActivePinId(null)
              }}
              placeholder={t('输入批注说明（回车保存）…', 'Write note (Enter to finish)…')}
              className="w-full rounded-[6px] border bg-transparent px-2 py-1 text-[12px] outline-none"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
            />
          </div>
        )}
      </div>

      {/* Compact Filmstrip for Multi-Image Sessions */}
      {hasCarousel && (
        <div
          data-canvas-ui="1"
          className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t px-2.5 py-1.5"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
        >
          {sessionImages.map((img, idx) => {
            const active = idx === currentIndex
            return (
              <button
                key={img.target}
                type="button"
                onClick={() => onSelectImageTarget?.(img.target)}
                className="max-w-[140px] shrink-0 truncate rounded-[6px] border px-2 py-0.5 text-[11px] transition"
                style={
                  active
                    ? { background: 'var(--fill-ink)', color: 'var(--on-fill)', borderColor: 'var(--fill-ink)' }
                    : { background: 'var(--bg-card)', color: 'var(--text-secondary)', borderColor: 'var(--border-subtle)' }
                }
                title={img.name}
              >
                {idx + 1}. {img.name}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
})
