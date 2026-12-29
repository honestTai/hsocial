/** Shared Bridge wire contract. Import with `import type` only. */
export type Scope = { mode: 'all' } | { mode: 'none' } | { mode: 'include', ids: string[] } | { mode: 'exclude', ids: string[] }
export type McpProtocol = 'claude-cli' | 'claude-acp' | 'codex' | 'acp'
export type McpOwner = 'agent' | 'hsocial' | 'workspace_app' | 'builtin'
export type Distribution = 'hsocial' | 'vendor' | 'community' | 'local'
export type Transport = 'stdio' | 'http' | 'builtin'
export interface McpPolicy {
  mode: 'follow_native' | 'managed' | 'disabled'
  agents: Scope
  projects: Scope
  disabledTools: string[]
  shareWithOtherAgents: boolean
  isolation: 'session' | 'project' | 'shared'
  hidden: boolean
  preferredSourceId: string | null
  revision: number
}
export interface AgentMcpCapabilities {
  agentId: string
  protocol: McpProtocol
  supportsSessionMcp: boolean
  strictMcpConfig: boolean
  supportsNativeSuppression: boolean
}
export interface McpSourceFile {
  id: string
  label: string
  agentId: string | null
  kind: 'config' | 'plugin' | 'project' | 'workspace_app' | 'builtin' | 'managed'
  status: 'present' | 'disabled' | 'missing' | 'unreadable' | 'invalid'
}
export interface McpSource extends McpSourceFile {
  agentName: string | null
  projectId: string | null
  pluginId: string | null
  nativeName: string
  disabled: boolean
}
export type SourceError = McpSourceFile & { status: 'unreadable' | 'invalid' }
export type ReasonCode = 'no_session_mcp' | 'disabled' | 'not_selected' | 'out_of_scope' | 'source_unavailable' | 'unavailable'
  | 'not_shared' | 'follow_native' | 'needs_config' | 'cannot_suppress' | 'missing_dependency' | 'strict_config' | 'managed' | 'chrome_duplicate'
export interface McpBinding {
  agentId: string
  mode: 'native' | 'managed' | 'disabled' | 'unshared' | 'unsupported'
  enforcement: 'full' | 'partial' | 'external' | 'none'
  reasonCode: ReasonCode
}
export interface McpHealth {
  status: 'connected' | 'untested' | 'needs_auth' | 'needs_config' | 'missing_dependency' | 'source_missing' | 'error'
  tools: Array<{ name: string, description: string }>
  checkedAt: string | null
  error: string | null
}
export interface McpDisplay {
  name: string
  description: string
  transport: Transport
  /** Empty on paired devices. */
  displayTarget: string
  missingTarget: boolean
  credentials: { envKeys: string[], headerKeys: string[], missingKeys: string[] }
}
export interface McpInstanceView extends McpDisplay {
  id: string
  legacyIds: string[]
  definitionId: string
  label: string
  owner: McpOwner
  pluginId: string | null
  catalogId: string | null
  distribution: Distribution
  publisher: string
  sources: McpSource[]
  policy: McpPolicy
  bindings: McpBinding[]
  health: McpHealth
  actions: Record<'canShare' | 'canManage' | 'canToggle' | 'canEditPolicy' | 'canCheck' | 'canRemove' | 'canForget' | 'canEditCredentials' | 'canManageApp', boolean>
}
export interface McpTemplate {
  id: string
  name: string
  enName: string
  category: string
  origin: Distribution
  author: string
  featured: boolean
  description: string
  enDescription: string
  transport: 'stdio' | 'http'
  requiredEnvKeys: string[]
  trusted: boolean
  requiresInstall: boolean
  /** Local template display only. Never send these fields back as a command. */
  command?: string
  args?: string[]
  url?: string
}
export interface McpMigration {
  version: 0 | 2
  legacyIds: Record<string, string>
  pending: Array<{ legacyId: string, instanceId: string | null, migrationState: 'matched' | 'drifted' | 'orphaned', needsShareReview: boolean }>
}
export interface McpSnapshot {
  schemaVersion: 2
  hostId: string
  revision: number
  summary: { total: number, hidden: number, enabled: number, pending: number }
  items: McpInstanceView[]
  catalog: McpTemplate[]
  agentCapabilities: AgentMcpCapabilities[]
  sourceErrors: SourceError[]
  migration: McpMigration
}
export interface McpRuntimeSnapshot {
  schemaVersion: 2
  hostId: string
  revision: number
  hub: { upstreams: number, connected: number, activeProcesses: number }
  watcherActive: boolean
  watchedDirs: number
  agentStats: Array<{
    agentId: string
    protocol: McpProtocol
    supportsSessionMcp: boolean
    nativeCount: number
    managedCount: number
    disabledCount: number
  }>
}
export interface McpRuntimePlan {
  revision: number
  agentId: string
  protocol: McpProtocol
  capabilities: AgentMcpCapabilities
  nativePassThrough: Array<{ id: string, sourceId: string }>
  managedMounts: Array<{ id: string, sourceId: string, name: string }>
  nativeSuppressions: Array<{ id: string, nativeName: string }>
  blocked: Array<{ id: string, reasonCode: ReasonCode }>
  unsupported: Array<{ id: string, reasonCode: ReasonCode }>
  systemServices: Array<'workbench_agents' | 'chrome-devtools'>
  chromeDecision: { inject: boolean, reasonCode: 'explicit_endpoint' | 'native_chrome' | 'authorized' | 'not_authorized' }
}
export interface McpPreview {
  parsed: McpDisplay
  matchKind: 'exact' | 'family' | 'none'
  existingInstances: McpInstanceView[]
  warnings: Array<'needs_config' | 'missing_dependency'>
  requiresInstall: boolean
}
export type McpChanged = { channel: 'mcp:changed', hostId: string, revision: number }
export type McpEvent = McpChanged | { channel: 'peer:event', hostId: string, event: McpChanged }
export type ScopeInput = Scope | string[] | null
export type McpPolicyPatch = Partial<Omit<McpPolicy, 'revision' | 'agents' | 'projects'>> & { agents?: ScopeInput, projects?: ScopeInput }
type Host = { expectedHostId?: string }
type Write = Host & { clientRequestId?: string }
/** Compare against item.policy.revision. On REVISION_CONFLICT refresh the item before retrying. */
type Edit = Write & { expectedRevision?: number }
type Target = { instanceId: string } | { id: string }
type List = Host & { includeHidden?: boolean, projectId?: string | null }
type Agent = { agentId: string, protocol?: McpProtocol }
type PreviewInput = Host & { catalogId?: string, rawInput?: string, name?: string, description?: string, env?: Record<string, string>,
  /** Local preview only. The executing host resolves catalogId again on add. */
  marketItem?: { kind: 'mcp', id: string, name: string, description?: string, mcpSpec: Record<string, unknown> } }
