import entries from './acp-harnesses.json' with { type: 'json' }

// Reviewed, bundled launch commands only. Never accept a package, command or argv from a peer.
// The same entries drive installation, detection, ACP startup and UI badges.
export const CLI_DEFAULT_MODEL = 'CLI default'
export const ACP_HARNESSES = Object.freeze(Object.fromEntries(entries.map((entry) => {
  const { id, npmPackage, requiresBinary } = entry
  const tools = [requiresBinary, entry.binaryNames[0]].filter(Boolean).join(' + ')
  const manualGuide = npmPackage ? null : Object.freeze({
    zh: entry.gateway ? '安装 openclaw 并配置好 Gateway。会话使用该网关的工作区。' : `安装并配置 ${tools}，加入 PATH 后刷新。`,
    en: entry.gateway ? 'Set up openclaw and its Gateway. Sessions run in the Gateway workspace.' : `Set up ${tools} on PATH, then refresh.`,
  })
  return [id, Object.freeze({
    ...entry,
    binaryNames: Object.freeze(entry.binaryNames),
    acpArgs: Object.freeze(entry.acpArgs),
    env: Object.freeze(entry.env || {}),
    protocol: 'acp',
    strategy: npmPackage ? 'npm' : 'manual',
    supportsAutoInstall: Boolean(npmPackage),
    supportsAutoUpdate: Boolean(npmPackage),
    manualGuide,
    fallbackModels: [{ id: CLI_DEFAULT_MODEL, name: CLI_DEFAULT_MODEL, efforts: [], defaultEffort: null }],
    fallbackEfforts: [],
    deferred: true,
  })]
})))
