import { memo, type CSSProperties, type ReactNode } from 'react'
import { AgentMark } from './AgentMark'

export type BrandOrbitSize = 'xs' | 'sm' | 'md' | 'lg' | number
export type BrandOrbitTone = 'fox' | 'remote' | 'neutral'
export type BrandOrbitKind = 'brand' | 'agent' | 'custom'

const SIZE_MAP: Record<'xs' | 'sm' | 'md' | 'lg', number> = {
  xs: 16,
  sm: 24,
  md: 32,
  lg: 48,
}

/**
 * Vector hsocial brand mark: bold geometric lowercase `h` + top-right Signal Ember dot (#FF5A14).
 * Tuned so even ultra-small sizes (10–12px inside a 16px tile) remain crisp and unmistakable.
 */
export const HsocialMark = memo(function HsocialMark({
  size = 14,
  color = '#FFFFFF',
  dotColor = '#FF5A14',
  className = '',
}: {
  size?: number
  color?: string
  dotColor?: string
  className?: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <path
        d="M5.4 3.5H8.95V10.65C9.9 9.3 11.4 8.5 13.3 8.5C16.15 8.5 17.95 10.4 17.95 13.45V20.5H14.4V14.0C14.4 12.3 13.5 11.4 12.0 11.4C10.35 11.4 8.95 12.5 8.95 14.35V20.5H5.4V3.5Z"
        fill={color}
      />
      <circle cx="17.35" cy="5.75" r="2.45" fill={dotColor} />
    </svg>
  )
})

export interface BrandOrbitLoaderProps {
  /** Preset ('xs'=16, 'sm'=24, 'md'=32, 'lg'=48) or custom pixel size. */
  size?: BrandOrbitSize
  /** Active perimeter sweep when true; flat 1px rounded-square frame when false. */
  loading?: boolean
  /** Perimeter beam tone: warm brand orange ('fox'), remote cross-device blue ('remote'), or muted ('neutral'). */
  tone?: BrandOrbitTone
  /** Core emblem: hsocial brand mark ('brand'), Agent brand mark ('agent'), or custom children ('custom'). */
  kind?: BrandOrbitKind
  /** Agent identifier when kind="agent". */
  agentId?: string | null
  /** Custom inner glyph when kind="custom". */
  children?: ReactNode
  className?: string
  style?: CSSProperties
  title?: string
  'aria-label'?: string
}

/**
 * Single unified desktop loading indicator: Logo + concentric rounded-square perimeter beam.
 * Zero shadows, zero layout shift between idle (1px flat border) and active (clockwise edge sweep),
 * strictly GPU transform/opacity only and respects prefers-reduced-motion.
 */
export const BrandOrbitLoader = memo(function BrandOrbitLoader({
  size = 'sm',
  loading = true,
  tone = 'fox',
  kind = 'brand',
  agentId,
  children,
  className = '',
  style,
  title,
  'aria-label': ariaLabel,
}: BrandOrbitLoaderProps) {
  const px = typeof size === 'number' ? Math.max(12, size) : SIZE_MAP[size]
  const outerR = px <= 16 ? 4.5 : px <= 24 ? 7 : px <= 36 ? 9 : Math.round(px * 0.27)
  const ring = px <= 20 ? 1.5 : px <= 28 ? 1.75 : px <= 38 ? 2 : 2.5
  const innerR = Math.max(2, outerR - ring)
  const coreSpan = Math.max(8, px - ring * 2)
  const markPx =
    kind === 'brand'
      ? Math.max(9, Math.round(coreSpan * 0.84))
      : Math.max(9, Math.round(coreSpan * 0.76))

  const vars = {
    width: px,
    height: px,
    borderRadius: outerR,
    '--hs-orbit-ring': `${ring}px`,
    '--hs-orbit-inner-r': `${innerR}px`,
    ...style,
  } as CSSProperties

  return (
    <span
      className={`hs-orbit-logo hs-orbit-tone-${tone} ${loading ? 'hs-orbit-logo-active' : 'hs-orbit-logo-idle'} ${className}`}
      style={vars}
      title={title}
      role={ariaLabel ? 'status' : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
    >
      {loading && <span className="hs-orbit-beam" aria-hidden="true" />}
      <span
        className={`hs-orbit-core ${kind === 'brand' ? 'hs-orbit-core-brand' : 'hs-orbit-core-surface'}`}
      >
        {kind === 'brand' ? (
          <HsocialMark size={markPx} />
        ) : kind === 'agent' ? (
          <AgentMark agentId={agentId} size={markPx} />
        ) : (
          children
        )}
      </span>
    </span>
  )
})
