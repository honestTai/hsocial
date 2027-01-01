import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react'
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useDesktopI18n } from '../lib/i18n'
import { useSharedSecondTick } from '../lib/live-clock'
import { summarizeTools, unwrapShellCommand, type ToolStep } from '../lib/step-format'
import { describeToolRuntime } from '../lib/tool-runtime'
import type { AgentPlan } from '../types'
import { BrandOrbitLoader } from './BrandOrbitLoader'
import { StepProgressRing, summarizePlan } from './StepProgressRing'
import { SmoothCollapse } from './SmoothCollapse'
import { RuntimeIconTile } from './ToolRuntimeBadge'

/** Restrained Scheme 2 breathing dot-wave indicator for active thinking states. */
export function ThinkingBars({
  remote = false,
}: {
  agentId?: string | null
  remote?: boolean
} = {}) {
  return (
    <span
      className={`ks-dot-wave ${remote ? 'ks-dot-wave-remote' : 'ks-dot-wave-ember'}`}
      aria-hidden="true"
    >
      <span />
      <span />
      <span />
    </span>
  )
}

function formatStepElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 500) return ''
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return `${min}m ${rem}s`
}

const ToolRow = memo(function ToolRow({
  step,
  nested = false,
  onOpen,
}: {
  step: ToolStep
  nested?: boolean
  onOpen?: () => void
}) {
  const { isEn, t } = useDesktopI18n()
  const { runtime, target, verb, isMonoTarget, tone } = describeToolRuntime(step, isEn)
  const running = step.status === 'running'
  const failed = step.status === 'error'
  const output = (step.output || '').trim()
  const command = unwrapShellCommand((step.command || step.title || '').trim())
  const hasDetail = Boolean(output) || (Boolean(command) && command !== target)
  const now = useSharedSecondTick(running)
  const startedMs = running ? Date.parse(step.at) : NaN
  const liveSec = running && Number.isFinite(startedMs) ? Math.max(0, Math.floor((now - startedMs) / 1000)) : 0
  const doneDuration = typeof step.durationMs === 'number' ? formatStepElapsed(step.durationMs) : ''
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)

  const handleCopyOutput = () => {
    const payload = output || command
    if (!payload) return
    void navigator.clipboard?.writeText(payload).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }

  const handleToggle = () => {
    if (!hasDetail) return
    setExpanded((prev) => {
      const next = !prev
      if (next) onOpen?.()
      return next
    })
  }

  return (
    <div
      data-quotable-source={target || t('工具输出', 'Tool Output')}
      data-quotable-kind="tool"
      className="group/tool relative overflow-hidden text-[12.5px]"
    >
      <button
        type="button"
        aria-expanded={hasDetail ? expanded : undefined}
        onClick={handleToggle}
        className={`flex min-h-[42px] w-full items-center gap-2.5 py-2 pr-3.5 text-left select-none transition-colors ${
 nested ? 'pl-5' : 'pl-3.5'
 } ${hasDetail ? 'cursor-pointer hover:bg-[var(--bg-hover)]' : 'cursor-default'}`}
      >
        <RuntimeIconTile runtime={runtime} loading={running} failed={failed} />

        <span
          className="shrink-0 text-[12px] font-medium"
          style={{ color: failed ? 'var(--danger)' : 'var(--text-primary)' }}
        >
          {verb}
        </span>

        <span
          className={
            isMonoTarget
              ? 'font-mono-code min-w-0 flex-1 line-clamp-2 rounded-[6px] px-2 py-0.5 text-[11.5px] leading-[1.45] [overflow-wrap:anywhere]'
              : 'min-w-0 flex-1 line-clamp-2 text-[12px] leading-[1.45] [overflow-wrap:anywhere]'
          }
          style={
            isMonoTarget
              ? {
                  background: 'var(--bg-subtle)',
                  color: failed ? 'var(--danger)' : 'var(--text-primary)',
                }
              : {
                  color: failed ? 'var(--danger)' : 'var(--text-secondary)',
                }
          }
          title={command || target}
        >
          {target}
        </span>

        <span className="ml-auto flex shrink-0 items-center gap-2 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
          {running ? (
            <span className="tabular inline-flex items-center gap-1.5">
              <BrandOrbitLoader size={14} tone={tone === 'cool' ? 'remote' : 'fox'} />
              <span>{liveSec > 0 ? `${liveSec}s` : t('运行中', 'Running')}</span>
            </span>
          ) : failed ? (
            <span className="text-[11px] font-medium" style={{ color: 'var(--danger)' }}>
              {t('失败', 'Failed')}
            </span>
          ) : (
            <>
              {doneDuration && <span className="tabular">{doneDuration}</span>}
              <span
                className="flex h-[15px] w-[15px] items-center justify-center rounded-full"
                style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
                aria-hidden="true"
              >
                <Check size={9.5} strokeWidth={2.75} />
              </span>
            </>
          )}

          {hasDetail && (
            <ChevronDown
              size={12.5}
              className={`transition-transform duration-200 ease-out ${
 expanded ? 'rotate-180 opacity-90' : 'opacity-45 group-hover/tool:opacity-90'
 }`}
            />
          )}
        </span>
      </button>

      {hasDetail && (
        <SmoothCollapse open={expanded} unmountOnExit>
          <div className={`${nested ? 'pl-5' : 'pl-3.5'} pr-3.5 pt-1 pb-3`}>
            <div
              className="overflow-hidden rounded-[8px] border"
              style={{
                background: 'var(--bg-code-block)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {command && command !== target && (
                <div
                  className="flex items-start justify-between gap-2 border-b px-3 py-2"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <code
                    className="font-mono-code min-w-0 flex-1 whitespace-pre-wrap break-all text-[11px] leading-[1.55]"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    $ {command}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyOutput}
                    className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] transition hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    {copied ? <Check size={10.5} style={{ color: 'var(--success)' }} /> : <Copy size={10.5} />}
                    <span>{copied ? t('已复制', 'Copied') : t('复制', 'Copy')}</span>
                  </button>
                </div>
              )}
              {output && (
                <div className="relative">
                  {!(command && command !== target) && (
                    <button
                      type="button"
                      onClick={handleCopyOutput}
                      className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] transition hover:bg-[var(--bg-hover)]"
                      style={{ background: 'var(--bg-code-block)', color: 'var(--text-tertiary)' }}
                    >
                      {copied ? <Check size={10.5} style={{ color: 'var(--success)' }} /> : <Copy size={10.5} />}
                      <span>{copied ? t('已复制', 'Copied') : t('复制', 'Copy')}</span>
                    </button>
                  )}
                  <pre
                    className="font-mono-code max-h-[240px] overflow-auto whitespace-pre-wrap break-words px-3 py-2.5 text-[11.5px] leading-[1.55]"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {output}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </SmoothCollapse>
      )}

      {running && <span className={`ks-shimmer-bar ks-shimmer-${tone}`} aria-hidden="true" />}
    </div>
  )
})

