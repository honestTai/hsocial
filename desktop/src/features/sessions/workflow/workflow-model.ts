import {
  collectAncestorSessionKeys,
  formatAgentShortName,
  formatModelShortName,
  isAcceptedDispatchEvent,
  isOwnedChildSession,
  isRichCollabAction,
  mergeCollabTimeline,
  resolveClientHostKey,
  resolveCollabTarget,
  type CollabHostContext,
} from '../../../lib/collab-view.ts'
import type {
  AcpSessionDetail,
  AcpSessionSummary,
  CollabAction,
  RemotePeerSummary,
} from '../../../types.ts'

export type WorkflowNodeStatus = 'idle' | 'running' | 'waiting' | 'done' | 'error' | 'offline'

export interface WorkflowNode {
  /** Stable unique node key (`${hostId}:${sessionId}` or `pending:${collabId}`) */
  key: string
  kind: 'orchestrator' | 'worker' | 'join'
  scope: 'local' | 'device'
  hostId: string
  hostName: string
  platform?: string
  headless?: boolean
  transportLabel?: string
  sessionId: string | null
  agentId: string
  agentLabel: string
  modelId?: string
  effort?: string | null
  modelLabel?: string
  title: string
  role?: string | null
  status: WorkflowNodeStatus
  startedAt?: string
  durationMs?: number
  turnCount?: number
  online: boolean
  /** True only for real child sessions owned by this parent (not foreign contacted sessions or native telemetry). */
  owned: boolean
  canFollowUp: boolean
  canApprove?: boolean
  canStop: boolean
  canArchive: boolean
  readOnlyReason?: string
  /** True only for CLI built-in sub-agent telemetry (e.g. Antigravity invoke_subagent / image-generator). */
  native?: boolean
  /** Bound tool entry ID in the parent session for native telemetry correlation (never raw output rendering). */
  toolEntryId?: string | null
}

export interface WorkflowJoinNode {
  label: string
  summary: string
  status: WorkflowNodeStatus
}

export interface WorkflowGraphSnapshot {
  root: WorkflowNode
  workers: WorkflowNode[]
  join: WorkflowJoinNode | null
  runningCount: number
  waitingCount: number
  errorCount: number
  doneCount: number
  offlineCount: number
  hasMultiDevice: boolean
  hasMultiAgent: boolean
}

const WORKFLOW_SESSION_ACTIONS: ReadonlySet<CollabAction> = new Set([
  'start_session',
  'send_message',
  'get_session',
  'stop_session',
])

function formatTransportLabel(
  hostId: string,
  peer: RemotePeerSummary | undefined,
  isEn: boolean,
): string {
  if (hostId === 'local') return isEn ? 'Local' : '本机'
  if (!peer) return isEn ? 'Remote' : '远端'
  if (!peer.online) return isEn ? 'Offline' : '离线'
  const base =
    peer.transport === 'lan'
      ? 'LAN'
      : peer.transport === 'relay'
        ? 'Relay'
        : peer.routeLabel || (isEn ? 'Peer' : '远端')
  if (typeof peer.latencyMs === 'number' && Number.isFinite(peer.latencyMs) && peer.latencyMs > 0) {
    return `${base} ${Math.round(peer.latencyMs)}ms`
  }
  return base
}

function resolveHostMeta(
  hostId: string,
  ctx: CollabHostContext,
  isEn: boolean,
  fallback?: { hostName?: string; platform?: string; headless?: boolean },
): {
  hostName: string
  platform?: string
  headless?: boolean
  transportLabel: string
  online: boolean
  canApprove: boolean
  grant: 'readonly' | 'confirm_writes' | 'full'
} {
  if (hostId === 'local') {
    return {
      hostName: ctx.localHost?.name || fallback?.hostName || (isEn ? 'This device' : '本机'),
      platform: ctx.localHost?.platform || fallback?.platform,
      headless: ctx.localHost?.headless ?? fallback?.headless,
      transportLabel: isEn ? 'Local' : '本机',
      online: true,
      canApprove: true,
      grant: 'full',
    }
  }
  const peer = ctx.remotePeers?.find((p) => !p.revoked && (p.hostId === hostId || p.deviceId === hostId))
  return {
    hostName: peer?.name || fallback?.hostName || hostId,
    platform: peer?.platform || fallback?.platform,
    headless: peer?.headless ?? fallback?.headless,
    transportLabel: formatTransportLabel(hostId, peer, isEn),
    online: Boolean(peer?.online),
    canApprove: !!peer?.online && (peer.grant === 'confirm_writes' || peer.grant === 'full'),
    grant: peer?.grant ?? 'readonly',
  }
}

