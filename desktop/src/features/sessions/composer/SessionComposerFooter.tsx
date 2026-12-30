import { BookOpen, Folder, GitBranch, GitFork, Monitor, Send } from 'lucide-react'
import { GitBranchPicker } from '../../../components/GitBranchPicker'
import { useDesktopI18n } from '../../../lib/i18n'
import type { AcpPermissionMode, AcpSessionDetail, AcpSessionSummary, WorkbenchProject } from '../../../types'

interface SessionComposerFooterLeftProps {
  session: AcpSessionDetail
  executionHostId: string
  executionHostName: string
  permissionCeiling: AcpPermissionMode
  executionOffline?: boolean
  deniedFolder?: WorkbenchProject['deniedFolder']
  running: boolean
}

export function SessionComposerFooterLeft({
  session,
  executionHostId,
  executionHostName,
  permissionCeiling,
  executionOffline,
  deniedFolder,
  running,
}: SessionComposerFooterLeftProps) {
  const { t } = useDesktopI18n()

  return (
    <>
      <span className="inline-flex items-center gap-1.5 px-1 text-[var(--text-secondary)]" title={executionHostName}>
        <Monitor size={13} />
        <span className="hidden max-w-[140px] truncate @[460px]:inline">{executionHostName}</span>
      </span>
      <span className="inline-flex min-w-0 items-center gap-1.5 px-1 text-[var(--text-secondary)]" title={session.projectName || ''}>
        <Folder size={13} className="shrink-0 text-[var(--accent)]" />
        <span className="max-w-[140px] truncate">{session.projectName || t('默认工作区', 'Default workspace')}</span>
      </span>
      {session.worktreeBranch && (
        <span
          className="inline-flex max-w-[160px] items-center gap-1 rounded-[6px] border px-1.5 py-0.5 font-mono-code text-[10.5px]"
          style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
          title={session.worktreePath || session.worktreeBranch}
        >
          <GitFork size={10.5} style={{ color: session.worktreeRemoved ? 'var(--text-tertiary)' : 'var(--fox)' }} className="shrink-0" />
          <span className="truncate">
            {session.worktreeRemoved
              ? t(`Worktree 已移除 · ${session.worktreeBranch}`, `Worktree removed · ${session.worktreeBranch}`)
              : session.worktreeBranch}
          </span>
        </span>
      )}
      {session.projectId && !deniedFolder && !session.worktreeBranch && (
        <GitBranchPicker
          hostId={executionHostId}
          projectId={session.projectId}
          projectName={session.projectName ?? ''}
          hostName={executionHostName}
          running={running}
          readOnly={permissionCeiling === 'readonly'}
          offline={executionOffline}
        />
      )}
    </>
  )
}

interface SessionComposerFooterRightProps {
  session: AcpSessionDetail
  permissionMode: AcpPermissionMode
  permissionCeiling: AcpPermissionMode
  executionOffline?: boolean
  running: boolean
  latestAssistantText: string | null
  parentSession: AcpSessionSummary | null
  onDistillToWiki?: () => void
  onReportToParentSession?: (parentSessionId: string, summaryText: string) => Promise<void>
  onDelegateSubAgent?: unknown
  onOpenDelegate: () => void
}

export function SessionComposerFooterRight({
  session,
  permissionMode,
  permissionCeiling,
  executionOffline,
  running,
  latestAssistantText,
  parentSession,
  onDistillToWiki,
  onReportToParentSession,
  onDelegateSubAgent,
  onOpenDelegate,
}: SessionComposerFooterRightProps) {
  const { t } = useDesktopI18n()
  const canDistill = Boolean(
    onDistillToWiki &&
      permissionMode !== 'readonly' &&
      permissionCeiling !== 'readonly' &&
      !executionOffline &&
      latestAssistantText &&
      !running,
  )
  const canReport = Boolean(parentSession && onReportToParentSession && latestAssistantText && !running)
  const canDelegate = Boolean(onDelegateSubAgent)

  if (!canDistill && !canReport && !canDelegate) return null

  return (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      {canDistill && onDistillToWiki && (
        <button
          type="button"
          onClick={onDistillToWiki}
          title={t('让当前 Agent 将本会话关键结论整理沉淀至共享知识库 Wiki', 'Distill key findings from this session into the shared Wiki')}
          className="inline-flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          <BookOpen size={11.5} className="shrink-0" />
          <span className="hidden @[540px]:inline">{t('沉淀至 Wiki', 'Distill to Wiki')}</span>
        </button>
      )}
      {canReport && parentSession && onReportToParentSession && latestAssistantText && (
        <button
          type="button"
          onClick={() =>
            void onReportToParentSession(
              parentSession.id,
              `【子 Agent 汇报 · ${session.title}】\n${latestAssistantText.slice(0, 4000)}`,
            )
          }
          title={t(`将本会话最新结论汇入父会话「${parentSession.title}」`, `Send latest reply back to parent "${parentSession.title}"`)}
          className="inline-flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          <Send size={11} className="shrink-0" />
          <span>{t('汇入父会话', 'Report to parent')}</span>
        </button>
      )}
      {canDelegate && (
        <button
          type="button"
          onClick={onOpenDelegate}
          title={t('派生一个或多个子 Agent 并行处理任务（不打断主对话）', 'Delegate task to one or more parallel sub-agent sessions')}
          className="inline-flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          <GitBranch size={12} className="shrink-0" style={{ color: 'var(--send)' }} />
          <span className="hidden @[500px]:inline">{t('委派子 Agent', 'Delegate')}</span>
          <span className="@[500px]:hidden">{t('委派', 'Delegate')}</span>
        </button>
      )}
    </div>
  )
}
