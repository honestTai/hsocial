import {
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
} from 'lucide-react'
import type { CSSProperties } from 'react'

/**
 * Custom cross-device file transfer mark: two overlapping rounded device frames
 * linked by crisp bidirectional transfer micro-arrows. Scales cleanly from 14px to 24px.
 */
export function TransferGlyph({
  size = 15,
  className,
  style,
}: {
  size?: number
  className?: string
  style?: CSSProperties
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className={className}
      style={style}
    >
      <path
        d="M6.5 13.5H4.25C3.007 13.5 2 12.493 2 11.25V4.75C2 3.507 3.007 2.5 4.25 2.5H11.25C12.493 2.5 13.5 3.507 13.5 4.75V6.5"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect
        x="6.5"
        y="6.5"
        width="11.5"
        height="11"
        rx="2.25"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path
        d="M9.4 10.2H15.1M15.1 10.2L13.55 8.85M15.1 10.2L13.55 11.55"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M15.1 13.8H9.4M9.4 13.8L10.95 12.45M9.4 13.8L10.95 15.15"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

type FileVisualKind = 'image' | 'sheet' | 'pdf' | 'archive' | 'video' | 'audio' | 'code' | 'doc'

function classifyFileKind(name: string, mime?: string): FileVisualKind {
  const lower = name.toLowerCase()
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : ''
  const m = (mime || '').toLowerCase()
  if (m.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'heif', 'bmp', 'svg', 'avif'].includes(ext)) return 'image'
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (['xlsx', 'xls', 'csv', 'tsv', 'numbers', 'ods'].includes(ext) || m.includes('spreadsheet') || m === 'text/csv') return 'sheet'
  if (['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'dmg'].includes(ext) || m.includes('zip') || m.includes('archive')) return 'archive'
  if (m.startsWith('video/') || ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'].includes(ext)) return 'video'
  if (m.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac', 'opus'].includes(ext)) return 'audio'
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'swift', 'kt', 'java', 'c', 'cpp', 'h', 'json', 'yaml', 'yml', 'toml', 'html', 'css', 'sql', 'sh', 'md'].includes(ext)) return 'code'
  return 'doc'
}

const FILE_KIND_STYLE: Record<FileVisualKind, { bg: string; fg: string }> = {
  image: { bg: '#3B82F6', fg: '#FFFFFF' },
  sheet: { bg: '#16A34A', fg: '#FFFFFF' },
  pdf: { bg: '#EF4444', fg: '#FFFFFF' },
  archive: { bg: '#71717A', fg: '#FFFFFF' },
  video: { bg: '#2563EB', fg: '#FFFFFF' },
  audio: { bg: '#7C3AED', fg: '#FFFFFF' },
  code: { bg: '#D97706', fg: '#FFFFFF' },
  doc: { bg: '#64748B', fg: '#FFFFFF' },
}

export function TransferFileIcon({
  name,
  mime,
  size = 'md',
}: {
  name: string
  mime?: string
  size?: 'sm' | 'md'
}) {
  const kind = classifyFileKind(name, mime)
  const palette = FILE_KIND_STYLE[kind]
  const box = size === 'sm' ? 'h-7 w-7 rounded-[7px]' : 'h-[34px] w-[34px] rounded-[9px]'
  const iconSize = size === 'sm' ? 14 : 17

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center shadow-[0_1px_2px_rgba(0,0,0,0.08)] ${box}`}
      style={{ background: palette.bg, color: palette.fg }}
    >
      {kind === 'pdf' ? (
        <span className={size === 'sm' ? 'text-[8.5px] font-bold tracking-tight' : 'text-[10px] font-bold tracking-tight'}>
          PDF
        </span>
      ) : kind === 'image' ? (
        <ImageIcon size={iconSize} strokeWidth={2} />
      ) : kind === 'sheet' ? (
        <FileSpreadsheet size={iconSize} strokeWidth={2} />
      ) : kind === 'archive' ? (
        <FileArchive size={iconSize} strokeWidth={2} />
      ) : kind === 'video' ? (
        <Film size={iconSize} strokeWidth={2} />
      ) : kind === 'audio' ? (
        <Music size={iconSize} strokeWidth={2} />
      ) : kind === 'code' ? (
        <FileCode2 size={iconSize} strokeWidth={2} />
      ) : (
        <FileText size={iconSize} strokeWidth={2} />
      )}
    </span>
  )
}
