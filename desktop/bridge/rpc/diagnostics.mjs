import { desktop } from './registry.mjs'

export const diagnosticsRpc = {
  id: 'diagnostics',
  methods: {
    'diagnostics.list': desktop('read', (params, { diagnostics }) => diagnostics.listCrashLogs(params || {})),
    'diagnostics.recordUiError': desktop('write', (params, { diagnostics }) => diagnostics.recordUiError(params || {})),
    'diagnostics.ackCrashNotice': desktop('write', (_, { diagnostics }) => diagnostics.acknowledgeCrashNotice()),
    'diagnostics.clearLogs': desktop('write', (_, { diagnostics }) => diagnostics.clearCrashLogs()),
    'diagnostics.ghStatus': desktop('read', (_, { diagnostics }) => diagnostics.getGhStatus()),
    'diagnostics.previewIssue': desktop('read', (params, { acpHost, appVersion, diagnostics }) => {
      const agents = params?.includeEnv === false ? [] : acpHost.listInstalledAgentsFast()
      return diagnostics.buildIssuePreview({ ...(params || {}), appVersion, agents })
    }),
    'diagnostics.submitIssue': desktop('write', (params, { diagnostics }) => diagnostics.submitViaGh(params || {})),
  },
}
