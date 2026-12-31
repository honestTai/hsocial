import { ArrowUpRight, Radar, Square } from 'lucide-react'
import { useEffect, useState } from 'react'
import { rpc } from '../lib/api'
import { useDesktopI18n } from '../lib/i18n'
import { useSharedSecondTick } from '../lib/live-clock'
import { formatDurationCompact } from '../lib/session-telemetry'
import { detectRuntimeFromText } from '../lib/tool-runtime'
import type { AcpSessionDetail } from '../types'
import { BrandOrbitLoader } from './BrandOrbitLoader'
import { RuntimeIconTile } from './ToolRuntimeBadge'

interface AgentTerminal { id: string; name: string; agent: boolean; held: boolean; exitCode: number | null; command?: string; startedAt: number }
interface Row { id: string; monitor: boolean; title: string; startedAt: number; stop?: () => Promise<unknown>; terminal?: boolean }

/** What goes on after the reply: the agent's own background tasks, and commands it left in workbench terminals. */
export function BackgroundTasks({
  session,
  running,
  local,
  onOpenTerminal,
}: {
  session: AcpSessionDetail
  running: boolean
  local: boolean
  onOpenTerminal?: (id: string) => void
}) {
  const { t } = useDesktopI18n()
  const [terminals, setTerminals] = useState<AgentTerminal[]>([])
  const [stopping, setStopping] = useState<string | null>(null)
  const [error, setError] = useState('')
  const projectId = session.projectId ?? null

  useEffect(() => {
    setTerminals([])
    if (!local) return
    let live = true
    const refresh = () => {
      if (document.hidden) return
      void rpc<{ terminals: AgentTerminal[] }>('workspace.terminal', { action: 'list', sessionId: session.id, projectId })
        .then((r) => { if (live) setTerminals(r.terminals.filter((s) => s.agent && !s.held && s.exitCode === null)) })
        .catch(() => {})
    }
    refresh()
    const timer = window.setInterval(refresh, running ? 2000 : 4000)
    return () => { live = false; window.clearInterval(timer) }
  }, [local, session.id, projectId, running])

  const rows: Row[] = [
    ...(session.background ?? []).map((task) => ({
      id: task.id, monitor: task.kind === 'monitor', title: task.title, startedAt: task.startedAt,
      stop: local && task.canStop ? () => rpc('acp.stopBackgroundTask', { sessionId: session.id, taskId: task.id }) : undefined,
    })),
    ...terminals.map((s) => ({
      id: s.id, monitor: false, title: s.command || s.name, startedAt: s.startedAt, terminal: true,
      stop: () => rpc('workspace.terminal', { action: 'close', id: s.id, sessionId: session.id, projectId })
        .then(() => setTerminals((prev) => prev.filter((item) => item.id !== s.id))),
    })),
  ]
  const active = rows.length > 0
  const now = useSharedSecondTick(active)
  useEffect(() => {
    if (active) setError('')
  }, [active])
  if (!active) return null

  const stop = (row: Row) => {
    setStopping(row.id)
    setError('')
    void row.stop?.()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setStopping(null))
  }

  return (
    <section
      aria-label={t('后台任务', 'Background tasks')}
      className="ks-stream-card mb-1.5 max-h-[144px] divide-y overflow-y-auto text-[12px]"
      style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
    >
      {rows.map((row) => {
        const runtime = row.monitor ? 'shell' : detectRuntimeFromText(row.title, row.title, 'shell')
        return (
          <div
            key={row.id}
            className="flex min-h-[38px] items-center gap-2 px-3 py-1.5"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {row.monitor ? (
              <span className="ks-runtime-tile ks-runtime-tile-sm" aria-hidden="true">
                <Radar size={12.5} style={{ color: 'var(--text-secondary)' }} />
              </span>
            ) : (
              <RuntimeIconTile runtime={runtime} loading sm />
            )}
            <span className="shrink-0 font-medium" style={{ color: 'var(--text-primary)' }}>
              {row.monitor ? t('后台监听', 'Monitoring') : t('后台终端', 'Background')}
            </span>
            <code
              className="font-mono-code min-w-0 flex-1 truncate rounded-[6px] px-1.5 py-0.5 text-[11.5px]"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
              title={row.title}
            >
              {row.title}
            </code>
            <BrandOrbitLoader size={14} tone="fox" />
            <span className="tabular shrink-0 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
              {formatDurationCompact(Math.max(0, now - row.startedAt))}
            </span>
            {row.terminal && onOpenTerminal && (
              <button
                type="button"
                onClick={() => onOpenTerminal(row.id)}
                className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:brightness-95"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
              >
                <span>{t('查看', 'View')}</span>
                <ArrowUpRight size={11} />
              </button>
            )}
            {row.stop && (
              <button
                type="button"
                disabled={stopping === row.id}
                onClick={() => stop(row)}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-1.5 text-[11.5px] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Square size={9} />
                <span>{t('停止', 'Stop')}</span>
              </button>
            )}
          </div>
        )
      })}
      {error && <p role="alert" className="px-3 py-1.5 text-[11.5px]" style={{ color: 'var(--danger)' }}>{error}</p>}
    </section>
  )
}
