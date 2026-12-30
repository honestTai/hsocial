import { GitFork, Trash2 } from 'lucide-react'
import { useDesktopI18n } from '../../lib/i18n'

interface WorktreeBannerProps {
  branch: string | null
  removed?: boolean
  busy: boolean
  onRemove: () => void
}

export function WorktreeBanner({ branch, removed = false, busy, onRemove }: WorktreeBannerProps) {
  const { t } = useDesktopI18n()

  return (
    <div
      className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px]"
      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
    >
      <span className="flex min-w-0 items-center gap-1.5" style={{ color: removed ? 'var(--text-tertiary)' : 'var(--text-primary)' }}>
        <GitFork size={12} style={{ color: removed ? 'var(--text-tertiary)' : 'var(--fox)' }} className="shrink-0" />
        <span className="truncate font-mono-code font-medium">
          {removed
            ? t(`Worktree 已移除 · ${branch || 'isolated'}`, `Worktree removed · ${branch || 'isolated'}`)
            : `Worktree · ${branch || 'detached'}`}
        </span>
      </span>
      {!removed && (
        <button
          type="button"
          disabled={busy}
          onClick={onRemove}
          className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border px-1.5 py-0.5 text-[10.5px] transition hover:bg-[var(--bg-hover)] disabled:opacity-45"
          style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
        >
          <Trash2 size={10.5} />
          <span>{t('清理', 'Clean')}</span>
        </button>
      )}
    </div>
  )
}