function resolveNodeCapabilities(
  sessionId: string | null,
  hostMeta: { online: boolean; grant: 'readonly' | 'confirm_writes' | 'full' },
  opts: { owned: boolean; native?: boolean },
  isEn: boolean,
): { canFollowUp: boolean; canStop: boolean; canArchive: boolean; readOnlyReason?: string } {
  if (opts.native) {
    return {
      canFollowUp: false,
      canStop: false,
      canArchive: false,
      readOnlyReason: isEn
        ? 'Ran inside the CLI built-in sub-agent runtime (read-only). Use Delegate Sub-Agent to manage live sessions.'
        : '由代理内置子代理执行（仅观测状态）。如需实时查看过程、中断与追问，可点击「委派」改由工作台统一托管。',
    }
  }
  if (!sessionId) {
    return {
      canFollowUp: false,
      canStop: false,
      canArchive: false,
      readOnlyReason: isEn ? 'Session is still initializing…' : '子会话正在建立中…',
    }
  }
  if (!hostMeta.online) {
    return {
      canFollowUp: false,
      canStop: false,
      canArchive: false,
      readOnlyReason: isEn ? 'Device is offline; reconnect to follow up.' : '该设备当前离线，重连后即可直接追问。',
    }
  }
  if (hostMeta.grant === 'readonly') {
    return {
      canFollowUp: false,
      canStop: false,
      canArchive: false,
      readOnlyReason: isEn ? 'Device grant is read-only; follow-up is disabled.' : '该设备授权为只读模式，暂不可直接追问。',
    }
  }
  return {
    canFollowUp: true,
    canStop: true,
    canArchive: opts.owned,
  }
}

function summarizeNodeStatus(opts: {
  running: boolean
  waiting: boolean
  failed: boolean
  online?: boolean
}): WorkflowNodeStatus {
  if (opts.online === false) return 'offline'
  if (opts.waiting) return 'waiting'
  if (opts.running) return 'running'
  if (opts.failed) return 'error'
  return 'done'
}

/**
 * Builds a unified, reusable Workflow DAG snapshot from a session's local sub-agent children
 * and cross-device / multi-agent collaboration timeline. Deduplicates same-target sessions
 * across start_session / get_session / send_message and preserves dispatch order cleanly.
 */