/** One or two calls render directly in a clean hairline card; longer runs fold cleanly with live rows visible. */
export const ToolGroup = memo(function ToolGroup({ tools, onOpen }: { tools: ToolStep[]; onOpen?: () => void }) {
  const { isEn, t } = useDesktopI18n()
  const [open, setOpen] = useState(false)

  if (tools.length < 3) {
    return (
      <div className="ks-stream-card my-2 divide-y" style={{ borderColor: 'var(--border-default)' }}>
        {tools.map((step) => (
          <div key={step.id} style={{ borderColor: 'var(--border-subtle)' }}>
            <ToolRow step={step} onOpen={onOpen} />
          </div>
        ))}
      </div>
    )
  }

  const runningRows = tools.filter((step) => step.status === 'running')
  const settledRows = tools.filter((step) => step.status !== 'running')
  const failed = tools.filter((step) => step.status === 'error').length
  const activeTone = runningRows.length > 0 ? describeToolRuntime(runningRows[runningRows.length - 1], isEn).tone : 'warm'

  return (
    <div className="ks-stream-card my-2" style={{ borderColor: 'var(--border-default)' }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { setOpen(!open); if (!open) onOpen?.() }}
        className="flex min-h-[40px] w-full items-center gap-2.5 px-3.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
        style={{ color: 'var(--text-secondary)', background: open ? 'var(--bg-card-soft)' : undefined }}
      >
        <ChevronRight
          size={13.5}
          className={`shrink-0 transition-transform duration-200 ease-out ${open ? 'rotate-90' : ''}`}
          style={{ color: 'var(--text-tertiary)' }}
        />
        <span className="min-w-0 flex-1 truncate font-medium" style={{ color: 'var(--text-primary)' }}>
          {summarizeTools(tools, isEn)}
        </span>
        {runningRows.length > 0 ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
            <BrandOrbitLoader size={14} tone={activeTone === 'cool' ? 'remote' : 'fox'} />
            <span>{t(`${runningRows.length} 项执行中`, `${runningRows.length} running`)}</span>
          </span>
        ) : failed > 0 ? (
          <span className="shrink-0 text-[11px] font-medium" style={{ color: 'var(--danger)' }}>
            {t(`${failed} 次未成功`, `${failed} failed`)}
          </span>
        ) : (
          <span
            className="flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-full"
            style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
            aria-hidden="true"
          >
            <Check size={9.5} strokeWidth={2.75} />
          </span>
        )}
      </button>

      {runningRows.length > 0 && (
        <div className="divide-y border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          {runningRows.map((step) => (
            <div key={step.id} style={{ borderColor: 'var(--border-subtle)' }}>
              <ToolRow step={step} nested onOpen={onOpen} />
            </div>
          ))}
        </div>
      )}

      {settledRows.length > 0 && (
        <SmoothCollapse open={open} unmountOnExit>
          <div className="divide-y border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            {settledRows.map((step) => (
              <div key={step.id} style={{ borderColor: 'var(--border-subtle)' }}>
                <ToolRow step={step} nested onOpen={onOpen} />
              </div>
            ))}
          </div>
        </SmoothCollapse>
      )}
    </div>
  )
})

