import { formatAgentShortName, formatModelShortName, resolveClientHostKey } from '../../../lib/collab-view.ts'
import type { AcpAgentInfo, AcpSessionSummary, LocalHostInfo, PeerGrantMode, RemotePeerSummary } from '../../../types.ts'
import type { WorkflowNode } from '../workflow/workflow-model.ts'

export type LiveMonitorScope = 'live' | 'recent'
export type LiveMonitorViewMode = 'topology' | 'split'
export type LiveTopologyStatus = 'waiting' | 'running' | 'error' | 'done'

interface MonitorHost {
  hostId: string
  hostName: string
  platform?: string
  headless?: boolean
  transportLabel: string
  online: boolean
  grant: PeerGrantMode
}

export interface LiveTopologyNode extends MonitorHost {
  key: string
  session: AcpSessionSummary
  sessionId: string
  agentId: string
  agentLabel: string
  modelId: string
  modelLabel: string
  title: string
  roleLabel: string
  projectName: string | null
  status: LiveTopologyStatus
  running: boolean
  waitingCount: number
  contextParent: boolean
  isScheduled: boolean
  isSubAgent: boolean
  parentKey: string | null
  updatedAt: string
  createdAt: string
}

export interface LiveTopologyEdge {
  id: string
  fromKey: string
  toKey: string
  kind: 'local_delegate' | 'cross_device'
  status: LiveTopologyStatus
  label?: string
}

export interface LiveTopologyDeviceGroup extends MonitorHost {
  latencyMs: number | null
  cpuPercent?: number | null
  nodes: LiveTopologyNode[]
  runningCount: number
  waitingCount: number
  errorCount: number
  doneCount: number
  hasLocalHierarchy: boolean
}

export interface LiveTopologySnapshot {
  devices: LiveTopologyDeviceGroup[]
  nodes: LiveTopologyNode[]
  edges: LiveTopologyEdge[]
  runningCount: number
  waitingCount: number
  activeDeviceCount: number
  availableDevices: Array<{ hostId: string; hostName: string; platform?: string; headless?: boolean; count: number }>
  availableAgents: Array<{ agentId: string; agentLabel: string; count: number }>
  fallbackToRecent: boolean
  liveTotalBeforeFilters: number
}

export interface LiveTopologyInput {
  localHost: LocalHostInfo | null
  localSessions: readonly AcpSessionSummary[]
  localRunningIds: ReadonlySet<string>
  localAgents: readonly AcpAgentInfo[]
  botSessionIds?: ReadonlySet<string>
  remotePeers: readonly RemotePeerSummary[]
  peerSessionsByHost: Readonly<Record<string, readonly AcpSessionSummary[]>>
  peerRunningIdsByHost: Readonly<Record<string, readonly string[] | ReadonlySet<string>>>
  peerAgentsByHost: Readonly<Record<string, readonly AcpAgentInfo[]>>
  scope: LiveMonitorScope
  deviceFilter: string
  agentFilter: string
  isEn: boolean
  recentLimit?: number
}

export function isHiddenMonitorSession(session: AcpSessionSummary, botSessionIds?: ReadonlySet<string>): boolean {
  const title = (session.title || '').trimStart()
  return session.archived === true || session.origin === 'bot' || !!botSessionIds?.has(session.id) ||
    title.startsWith('[个人 Agent 身份]') || title.startsWith('[数字员工身份]')
}

const priority: Record<LiveTopologyStatus, number> = { waiting: 0, running: 1, error: 2, done: 3 }

function byRecency(a: LiveTopologyNode, b: LiveTopologyNode) {
  return Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.key.localeCompare(b.key)
}

function byPriority(a: LiveTopologyNode, b: LiveTopologyNode) {
  return priority[a.status] - priority[b.status] || byRecency(a, b)
}

