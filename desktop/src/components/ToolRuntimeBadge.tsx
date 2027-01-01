import {
  AlertCircle,
  Box,
  FilePenLine,
  FileText,
  Globe,
  Monitor,
  Search,
  SquareTerminal,
} from 'lucide-react'
import { memo, type CSSProperties } from 'react'
import type { ToolRuntimeId } from '../lib/tool-runtime'

// Unified restrained loading ring palette (Scheme 2: neutral slate sweep + muted terracotta tip,
// with calm misty slate-blue reserved for browser/network runtimes) — no rainbow neon borders.
const RING_COLORS: Record<ToolRuntimeId, [string, string]> = {
  python: ['var(--loading-neutral)', 'var(--loading-ember)'],
  ts: ['var(--loading-neutral)', 'var(--loading-ember)'],
  node: ['var(--loading-neutral)', 'var(--loading-ember)'],
  rust: ['var(--loading-neutral)', 'var(--loading-ember)'],
  swift: ['var(--loading-neutral)', 'var(--loading-ember)'],
  go: ['var(--loading-neutral)', 'var(--loading-ember)'],
  git: ['var(--loading-neutral)', 'var(--loading-ember)'],
  docker: ['var(--loading-neutral)', 'var(--loading-remote)'],
  mcp: ['var(--loading-neutral)', 'var(--loading-ember)'],
  browser: ['var(--loading-neutral)', 'var(--loading-remote)'],
  computer: ['var(--loading-neutral)', 'var(--loading-ember)'],
  read: ['var(--loading-neutral)', 'var(--loading-neutral)'],
  edit: ['var(--loading-neutral)', 'var(--loading-ember)'],
  search: ['var(--loading-neutral)', 'var(--loading-neutral)'],
  shell: ['var(--loading-neutral)', 'var(--loading-ember)'],
}