export function buildSessionWorkflowGraph(
  session: AcpSessionDetail,
  childSessions: readonly AcpSessionSummary[],
  hostCtx: CollabHostContext,
  parentRunning: boolean,
  isEn: boolean,
): WorkflowGraphSnapshot {
  const rootHostMeta = resolveHostMeta(hostCtx.executionHostId, hostCtx, isEn)
  const workerMap = new Map<string, WorkflowNode>()
  const workerStatusStampMs = new Map<string, number>()
  const workerFresherIdle = new Set<string>()
  const workerOrder: string[] = []
  const selfKey = `${hostCtx.executionHostId}:${session.id}`
  const ancestorKeys = collectAncestorSessionKeys(session, hostCtx)

  const upsertWorker = (node: WorkflowNode, authoritative = false) => {
    const existing = workerMap.get(node.key)
    if (!existing) {
      workerMap.set(node.key, node)
      workerOrder.push(node.key)
      return
    }
    // Preserve dispatch order while merging richer metadata & freshest live status.
    // Authoritative session summaries (local children / remoteOrigin children) override stale collab flags.
    const statusPriority = (s: WorkflowNodeStatus) =>
      s === 'waiting' ? 4 : s === 'running' ? 3 : s === 'error' ? 2 : s === 'done' ? 1 : 0
    const nextStatus = authoritative
      ? node.status
      : statusPriority(node.status) >= statusPriority(existing.status)
        ? node.status
        : existing.status
    const modelChanged = Boolean(node.modelId && existing.modelId && node.modelId !== existing.modelId)
    const nextModelId = node.modelId || existing.modelId
    const nextEffort = modelChanged
      ? (node.effort ?? null)
      : node.modelId
        ? (node.effort !== undefined ? node.effort : existing.effort)
        : existing.effort
    const nextModelLabel = formatModelShortName(nextModelId, nextEffort) || node.modelLabel || existing.modelLabel
    const nextOwned = Boolean(existing.owned || node.owned)
    workerMap.set(node.key, {
      ...existing,
      ...node,
      role: node.role || existing.role,
      title: node.title || existing.title,
      modelId: nextModelId,
      effort: nextEffort,
      modelLabel: nextModelLabel,
      owned: nextOwned,
      canArchive: Boolean(nextOwned && node.canArchive),
      startedAt: existing.startedAt || node.startedAt,
      durationMs: node.durationMs ?? existing.durationMs,
      turnCount: Math.max(existing.turnCount ?? 0, node.turnCount ?? 0) || undefined,
      status: nextStatus,
    })
  }

  // 1) Extract merged session-scoped collabs genuinely dispatched by or owned by this session.
  // Standalone read-only get_session / stop_session calls against foreign or ancestor sessions are ignored.
  const rawCollabs = (session.collabs ?? []).filter(
    (c) => isRichCollabAction(c) && WORKFLOW_SESSION_ACTIONS.has(c.action),
  )
  const merged = mergeCollabTimeline(rawCollabs, hostCtx)

  for (const item of merged) {
    const c = item.collab
    if (c.native === true) {
      const nativeKey = `native:${c.id}`
      const agentId = c.targetAgentId || session.agentId || 'codex'
      const modelId = c.targetModelId || undefined
      const effort = modelId ? (c.targetEffort ?? null) : null
      const modelLabel = formatModelShortName(modelId, effort) || undefined
      const nativeRunning = rootHostMeta.online && (c.status === 'running' || c.targetStatus === 'running')
      const caps = resolveNodeCapabilities(null, rootHostMeta, { owned: false, native: true }, isEn)
      upsertWorker({
        key: nativeKey,
        kind: 'worker',
        scope: 'local',
        hostId: hostCtx.executionHostId,
        hostName: rootHostMeta.hostName,
        platform: rootHostMeta.platform,
        headless: rootHostMeta.headless,
        transportLabel: rootHostMeta.transportLabel,
        sessionId: null,
        agentId,
        agentLabel: formatAgentShortName(agentId),
        modelId,
        effort,
        modelLabel,
        title: c.targetTitle || c.role || (isEn ? 'Built-in sub-agent' : '内置子代理'),
        role: c.role || null,
        status: summarizeNodeStatus({
          running: nativeRunning,
          waiting: false,
          failed: c.status === 'error',
          online: rootHostMeta.online,
        }),
        startedAt: item.startedAt,
        durationMs: item.totalDurationMs ?? c.durationMs ?? undefined,
        turnCount: 1,
        online: rootHostMeta.online,
        canApprove: rootHostMeta.canApprove,
        owned: false,
        canFollowUp: caps.canFollowUp,
        canStop: caps.canStop,
        canArchive: caps.canArchive,
        readOnlyReason: caps.readOnlyReason,
        native: true,
        toolEntryId: c.toolEntryId ?? null,
      })
      continue
    }

    const resolved = resolveCollabTarget(c, hostCtx)
    const isDevice = c.scope === 'device'
    const targetHostId = isDevice
      ? resolveClientHostKey(c.targetHost?.hostId, hostCtx) || c.targetHost?.hostId || hostCtx.executionHostId
      : hostCtx.executionHostId

    const key = resolved.sessionId ? `${targetHostId}:${resolved.sessionId}` : `pending:${item.key}`

    // Skip self-referential and ancestor entries (a child checking its parent must never invert the DAG).
    if (key === selfKey || ancestorKeys.has(key)) {
      continue
    }

    const hostSessions =
      targetHostId === 'local'
        ? (hostCtx.localSessions ?? [])
        : (hostCtx.peerSessionsByHost?.[targetHostId] ?? [])
    const hostRunningSet =
      targetHostId === 'local'
        ? hostCtx.localRunningIds
        : new Set(hostCtx.peerRunningIdsByHost?.[targetHostId] ?? [])
    const summary = resolved.sessionId ? hostSessions.find((s) => s.id === resolved.sessionId) : undefined
    // Archived sessions stay hidden from active topology unless actually present in the live running set.
    if (summary?.archived && !hostRunningSet?.has(summary.id)) {
      continue
    }
    const acceptedDispatches = item.events.filter(isAcceptedDispatchEvent)
    const ownedChild = isOwnedChildSession(session, targetHostId, resolved.sessionId, summary, hostCtx)

    if (acceptedDispatches.length === 0 && !ownedChild) {
      continue
    }
    const turnCount = acceptedDispatches.length

    const hostMeta = resolveHostMeta(targetHostId, hostCtx, isEn, {
      hostName: c.targetHost?.hostName,
      platform: c.targetHost?.platform,
      headless: c.targetHost?.headless,
    })
    const caps = resolveNodeCapabilities(resolved.sessionId, hostMeta, { owned: ownedChild }, isEn)
    const agentId = resolved.agentId || summary?.agentId || 'codex'
    // Keep (modelId, effort) atomic: when summary specifies modelId, honor summary.effort (even null)
    // instead of backfilling a stale effort from an earlier model in collab history.
    const modelId = summary?.modelId || c.targetModelId || undefined
    const effort = summary?.modelId ? (summary.effort ?? null) : (c.targetEffort ?? null)
    const modelLabel = formatModelShortName(modelId, effort) || undefined
    const effectiveRunning = hostMeta.online && resolved.liveRunning
    const effectiveWaiting = hostMeta.online && resolved.waiting
    const nodeStartedAt =
      acceptedDispatches.length > 0 || c.status === 'running' || (c.action === 'get_session' && effectiveRunning)
        ? item.startedAt
        : (summary?.createdAt || item.startedAt)

    const collabStatusStamp = Date.parse(c.finishedAt || c.startedAt || '')
    if (Number.isFinite(collabStatusStamp)) {
      workerStatusStampMs.set(key, Math.max(workerStatusStampMs.get(key) ?? -Infinity, collabStatusStamp))
    }
    if (c.status !== 'running' && c.targetStatus === 'idle') {
      workerFresherIdle.add(key)
    } else if (effectiveRunning) {
      workerFresherIdle.delete(key)
    }

    upsertWorker({
      key,
      kind: 'worker',
      scope: targetHostId !== hostCtx.executionHostId ? 'device' : 'local',
      hostId: targetHostId,
      hostName: hostMeta.hostName,
      platform: hostMeta.platform,
      headless: hostMeta.headless,
      transportLabel: hostMeta.transportLabel,
      sessionId: resolved.sessionId,
      agentId,
      agentLabel: formatAgentShortName(agentId),
      modelId,
      effort,
      modelLabel,
      title: resolved.title || summary?.title || c.role || formatAgentShortName(agentId),
      role: c.role || summary?.delegateRole || null,
      status: summarizeNodeStatus({
        running: effectiveRunning,
        waiting: effectiveWaiting,
        failed: resolved.failed,
        online: hostMeta.online,
      }),
      startedAt: nodeStartedAt,
      durationMs: item.totalDurationMs ?? c.durationMs ?? undefined,
      turnCount: turnCount > 0 ? turnCount : undefined,
      online: hostMeta.online,
      canApprove: hostMeta.canApprove,
      owned: ownedChild,
      canFollowUp: caps.canFollowUp,
      canStop: caps.canStop,
      canArchive: caps.canArchive,
      readOnlyReason: caps.readOnlyReason,
    })
  }

  // 2) Include cross-device owned children discovered via remoteOrigin even if collab history rotated.
  const remoteBuckets: Array<[string, readonly AcpSessionSummary[]]> = []
  if (hostCtx.executionHostId !== 'local' && hostCtx.localSessions?.length) {
    remoteBuckets.push(['local', hostCtx.localSessions])
  }
  for (const [peerHostId, list] of Object.entries(hostCtx.peerSessionsByHost ?? {})) {
    if (peerHostId !== hostCtx.executionHostId && list?.length) {
      remoteBuckets.push([peerHostId, list])
    }
  }
  for (const [remoteHostId, summaries] of remoteBuckets) {
    const hostMeta = resolveHostMeta(remoteHostId, hostCtx, isEn)
    const remoteRunningSet =
      remoteHostId === 'local'
        ? hostCtx.localRunningIds
        : hostMeta.online
          ? new Set(hostCtx.peerRunningIdsByHost?.[remoteHostId] ?? [])
          : undefined
    const ownedRemote = summaries
      .filter((s) => !s.archived && isOwnedChildSession(session, remoteHostId, s.id, s, hostCtx))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    for (const child of ownedRemote) {
      const key = `${remoteHostId}:${child.id}`
      if (key === selfKey || ancestorKeys.has(key) || workerMap.has(key)) continue
      const isRun = Boolean(hostMeta.online && remoteRunningSet?.has(child.id))
      const isWait = Boolean(hostMeta.online && ((child.pendingCount ?? 0) > 0 || (child.questionCount ?? 0) > 0))
      const caps = resolveNodeCapabilities(child.id, hostMeta, { owned: true }, isEn)
      upsertWorker({
        key,
        kind: 'worker',
        scope: 'device',
        hostId: remoteHostId,
        hostName: hostMeta.hostName,
        platform: hostMeta.platform,
        headless: hostMeta.headless,
        transportLabel: hostMeta.transportLabel,
        sessionId: child.id,
        agentId: child.agentId,
        agentLabel: formatAgentShortName(child.agentId),
        modelId: child.modelId,
        effort: child.effort ?? null,
        modelLabel: formatModelShortName(child.modelId, child.effort) || undefined,
        title: child.title,
        role: child.delegateRole || null,
        status: summarizeNodeStatus({
          running: isRun,
          waiting: isWait,
          failed: Boolean(child.failed),
          online: hostMeta.online,
        }),
        startedAt: child.createdAt,
        online: hostMeta.online,
        canApprove: hostMeta.canApprove,
        owned: true,
        canFollowUp: caps.canFollowUp,
        canStop: caps.canStop,
        canArchive: caps.canArchive,
        readOnlyReason: caps.readOnlyReason,
      })
    }
  }

  // 3) Include local child sessions (e.g. manually delegated via Delegate modal or spawned earlier)
  const localRunningSet =
    hostCtx.executionHostId === 'local'
      ? hostCtx.localRunningIds
      : rootHostMeta.online
        ? new Set(hostCtx.peerRunningIdsByHost?.[hostCtx.executionHostId] ?? [])
        : undefined

  const orderedChildren = [...childSessions]
    .filter((c) => !c.archived)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  for (const child of orderedChildren) {
    const key = `${hostCtx.executionHostId}:${child.id}`
    if (key === selfKey || ancestorKeys.has(key)) continue
    const isRun = Boolean(rootHostMeta.online && localRunningSet?.has(child.id))
    const isWait = Boolean(rootHostMeta.online && ((child.pendingCount ?? 0) > 0 || (child.questionCount ?? 0) > 0))
    const caps = resolveNodeCapabilities(child.id, rootHostMeta, { owned: true }, isEn)
    const existing = workerMap.get(key)
    const childUpdatedMs = Date.parse(child.updatedAt || '')
    const existingStampMs = workerStatusStampMs.get(key) ?? Date.parse(existing?.startedAt || '')
    const existingFresher =
      Number.isFinite(existingStampMs) &&
      (!Number.isFinite(childUpdatedMs) || existingStampMs >= childUpdatedMs)
    const existingFresherRunning = Boolean(
      existing?.status === 'running' && (!existing.sessionId || existingFresher),
    )
    const existingFresherIdle = Boolean(workerFresherIdle.has(key) && existingFresher)
    upsertWorker(
      {
        key,
        kind: 'worker',
        scope: 'local',
        hostId: hostCtx.executionHostId,
        hostName: rootHostMeta.hostName,
        platform: rootHostMeta.platform,
        headless: rootHostMeta.headless,
        transportLabel: rootHostMeta.transportLabel,
        sessionId: child.id,
        agentId: child.agentId,
        agentLabel: formatAgentShortName(child.agentId),
        modelId: child.modelId,
        effort: child.effort ?? null,
        modelLabel: formatModelShortName(child.modelId, child.effort) || undefined,
        title: child.title,
        role: child.delegateRole || null,
        status: summarizeNodeStatus({
          running: existingFresherIdle ? false : (isRun || existingFresherRunning),
          waiting: isWait,
          failed: Boolean(child.failed),
          online: rootHostMeta.online,
        }),
        startedAt: child.createdAt,
        online: rootHostMeta.online,
        canApprove: rootHostMeta.canApprove,
        owned: true,
        canFollowUp: caps.canFollowUp,
        canStop: caps.canStop,
        canArchive: caps.canArchive,
        readOnlyReason: caps.readOnlyReason,
      },
      true,
    )
  }

  const workers = workerOrder.map((k) => workerMap.get(k)!)
  const runningCount = workers.filter((w) => w.status === 'running').length
  const waitingCount = workers.filter((w) => w.status === 'waiting').length
  const errorCount = workers.filter((w) => w.status === 'error').length
  const offlineCount = workers.filter((w) => w.status === 'offline' || !w.online).length
  const doneCount = workers.filter((w) => w.status === 'done' && w.online).length
  const hasMultiDevice = workers.some((w) => w.scope === 'device')
  const distinctAgents = new Set([session.agentId, ...workers.map((w) => w.agentId)])
  const hasMultiAgent = distinctAgents.size > 1 || workers.length > 0

  const root: WorkflowNode = {
    key: `${hostCtx.executionHostId}:${session.id}`,
    kind: 'orchestrator',
    scope: 'local',
    hostId: hostCtx.executionHostId,
    hostName: rootHostMeta.hostName,
    platform: rootHostMeta.platform,
    headless: rootHostMeta.headless,
    transportLabel: rootHostMeta.transportLabel,
    sessionId: session.id,
    agentId: session.agentId,
    agentLabel: formatAgentShortName(session.agentId),
    modelId: session.modelId,
    effort: session.effort ?? null,
    modelLabel: formatModelShortName(session.modelId, session.effort) || undefined,
    title: session.title,
    role: isEn ? 'Orchestrator' : '主控编排',
    status: parentRunning ? 'running' : 'done',
    startedAt: session.createdAt,
    online: rootHostMeta.online,
    canApprove: rootHostMeta.canApprove,
    owned: false,
    canFollowUp: false,
    canStop: false,
    canArchive: false,
  }

  const join: WorkflowJoinNode | null =
    workers.length > 0
      ? {
          label: isEn ? 'Synthesize & Deliver' : '汇总收敛 & 交付输出',
          summary:
            runningCount > 0
              ? isEn
                ? `Waiting on ${runningCount} active node${runningCount > 1 ? 's' : ''}`
                : `等待 ${runningCount} 个运行中节点收敛`
              : waitingCount > 0
                ? isEn
                  ? `${waitingCount} node${waitingCount > 1 ? 's' : ''} awaiting your input`
                  : `${waitingCount} 个节点等待你确认`
                : offlineCount > 0 && doneCount === 0 && errorCount === 0
                  ? isEn
                    ? `${offlineCount} node${offlineCount > 1 ? 's' : ''} offline — status pending sync`
                    : `${offlineCount} 个节点当前离线，状态待同步`
                  : offlineCount > 0
                    ? isEn
                      ? `${doneCount} completed · ${offlineCount} offline`
                      : `已完成 ${doneCount} 路 · ${offlineCount} 路离线待同步`
                    : isEn
                      ? `Aggregated ${workers.length} node${workers.length > 1 ? 's' : ''} into main thread`
                      : `已聚合 ${workers.length} 路节点结论到主会话`,
          status:
            runningCount > 0 || parentRunning
              ? 'running'
              : waitingCount > 0
                ? 'waiting'
                : errorCount > 0 && doneCount === 0
                  ? 'error'
                  : offlineCount > 0
                    ? 'offline'
                    : 'done',
        }
      : null

  return {
    root,
    workers,
    join,
    runningCount,
    waitingCount,
    errorCount,
    doneCount,
    offlineCount,
    hasMultiDevice,
    hasMultiAgent,
  }
}