function hostMetadata(input: LiveTopologyInput, peer?: RemotePeerSummary): MonitorHost {
  const { localHost, isEn } = input
  if (!peer) return {
    hostId: 'local', hostName: localHost?.name || (isEn ? 'This device' : '本机'),
    platform: localHost?.platform, headless: localHost?.headless,
    transportLabel: isEn ? 'Local' : '本机', online: true, grant: 'full',
  }
  const route = peer.transport === 'lan' ? 'LAN' : peer.transport === 'relay' ? 'Relay' : peer.routeLabel || (isEn ? 'Peer' : '远端')
  return {
    hostId: peer.hostId, hostName: peer.name || peer.hostId, platform: peer.platform, headless: peer.headless,
    transportLabel: peer.latencyMs && peer.latencyMs > 0 ? `${route} ${Math.round(peer.latencyMs)}ms` : route,
    online: peer.online, grant: peer.grant ?? 'readonly',
  }
}

function makeNode(host: MonitorHost, session: AcpSessionSummary, running: boolean, agentName: string | undefined, isEn: boolean): LiveTopologyNode {
  // pendingCount includes questions, but partial summaries may only carry questionCount.
  const waitingCount = Math.max(session.pendingCount ?? 0, session.questionCount ?? 0)
  const isScheduled = session.origin === 'schedule' || !!session.scheduleId
  const isSubAgent = !!session.parentSessionId || !!session.remoteOrigin?.sessionId || session.origin === 'delegate'
  const agentLabel = agentName || formatAgentShortName(session.agentId)
  const roleLabel = session.delegateRole || (
    isScheduled ? (isEn ? 'Scheduled' : '定时任务') :
    session.remoteOrigin ? (isEn ? 'Cross-device' : '跨设备协作') :
    isSubAgent ? (isEn ? 'Sub-agent' : '子智能体') : (isEn ? 'Main session' : '主会话')
  )
  return {
    ...host, key: `${host.hostId}:${session.id}`, session, sessionId: session.id,
    agentId: session.agentId, agentLabel, modelId: session.modelId,
    modelLabel: formatModelShortName(session.modelId, session.effort),
    title: session.title || agentLabel, roleLabel, projectName: session.projectName ?? null,
    status: waitingCount > 0 ? 'waiting' : running ? 'running' : session.failed ? 'error' : 'done',
    running, waitingCount, contextParent: false, isScheduled, isSubAgent, parentKey: null,
    updatedAt: session.updatedAt, createdAt: session.createdAt,
  }
}

function parentKeys(node: LiveTopologyNode, input: LiveTopologyInput): string[] {
  const { parentSessionId, remoteOrigin } = node.session
  const keys = parentSessionId ? [`${node.hostId}:${parentSessionId}`] : []
  if (remoteOrigin?.sessionId) {
    const host = resolveClientHostKey(remoteOrigin.hostId, input)
    if (host && host !== node.hostId) keys.push(`${host}:${remoteOrigin.sessionId}`)
  }
  return keys.filter(key => key !== node.key)
}

function selectScope(pool: Map<string, LiveTopologyNode>, input: LiveTopologyInput) {
  const selected = new Map<string, LiveTopologyNode>()
  const recent: LiveTopologyNode[] = []
  for (const node of pool.values()) {
    if (node.running || node.waitingCount > 0) selected.set(node.key, node)
    else recent.push(node)
  }
  const liveTotalBeforeFilters = selected.size
  const fallbackToRecent = input.scope === 'live' && !liveTotalBeforeFilters
  const liveOnly = input.scope === 'live' && !fallbackToRecent
  if (!liveOnly) {
    const limit = Math.max(0, Math.floor(input.recentLimit ?? 8))
    for (const node of recent.sort(byRecency).slice(0, limit)) selected.set(node.key, node)
  }
  // Breadth-first expansion keeps shared parents at their shortest distance from any live child.
  // Recent mode adds only direct parents outside the recent quota, never their entire history.
  let frontier = [...selected.values()]
  for (let depth = 0; depth < (liveOnly ? 4 : 1) && frontier.length; depth++) {
    const next: LiveTopologyNode[] = []
    for (const node of frontier) {
      for (const key of parentKeys(node, input)) {
        const parent = pool.get(key)
        if (!parent || selected.has(key)) continue
        parent.contextParent = true
        selected.set(key, parent)
        next.push(parent)
      }
    }
    frontier = next
  }
  return { selected, liveTotalBeforeFilters, fallbackToRecent }
}