function RuntimeGlyph({ runtime, size = 13.5 }: { runtime: ToolRuntimeId; size?: number }) {
  switch (runtime) {
    case 'python':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M11.9 2.2c-4.5 0-4.2 1.95-4.2 1.95v2.05h4.3v.6H6.1S3 6.45 3 11.1c0 4.65 2.7 4.5 2.7 4.5h1.6v-2.15s-.09-2.7 2.65-2.7h4.55s2.55.04 2.55-2.45V4.65S17.45 2.2 11.9 2.2zm-2.45 1.45a.85.85 0 1 1 0 1.7.85.85 0 0 1 0-1.7z"
            fill="#3776AB"
          />
          <path
            d="M12.1 21.8c4.5 0 4.2-1.95 4.2-1.95v-2.05H12v-.6h5.9s3.1.35 3.1-4.3c0-4.65-2.7-4.5-2.7-4.5h-1.6v2.15s.09 2.7-2.65 2.7H9.5s-2.55-.04-2.55 2.45v3.65s-.4 2.45 5.15 2.45zm2.45-1.45a.85.85 0 1 1 0-1.7.85.85 0 0 1 0 1.7z"
            fill="#FFD43B"
          />
        </svg>
      )
    case 'ts':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="2.5" width="19" height="19" rx="3.5" fill="#3178C6" />
          <path
            d="M13.2 12.1h-2.1v6.2H9.4v-6.2H7.3v-1.45h5.9v1.45zm3.7 6.35c-1.18 0-2.06-.34-2.66-.95l.88-1.18c.48.44 1.07.72 1.76.72.73 0 1.15-.29 1.15-.77 0-.47-.32-.71-1.26-1.01-1.3-.4-2.13-.95-2.13-2.19 0-1.28 1.01-2.16 2.52-2.16.95 0 1.72.29 2.29.78l-.82 1.16c-.45-.36-.94-.56-1.48-.56-.62 0-.96.27-.96.67 0 .45.32.68 1.32 1 1.38.43 2.08 1.01 2.08 2.22 0 1.39-1.05 2.27-2.69 2.27z"
            fill="#fff"
          />
        </svg>
      )
    case 'node':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M12 2.2L20.4 7.05v9.9L12 21.8 3.6 16.95v-9.9L12 2.2z" fill="#5FA04E" />
          <path d="M12 6.6l4.6 2.65v5.5L12 17.4l-4.6-2.65v-5.5L12 6.6z" fill="#fff" fillOpacity="0.2" />
          <path
            d="M9.4 14.3V9.7l5.2 4.6V9.7"
            stroke="#fff"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'rust':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="7.5" stroke="#CE422B" strokeWidth="2.1" strokeDasharray="2.7 1.8" />
          <circle cx="12" cy="12" r="3.4" fill="#CE422B" />
        </svg>
      )
    case 'swift':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#F05138" />
          <path
            d="M16.9 15.1c-1.8 1.7-4.8 2-7.5.7-1.4-.7-2.6-1.8-3.4-3.1 1.5 1 3.3 1.4 4.9 1-1.9-1.4-3.3-3.4-4-5.6 1.5 1.2 3.1 2.1 4.7 2.7-.9-1.2-1.7-2.6-2.1-4.1 2.2 1.6 4.4 2.7 6.5 3.1-.1-1.2-.5-2.4-1.2-3.4 2.5 1.5 3.9 4.4 3.2 7.3-.1.6-.4 1.1-.7 1.6.5.5.8 1.2.6 2-.6-.7-1.3-1.4-1-2.2z"
            fill="#fff"
          />
        </svg>
      )
    case 'go':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="5" width="19" height="14" rx="5" fill="#00ADD8" />
          <path
            d="M9.6 14.9c-1.7 0-2.9-1.2-2.9-2.9s1.2-2.9 3-2.9c1 0 1.8.4 2.3 1l-1 .9c-.3-.4-.8-.6-1.3-.6-1 0-1.6.7-1.6 1.6s.6 1.6 1.6 1.6c.7 0 1.2-.3 1.3-.9h-1.4v-1.1h2.7v.6c0 1.7-1 2.7-2.7 2.7zm6 0c-1.7 0-2.9-1.2-2.9-2.9s1.2-2.9 2.9-2.9 2.9 1.2 2.9 2.9-1.2 2.9-2.9 2.9zm0-1.3c.9 0 1.5-.7 1.5-1.6s-.6-1.6-1.5-1.6-1.5.7-1.5 1.6.6 1.6 1.5 1.6z"
            fill="#fff"
          />
        </svg>
      )
    case 'git':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="4.5" y="4.5" width="15" height="15" rx="3" transform="rotate(45 12 12)" fill="#F05032" />
          <circle cx="12" cy="8.4" r="1.45" fill="#fff" />
          <circle cx="12" cy="15.8" r="1.45" fill="#fff" />
          <circle cx="15.5" cy="12.1" r="1.45" fill="#fff" />
          <path d="M12 9.7v4.8M12 9.8l2.5 2.3" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      )
    case 'docker':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M6.5 9.2h2.3v2.2H6.5V9.2zm2.8 0h2.3v2.2H9.3V9.2zm2.8 0h2.3v2.2h-2.3V9.2zm0-2.7h2.3v2.2h-2.3V6.5zm2.8 2.7h2.3v2.2h-2.3V9.2zM3.2 12.6h14.6c.8 0 1.5-.3 2-.9.6.4 1.3.5 2 .3-.2 1.1-.9 1.9-1.9 2.3-.9 2.9-3.6 4.7-7.4 4.7-4.8 0-8.4-2.5-9.3-6.4z"
            fill="#2496ED"
          />
        </svg>
      )
    case 'mcp':
      return <Box size={size} strokeWidth={2} style={{ color: '#6D5EF6' }} aria-hidden="true" />
    case 'browser':
      return <Globe size={size} strokeWidth={1.9} style={{ color: 'var(--accent)' }} aria-hidden="true" />
    case 'computer':
      return <Monitor size={size} strokeWidth={1.9} style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
    case 'read':
      return <FileText size={size} strokeWidth={1.9} style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
    case 'edit':
      return <FilePenLine size={size} strokeWidth={1.9} style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
    case 'search':
      return <Search size={size} strokeWidth={1.9} style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
    default:
      return <SquareTerminal size={size} strokeWidth={1.9} style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
  }
}

/**
 * Optical 24px (or 22px sm) semantic brand tile with a concentric rounded-square
 * GPU-composited perimeter beam mounted ONLY while `loading` is true
 * (zero idle animation overhead, exact squircle edge fit with no corner clipping).
 */
export const RuntimeIconTile = memo(function RuntimeIconTile({
  runtime,
  loading = false,
  failed = false,
  sm = false,
}: {
  runtime: ToolRuntimeId
  loading?: boolean
  failed?: boolean
  sm?: boolean
}) {
  const [ringA, ringB] = RING_COLORS[runtime] ?? RING_COLORS.shell
  const activeLoading = loading && !failed

  return (
    <span
      className={`ks-runtime-tile ${sm ? 'ks-runtime-tile-sm' : ''} ${activeLoading ? 'ks-runtime-tile-loading' : ''} ${failed ? 'ks-runtime-tile-err' : ''}`}
      style={
        activeLoading
          ? ({ '--ks-ring-a': ringA, '--ks-ring-b': ringB } as CSSProperties)
          : undefined
      }
      aria-hidden="true"
    >
      {activeLoading && (
        <span className="ks-orbit-frame">
          <span className="ks-orbit-beam" />
          <span className="ks-orbit-core" />
        </span>
      )}
      <span className="relative z-[1] inline-flex items-center justify-center">
        {failed ? (
          <AlertCircle size={sm ? 12.5 : 13.5} style={{ color: 'var(--danger)' }} />
        ) : (
          <RuntimeGlyph runtime={runtime} size={sm ? 13 : 14} />
        )}
      </span>
    </span>
  )
})
