import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConfirmRequest } from '../../components/ConfirmModal'
import { openExternalUrl } from '../../lib/api'
import { workspaceRpc } from '../../lib/execution'
import { useDesktopI18n } from '../../lib/i18n'
import type { GitCommitResp, GitCreatePrResp, GitPushResp } from '../../types'

export interface GitChangedFile {
  path: string
  displayPath?: string
  oldPath?: string
  code: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
}

export interface GitStatusResp {
  projectId: string
  projectName?: string
  isGit: boolean
  branch: string | null
  head?: string | null
  totalChangedCount?: number
  truncated?: boolean
  changedFiles: GitChangedFile[]
}

export interface WorktreeRemovedContext {
  hostId: string
  sessionId: string | null
  projectId: string
  worktreePath: string
}

interface UseProjectGitActionsOptions {
  hostId: string
  pickedId: string
  sessionId: string | null
  worktreePath: string | null
  worktreeBranch: string | null
  worktreeRemoved: boolean
  gitStatus: GitStatusResp | null
  loading: boolean
  onGitStatusChange: (status: GitStatusResp) => void
  onGitChangedCount?: (count: number) => void
  onReloadGit: (pid: string, withDiff: boolean, silent: boolean) => Promise<void>
  onRequestConfirm?: (req: ConfirmRequest) => void
  onWorktreeRemoved?: (ctx: WorktreeRemovedContext) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

/**
 * Single-responsibility Git staging / commit / push / PR / worktree-removal controller.
 * Scoped strictly by (hostId, projectId, worktreePath) to prevent stale cross-worktree writes.
 */
export function useProjectGitActions({
  hostId,
  pickedId,
  sessionId,
  worktreePath,
  worktreeBranch,
  worktreeRemoved,
  gitStatus,
  loading,
  onGitStatusChange,
  onGitChangedCount,
  onReloadGit,
  onRequestConfirm,
  onWorktreeRemoved,
  onToast,
}: UseProjectGitActionsOptions) {
  const { t } = useDesktopI18n()
  const [commitMessage, setCommitMessage] = useState('')
  const [gitActionBusy, setGitActionBusy] = useState<string | null>(null)
  const [prFormOpen, setPrFormOpen] = useState(false)
  const [prTitle, setPrTitle] = useState('')
  const [prBody, setPrBody] = useState('')

  const contextKey = `${hostId}:${pickedId}:${worktreePath ?? ''}`
  const activeContextRef = useRef(contextKey)
  activeContextRef.current = contextKey

  useEffect(() => {
    setCommitMessage('')
    setPrFormOpen(false)
    setPrTitle('')
    setPrBody('')
  }, [contextKey])

  const gitWriteDisabled =
    gitActionBusy !== null ||
    loading ||
    worktreeRemoved ||
    !gitStatus ||
    gitStatus.projectId !== pickedId

  const runWithConfirm = useCallback(
    (req: Omit<ConfirmRequest, 'onConfirm'>, action: () => Promise<void>) => {
      if (onRequestConfirm) {
        onRequestConfirm({ ...req, onConfirm: action })
      } else {
        void action()
      }
    },
    [onRequestConfirm],
  )

  const handleStageToggle = useCallback(
    async (paths: string[], stage: boolean, all = false) => {
      if (!pickedId || worktreeRemoved) return
      const runStage = async () => {
        const expectedCtx = activeContextRef.current
        setGitActionBusy(stage ? 'stage' : 'unstage')
        try {
          const res = await workspaceRpc<{ status?: GitStatusResp }>(
            hostId,
            stage ? 'projects.gitStage' : 'projects.gitUnstage',
            {
              projectId: pickedId,
              paths,
              all,
              ...(worktreePath ? { worktreePath } : {}),
            },
          )
          if (activeContextRef.current !== expectedCtx) return
          if (res?.status) {
            onGitStatusChange(res.status)
            onGitChangedCount?.(res.status.totalChangedCount ?? res.status.changedFiles?.length ?? 0)
          } else {
            await onReloadGit(pickedId, true, true)
          }
        } catch (err) {
          onToast?.('error', stage ? t('暂存失败', 'Stage failed') : t('取消暂存失败', 'Unstage failed'), err instanceof Error ? err.message : String(err))
        } finally {
          setGitActionBusy(null)
        }
      }
      if (all && gitStatus?.truncated) {
        const total = gitStatus.totalChangedCount ?? gitStatus.changedFiles.length
        runWithConfirm(
          {
            title: stage
              ? t('确认暂存工作区全部改动', 'Stage all files in working tree?')
              : t('确认取消工作区全部暂存', 'Unstage all files in working tree?'),
            description: stage
              ? t(
                  `列表仅显示前 ${gitStatus.changedFiles.length} 个文件，全部暂存将包含全部 ${total} 个变更文件。`,
                  `Only the first ${gitStatus.changedFiles.length} files are shown. Staging all affects all ${total} changed files.`,
                )
              : t(
                  `列表仅显示前 ${gitStatus.changedFiles.length} 个文件，取消全部暂存将作用于全部 ${total} 个变更文件。`,
                  `Only the first ${gitStatus.changedFiles.length} files are shown. Unstaging all affects all ${total} changed files.`,
                ),
            confirmLabel: stage ? t('确认全暂存', 'Stage all') : t('确认全部取消暂存', 'Unstage all'),
          },
          runStage,
        )
        return
      }
      await runStage()
    },
    [gitStatus?.changedFiles.length, gitStatus?.totalChangedCount, gitStatus?.truncated, hostId, onGitChangedCount, onGitStatusChange, onReloadGit, onToast, pickedId, runWithConfirm, t, worktreePath, worktreeRemoved],
  )

  const handleCommit = useCallback(() => {
    const msg = commitMessage.trim()
    if (!pickedId || !msg || worktreeRemoved || !gitStatus) return
    const liveBranch = gitStatus.branch || worktreeBranch || 'HEAD'
    const liveHead = gitStatus.head ?? undefined
    const expectedCtx = activeContextRef.current
    runWithConfirm(
      {
        title: t('确认提交当前已暂存改动', 'Commit staged changes'),
        description: t(`分支：${liveBranch}\n提交信息：${msg}`, `Branch: ${liveBranch}\nMessage: ${msg}`),
        confirmLabel: t('确认提交', 'Commit'),
      },
      async () => {
        setGitActionBusy('commit')
        try {
          const res = await workspaceRpc<GitCommitResp>(hostId, 'projects.gitCommit', {
            projectId: pickedId,
            message: msg,
            confirmed: true,
            ...(gitStatus.branch ? { expectedBranch: gitStatus.branch } : {}),
            ...(liveHead ? { expectedHead: liveHead } : {}),
            ...(worktreePath ? { worktreePath } : {}),
          })
          if (activeContextRef.current !== expectedCtx) return
          setCommitMessage('')
          onToast?.('success', t('已创建 Git 提交', 'Commit created'), res.summary || res.sha || undefined)
          await onReloadGit(pickedId, true, true)
        } catch (err) {
          onToast?.('error', t('提交失败', 'Commit failed'), err instanceof Error ? err.message : String(err))
        } finally {
          setGitActionBusy(null)
        }
      },
    )
  }, [commitMessage, gitStatus, hostId, onReloadGit, onToast, pickedId, runWithConfirm, t, worktreeBranch, worktreePath, worktreeRemoved])

  const handlePush = useCallback(() => {
    if (!pickedId || worktreeRemoved || !gitStatus) return
    const liveBranch = gitStatus.branch || worktreeBranch || 'HEAD'
    const liveHead = gitStatus.head ?? undefined
    runWithConfirm(
      {
        title: t(`推送分支「${liveBranch}」到远端`, `Push branch "${liveBranch}"`),
        description: t('仅执行普通安全推送（绝不使用 --force）。', 'Standard safe push only (never uses --force).'),
        confirmLabel: t('确认推送', 'Push'),
      },
      async () => {
        setGitActionBusy('push')
        try {
          const res = await workspaceRpc<GitPushResp>(hostId, 'projects.gitPush', {
            projectId: pickedId,
            setUpstream: true,
            confirmed: true,
            ...(gitStatus.branch ? { expectedBranch: gitStatus.branch } : {}),
            ...(liveHead ? { expectedHead: liveHead } : {}),
            ...(worktreePath ? { worktreePath } : {}),
          })
          onToast?.('success', t('已推送至远端', 'Pushed to remote'), `${res.remote}/${res.branch || liveBranch}`)
        } catch (err) {
          onToast?.('error', t('推送失败', 'Push failed'), err instanceof Error ? err.message : String(err))
        } finally {
          setGitActionBusy(null)
        }
      },
    )
  }, [gitStatus, hostId, onToast, pickedId, runWithConfirm, t, worktreeBranch, worktreePath, worktreeRemoved])

  const handleCreatePr = useCallback(() => {
    const title = prTitle.trim()
    if (!pickedId || !title || worktreeRemoved || !gitStatus) return
    const liveBranch = gitStatus.branch || worktreeBranch || 'HEAD'
    const liveHead = gitStatus.head ?? undefined
    const expectedCtx = activeContextRef.current
    runWithConfirm(
      {
        title: t(`创建 Pull Request (${liveBranch})`, `Create Pull Request (${liveBranch})`),
        description: title,
        confirmLabel: t('确认创建 PR', 'Create PR'),
      },
      async () => {
        setGitActionBusy('pr')
        try {
          const res = await workspaceRpc<GitCreatePrResp>(hostId, 'projects.gitCreatePr', {
            projectId: pickedId,
            title,
            body: prBody.trim(),
            confirmed: true,
            ...(gitStatus.branch ? { expectedBranch: gitStatus.branch } : {}),
            ...(liveHead ? { expectedHead: liveHead } : {}),
            ...(worktreePath ? { worktreePath } : {}),
          })
          if (activeContextRef.current === expectedCtx) {
            setPrFormOpen(false)
            setPrTitle('')
            setPrBody('')
          }
          const targetUrl = res.url || res.fallbackUrl
          if (res.url) {
            onToast?.('success', t('Pull Request 已创建', 'Pull Request created'), res.url)
            void openExternalUrl(res.url)
          } else if (targetUrl) {
            onToast?.('info', t('已打开浏览器对比页创建 PR', 'Opening compare URL to create PR'), res.message)
            void openExternalUrl(targetUrl)
          } else {
            onToast?.('info', t('未检测到 gh CLI 鉴权', 'gh CLI not authenticated'), res.message)
          }
        } catch (err) {
          onToast?.('error', t('创建 PR 失败', 'Create PR failed'), err instanceof Error ? err.message : String(err))
        } finally {
          setGitActionBusy(null)
        }
      },
    )
  }, [gitStatus, hostId, onToast, pickedId, prBody, prTitle, runWithConfirm, t, worktreeBranch, worktreePath, worktreeRemoved])

  const handleRemoveWorktree = useCallback(() => {
    if (!pickedId || !worktreePath || worktreeRemoved) return
    const targetCtx: WorktreeRemovedContext = { hostId, sessionId, projectId: pickedId, worktreePath }
    const liveBranch = gitStatus?.branch || worktreeBranch || 'isolated'
    runWithConfirm(
      {
        title: t(`清理 Worktree（${liveBranch}）`, `Remove worktree (${liveBranch})`),
        description: t(
          '仅在工作区干净、无运行中会话且无未交付文件时移除该隔离工作树，不影响主仓库。',
          'Removes the isolated worktree only when idle, clean, and free of unsaved deliverables.',
        ),
        confirmLabel: t('确认清理', 'Remove'),
        danger: true,
      },
      async () => {
        setGitActionBusy('worktree')
        try {
          await workspaceRpc(targetCtx.hostId, 'projects.removeWorktree', {
            projectId: targetCtx.projectId,
            worktreePath: targetCtx.worktreePath,
            confirmed: true,
          })
          onToast?.('success', t('已清理隔离 Worktree', 'Worktree removed'))
          onWorktreeRemoved?.(targetCtx)
        } catch (err) {
          onToast?.('error', t('清理 Worktree 失败', 'Failed to remove worktree'), err instanceof Error ? err.message : String(err))
        } finally {
          setGitActionBusy(null)
        }
      },
    )
  }, [gitStatus?.branch, hostId, onToast, onWorktreeRemoved, pickedId, runWithConfirm, sessionId, t, worktreeBranch, worktreePath, worktreeRemoved])

  return {
    contextKey,
    commitMessage,
    setCommitMessage,
    gitActionBusy,
    gitWriteDisabled,
    prFormOpen,
    setPrFormOpen,
    prTitle,
    setPrTitle,
    prBody,
    setPrBody,
    handleStageToggle,
    handleCommit,
    handlePush,
    handleCreatePr,
    handleRemoveWorktree,
  }
}
