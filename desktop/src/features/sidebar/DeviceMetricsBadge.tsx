import { memo, useMemo } from 'react'
import { gigabytes, liveStatsShort, useDeviceStats } from '../../lib/device-stats'
import { useDesktopI18n } from '../../lib/i18n'

/**
 * Isolated leaf badge that subscribes to 4s device CPU/memory stats for a single host.
 * Prevents periodic telemetry polling from re-rendering the entire Sidebar and session tree.
 */
export const DeviceMetricsBadge = memo(function DeviceMetricsBadge({
  hostId,
  active = true,
  intervalMs = 4000,
}: {
  hostId: string
  active?: boolean
  intervalMs?: number
}) {
  const { isEn, t } = useDesktopI18n()
  const hostIds = useMemo(() => (active ? [hostId] : []), [active, hostId])
  const statsMap = useDeviceStats(hostIds, active, intervalMs)
  const s = statsMap[hostId]
  const parts = liveStatsShort(s, isEn)
  if (!parts.length || !s) return null

  const tip = [
    s.osLabel,
    s.cpuModel,
    s.cpuCores ? `${s.cpuCores} ${t('核', 'cores')}` : '',
    s.totalMemMB ? gigabytes(s.totalMemMB) : '',
    s.cpuPercent != null ? `CPU ${s.cpuPercent}%` : '',
    s.memUsedMB != null && s.totalMemMB
      ? `${t('内存', 'Memory')} ${gigabytes(s.memUsedMB)} / ${gigabytes(s.totalMemMB)} (${s.memPercent ?? 0}%)`
      : '',
    s.diskTotalMB ? `${t('磁盘', 'Disk')} ${gigabytes(s.diskFreeMB)} ${t('可用', 'free')}` : '',
  ]
    .filter(Boolean)
    .join(' · ') || undefined

  return (
    <span
      className="shrink-0 text-[10.5px] tabular-nums"
      style={{ color: 'var(--text-tertiary)' }}
      title={tip}
    >
      {parts.join(' · ')}
    </span>
  )
})
