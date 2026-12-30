import { ArrowUpFromLine, Check, GitCommitHorizontal, GitPullRequest } from 'lucide-react'
import { useDesktopI18n } from '../../lib/i18n'

interface ProjectGitActionsFooterProps {
  hasChanges: boolean
  disabled: boolean
  commitMessage: string
  prFormOpen: boolean
  prTitle: string
  prBody: string
  onChangeCommitMessage: (val: string) => void
  onCommit: () => void
  onPush: () => void
  onTogglePrForm: () => void
  onChangePrTitle: (val: string) => void
  onChangePrBody: (val: string) => void
  onSubmitPr: () => void
}

export function ProjectGitActionsFooter({
  hasChanges,
  disabled,
  commitMessage,
  prFormOpen,
  prTitle,
  prBody,
  onChangeCommitMessage,
  onCommit,
  onPush,
  onTogglePrForm,
  onChangePrTitle,
  onChangePrBody,
  onSubmitPr,
}: ProjectGitActionsFooterProps) {
  const { t } = useDesktopI18n()

  if (!hasChanges && !prFormOpen) return null

  return (
    <div
      className="shrink-0 space-y-2 border-t px-3 py-2.5"
      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
    >
      {prFormOpen && (
        <div
          className="space-y-1.5 rounded-[8px] border p-2"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card-soft)' }}
        >
          <input
            value={prTitle}
            onChange={(e) => onChangePrTitle(e.target.value)}
            placeholder={t('PR 标题…', 'Pull Request title…')}
            className="w-full rounded-[6px] border bg-[var(--bg-card)] px-2 py-1 text-[11.5px] outline-none"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
          <textarea
            value={prBody}
            onChange={(e) => onChangePrBody(e.target.value)}
            rows={2}
            placeholder={t('变更摘要（可选）…', 'Summary (optional)…')}
            className="w-full resize-none rounded-[6px] border bg-[var(--bg-card)] px-2 py-1 text-[11.5px] outline-none"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={onTogglePrForm}
              className="rounded-[6px] border px-2 py-0.5 text-[11px]"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
            >
              {t('取消', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={disabled || !prTitle.trim()}
              onClick={onSubmitPr}
              className="inline-flex items-center gap-1 rounded-[6px] px-2.5 py-0.5 text-[11px] font-medium disabled:opacity-45"
              style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
            >
              <Check size={11} />
              <span>{t('创建 PR', 'Create PR')}</span>
            </button>
          </div>
        </div>
      )}

      {hasChanges && (
        <div className="flex items-center gap-1.5">
          <input
            value={commitMessage}
            onChange={(e) => onChangeCommitMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                if (!disabled) onCommit()
              }
            }}
            placeholder={t('提交信息（先暂存改动）…', 'Commit message (stage files first)…')}
            className="min-w-0 flex-1 rounded-[7px] border px-2.5 py-1 text-[11.5px] outline-none"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)', background: 'var(--bg-app)' }}
          />
          <button
            type="button"
            disabled={disabled || !commitMessage.trim()}
            onClick={onCommit}
            title={t('提交已暂存的改动', 'Commit staged changes')}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium disabled:opacity-40"
            style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
          >
            <GitCommitHorizontal size={12} />
            <span>{t('提交', 'Commit')}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onPush}
            title={t('安全推送当前分支', 'Push current branch')}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
          >
            <ArrowUpFromLine size={12} />
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onTogglePrForm}
            title={t('创建 Pull Request', 'Create Pull Request')}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border transition hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
          >
            <GitPullRequest size={12} />
          </button>
        </div>
      )}
    </div>
  )
}
