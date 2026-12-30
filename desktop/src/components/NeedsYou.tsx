import { ChevronDown, ChevronRight, CircleHelp, MessageCircle, ShieldAlert, TriangleAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useDesktopI18n } from '../lib/i18n'
import type { AttentionKind, NeedsYouItem } from '../lib/session-attention'
import { AgentMark } from './AgentMark'

const ICONS = { question: CircleHelp, approval: ShieldAlert, reply: MessageCircle, error: TriangleAlert }
const PRIORITY: Record<AttentionKind, number> = { approval: 0, question: 1, error: 2, reply: 3 }

/**
 * Global priority attention inbox across every paired device.
 * Sorted strictly by urgency: approval > question > error > reply.
 * Restrained monochrome surface with concise status labels (no tinted wash or left stripe).
 */
export function NeedsYou({ items, onOpen }: { items: NeedsYouItem[]; onOpen: (item: NeedsYouItem) => void }) {
  const { t } = useDesktopI18n()
  const [expanded, setExpanded] = useState(true)
  const [filter, setFilter] = useState<'all' | 'urgent'>('all')

  const sorted = useMemo(
    () =>
      [...items].sort((a, b) => {
        const diff = (PRIORITY[a.kind] ?? 9) - (PRIORITY[b.kind] ?? 9)
        if (diff !== 0) return diff
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      }),
    [items],
  )

  const urgentCount = useMemo(
    () => sorted.filter((i) => i.kind === 'approval' || i.kind === 'question' || i.kind === 'error').length,
    [sorted],
  )

  const effectiveFilter = urgentCount > 0 ? filter : 'all'

  const visible = useMemo(
    () => (effectiveFilter === 'urgent' ? sorted.filter((i) => i.kind !== 'reply') : sorted),
    [effectiveFilter, sorted],
  )

  if (sorted.length === 0) return null

  const labels: Record<AttentionKind, string> = {
    question: t('等你回答', 'Question'),
    approval: t('等你审批', 'Approval'),
    reply: t('等你回复', 'Reply'),
    error: t('运行出错', 'Failed'),
  }

  return (
    <section aria-label={t('待你拍板', 'Needs you')} className="mb-2 shrink-0 px-2">
      <div className="flex h-7 items-center gap-1 px-1.5 text-[11px] font-semibold text-[var(--text-tertiary)]">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex min-w-0 items-center gap-1 rounded px-1 py-0.5 hover:bg-[var(--bg-hover)]"
        >
          {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span>{t('待你拍板', 'Needs you')}</span>
        </button>
        {urgentCount > 0 && urgentCount < sorted.length && (
          <button
            type="button"
            onClick={() => setFilter(effectiveFilter === 'all' ? 'urgent' : 'all')}
            className="rounded-full border px-1.5 py-0.2 text-[10px] font-medium transition hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: effectiveFilter === 'urgent' ? 'var(--border-strong)' : 'var(--border-subtle)',
              color: effectiveFilter === 'urgent' ? 'var(--text-primary)' : 'var(--text-tertiary)',
              background: 'var(--bg-card)',
            }}
          >
            {effectiveFilter === 'urgent' ? t('全部', 'All') : t(`紧急 ${urgentCount}`, `Urgent ${urgentCount}`)}
          </button>
        )}
        <span
          className="tabular ml-auto inline-flex items-center gap-1 text-[10.5px] font-medium"
          style={{ color: urgentCount > 0 ? 'var(--text-primary)' : 'var(--text-tertiary)' }}
        >
          {urgentCount > 0 && <span className="h-1.5 w-1.5 rounded-full" style={{ background: 'var(--fox)' }} />}
          {visible.length}
        </span>
      </div>

      {expanded && (
        <div className="max-h-[240px] space-y-1 overflow-y-auto pt-0.5">
          {visible.map((item) => {
            const Icon = ICONS[item.kind]
            const isError = item.kind === 'error'
            const isApproval = item.kind === 'approval' || item.kind === 'question'
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onOpen(item)}
                className="flex w-full items-center gap-2 rounded-[9px] border px-2.5 py-1.5 text-left transition hover:bg-[var(--bg-hover)]"
                style={{
                  background: 'var(--bg-card)',
                  borderColor: isError ? 'var(--danger-border)' : 'var(--border-subtle)',
                }}
              >
                <Icon
                  size={13.5}
                  className="shrink-0"
                  style={{ color: isError ? 'var(--danger)' : isApproval ? 'var(--fox)' : 'var(--text-secondary)' }}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                    <AgentMark agentId={item.agentId} size={12} />
                    <span className="truncate">{item.title}</span>
                  </span>
                  <span className="block truncate text-[10.5px] text-[var(--text-tertiary)]">
                    {item.hostName} · {labels[item.kind]}
                  </span>
                </span>
                <span
                  className="shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium"
                  style={{
                    borderColor: isError ? 'var(--danger-border)' : 'var(--border-default)',
                    color: isError ? 'var(--danger)' : 'var(--text-primary)',
                  }}
                >
                  {isError ? t('查看', 'View') : t('处理', 'Review')}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