export type AddInput = Write & Omit<PreviewInput, 'marketItem'> & {
  sourceId?: string, instanceId?: string, enabled?: boolean, forceNew?: boolean, confirm?: boolean,
  mode?: McpPolicy['mode'], agents?: ScopeInput, projects?: ScopeInput, disabledTools?: string[], isolation?: McpPolicy['isolation'],
  shareWithOtherAgents?: boolean, expectedRevision?: number
}
export interface LegacyPlugin {
  id: string
  name: string
  enabled: boolean
  description: string
  catalogId: string | null
  transport: Transport
  envKeys: string[]
  headerKeys: string[]
  missingEnvKeys: string[]
  agents: string[] | null
  projects: string[] | null
  disabledTools: string[]
  sourceAgents: string[]
  lastCheck: McpHealth | null
  missingTarget: 'missing' | null | boolean
  command?: string
  args?: string[]
  url?: string
  envRefs?: Record<string, never>
  sourcePlugin?: string
}
type Added = { item: McpInstanceView, plugin: LegacyPlugin }
type Rpc<P, R> = { params: P, result: R }
export interface McpRpc {
  'mcp.capabilities': Rpc<Host & Partial<Agent>, Pick<McpSnapshot, 'schemaVersion' | 'hostId' | 'agentCapabilities'>>
  'mcp.list': Rpc<List, McpSnapshot>
  'mcp.runtime': Rpc<Host, McpRuntimeSnapshot>
  'mcp.get': Rpc<Host & Target, McpInstanceView>
  'mcp.sources': Rpc<Host & Partial<Target>, { sources: McpSource[], files: McpSourceFile[], sourceErrors: SourceError[] }>
  'mcp.refresh': Rpc<List, McpSnapshot>
  'mcp.catalog': Rpc<Host, { catalog: McpTemplate[] }>
  'mcp.plan': Rpc<Host & Agent & { projectId?: string | null, mcpServerIds?: string[] | null }, McpRuntimePlan>
  'mcp.previewAdd': Rpc<PreviewInput, McpPreview>
  'mcp.check': Rpc<Write & Target, McpHealth>
  'mcp.add': Rpc<AddInput, Added>
  'mcp.updatePolicy': Rpc<Edit & Target & { patch: McpPolicyPatch }, McpInstanceView>
  'mcp.setEnabled': Rpc<Edit & Target & { enabled: boolean }, McpInstanceView>
  'mcp.setShare': Rpc<Edit & Target & { shareWithOtherAgents: boolean }, McpInstanceView>
  'mcp.setSecret': Rpc<Edit & Target & { key: string, value: string, target?: 'env' | 'headers' }, McpInstanceView>
  'mcp.forget': Rpc<Edit & Target, McpInstanceView>
  'mcp.unhide': Rpc<Edit & Target, McpInstanceView>
  'mcp.remove': Rpc<Edit & Target, { ok: true }>
  'mcp.confirmMigration': Rpc<Edit & { legacyId: string, decision: 'share' | 'keep_native' | 'relink' | 'dismiss', instanceId?: string }, McpMigration>
  'mcp.update': Rpc<Edit & Target & McpPolicyPatch & { enabled?: boolean, env?: Record<string,string> }, Added>
}
