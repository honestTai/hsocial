import { useId } from 'react'
import harnesses from '../../bridge/acp-harnesses.json'
import { getAgentMarkDescriptor } from './agent-marks/registry.tsx'

const harnessMarks = new Map(harnesses.map((h) => [h.id, h]))

export interface AgentMarkProps {
  agentId: string | null | undefined
  size?: number
  mono?: boolean
  /** Render inside a uniform optical rounded-square tile (recommended in directories & pickers). */
  framed?: boolean
  className?: string
}

export function AgentMark({ agentId, size = 16, mono = false, framed = false, className = '' }: AgentMarkProps) {
  const uid = useId()
  const key = (agentId || '').toLowerCase()
  const descriptor = getAgentMarkDescriptor(key)

  if (descriptor) {
    if (framed) {
      if (descriptor.fullBleed && !mono) {
        return (
          <span
            data-agent-mark={descriptor.id}
            className={`inline-grid shrink-0 place-items-center overflow-hidden rounded-[8px] ${className}`}
            style={{ width: size, height: size, boxShadow: '0 0 0 0.5px var(--border-default)' }}
          >
            {descriptor.render({ size, mono, uid, className: '' })}
          </span>
        )
      }
      const innerSize = Math.max(12, Math.round(size * 0.62))
      return (
        <span
          data-agent-mark={descriptor.id}
          className={`inline-grid shrink-0 place-items-center overflow-hidden rounded-[8px] border ${className}`}
          style={{
            width: size,
            height: size,
            background: 'var(--bg-card-soft)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          {descriptor.render({ size: innerSize, mono, uid, className: '' })}
        </span>
      )
    }

    const bareClass = descriptor.fullBleed && !mono ? `rounded-[4px] overflow-hidden ${className}` : className
    return descriptor.render({ size, mono, uid, className: bareClass })
  }

  // Graceful defensive fallback for any future unregistered harness
  const harness = harnessMarks.get(key)
  if (harness) {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" className={`shrink-0 ${className}`}>
        <rect width="20" height="20" rx="5" fill={mono ? 'currentColor' : harness.accent} fillOpacity={mono ? 0.14 : 1} />
        <text
          x="10"
          y="14"
          textAnchor="middle"
          fontSize={harness.badge.length === 1 ? 16 : 11}
          fontWeight="700"
          fill={mono ? 'currentColor' : 'white'}
        >
          {harness.badge}
        </text>
      </svg>
    )
  }

  // Fallback geometric mark for custom Collection / 数据工作台 direct invocations
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" className={`shrink-0 ${className}`}>
      <rect
        x="1.5"
        y="1.5"
        width="15"
        height="15"
        rx="4.2"
        fill={mono ? 'currentColor' : 'var(--attention-dot)'}
        fillOpacity={mono ? 0.16 : 0.14}
        stroke={mono ? 'currentColor' : 'var(--attention-dot)'}
        strokeWidth="1.25"
      />
      <path
        d="M5.75 6.5L8.25 9L5.75 11.5M9.75 11.5H12.5"
        stroke={mono ? 'currentColor' : 'var(--attention-dot)'}
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
