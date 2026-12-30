import { ExternalLink, Star, X } from 'lucide-react'
import { useDesktopI18n } from '../lib/i18n'

interface SidebarGitHubStarEntryProps {
  compact?: boolean
  starCount?: number | null
  onOpenStar: () => void
  onDismiss: () => void
}

/**
 * Restrained single-row GitHub Star entry for the Sidebar bottom utility area.
 * Adapts to expanded & compact/icon-only states, light/dark themes, and zh-CN/en locales.
 */
export function SidebarGitHubStarEntry({
  compact = false,
  starCount = null,
  onOpenStar,
  onDismiss,
}: SidebarGitHubStarEntryProps) {
  const { t } = useDesktopI18n()
  const tooltip = t(
    '开源免费 · 去 GitHub 点个 Star 支持持续维护',
    'Free & open-source · Star hsocial on GitHub to support maintenance',
  )

  if (compact) {
    return (
      <div className="flex shrink-0 justify-center px-1 pb-1">
        <button
          type="button"
          onClick={onOpenStar}
          title={tooltip}
          aria-label={tooltip}
          className="hs-icon-btn !h-7 !w-7"
        >
          <Star size={13.5} />
        </button>
      </div>
    )
  }

  return (
    <div className="mx-2 mb-1 shrink-0">
      <div className="group flex h-[28px] items-center gap-1 rounded-[7px] px-2 transition hover:bg-[var(--bg-hover)]">
        <button
          type="button"
          onClick={onOpenStar}
          title={tooltip}
          aria-label={tooltip}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-[11.5px] font-medium text-[var(--text-tertiary)] transition hover:text-[var(--text-primary)]"
        >
          <Star
            size={12.5}
            className="shrink-0 text-[var(--icon-default)] transition group-hover:text-[var(--fox)]"
            aria-hidden="true"
          />
          <span className="truncate">GitHub Star</span>
          {starCount != null && starCount > 0 && (
            <span className="font-mono-code shrink-0 text-[10.5px] text-[var(--text-disabled)]">
              · {starCount}
            </span>
          )}
          <ExternalLink
            size={10}
            className="shrink-0 opacity-0 transition group-hover:opacity-65"
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onDismiss()
          }}
          title={t('不再提示', 'Dismiss')}
          aria-label={t('不再提示', 'Dismiss')}
          className="hs-icon-btn !h-5 !w-5 shrink-0 opacity-0 transition focus:opacity-100 group-hover:opacity-100"
        >
          <X size={11} />
        </button>
      </div>
    </div>
  )
}

interface UpdateModalStarFooterProps {
  onOpenStar: () => void
  onDismiss: () => void
}

/**
 * Non-intrusive footer strip inside UpdateModal when viewing release notes or updates.
 */
export function UpdateModalStarFooter({ onOpenStar, onDismiss }: UpdateModalStarFooterProps) {
  const { t } = useDesktopI18n()

  return (
    <footer
      aria-label={t('支持开源项目', 'Support open source')}
      className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t px-5 py-3"
      style={{
        borderColor: 'var(--border-subtle)',
        background: 'var(--bg-subtle)',
      }}
    >
      <p className="flex min-w-0 flex-1 items-center gap-2 text-[12px] leading-snug text-[var(--text-secondary)]">
        <Star size={13} className="shrink-0 text-[var(--fox)]" aria-hidden="true" />
        <span>
          {t(
            '开源免费、持续高频更新中 —— 如果 hsocial 帮到了你，欢迎去 GitHub 点个 Star',
            'Free, open-source & actively updated — if hsocial helps you, welcome to star it on GitHub',
          )}
        </span>
      </p>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenStar}
          className="hs-btn-surface inline-flex h-7 items-center gap-1 px-2.5 text-[11.5px] font-medium"
        >
          <span>{t('去点 Star ↗', 'Star on GitHub ↗')}</span>
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="h-7 rounded-[7px] px-2 text-[11.5px] text-[var(--text-tertiary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
        >
          {t('不再提示', "Don't show again")}
        </button>
      </div>
    </footer>
  )
}