function linkNodes(nodes: Map<string, LiveTopologyNode>, input: LiveTopologyInput): LiveTopologyEdge[] {
  const edges = new Map<string, LiveTopologyEdge>()
  function link(from: LiveTopologyNode, to: LiveTopologyNode, label?: string | null) {
    const id = `${from.key}->${to.key}`
    if (from === to || edges.has(id)) return
    edges.set(id, {
      id, fromKey: from.key, toKey: to.key, status: to.status, label: label || undefined,
      kind: from.hostId === to.hostId ? 'local_delegate' : 'cross_device',
    })
  }
  for (const node of nodes.values()) {
    for (const key of parentKeys(node, input)) {
      const parent = nodes.get(key)
      if (!parent) continue
      node.parentKey ??= key
      link(parent, node, node.session.delegateRole)
    }
  }
  // A live follow-up can point back to a parent. Never invert an existing ownership edge.
  for (const node of nodes.values()) {
    const collab = node.session.activeCollab
    if (!collab?.targetSessionId) continue
    const host = collab.targetHostId ? resolveClientHostKey(collab.targetHostId, input)
      : collab.scope === 'device' ? null : node.hostId
    const target = host && nodes.get(`${host}:${collab.targetSessionId}`)
    if (target && !edges.has(`${target.key}->${node.key}`)) link(node, target, collab.role)
  }
  return [...edges.values()]
}

export function buildLiveTopologySnapshot(input: LiveTopologyInput): LiveTopologySnapshot {
  const pool = new Map<string, LiveTopologyNode>()
  const groups = new Map<string, LiveTopologyDeviceGroup>()
  function collect(peer?: RemotePeerSummary) {
    const host = hostMetadata(input, peer)
    const { hostId } = host
    const sessions = peer ? input.peerSessionsByHost[hostId] ?? [] : input.localSessions
    const running = peer ? new Set(input.peerRunningIdsByHost[hostId]) : input.localRunningIds
    const agents = peer ? input.peerAgentsByHost[hostId] ?? peer.agents ?? [] : input.localAgents
    const names = new Map(agents.map(a => [a.id, a.name]))
    groups.set(hostId, {
      ...host, latencyMs: peer?.latencyMs ?? null, cpuPercent: peer?.system?.cpuPercent,
      nodes: [], runningCount: 0, waitingCount: 0, errorCount: 0, doneCount: 0, hasLocalHierarchy: false,
    })
    for (const session of sessions) {
      if (isHiddenMonitorSession(session, peer ? undefined : input.botSessionIds)) continue
      const node = makeNode(host, session, running.has(session.id), names.get(session.agentId), input.isEn)
      pool.set(node.key, node)
    }
  }
  collect()
  for (const peer of input.remotePeers) if (peer.online && !peer.revoked) collect(peer)

  const { selected, liveTotalBeforeFilters, fallbackToRecent } = selectScope(pool, input)
  const hosts = new Map<string, LiveTopologySnapshot['availableDevices'][number]>()
  const agents = new Map<string, LiveTopologySnapshot['availableAgents'][number]>()
  const visible = new Map<string, LiveTopologyNode>()
  for (const node of selected.values()) {
    const { hostId, hostName, platform, headless, agentId, agentLabel } = node
    const host = hosts.get(hostId) ?? { hostId, hostName, platform, headless, count: 0 }
    const agent = agents.get(agentId) ?? { agentId, agentLabel, count: 0 }
    host.count++
    agent.count++
    hosts.set(hostId, host)
    agents.set(agentId, agent)
    if (input.deviceFilter !== 'all' && input.deviceFilter !== hostId) continue
    if (input.agentFilter !== 'all' && input.agentFilter !== agentId) continue
    visible.set(node.key, node)
  }
  const edges = linkNodes(visible, input)
  for (const node of visible.values()) {
    const group = groups.get(node.hostId)!
    group.nodes.push(node)
    group[`${node.status}Count`]++
    if (node.parentKey && visible.get(node.parentKey)?.hostId === node.hostId) group.hasLocalHierarchy = true
  }
  const devices = [...groups.values()].filter(g => g.nodes.length).sort((a, b) =>
    Number(b.hostId === 'local') - Number(a.hostId === 'local') || b.waitingCount - a.waitingCount ||
    b.runningCount - a.runningCount || a.hostName.localeCompare(b.hostName) || a.hostId.localeCompare(b.hostId))
  for (const device of devices) device.nodes.sort(byPriority)
  return {
    devices, nodes: devices.flatMap(d => d.nodes), edges,
    runningCount: devices.reduce((sum, d) => sum + d.runningCount, 0),
    waitingCount: devices.reduce((sum, d) => sum + d.waitingCount, 0),
    activeDeviceCount: devices.filter(d => d.runningCount || d.waitingCount).length,
    availableDevices: [...hosts.values()], availableAgents: [...agents.values()],
    fallbackToRecent, liveTotalBeforeFilters,
  }
}