/**
 * Picks the highest-priority worker node to inspect by default when the workflow split opens:
 * waiting > running > error > most recently added worker.
 */
export function pickDefaultWorkflowNodeKey(
  workers: readonly WorkflowNode[],
  currentKey: string | null,
): string | null {
  if (workers.length === 0) return null
  if (currentKey && workers.some((w) => w.key === currentKey)) return currentKey
  const waiting = workers.find((w) => w.status === 'waiting')
  if (waiting) return waiting.key
  const running = workers.find((w) => w.status === 'running')
  if (running) return running.key
  const latestWithSession = [...workers].reverse().find((w) => Boolean(w.sessionId))
  return (latestWithSession ?? workers[workers.length - 1]).key
}

export type WorkflowVisualStatus = 'waiting' | 'running' | 'error' | 'queued' | 'done' | 'offline'
export type WorkflowStatusFilter = 'all' | WorkflowVisualStatus
export type WorkflowScopeFilter = 'all' | 'local' | 'device'

const VISUAL_STATUS_RANK: Record<WorkflowVisualStatus, number> = {
  waiting: 0,
  running: 1,
  error: 2,
  queued: 3,
  done: 4,
  offline: 5,
}

/**
 * Maps a WorkflowNode to its 6-state visual flow semantics while keeping
 * WorkflowNode.status backward-compatible.
 */
