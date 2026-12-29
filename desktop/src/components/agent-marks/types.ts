import type { ReactNode } from 'react'

export interface SvgGradientStopSpec {
  readonly offset?: string
  readonly color: string
  readonly opacity?: number
}

export interface SvgLinearGradientSpec {
  readonly kind: 'linear'
  readonly id: string
  readonly x1?: string
  readonly y1?: string
  readonly x2?: string
  readonly y2?: string
  readonly gradientUnits?: 'userSpaceOnUse' | 'objectBoundingBox'
  readonly stops: readonly SvgGradientStopSpec[]
}

export interface SvgRadialGradientSpec {
  readonly kind: 'radial'
  readonly id: string
  readonly cx?: string
  readonly cy?: string
  readonly r?: string
  readonly gradientTransform?: string
  readonly gradientUnits?: 'userSpaceOnUse' | 'objectBoundingBox'
  readonly stops: readonly SvgGradientStopSpec[]
}

export type SvgGradientSpec = SvgLinearGradientSpec | SvgRadialGradientSpec

export interface SvgPathSpec {
  readonly d: string
  /** Color literal, 'currentColor', or 'grad:<id>' referencing a gradient in `gradients`. */
  readonly fill?: string
  readonly fillRule?: 'evenodd' | 'nonzero'
  readonly clipRule?: 'evenodd' | 'nonzero'
  /** Optional hint for mono mode: 'knockout' paths stay subtle/hidden or inverted when monochrome. */
  readonly role?: 'primary' | 'detail'
}

export interface DeclarativeVectorMark {
  readonly id: string
  readonly viewBox: string
  readonly rootFill?: string
  readonly rootFillRule?: 'evenodd' | 'nonzero'
  /** True when the brand mark already includes its own rounded-square background tile. */
  readonly fullBleed?: boolean
  /** Attribution / license provenance for auditing. */
  readonly source: string
  readonly gradients?: readonly SvgGradientSpec[]
  readonly paths: readonly SvgPathSpec[]
}

export interface AgentMarkRenderProps {
  size: number
  mono: boolean
  uid: string
  className: string
}

export interface AgentMarkDescriptor {
  readonly id: string
  readonly aliases?: readonly string[]
  /** True when the mark itself is a full-bleed rounded tile (e.g. Gemini, Kiro, CodeBuddy). */
  readonly fullBleed?: boolean
  readonly source: string
  readonly render: (props: AgentMarkRenderProps) => ReactNode
}