/** Walk up and down independently so a common ancestor doesn't pull in sibling branches. */
export function computeRelatedNodeKeys(focusKey: string | null, nodes: readonly LiveTopologyNode[], edges: readonly LiveTopologyEdge[]): ReadonlySet<string> | null {
  if (focusKey === null) return null
  const known = new Set(nodes.map(n => n.key))
  const related = new Set([focusKey])
  for (const reverse of [false, true]) {
    const adjacent = new Map<string, string[]>()
    for (const { fromKey, toKey } of edges) {
      if (!known.has(fromKey) || !known.has(toKey)) continue
      const [from, to] = reverse ? [toKey, fromKey] : [fromKey, toKey]
      const list = adjacent.get(from) ?? []
      list.push(to)
      adjacent.set(from, list)
    }
    const queue = new Set([focusKey])
    for (const key of queue) {
      related.add(key)
      for (const next of adjacent.get(key) ?? []) queue.add(next)
    }
  }
  return related
}

export function selectAutoSplitCandidates(snapshot: LiveTopologySnapshot, maxCount = 4): Array<{ hostId: string; sessionId: string }> {
  return [...snapshot.nodes]
    .sort((a, b) => Number(a.contextParent) - Number(b.contextParent) || byPriority(a, b))
    .slice(0, Math.max(0, maxCount))
    .map(({ hostId, sessionId }) => ({ hostId, sessionId }))
}

export function toWorkflowInspectorNode(node: LiveTopologyNode, isEn: boolean): WorkflowNode {
  return {
    key: node.key, kind: 'worker', scope: node.hostId === 'local' ? 'local' : 'device',
    hostId: node.hostId, hostName: node.hostName, platform: node.platform, headless: node.headless,
    transportLabel: node.transportLabel, sessionId: node.sessionId, agentId: node.agentId,
    agentLabel: node.agentLabel, modelId: node.modelId, modelLabel: node.modelLabel, effort: node.session.effort,
    title: node.title, role: node.session.delegateRole || null, status: node.status, startedAt: node.updatedAt,
    online: node.online, owned: false, native: false, canFollowUp: node.online,
    canApprove: node.online && (node.hostId === 'local' || node.grant === 'confirm_writes' || node.grant === 'full'),
    canStop: node.online && node.grant !== 'readonly', canArchive: false,
    readOnlyReason: node.online ? undefined : (isEn ? 'Device is offline.' : '设备已离线。'),
  }
}
