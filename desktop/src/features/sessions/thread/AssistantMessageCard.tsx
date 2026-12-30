import { Check, Copy, Eye } from 'lucide-react'
import { memo, useEffect, useMemo, useState } from 'react'
import { AgentMark } from '../../../components/AgentMark'
import { ChatImage } from '../../../components/SessionPreviews'
import { stripBotActionTags } from '../../../lib/bot-text'
import {
  extractPreviewableFilesFromText,
  isImageFile,
  uniqueFileTargets,
} from '../../../lib/file-preview-utils'
import { useDesktopI18n } from '../../../lib/i18n'
import {
  formatCompactTokens,
  formatDurationCompact,
  type EntryTelemetry,
} from '../../../lib/session-telemetry'
import type { AcpSessionDetail } from '../../../types'
import { HsocialMarkdownProse } from '../markdown/MarkdownDocument'
import { probeReplyFilesBatched } from './file-probe-batcher'

/** Files a reply offers: each real file once, and only files that exist (batched & cached). */
export const ReplyFiles = memo(function ReplyFiles({
  files,
  session,
  hostId,
  settled,
  listed,
  onOpen,
}: {
  files: string[]
  session: AcpSessionDetail
  hostId: string
  settled: boolean
  listed: string[]
  onOpen: (target: string) => void
}) {
  const { t } = useDesktopI18n()
  const project = useMemo(
    () =>
      session.projectId
        ? { id: session.projectId, path: session.projectPath, worktreePath: session.worktreePath ?? null }
        : null,
    [session.projectId, session.projectPath, session.worktreePath],
  )
  const unique = useMemo(
    () => uniqueFileTargets(files, project, session.id, listed),
    [files, project, session.id, listed],
  )
  const key = useMemo(() => unique.map((f) => f.target).join('\n'), [unique])
  const [missing, setMissing] = useState<string[]>([])

  useEffect(() => {
    if (hostId !== 'local' || !settled || !key) return
    let live = true
    void probeReplyFilesBatched(key.split('\n'), {
      hostId,
      sessionId: session.id,
      worktreePath: session.worktreePath ?? null,
      projectId: session.projectId ?? null,
      revision: session.updatedAt,
    })
      .then((res) => {
        if (live) setMissing(res)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [key, hostId, settled, session.id, session.worktreePath, session.projectId, session.updatedAt])

  const shown = useMemo(
    () => (missing.length === 0 ? unique : unique.filter((f) => !missing.includes(f.target))),
    [missing, unique],
  )
  if (!shown.length) return null
  return (
    <div className="hs-reply-files flex flex-wrap items-center gap-2 pt-1">
      {shown.map(({ ref, target }) => {
        const name = target.split('/').pop() || target
        if (isImageFile(name)) {
          return (
            <ChatImage
              key={target}
              name={name}
              target={target}
              hostId={hostId}
              sessionId={session.id}
              worktreePath={session.worktreePath ?? null}
              projectId={session.projectId ?? null}
              onOpen={() => onOpen(ref)}
            />
          )
        }
        return (
          <button
            key={target}
            type="button"
            onClick={() => onOpen(ref)}
            data-quotable-file={target}
            data-quotable-label={name}
            data-quotable-kind="file"
            data-quotable-open-target={target}
            title={t('点击在右侧预览，右键可引用到回复', 'Preview in right pane, right-click to quote')}
            className="flex max-w-full cursor-pointer items-center gap-2 rounded-[10px] border px-3 py-1.5 text-left text-[12px] transition hover:bg-[var(--bg-hover)]"
            style={{ background: 'var(--bg-card)', borderColor: 'var(--border-default)' }}
          >
            <span className="rounded px-1.5 py-0.5 font-mono-code text-[10px] font-bold" style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}>
              {(name.split('.').pop() || '').toUpperCase()}
            </span>
            <span className="max-w-[260px] truncate font-medium" style={{ color: 'var(--text-primary)' }}>{name}</span>
            <Eye size={13} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />
          </button>
        )
      })}
    </div>
  )
})

function metricsEqual(a: EntryTelemetry | undefined, b: EntryTelemetry | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.tokens === b.tokens &&
    a.durationMs === b.durationMs &&
    a.tokPerSec === b.tokPerSec &&
    a.reported === b.reported &&
    a.inputTokens === b.inputTokens &&
    a.cachedTokens === b.cachedTokens &&
    a.cost?.amount === b.cost?.amount
  )
}

export interface AssistantMessageCardProps {
  entryId: string
  text: string
  streaming: boolean
  agentId: string
  session: AcpSessionDetail
  executionHostId: string
  hasPreviewHandler: boolean
  listed: string[]
  listedKey: string
  entryMetric?: EntryTelemetry
  onCopyCode: (code: string) => void
  onCopyReply: (text: string) => void
  onPreviewFile: (ref: string) => void
  onRunCommand?: (command: string) => Promise<boolean>
}

/**
 * Memoized Assistant response block.
 * Isolates finalized historical replies from streaming updates on later turns so
 * Markdown parsing, file-reference extraction, and React DOM diffing run zero times
 * when unrelated session chunks arrive.
 */
export const AssistantMessageCard = memo(
  function AssistantMessageCard({
    text,
    streaming,
    agentId,
    session,
    executionHostId,
    hasPreviewHandler,
    listed,
    entryMetric,
    onCopyCode,
    onCopyReply,
    onPreviewFile,
    onRunCommand,
  }: AssistantMessageCardProps) {
    const { t } = useDesktopI18n()
    const [copied, setCopied] = useState(false)

    const displayAssistantText = useMemo(() => stripBotActionTags(text), [text])
    const previewFiles = useMemo(
      () => (hasPreviewHandler ? extractPreviewableFilesFromText(displayAssistantText) : []),
      [displayAssistantText, hasPreviewHandler],
    )

    const handleCopySelf = () => {
      onCopyReply(displayAssistantText)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }

    return (
      <div
        data-quotable-source={t('AI 回复', 'AI Reply')}
        data-quotable-kind="assistant"
        className="group space-y-2"
      >
        <HsocialMarkdownProse
          text={displayAssistantText}
          streaming={streaming}
          onCopy={onCopyCode}
          onPreviewFile={onPreviewFile}
          onRunCommand={onRunCommand}
        />
        {previewFiles.length > 0 && hasPreviewHandler && (
          <ReplyFiles
            files={previewFiles}
            session={session}
            hostId={executionHostId}
            settled={!streaming}
            listed={listed}
            onOpen={onPreviewFile}
          />
        )}
        <div
          data-select-none
          className="flex flex-wrap items-center gap-2 border-t pt-1.5 text-[11px]"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--thread-faint)' }}
        >
          <AgentMark agentId={agentId} size={12} />
          {entryMetric && (entryMetric.reported || entryMetric.durationMs > 0) && (
            <div
              className="tabular flex flex-wrap items-center gap-1.5"
              title={entryMetric.reported
                ? t('以上数据由 Agent 返回', 'Reported by the agent')
                : t('该 Agent 未返回用量，仅显示耗时', 'Agent did not report usage; showing duration only')}
            >
              {entryMetric.tokPerSec !== null && (
                <span
                  className="rounded-[5px] px-1.5 py-0.2 font-semibold"
                  style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
                >
                  {entryMetric.tokPerSec} tok/s
                </span>
              )}
              {entryMetric.reported && typeof entryMetric.inputTokens === 'number' && (
                <span
                  className="rounded-[5px] px-1.5 py-0.2"
                  style={{ background: 'var(--bg-card-soft)', color: 'var(--text-secondary)' }}
                >
                  ↑ {formatCompactTokens(entryMetric.inputTokens)}
                  {entryMetric.cachedTokens ? ` (${t('缓存', 'cached')} ${formatCompactTokens(entryMetric.cachedTokens)})` : ''}
                </span>
              )}
              {entryMetric.reported && (
                <span
                  className="rounded-[5px] px-1.5 py-0.2"
                  style={{ background: 'var(--bg-card-soft)', color: 'var(--text-secondary)' }}
                >
                  ↓ {formatCompactTokens(entryMetric.tokens)} tok
                </span>
              )}
              {entryMetric.durationMs > 0 && (
                <span>{formatDurationCompact(entryMetric.durationMs)}</span>
              )}
              {entryMetric.cost && entryMetric.cost.amount > 0 && (
                <span>${entryMetric.cost.amount.toFixed(entryMetric.cost.amount < 0.1 ? 4 : 2)}</span>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={handleCopySelf}
            className="ml-auto inline-flex items-center gap-1 opacity-60 transition hover:opacity-100 hover:text-[var(--text-primary)]"
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
            <span>{t('复制', 'Copy')}</span>
          </button>
        </div>
      </div>
    )
  },
  (prev, next) =>
    prev.entryId === next.entryId &&
    prev.text === next.text &&
    prev.streaming === next.streaming &&
    prev.agentId === next.agentId &&
    prev.session.id === next.session.id &&
    prev.session.projectId === next.session.projectId &&
    prev.executionHostId === next.executionHostId &&
    prev.hasPreviewHandler === next.hasPreviewHandler &&
    prev.listedKey === next.listedKey &&
    prev.onCopyCode === next.onCopyCode &&
    prev.onCopyReply === next.onCopyReply &&
    prev.onPreviewFile === next.onPreviewFile &&
    prev.onRunCommand === next.onRunCommand &&
    metricsEqual(prev.entryMetric, next.entryMetric),
)