export function resolveWorkflowVisualStatus(node: WorkflowNode): WorkflowVisualStatus {
  if (!node.online || node.status === 'offline') return 'offline'
  if (node.status === 'waiting') return 'waiting'
  if (node.status === 'error') return 'error'
  if (node.status === 'idle') return 'queued'
  if (node.status === 'running') {
    return node.sessionId || node.native ? 'running' : 'queued'
  }
  return 'done'
}

export interface WorkflowWorkerPartition {
  counts: Record<'all' | WorkflowVisualStatus, number>
  localCount: number
  deviceCount: number
  filtered: WorkflowNode[]
  visible: WorkflowNode[]
  foldedDone: WorkflowNode[]
}

/**
 * Filters, ranks by attention priority, and optionally folds quiet completed workers
 * when multi-node fan-out exceeds 4 nodes (always preserving waiting/running/error/queued
 * and the currently selected node in view).
 */
export function partitionWorkflowWorkers(
  workers: readonly WorkflowNode[],
  opts: {
    statusFilter?: WorkflowStatusFilter
    scopeFilter?: WorkflowScopeFilter
    query?: string
    collapseDone?: boolean
    selectedKey?: string | null
  } = {},
): WorkflowWorkerPartition {
  const counts: Record<'all' | WorkflowVisualStatus, number> = {
    all: workers.length,
    waiting: 0,
    running: 0,
    error: 0,
    queued: 0,
    done: 0,
    offline: 0,
  }
  let localCount = 0
  let deviceCount = 0
  for (const w of workers) {
    counts[resolveWorkflowVisualStatus(w)]++
    if (w.scope === 'device') deviceCount++
    else localCount++
  }

  const statusFilter = opts.statusFilter ?? 'all'
  const scopeFilter = opts.scopeFilter ?? 'all'
  const q = (opts.query ?? '').trim().toLowerCase()

  const filtered = workers.filter((w) => {
    const vs = resolveWorkflowVisualStatus(w)
    if (statusFilter !== 'all' && vs !== statusFilter) return false
    if (scopeFilter !== 'all' && w.scope !== scopeFilter) return false
    if (!q) return true
    return (
      w.hostName.toLowerCase().includes(q) ||
      w.agentLabel.toLowerCase().includes(q) ||
      w.title.toLowerCase().includes(q) ||
      (w.role?.toLowerCase().includes(q) ?? false) ||
      (w.modelId?.toLowerCase().includes(q) ?? false) ||
      (w.modelLabel?.toLowerCase().includes(q) ?? false)
    )
  })

  // Keep dispatch order for small graphs (<=4); rank by urgency for larger fan-outs
  const ordered =
    workers.length <= 4
      ? filtered
      : [...filtered].sort((a, b) => {
          const diff =
            VISUAL_STATUS_RANK[resolveWorkflowVisualStatus(a)] -
            VISUAL_STATUS_RANK[resolveWorkflowVisualStatus(b)]
          return diff !== 0 ? diff : 0
        })

  const shouldFold =
    Boolean(opts.collapseDone) &&
    workers.length > 4 &&
    statusFilter !== 'done' &&
    !q

  if (!shouldFold) {
    return { counts, localCount, deviceCount, filtered: ordered, visible: ordered, foldedDone: [] }
  }

  const activeOrPriority: WorkflowNode[] = []
  const quietDone: WorkflowNode[] = []
  for (const w of ordered) {
    const vs = resolveWorkflowVisualStatus(w)
    if (vs === 'done' && w.key !== opts.selectedKey) {
      quietDone.push(w)
    } else {
      activeOrPriority.push(w)
    }
  }

  // Always show at least 2 cards if every worker is already done
  while (activeOrPriority.length < 2 && quietDone.length > 0) {
    activeOrPriority.push(quietDone.shift()!)
  }

  return {
    counts,
    localCount,
    deviceCount,
    filtered: ordered,
    visible: activeOrPriority,
    foldedDone: quietDone,
  }
}

