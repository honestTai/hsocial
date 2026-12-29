import { Infinity as InfinityIcon, Sparkles } from 'lucide-react'
import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useDesktopI18n } from '../lib/i18n'
import type { AcpEffortOption } from '../types'
import { formatEffortDescription, formatEffortLabel } from './AgentModelPicker'

interface EffortSliderProps {
  efforts: string[]
  effortOptions?: AcpEffortOption[]
  value: string | null
  defaultEffort?: string | null
  allowAuto?: boolean
  compact?: boolean
  disabled?: boolean
  label?: string
  onChange: (effort: string | null) => void
}

/**
 * Tactile stepped slider for reasoning effort & Codex Persistent mode.
 * Supports smooth pointer dragging, direct click on track or stop labels, and keyboard navigation.
 */
export function EffortSlider({
  efforts,
  effortOptions,
  value,
  defaultEffort = null,
  allowAuto = false,
  compact = false,
  disabled = false,
  label,
  onChange,
}: EffortSliderProps) {
  const { isEn, t } = useDesktopI18n()
  const trackRef = useRef<HTMLDivElement | null>(null)
  const draggingRef = useRef(false)
  const [dragging, setDragging] = useState(false)

  const stops: Array<string | null> = allowAuto ? [null, ...efforts] : [...efforts]
  const count = stops.length

  const normalizedValue: string | null = allowAuto
    ? (value && efforts.includes(value) ? value : null)
    : (value && efforts.includes(value) ? value : (defaultEffort && efforts.includes(defaultEffort) ? defaultEffort : efforts[0] ?? null))

  const activeIndex = Math.max(0, stops.indexOf(normalizedValue))
  const effectiveEffort = normalizedValue ?? defaultEffort ?? efforts[0] ?? null
  const percent = count <= 1 ? 100 : (activeIndex / (count - 1)) * 100

  const stopLabel = (stop: string | null) =>
    stop === null ? t('自动', 'Auto') : formatEffortLabel(stop, effortOptions, isEn)

  const commitIndex = useCallback(
    (idx: number) => {
      if (disabled || count === 0) return
      const clamped = Math.max(0, Math.min(count - 1, idx))
      const next = stops[clamped] ?? null
      if (next !== normalizedValue) {
        onChange(next)
      }
    },
    [count, disabled, normalizedValue, onChange, stops],
  )

  const indexFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current
      if (!el || count <= 1) return 0
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return activeIndex
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      return Math.round(ratio * (count - 1))
    },
    [activeIndex, count],
  )

  if (count === 0) return null

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return
    e.preventDefault()
    draggingRef.current = true
    setDragging(true)
    e.currentTarget.setPointerCapture(e.pointerId)
    commitIndex(indexFromClientX(e.clientX))
  }

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || disabled) return
    commitIndex(indexFromClientX(e.clientX))
  }

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    draggingRef.current = false
    setDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault()
      commitIndex(activeIndex - 1)
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault()
      commitIndex(activeIndex + 1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      commitIndex(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      commitIndex(count - 1)
    }
  }

  const activeText = stopLabel(normalizedValue)
  const isPersistent = normalizedValue === 'persistent' || (!normalizedValue && effectiveEffort === 'persistent')
  const description = effectiveEffort
    ? formatEffortDescription(effectiveEffort, effortOptions, isEn)
    : ''
  const dense = count >= 6

  return (
    <div className={`hs-effort-slider ${compact ? 'hs-effort-slider-compact' : ''} ${disabled ? 'opacity-50' : ''}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
          {compact && <Sparkles size={12} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />}
          <span>{label || t('思考强度', 'Reasoning effort')}</span>
          <span className="truncate font-normal" style={{ color: 'var(--text-tertiary)' }}>
            {compact ? t('（拖动或点选）', '(drag or click)') : ''}
          </span>
        </span>
        <span
          className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border px-1.5 py-0.5 text-[11.5px] font-medium"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-card)',
            color: 'var(--text-primary)',
          }}
        >
          {isPersistent && <InfinityIcon size={11.5} strokeWidth={2} className="shrink-0" />}
          <span>
            {normalizedValue === null && effectiveEffort
              ? t(`自动（${formatEffortLabel(effectiveEffort, effortOptions, isEn)}）`, `Auto (${formatEffortLabel(effectiveEffort, effortOptions, isEn)})`)
              : activeText}
          </span>
        </span>
      </div>

      {/* Interactive draggable track */}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label || t('思考强度', 'Reasoning effort')}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={activeIndex}
        aria-valuetext={activeText}
        aria-disabled={disabled || undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
        className={`hs-effort-track-hit ${dragging ? 'is-dragging' : ''}`}
      >
        <div className="hs-effort-track">
          <div className="hs-effort-fill" style={{ width: `${percent}%` }} />
          {stops.map((stop, idx) => {
            const pos = count <= 1 ? 100 : (idx / (count - 1)) * 100
            const passed = idx <= activeIndex
            return (
              <span
                key={stop ?? '__auto__'}
                className={`hs-effort-dot ${passed ? 'is-passed' : ''}`}
                style={{ left: `${pos}%` }}
              />
            )
          })}
          <span className="hs-effort-thumb" style={{ left: `${percent}%` }} />
        </div>
      </div>

      {/* Clickable stop labels */}
      <div
        className="hs-effort-labels"
        style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
      >
        {stops.map((stop, idx) => {
          const isActive = idx === activeIndex
          const stopIsPersistent = stop === 'persistent'
          const alignClass = idx === 0 ? 'justify-start text-left' : idx === count - 1 ? 'justify-end text-right' : 'justify-center text-center'
          return (
            <button
              key={stop ?? '__auto__'}
              type="button"
              disabled={disabled}
              title={stop ? formatEffortDescription(stop, effortOptions, isEn) : t('跟随模型默认强度', 'Use model default effort')}
              onClick={() => commitIndex(idx)}
              className={`hs-effort-stop ${alignClass} ${isActive ? 'is-active' : ''} ${dense && compact ? '!text-[10px]' : ''}`}
            >
              {stopIsPersistent && <InfinityIcon size={10.5} strokeWidth={2} className="shrink-0" />}
              <span className="truncate">{stopLabel(stop)}</span>
            </button>
          )
        })}
      </div>

      {description && (
        <p className="mt-1 truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }} title={description}>
          {description}
        </p>
      )}
    </div>
  )
}
