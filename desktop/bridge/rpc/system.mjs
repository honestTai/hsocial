import { paired } from './registry.mjs'
import { collectSystemTelemetry, collectSystemTelemetryDetailed } from '../mobile-link.mjs'

export const systemRpc = {
  id: 'system',
  methods: {
    'system.stats': paired('read', async (params, { mobileLink, hostName, acpHost }, target, remote) => {
      const telemetry = params?.detailed === true
        ? await collectSystemTelemetryDetailed(mobileLink?.startedAt, {
            runtimeMetrics: mobileLink?.getRuntimeMetrics,
            includeTopProcesses: !remote && target === 'desktop' && params?.includeTopProcesses !== false,
          })
        : { ...collectSystemTelemetry(mobileLink?.startedAt), cache: acpHost?.cacheStats?.() }
      return { hostId: mobileLink?.identity?.hostId ?? null, hostName, ...telemetry }
    }),
  },
}