/** Reasoning: follows the newest line while it streams, then folds to two lines. */
export function ThoughtText({ streaming, length, children }: { streaming: boolean; length: number; children: ReactNode }) {
  const { t } = useDesktopI18n()
  const box = useRef<HTMLDivElement | null>(null)
  const sticky = useRef(true)
  const [open, setOpen] = useState(false)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    if (streaming) {
      if (sticky.current) el.scrollTop = el.scrollHeight
    } else if (!open) setClipped(el.scrollHeight > el.clientHeight + 2)
  }, [streaming, length, open])
  return (
    <div className="min-w-0 max-w-full px-1.5 py-1 text-[12.5px] leading-[1.6]" style={{ color: 'var(--thread-quiet)' }}>
      <div
        ref={box}
        onScroll={(ev) => {
          const el = ev.currentTarget
          sticky.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28
        }}
        className={`min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${streaming ? 'max-h-[100px] overflow-y-auto' : open ? '' : 'line-clamp-2'}`}
      >
        {children}
      </div>
      {!streaming && (clipped || open) && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-[11.5px] hover:underline" style={{ color: 'var(--text-tertiary)' }}>
          {open ? t('收起', 'Show less') : t('展开', 'Show more')}
        </button>
      )}
    </div>
  )
}

/** The agent's own step list, anchored cleanly above the conversation stream. */
export function PlanBar({ plan, running }: { plan: AgentPlan; running: boolean }) {
  const { t } = useDesktopI18n()
  const [open, setOpen] = useState(false)
  const summary = summarizePlan(plan)
  if (!summary) return null
  const finished = summary.done === summary.total
  const pct = summary.total > 0 ? Math.round((summary.done / summary.total) * 100) : 0
  const label = finished
    ? t('全部步骤已完成', 'All steps done')
    : summary.currentLabel || (running ? plan.entries.find((e) => e.status === 'pending')?.content : null) || t('步骤未全部完成', 'Some steps are not finished')

  return (
    <div
      data-select-none
      className="shrink-0 border-b px-6 text-[12.5px]"
      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="mx-auto flex h-[38px] w-full max-w-[var(--thread-max-w)] items-center gap-2.5 text-left transition-opacity hover:opacity-90"
      >
        <StepProgressRing statuses={summary.statuses} size={15.5} running={running} />
        <span
          className="tabular shrink-0 rounded-[5px] px-1.5 py-0.5 text-[11px] font-semibold"
          style={{
            background: finished ? 'var(--success-soft)' : 'var(--bg-subtle)',
            color: finished ? 'var(--success)' : 'var(--text-primary)',
          }}
        >
          {summary.displayCount}/{summary.total}
        </span>
        <span
          className="min-w-0 flex-1 truncate text-[12.5px] font-medium"
          style={{ color: finished ? 'var(--text-secondary)' : 'var(--text-primary)' }}
        >
          {label}
        </span>
        <span
          className="hidden h-[4px] w-[56px] shrink-0 overflow-hidden rounded-full sm:inline-block"
          style={{ background: 'var(--bg-subtle)' }}
          aria-hidden="true"
        >
          <span
            className="block h-full rounded-full transition-[width] duration-300 ease-out"
            style={{
              width: `${pct}%`,
              background: finished ? 'var(--success)' : 'var(--fox)',
            }}
          />
        </span>
        <ChevronDown
          size={13}
          className={`shrink-0 transition-transform duration-200 ease-out ${open ? 'rotate-180' : ''}`}
          style={{ color: 'var(--text-tertiary)' }}
        />
      </button>

      <SmoothCollapse open={open} unmountOnExit>
        <ol className="mx-auto max-h-[240px] w-full max-w-[var(--thread-max-w)] space-y-1 overflow-y-auto pt-0.5 pb-3">
          {plan.explanation && (
            <li className="px-2 pb-1 text-[12px] leading-relaxed" style={{ color: 'var(--thread-quiet)' }}>
              {plan.explanation}
            </li>
          )}
          {plan.entries.map((entry, i) => {
            const active = entry.status === 'in_progress'
            const done = entry.status === 'completed'
            return (
              <li
                key={i}
                className={`flex items-start gap-2.5 rounded-[7px] px-2 py-1 text-[12.5px] leading-[1.5] ${active ? 'border' : ''}`}
                style={
                  active
                    ? {
                        background: 'var(--bg-card)',
                        borderColor: 'var(--border-default)',
                      }
                    : undefined
                }
                aria-current={active ? 'step' : undefined}
              >
                <span className="mt-[2.5px] shrink-0">
                  <StepProgressRing statuses={[entry.status]} size={13.5} running={running} />
                </span>
                <span
                  style={{
                    color: done ? 'var(--text-tertiary)' : active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  {entry.content}
                </span>
              </li>
            )
          })}
        </ol>
      </SmoothCollapse>
    </div>
  )
}
