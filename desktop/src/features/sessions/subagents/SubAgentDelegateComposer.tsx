import {
  AlertCircle,
  ArrowLeft,
  ArrowUp,
  Check,
  Folder,
  GitBranch,
  Monitor,
  Paperclip,
  Tag,
  X,
} from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { AgentModelPicker, getModelEffortInfo } from '../../../components/AgentModelPicker'
import { useDesktopI18n } from '../../../lib/i18n'
import type { AcpAgentInfo } from '../../../types'
import { BrandOrbitLoader } from '../../../components/BrandOrbitLoader'

export interface SubAgentDelegateComposerProps {
  agents: AcpAgentInfo[]
  hostId: string
  hostName: string
  projectName?: string | null
  parentTitle: string
  agentId: string
  modelId: string
  effort: string | null
  copies: number
  role: string
  prompt: string
  hasLatestReply: boolean
  includeLatestReply: boolean
  submitting: boolean
  error?: string | null
  onChangeAgentModel: (agentId: string, modelId: string, effort?: string | null) => void
  onChangeEffort: (effort: string | null) => void
  onChangeCopies: (copies: number) => void
  onChangeRole: (role: string) => void
  onChangePrompt: (prompt: string) => void
  onChangeIncludeLatestReply: (include: boolean) => void
  onRefreshAgents?: (discoverModels?: boolean | string) => Promise<void> | void
  onInstallAgent?: (agentId: string) => void
  onUpdateAgent?: (agentId: string) => void
  onCancelAgentJob?: (agentId: string) => void
  onCopyInstallCmd?: (cmd: string) => void
  onSubmit: () => Promise<void> | void
  onClose: () => void
}

/**
 * Bottom-docked Sub-Agent Delegation Composer sharing the exact `.ks-composer-shell` /
 * `.ks-composer-card` craft of HsocialComposer. Keeps all authoring and task dispatch
 * anchored at the bottom composer dock so the top header stays strictly read/view-only.
 */
