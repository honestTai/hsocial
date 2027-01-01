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
 * Vector hsocial brand mark (Node-Link `h`): crisp geometric architectural lowercase `h`
 * connecting a primary anchor node and a warm terracotta peer node — representing
 * agent-to-agent collaboration across devices without heavy black tile stamps.
 */
export const HsocialMark = memo(function HsocialMark({
  size = 14,
  color = 'currentColor',
  dotColor = 'var(--loading-ember, #c85a32)',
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
        d="M6.5 6.2V19M6.5 14.2C6.5 10.6 9.1 8.4 12.2 8.4C15.3 8.4 17.5 10.6 17.5 14.2V17.6"
        stroke={color}
        strokeWidth="2.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="6.5" cy="5.4" r="2.2" fill={color} />
      <circle cx="17.5" cy="18.2" r="2.2" fill={dotColor} />
    </svg>
  )
})

export interface BrandOrbitLoaderProps {
  /** Preset ('xs'=16, 'sm'=24, 'md'=32, 'lg'=48) or custom pixel size. */
  size?: BrandOrbitSize
  /** Active perimeter sweep when true; flat 1px rounded-square frame when false. */
  loading?: boolean
  /** Perimeter beam tone: calm slate + warm terracotta ('fox'), muted slate-blue ('remote'), or monochrome ('neutral'). */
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
 * Unified desktop loading indicator (Scheme 2 — Neutral Slate + Muted Terracotta):
 * - Compact inline sizes (`px <= 16` with `kind="brand"`) render a clean hairline SVG arc
 *   spinner so buttons, refresh controls, and compact rows stay free of heavy black tiles.
 * - Medium/large brand tiles and agent/custom tiles render on a crisp surface frame with a
 *   restrained slate-gray perimeter sweep tipped with muted terracotta (or slate-blue for remote).
 * Strictly GPU transform/opacity only and respects prefers-reduced-motion.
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
  const peerDotColor =
    tone === 'remote'
      ? 'var(--loading-remote, #526a8a)'
      : tone === 'neutral'
        ? 'var(--text-secondary)'
        : 'var(--loading-ember, #c85a32)'

  // Compact inline brand spinners use a crisp hairline arc instead of stamping a miniature logo box.
  if (kind === 'brand' && px <= 16) {
    if (!loading) {
      return (
        <span
          className={`inline-flex shrink-0 items-center justify-center ${className}`}
          style={{ width: px, height: px, color: 'var(--text-primary)', ...style }}
          title={title}
          aria-hidden={ariaLabel ? undefined : true}
        >
          <HsocialMark size={px} color="var(--text-primary)" dotColor={peerDotColor} />
        </span>
      )
    }

    const stroke = px <= 13 ? 1.75 : 1.6
    return (
      <span
        className={`hs-arc-loader hs-arc-tone-${tone} ${className}`}
        style={{ width: px, height: px, ...style }}
        title={title}
        role={ariaLabel ? 'status' : undefined}
        aria-label={ariaLabel}
        aria-hidden={ariaLabel ? undefined : true}
      >
        <svg width={px} height={px} viewBox="0 0 16 16" fill="none" className="hs-arc-spin" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="color-mix(in srgb, currentColor 16%, transparent)" strokeWidth={stroke} />
          <path
            d="M8 2A6 6 0 0 1 14 8"
            stroke="var(--hs-arc-color)"
            strokeWidth={stroke}
            strokeLinecap="round"
          />
        </svg>
      </span>
    )
  }

  const outerR = px <= 16 ? 4.5 : px <= 24 ? 7 : px <= 36 ? 9 : Math.round(px * 0.27)
  const ring = px <= 20 ? 1.5 : px <= 28 ? 1.65 : px <= 38 ? 1.85 : 2.2
  const innerR = Math.max(2, outerR - ring)
  const coreSpan = Math.max(8, px - ring * 2)
  const markPx =
    kind === 'brand'
      ? Math.max(10, Math.round(coreSpan * 0.78))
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
          <HsocialMark size={markPx} color="var(--text-primary)" dotColor={peerDotColor} />
        ) : kind === 'agent' ? (
          <AgentMark agentId={agentId} size={markPx} />
        ) : (
          children
        )}
      </span>
    </span>
  )
})