export interface WorkflowHostGroup {
  /** Stable group ID (`local:${hostId}` or `device:${hostId}`) */
  id: string
  hostId: string
  hostName: string
  platform?: string
  headless?: boolean
  transportLabel?: string
  scope: 'local' | 'device'
  workers: WorkflowNode[]
  runningCount: number
  waitingCount: number
  errorCount: number
  queuedCount: number
  doneCount: number
  offlineCount: number
  /** Highest-priority visual status across all workers in this host group */
  aggregateStatus: WorkflowVisualStatus
  /** True only when every worker in this host group has settled as done */
  converged: boolean
}

export interface WorkflowHostGroupPartition {
  group: WorkflowHostGroup
  visible: WorkflowNode[]
  foldedDone: WorkflowNode[]
}

/**
 * Groups workers by execution host + scope (`local:${hostId}` vs `device:${hostId}`),
 * preserving relative order within the same urgency tier while lifting hosts that need
 * attention (waiting > running > error > queued > done > offline) to the front.
 */
export function groupWorkflowWorkersByHost(
  workers: readonly WorkflowNode[],
): WorkflowHostGroup[] {
  if (workers.length === 0) return []
  const buckets = new Map<string, WorkflowNode[]>()
  const order: string[] = []

  for (const w of workers) {
    const id = `${w.scope}:${w.hostId}`
    let list = buckets.get(id)
    if (!list) {
      list = []
      buckets.set(id, list)
      order.push(id)
    }
    list.push(w)
  }

  const groups: Array<{ group: WorkflowHostGroup; firstIndex: number }> = order.map((id, firstIndex) => {
    const list = buckets.get(id)!
    const first = list[0]
    let runningCount = 0
    let waitingCount = 0
    let errorCount = 0
    let queuedCount = 0
    let doneCount = 0
    let offlineCount = 0
    let aggregateStatus: WorkflowVisualStatus = 'offline'
    let bestRank = Infinity

    for (const w of list) {
      const vs = resolveWorkflowVisualStatus(w)
      if (vs === 'waiting') waitingCount++
      else if (vs === 'running') runningCount++
      else if (vs === 'error') errorCount++
      else if (vs === 'queued') queuedCount++
      else if (vs === 'done') doneCount++
      else offlineCount++

      const rank = VISUAL_STATUS_RANK[vs]
      if (rank < bestRank) {
        bestRank = rank
        aggregateStatus = vs
      }
    }

    // Within a large host group (>4), lift urgent nodes ahead of settled done nodes
    // while preserving dispatch order within the same visual status tier.
    const sortedWorkers =
      list.length <= 4
        ? [...list]
        : [...list].sort(
            (a, b) =>
              VISUAL_STATUS_RANK[resolveWorkflowVisualStatus(a)] -
              VISUAL_STATUS_RANK[resolveWorkflowVisualStatus(b)],
          )

    return {
      firstIndex,
      group: {
        id,
        hostId: first.hostId,
        hostName: first.hostName,
        platform: first.platform,
        headless: first.headless,
        transportLabel: first.transportLabel,
        scope: first.scope,
        workers: sortedWorkers,
        runningCount,
        waitingCount,
        errorCount,
        queuedCount,
        doneCount,
        offlineCount,
        aggregateStatus,
        converged:
          list.length > 0 &&
          runningCount === 0 &&
          waitingCount === 0 &&
          errorCount === 0 &&
          queuedCount === 0 &&
          offlineCount === 0,
      },
    }
  })

  groups.sort((a, b) => {
    const diff = VISUAL_STATUS_RANK[a.group.aggregateStatus] - VISUAL_STATUS_RANK[b.group.aggregateStatus]
    return diff !== 0 ? diff : a.firstIndex - b.firstIndex
  })

  return groups.map((entry) => entry.group)
}

