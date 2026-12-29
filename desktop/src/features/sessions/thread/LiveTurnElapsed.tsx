import { memo, useEffect, useState } from 'react'
import { useDesktopI18n } from '../../../lib/i18n'
import { formatCompactTokens, formatDurationCompact } from '../../../lib/session-telemetry'

/**
 * Self-contained 350ms elapsed timer for an actively streaming turn.
 * Isolates live ticking to a tiny leaf node so App, Sidebar, TopBar, and
 * historical thread messages incur zero re-renders while the clock advances.
 */
export const LiveTurnElapsed = memo(function LiveTurnElapsed({
  startedAtMs,
  outputTokens,
  running,
}: {
  startedAtMs: number | null | undefined
  outputTokens: number
  running: boolean
}) {
  const { t } = useDesktopI18n()
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (!running || !startedAtMs) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 350)
    return () => window.clearInterval(timer)
  }, [running, startedAtMs])

  if (!running || !startedAtMs) return null
  const elapsedMs = Math.max(0, nowMs - startedAtMs)

  return (
    <span className="tabular flex shrink-0 items-center gap-2 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
      <span>{formatDurationCompact(elapsedMs)}</span>
      {outputTokens > 0 && (
        <span title={t('流式文本估算，回合结束后显示 Agent 返回的真实用量', 'Streaming estimate; real usage appears when the agent reports it')}>
          ≈ {formatCompactTokens(outputTokens)} tok
        </span>
      )}
    </span>
  )
})