export const SubAgentDelegateComposer = memo(function SubAgentDelegateComposer({
  agents,
  hostId,
  hostName,
  projectName,
  parentTitle,
  agentId,
  modelId,
  effort,
  copies,
  role,
  prompt,
  hasLatestReply,
  includeLatestReply,
  submitting,
  error = null,
  onChangeAgentModel,
  onChangeEffort,
  onChangeCopies,
  onChangeRole,
  onChangePrompt,
  onChangeIncludeLatestReply,
  onRefreshAgents,
  onInstallAgent,
  onUpdateAgent,
  onCancelAgentJob,
  onCopyInstallCmd,
  onSubmit,
  onClose,
}: SubAgentDelegateComposerProps) {
  const { t } = useDesktopI18n()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const compositionEndAtRef = useRef(0)
  const [localError, setLocalError] = useState<string | null>(null)

  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
    return () => window.cancelAnimationFrame(id)
  }, [])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 44), 160)}px`
  }, [prompt])

  const canSubmit = Boolean(prompt.trim()) && !submitting
  const displayError = error || localError

  const triggerSubmit = async () => {
    if (!canSubmit) return
    setLocalError(null)
    try {
      await onSubmit()
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div
      role="region"
      aria-label={t('委派子 Agent 协作任务', 'Delegate sub-agent task')}
      className="ks-composer-shell @container"
    >
      <div
        className="ks-composer-card px-3.5 pt-2.5 pb-2.5"
        style={{
          borderColor: 'var(--fox-border)',
        }}
      >
        {/* Compact Mode Header inside Composer Card */}
        <div
          className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b pb-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold"
              style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
            >
              <GitBranch size={11.5} />
              <span>{t('委派子 Agent', 'Delegate Sub-Agent')}</span>
            </span>
            <span className="hidden truncate text-[11.5px] @[520px]:inline" style={{ color: 'var(--text-tertiary)' }}>
              {t('派生独立子会话并行执行，不打断当前对话', 'Runs in parallel child session(s) without interrupting this thread')}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div
              role="group"
              aria-label={t('并行副本数', 'Parallel copies')}
              className="inline-flex items-center gap-0.5 rounded-[7px] border px-1 py-0.5 text-[11px]"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
            >
              <span className="px-1" style={{ color: 'var(--text-tertiary)' }}>
                {t('并行', 'Copies')}
              </span>
              {[1, 2, 3].map((n) => {
                const active = copies === n
                return (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={active}
                    disabled={submitting}
                    onClick={() => onChangeCopies(n)}
                    className="tabular h-[20px] rounded-[5px] px-1.5 text-[11px] font-medium transition"
                    style={{
                      background: active ? 'var(--fill-ink)' : 'transparent',
                      color: active ? 'var(--on-fill)' : 'var(--text-secondary)',
                    }}
                  >
                    ×{n}
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              onClick={onClose}
              title={t('返回主对话 (Esc)', 'Back to main composer (Esc)')}
              aria-label={t('返回主对话', 'Back to main composer')}
              className="flex h-6 w-6 items-center justify-center rounded-[7px] transition hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <X size={13.5} />
            </button>
          </div>
        </div>

        {displayError && (
          <div
            role="alert"
            className="mb-2 flex items-center gap-1.5 rounded-[8px] border px-2.5 py-1.5 text-[11.5px]"
            style={{ background: 'var(--danger-tint)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}
          >
            <AlertCircle size={13} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{displayError}</span>
            <button
              type="button"
              onClick={() => setLocalError(null)}
              aria-label={t('关闭错误提示', 'Dismiss error')}
              className="rounded p-0.5 hover:bg-black/10"
            >
              <X size={11} />
            </button>
          </div>
        )}

        {/* Multi-Line Task Prompt Textarea */}
        <textarea
          ref={textareaRef}
          value={prompt}
          readOnly={submitting}
          rows={2}
          onChange={(e) => {
            if (localError) setLocalError(null)
            onChangePrompt(e.target.value)
          }}
          onCompositionEnd={() => {
            compositionEndAtRef.current = Date.now()
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Escape') {
              e.preventDefault()
              onClose()
              return
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              if (Date.now() - compositionEndAtRef.current < 65) return
              e.preventDefault()
              void triggerSubmit()
            }
          }}
          placeholder={t(
            '输入要委派给子 Agent 的任务指令…（Enter 立即派发，Shift+Enter 换行，Esc 返回主对话）',
            'Describe the delegated task for the sub-agent… (Enter to dispatch, Shift+Enter for newline, Esc to cancel)',
          )}
          className="w-full resize-none bg-transparent text-[14px] leading-[1.55] outline-none placeholder:text-[var(--text-placeholder)]"
          style={{ color: 'var(--text-primary)' }}
        />

        {/* Bottom Control Row (mirrors HsocialComposer muscle memory) */}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 pt-0.5">
          {/* Left: Role Badge Input + Latest Context Toggle Pill */}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <label
              className="inline-flex h-[28px] items-center gap-1.5 rounded-[8px] border px-2 transition focus-within:border-[var(--border-strong)]"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card-soft)' }}
            >
              <Tag size={12} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />
              <input
                type="text"
                value={role}
                disabled={submitting}
                onChange={(e) => onChangeRole(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    onClose()
                  }
                }}
                placeholder={t('角色标签（可选）', 'Role badge (optional)')}
                aria-label={t('子 Agent 角色标签', 'Sub-agent role badge')}
                className="w-[126px] bg-transparent text-[12px] outline-none placeholder:text-[var(--text-placeholder)] @[540px]:w-[156px]"
                style={{ color: 'var(--text-primary)' }}
              />
            </label>

            {hasLatestReply && (
              <button
                type="button"
                role="switch"
                aria-checked={includeLatestReply}
                disabled={submitting}
                onClick={() => onChangeIncludeLatestReply(!includeLatestReply)}
                title={t(
                  '自动将当前会话最新回复摘要作为上下文附带给子 Agent',
                  'Attach the latest reply from this session as context',
                )}
                className="inline-flex h-[28px] items-center gap-1.5 rounded-[8px] border px-2 text-[11.5px] font-medium transition hover:brightness-95"
                style={{
                  background: includeLatestReply ? 'var(--accent-soft)' : 'var(--bg-card-soft)',
                  borderColor: includeLatestReply ? 'var(--accent-border)' : 'var(--border-default)',
                  color: includeLatestReply ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                {includeLatestReply ? <Check size={12} strokeWidth={2.5} /> : <Paperclip size={12} />}
                <span>{t('附带最新结论', 'Attach latest reply')}</span>
              </button>
            )}
          </div>

          {/* Right: Real AgentModelPicker + Primary Dispatch Button */}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <AgentModelPicker
              agents={agents}
              selectedAgentId={agentId}
              selectedModelId={modelId}
              selectedEffort={effort}
              disabled={submitting}
              placement="top"
              providerHostId={hostId}
              onSelectAgentModel={(nextAgentId, nextModelId, nextEffort) => {
                const ag = agents.find((a) => a.id === nextAgentId)
                const resolvedEff =
                  nextEffort !== undefined
                    ? nextEffort
                    : (() => {
                        const info = getModelEffortInfo(ag, nextModelId)
                        return info.efforts.length > 0 ? info.defaultEffort : null
                      })()
                onChangeAgentModel(nextAgentId, nextModelId, resolvedEff)
              }}
              onChangeEffort={onChangeEffort}
              onRefreshAgents={onRefreshAgents}
              onInstallAgent={onInstallAgent}
              onUpdateAgent={onUpdateAgent}
              onCancelAgentJob={onCancelAgentJob}
              onCopyInstallCmd={onCopyInstallCmd}
            />

            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => void triggerSubmit()}
              title={copies > 1 ? t(`并行派发 ${copies} 个子会话 (Enter)`, `Spawn ${copies} sub-agents (Enter)`) : t('立即派发子 Agent (Enter)', 'Dispatch sub-agent (Enter)')}
              className="ml-0.5 inline-flex h-[30px] shrink-0 items-center justify-center gap-1 rounded-full px-3 text-[12px] font-semibold transition"
              style={{
                background: submitting ? 'var(--bg-subtle)' : canSubmit ? 'var(--send)' : 'var(--bg-subtle)',
                color: submitting ? 'var(--text-secondary)' : canSubmit ? '#ffffff' : 'var(--text-disabled)',
                cursor: canSubmit ? 'pointer' : 'default',
              }}
            >
              {submitting ? (
                <BrandOrbitLoader size="xs" />
              ) : (
                <>
                  <span>{copies > 1 ? t(`派发 ×${copies}`, `Spawn ×${copies}`) : t('派发', 'Dispatch')}</span>
                  <ArrowUp size={14} strokeWidth={2.3} />
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Matching 36px Bottom Tray Strip (zero vertical jump when switching with main composer) */}
      <div className="relative flex min-h-[36px] flex-wrap items-center justify-between gap-2 px-3 py-1 text-[12px]">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
          <span className="inline-flex items-center gap-1.5 px-1" title={hostName}>
            <Monitor size={13} />
            <span className="hidden max-w-[120px] truncate @[460px]:inline">{hostName}</span>
          </span>
          <span className="inline-flex min-w-0 items-center gap-1.5 px-1" title={projectName || ''}>
            <Folder size={13} className="shrink-0 text-[var(--accent)]" />
            <span className="max-w-[130px] truncate">{projectName || t('默认工作区', 'Default workspace')}</span>
          </span>
          <span className="hidden max-w-[200px] truncate text-[11.5px] @[580px]:inline" style={{ color: 'var(--text-tertiary)' }} title={parentTitle}>
            · {t(`派生自「${parentTitle}」`, `From "${parentTitle}"`)}
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          <ArrowLeft size={12} />
          <span>{t('返回主对话', 'Back to chat')}</span>
          <kbd
            className="font-mono-code ml-0.5 hidden rounded border px-1 text-[10px] @[480px]:inline"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-tertiary)' }}
          >
            Esc
          </kbd>
        </button>
      </div>
    </div>
  )
})