/**
 * Uses the lightweight direct 1-to-1 layout (no outer device box) only when every worker
 * belongs to a single host group and total fan-out is small (<= 4).
 */
export function shouldUseDirectTopology(
  groups: readonly WorkflowHostGroup[],
  workers: readonly WorkflowNode[],
): boolean {
  return groups.length === 1 && workers.length <= 4
}

/**
 * Partitions each host group into visible vs. folded completed workers when collapseDone
 * is active, guaranteeing that:
 * - Every host group stays visible (completed-only hosts are never hidden globally)
 * - Active/waiting/error/queued nodes and the currently selected node stay visible
 * - Only host groups with > 4 workers fold excess completed nodes (keeping >= 2 visible)
 * - Individually expanded host IDs stay fully expanded
 */
export function partitionHostGroupWorkers(
  workers: readonly WorkflowNode[],
  opts: {
    collapseDone?: boolean
    selectedKey?: string | null
    expandedHostIds?: ReadonlySet<string>
  } = {},
): WorkflowHostGroupPartition[] {
  const groups = groupWorkflowWorkersByHost(workers)
  const collapseDone = Boolean(opts.collapseDone)
  const selectedKey = opts.selectedKey ?? null
  const expanded = opts.expandedHostIds

  return groups.map((group) => {
    if (!collapseDone || group.workers.length <= 4 || expanded?.has(group.id)) {
      return { group, visible: group.workers, foldedDone: [] }
    }

    const visible: WorkflowNode[] = []
    const foldedDone: WorkflowNode[] = []
    for (const w of group.workers) {
      const vs = resolveWorkflowVisualStatus(w)
      if (vs === 'done' && w.key !== selectedKey) {
        foldedDone.push(w)
      } else {
        visible.push(w)
      }
    }

    // Keep at least 2 visible cards inside a folded host group (or 3 if all are done so it feels balanced)
    const minKeep = visible.length === 0 ? 3 : 2
    while (visible.length < minKeep && foldedDone.length > 0) {
      visible.push(foldedDone.shift()!)
    }

    // Never show a "+1 folded" pill — just display the 1 extra card directly
    if (foldedDone.length === 1) {
      visible.push(foldedDone.shift()!)
    }

    return { group, visible, foldedDone }
  })
}
