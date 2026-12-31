import type {
  AcpEntry,
  AcpSessionDetail,
  AcpSessionSummary,
  CollabAction,
  CollabMeta,
  LocalHostInfo,
  RemoteOriginRef,
  RemotePeerSummary,
} from '../types'

const RICH_ACTIONS: ReadonlySet<CollabAction> = new Set([
  'start_session',
  'send_message',
  'get_session',
  'watch_sessions',
  'stop_session',
  'archive_session',
  'send_attachment',
  'schedule',
  'connect_provider',
])

const SESSION_ACTIONS: ReadonlySet<CollabAction> = new Set([
  'start_session',
  'send_message',
  'get_session',
  'stop_session',
])

/**
 * Stable per-page-load client instance identifier sent with `peers.subscribe` so the Bridge
 * can distinguish a frontend reload (fresh epoch=1) from an out-of-order stale RPC of the same page.
 */
export const DESKTOP_SUBSCRIPTION_CLIENT_ID: string =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `client_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`

export const DISPATCH_COLLAB_ACTIONS: ReadonlySet<CollabAction> = new Set([
  'start_session',
  'send_message',
])

export function isRichCollabAction(collab: CollabMeta): boolean {
  return RICH_ACTIONS.has(collab.action)
}

export interface CollabHostContext {
  executionHostId: string
  localHost?: LocalHostInfo | null
  remotePeers?: readonly RemotePeerSummary[]
  localSessions?: readonly AcpSessionSummary[]
  localRunningIds?: ReadonlySet<string>
  peerSessionsByHost?: Readonly<Record<string, AcpSessionSummary[]>>
  peerRunningIdsByHost?: Readonly<Record<string, string[]>>
}

/**
 * Resolve any bridge hostId (peer hostId, peer deviceId, or local hostId)
 * into a navigable Desktop host key ('local' or a known peer's hostId),
 * or null if not directly reachable from this desktop client.
 */
export function resolveClientHostKey(
  rawHostId: string | null | undefined,
  ctx: Pick<CollabHostContext, 'localHost' | 'remotePeers'>,
): string | null {
  const id = (rawHostId || '').trim()
  if (!id) return null
  if (id === 'local' || (ctx.localHost?.hostId && id === ctx.localHost.hostId)) {
    return 'local'
  }
  const peer = ctx.remotePeers?.find((p) => !p.revoked && (p.hostId === id || p.deviceId === id))
  return peer ? peer.hostId : null
}

export type CollabJumpTarget =
  | { kind: 'session'; hostId: string; hostName: string; platform?: string; sessionId: string; title?: string; liveRunning: boolean }
  | { kind: 'schedules'; hostId: string; hostName: string }
  | { kind: 'transfers'; hostId: string; hostName: string }
  | { kind: 'settings'; hostId: string; hostName: string; agentId?: string }

/** A selected worker is only focused while its workflow pane is visible. */
export function resolveCollabJumpIntent({ target, collab, matchedWorkerKey, focusedTargetKey }: {
  target: CollabJumpTarget
  collab: CollabMeta
  matchedWorkerKey?: string | null
  focusedTargetKey?: string | null
}): 'ignore' | 'focus-workflow' | 'open-target' {
  if (collab.native) return 'ignore'
  if (target.kind === 'session' && matchedWorkerKey && matchedWorkerKey !== focusedTargetKey) return 'focus-workflow'
  return 'open-target'
}

export interface ResolvedCollabView {
  /** Resolved sessionId (either from collab.targetSessionId or live-matched via remoteOrigin.collabId) */
  sessionId: string | null
  title: string | null
  /** Older send_message records may only have a role in the target summary. */
  role?: string | null
  agentId: string | null
  liveRunning: boolean
  waiting: boolean
  failed: boolean
  /** The call lost its connection before the target reported a session status. */
  transportInterrupted: boolean
  jump: CollabJumpTarget | null
}

export function collectAncestorSessionKeys(
  session: Pick<AcpSessionDetail, 'id' | 'parentSessionId' | 'remoteOrigin'>,
  ctx: CollabHostContext,
): Set<string> {
  const ancestors = new Set<string>()
  const queue: Array<{ hostKey: string; sessionId: string }> = []

  const enqueue = (hostKey: string | null | undefined, sessionId: string | null | undefined) => {
    if (!hostKey || !sessionId) return
    const key = `${hostKey}:${sessionId}`
    if (ancestors.has(key)) return
    ancestors.add(key)
    queue.push({ hostKey, sessionId })
  }

  enqueue(ctx.executionHostId, session.parentSessionId)
  if (session.remoteOrigin?.sessionId) {
    enqueue(resolveClientHostKey(session.remoteOrigin.hostId, ctx), session.remoteOrigin.sessionId)
  }

  // Unified BFS across both local parentSessionId links and cross-device remoteOrigin hops.
  let visited = 0
  while (queue.length > 0 && visited < 32) {
    visited++
    const { hostKey, sessionId } = queue.shift()!
    const sessions =
      hostKey === 'local'
        ? (ctx.localSessions ?? [])
        : (ctx.peerSessionsByHost?.[hostKey] ?? [])
    const summary = sessions.find((s) => s.id === sessionId)
    if (!summary) continue
    if (summary.parentSessionId) {
      enqueue(hostKey, summary.parentSessionId)
    }
    if (summary.remoteOrigin?.sessionId) {
      enqueue(resolveClientHostKey(summary.remoteOrigin.hostId, ctx), summary.remoteOrigin.sessionId)
    }
  }

  return ancestors
}

/**
 * Distinguishes an accepted dispatch/follow-up from an unaccepted or rejected attempt
 * (e.g. a pending/rejected send_message before target validation or permission checks pass).
 */
export function isAcceptedDispatchEvent(ev: CollabMeta): boolean {
  if (!DISPATCH_COLLAB_ACTIONS.has(ev.action)) return false
  if (ev.dispatchAccepted === true) return true
  if (ev.action === 'send_message') {
    // Do not let an unaccepted in-flight send_message transiently claim a foreign node before
    // backend permission & existence checks confirm acceptance.
    return ev.status === 'done' || (ev.status === 'error' && Boolean(ev.targetStatus))
  }
  return ev.status !== 'error' || Boolean(ev.targetStatus)
}

export function isOwnedChildSession(
  parentSession: Pick<AcpSessionDetail, 'id'>,
  targetHostId: string,
  targetSessionId: string | null | undefined,
  summary: AcpSessionSummary | undefined,
  ctx: CollabHostContext,
): boolean {
  if (!targetSessionId || !summary) return false
  if (targetHostId === ctx.executionHostId) {
    return summary.parentSessionId === parentSession.id
  }
  if (!summary.remoteOrigin?.sessionId) return false
  const originHostKey = resolveClientHostKey(summary.remoteOrigin.hostId, ctx)
  return originHostKey === ctx.executionHostId && summary.remoteOrigin.sessionId === parentSession.id
}

// Current public errors and older peer/pipe messages found in saved histories.
const POLL_TRANSPORT_ERROR = /网络连接异常|响应超时|管道|连接已断开|已断开连接|当前离线|\b(?:epipe|broken pipe|err_stream_destroyed|(?:stream|connection) closed|peer[ _-](?:disconnected|offline|rpc)|econnreset|etimedout|timeout|timed out)\b/i
const CALL_REJECTED = /权限|拒绝|只读授权|参数(?:错误|无效)|\b(?:restricted|permission[ _-]denied|unauthorized|forbidden|invalid[ _-](?:params?|parameters?|arguments?))\b/i

function isTransportInterrupted(collab: CollabMeta): boolean {
  // A returned session can itself have timed out. Its explicit status rules out a lost RPC.
  const error = collab.error || ''
  return collab.status === 'error' && !collab.targetStatus &&
    (collab.action === 'get_session' || DISPATCH_COLLAB_ACTIONS.has(collab.action)) &&
    POLL_TRANSPORT_ERROR.test(error) && !CALL_REJECTED.test(error)
}

export function resolveCollabTarget(collab: CollabMeta, ctx: CollabHostContext): ResolvedCollabView {
  // Native CLI-internal sub-agent telemetry never maps to a managed hsocial session and
  // must never resolve remoteOrigin or emit a clickable session jump/RPC target.
  if (collab.native === true) {
    const running = Boolean(collab.status === 'running' || collab.targetStatus === 'running')
    return {
      sessionId: null,
      title: collab.targetTitle || collab.role || null,
      agentId: collab.targetAgentId || null,
      liveRunning: running,
      waiting: false,
      failed: collab.status === 'error',
      transportInterrupted: false,
      jump: null,
    }
  }

  const isDevice = collab.scope === 'device'
  const rawTargetHostId = isDevice ? collab.targetHost?.hostId : ctx.executionHostId
  const clientHostId = isDevice
    ? resolveClientHostKey(rawTargetHostId, ctx)
    : ctx.executionHostId

  const peer =
    clientHostId && clientHostId !== 'local'
      ? ctx.remotePeers?.find((p) => !p.revoked && p.hostId === clientHostId)
      : undefined
  // If remotePeers is known and a remote peer is absent (revoked/removed) or offline, treat it as offline.
  const hostOnline =
    clientHostId === 'local'
      ? true
      : !clientHostId
        ? false
        : ctx.remotePeers !== undefined
          ? Boolean(peer?.online)
          : true

  const hostSessions =
    clientHostId === 'local'
      ? (ctx.localSessions ?? [])
      : clientHostId
        ? (ctx.peerSessionsByHost?.[clientHostId] ?? [])
        : []

  const hostRunningSet =
    clientHostId === 'local'
      ? ctx.localRunningIds
      : clientHostId && hostOnline
        ? new Set(ctx.peerRunningIdsByHost?.[clientHostId] ?? [])
        : undefined

  // Live resolution: even before remote start_session(wait=true) returns, match Device 2's
  // broadcast session summary via remoteOrigin.collabId === collab.id (also verifying source host).
  let matchedSession: AcpSessionSummary | undefined
  if (collab.targetSessionId) {
    matchedSession = hostSessions.find((s) => s.id === collab.targetSessionId)
  } else if (isDevice && collab.action === 'start_session') {
    const sourceHostKey = resolveClientHostKey(collab.sourceHost?.hostId, ctx)
    matchedSession = hostSessions.find((s) => {
      if (s.remoteOrigin?.collabId !== collab.id) return false
      if (!s.remoteOrigin?.hostId || !collab.sourceHost?.hostId) return true
      if (s.remoteOrigin.hostId === collab.sourceHost.hostId) return true
      const originHostKey = resolveClientHostKey(s.remoteOrigin.hostId, ctx)
      return Boolean(sourceHostKey && originHostKey && originHostKey === sourceHostKey)
    })
  }

  const sessionId = collab.targetSessionId || matchedSession?.id || null
  const title = collab.targetTitle || matchedSession?.title || null
  const agentId = collab.targetAgentId || matchedSession?.agentId || null
  const actuallyRunning = Boolean(hostOnline && sessionId && hostRunningSet?.has(sessionId))
  const isArchivedIdle = Boolean(matchedSession?.archived && !actuallyRunning)
  const waiting = Boolean(
    !isArchivedIdle && hostOnline && ((matchedSession?.pendingCount ?? 0) > 0 || (matchedSession?.questionCount ?? 0) > 0),
  )
  const collabStampMs = Date.parse(collab.finishedAt || collab.startedAt || '')
  const summaryStampMs = Date.parse(matchedSession?.updatedAt || '')
  const collabFresherThanSummary = Boolean(
    !matchedSession ||
      !Number.isFinite(summaryStampMs) ||
      (Number.isFinite(collabStampMs) && collabStampMs >= summaryStampMs),
  )
  // When wait=false dispatch just returned targetStatus:'running' before the peer summary/running set
  // has caught up, honor targetStatus:'running'. Conversely, if a fresher stop_session/get_session
  // already confirmed targetStatus:'idle' before the stale running set cleared, honor 'idle'.
  // Archived sessions cannot be resurrected by stale historical targetStatus:'running' flags because
  // archiving forbids active runs and does not bump updatedAt.
  const targetStatusFresherRunning = !isArchivedIdle && collab.targetStatus === 'running' && collabFresherThanSummary
  const targetStatusFresherIdle =
    collab.status !== 'running' && collab.targetStatus === 'idle' && collabFresherThanSummary
  const liveRunning = Boolean(
    !isArchivedIdle &&
      hostOnline &&
      (collab.status === 'running' ||
        targetStatusFresherRunning ||
        (!targetStatusFresherIdle && actuallyRunning)),
  )

  const targetHostName =
    collab.targetHost?.hostName ||
    (clientHostId === 'local'
      ? ctx.localHost?.name || '本机'
      : ctx.remotePeers?.find((p) => p.hostId === clientHostId)?.name || '')

  let jump: CollabJumpTarget | null = null
  if (clientHostId) {
    if (SESSION_ACTIONS.has(collab.action) && sessionId) {
      jump = {
        kind: 'session',
        hostId: clientHostId,
        hostName: targetHostName,
        platform: collab.targetHost?.platform,
        sessionId,
        title: title ?? undefined,
        liveRunning,
      }
    } else if (collab.action === 'schedule') {
      jump = { kind: 'schedules', hostId: clientHostId, hostName: targetHostName }
    } else if (collab.action === 'send_attachment') {
      jump = { kind: 'transfers', hostId: clientHostId, hostName: targetHostName }
    } else if (collab.action === 'connect_provider') {
      jump = {
        kind: 'settings',
        hostId: clientHostId,
        hostName: targetHostName,
        agentId: agentId ?? undefined,
      }
    }
  }

  const transportInterrupted = isTransportInterrupted(collab)
  const recoveredPoll = collab.action === 'get_session' && collab.status === 'error' && hostOnline && (
    (matchedSession?.failed === false && summaryStampMs > collabStampMs) ||
    (!collab.targetStatus && (liveRunning || waiting || (matchedSession && transportInterrupted)))
  )
  const failed = Boolean(matchedSession?.failed ||
    (collab.status === 'error' && !recoveredPoll && !(transportInterrupted && liveRunning)))
  const role = collab.role === undefined ? matchedSession?.delegateRole ?? null : collab.role
  return { sessionId, title, role, agentId, liveRunning, waiting, failed, transportInterrupted, jump }
}

export interface RemoteLinkedSession {
  key: string
  hostId: string
  hostName: string
  platform?: string
  headless?: boolean
  sessionId: string
  title: string
  agentId: string
  role?: string | null
  running: boolean
  waiting: boolean
  failed: boolean
  updatedAt: string
}

/**
 * Build deduplicated cross-device linked sessions genuinely spawned or dispatched from this session,
 * for unified display inside SessionSubagentBar alongside local child sessions.
 * Pure read-only status probes (standalone get_session) or stop_session calls against unrelated
 * sessions are excluded so foreign sessions never leak into this session's linked nodes.
 */
export function extractRemoteLinkedSessions(
  session: AcpSessionDetail | null | undefined,
  ctx: CollabHostContext,
): RemoteLinkedSession[] {
  if (!session) return []
  const byKey = new Map<string, RemoteLinkedSession>()
  const ancestorKeys = collectAncestorSessionKeys(session, ctx)

  const deviceCollabs = (session.collabs ?? []).filter(
    (c) => c.scope === 'device' && isSessionLifecycleEvent(c),
  )
  const merged = mergeCollabTimeline(deviceCollabs, ctx)

  for (const group of merged) {
    const c = group.collab
    const resolved = resolveCollabTarget(c, ctx)
    if (!resolved.sessionId || !resolved.jump || resolved.jump.kind !== 'session') continue
    const hostId = resolved.jump.hostId
    if (hostId === ctx.executionHostId) continue
    const key = `${hostId}:${resolved.sessionId}`
    if (ancestorKeys.has(key)) continue
    const peerSessions =
      hostId === 'local' ? (ctx.localSessions ?? []) : (ctx.peerSessionsByHost?.[hostId] ?? [])
    const summary = peerSessions.find((s) => s.id === resolved.sessionId)
    const hostRunningSet =
      hostId === 'local'
        ? ctx.localRunningIds
        : new Set(ctx.peerRunningIdsByHost?.[hostId] ?? [])
    if (summary?.archived && !hostRunningSet?.has(summary.id)) continue
    const hasDispatch = group.events.some(isAcceptedDispatchEvent)
    const ownedChild = isOwnedChildSession(session, hostId, resolved.sessionId, summary, ctx)
    if (!hasDispatch && !ownedChild) continue

    const item: RemoteLinkedSession = {
      key,
      hostId,
      hostName: c.targetHost?.hostName || resolved.jump.hostName || hostId,
      platform: c.targetHost?.platform,
      headless: c.targetHost?.headless,
      sessionId: resolved.sessionId,
      title: resolved.title || summary?.title || c.role || resolved.sessionId,
      agentId: resolved.agentId || summary?.agentId || 'codex',
      role: resolved.role,
      running: resolved.liveRunning,
      waiting: resolved.waiting,
      failed: resolved.failed,
      updatedAt: summary?.updatedAt || c.finishedAt || c.startedAt,
    }
    const prev = byKey.get(key)
    if (!prev || item.running || item.updatedAt >= prev.updatedAt) {
      byKey.set(key, item)
    }
  }

  // Also include genuine cross-device children discovered via remoteOrigin even if collab history rotated.
  const hostEntries: Array<[string, readonly AcpSessionSummary[]]> = []
  if (ctx.executionHostId !== 'local' && ctx.localSessions?.length) {
    hostEntries.push(['local', ctx.localSessions])
  }
  for (const [peerHostId, list] of Object.entries(ctx.peerSessionsByHost ?? {})) {
    if (peerHostId !== ctx.executionHostId && list?.length) {
      hostEntries.push([peerHostId, list])
    }
  }
  for (const [hostId, summaries] of hostEntries) {
    const peer =
      hostId === 'local'
        ? undefined
        : ctx.remotePeers?.find((p) => !p.revoked && p.hostId === hostId)
    const hostOnline =
      hostId === 'local'
        ? true
        : ctx.remotePeers !== undefined
          ? Boolean(peer?.online)
          : true
    const runningSet =
      hostId === 'local'
        ? ctx.localRunningIds
        : hostOnline
          ? new Set(ctx.peerRunningIdsByHost?.[hostId] ?? [])
          : undefined
    for (const summary of summaries) {
      if (summary.archived) continue
      const key = `${hostId}:${summary.id}`
      if (byKey.has(key) || ancestorKeys.has(key)) continue
      if (!isOwnedChildSession(session, hostId, summary.id, summary, ctx)) continue
      const waiting = Boolean(hostOnline && ((summary.pendingCount ?? 0) > 0 || (summary.questionCount ?? 0) > 0))
      const running = Boolean(hostOnline && runningSet?.has(summary.id))
      byKey.set(key, {
        key,
        hostId,
        hostName: hostId === 'local' ? ctx.localHost?.name || '本机' : peer?.name || hostId,
        platform: hostId === 'local' ? ctx.localHost?.platform : peer?.platform,
        headless: hostId === 'local' ? ctx.localHost?.headless : peer?.headless,
        sessionId: summary.id,
        title: summary.title || summary.delegateRole || summary.id,
        agentId: summary.agentId || 'codex',
        role: summary.delegateRole || null,
        running,
        waiting,
        failed: Boolean(summary.failed),
        updatedAt: summary.updatedAt || summary.createdAt,
      })
    }
  }

  return [...byKey.values()].sort((a, b) => {
    const rank = (x: RemoteLinkedSession) => (x.waiting ? 0 : x.running ? 1 : x.failed ? 2 : 3)
    const diff = rank(a) - rank(b)
    if (diff !== 0) return diff
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

export interface MergedCollabItem {
  key: string
  collab: CollabMeta
  events: CollabMeta[]
  startedAt: string
  totalDurationMs?: number
}

export function collabMergeKey(collab: CollabMeta, ctx: CollabHostContext): string {
  if (collab.native === true) {
    return `${collab.scope}:local:native:${collab.id}`
  }
  const sessionId = collab.targetSessionId || (collab.action === 'start_session' && resolveCollabTarget(collab, ctx).sessionId)
  const targetHostId =
    collab.scope === 'device'
      ? resolveClientHostKey(collab.targetHost?.hostId, ctx) || collab.targetHost?.hostId || 'remote'
      : 'local'
  if (sessionId) {
    return `${collab.scope}:${targetHostId}:session:${sessionId}`
  }
  if (
    collab.action === 'watch_sessions' ||
    collab.action === 'send_attachment' ||
    collab.action === 'schedule' ||
    collab.action === 'connect_provider'
  ) {
    return `${collab.scope}:${targetHostId}:${collab.action}:${collab.id}`
  }
  // Never collapse distinct pending dispatches merely because they share a role/title.
  return `${collab.scope}:${targetHostId}:pending:${collab.id}`
}

// A pending or refused follow-up belongs to its own card. A lost RPC, on the other hand,
// can still represent a running task on the peer. Native telemetry has no acceptance handshake.
function isUnacceptedDispatch(c: CollabMeta): boolean {
  return !c.native && DISPATCH_COLLAB_ACTIONS.has(c.action) && !isAcceptedDispatchEvent(c) &&
    !isTransportInterrupted(c)
}

export function isSessionLifecycleEvent(c: CollabMeta): boolean {
  return SESSION_ACTIONS.has(c.action) && !isUnacceptedDispatch(c)
}

/**
 * Collapses multi-step lifecycle events targeting the same sub-agent or remote session
 * (e.g., start_session -> send_message -> get_session) into a single clean timeline row.
 * Active running events always win status; otherwise the latest event wins while inheriting
 * metadata (role, title, targetAgentId, targetSessionId, targetHost) from earlier steps.
 */
export function mergeCollabTimeline(
  collabs: readonly CollabMeta[],
  ctx: CollabHostContext,
  thread?: { supersededCollabIds: ReadonlySet<string> },
): MergedCollabItem[] {
  if (!collabs.length) return []
  const order: string[] = []
  const buckets = new Map<string, CollabMeta[]>()

  for (const item of collabs) {
    // The expanded and folded thread must both keep the rejection beside the active task.
    const key = thread && isUnacceptedDispatch(item) ? `unaccepted:${item.id}` : collabMergeKey(item, ctx)
    let list = buckets.get(key)
    if (!list) {
      list = []
      buckets.set(key, list)
      order.push(key)
    }
    list.push(item)
  }

  return order.map((key) => {
    const events = buckets.get(key)!
    const runningLead = [...events].reverse().find((e) => e.status === 'running')

    // Choose the latest settled response by actual completion time (finishedAt), falling back to
    // startedAt and array order, so out-of-order concurrent polls never let an earlier timeout
    // overwrite a response that actually completed later.
    let latestSettled: CollabMeta | undefined
    let latestSettledMs = -Infinity
    let latestRole: CollabMeta['role']
    let latestRoleMs = -Infinity
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]
      const stamp = Date.parse(ev.finishedAt || ev.startedAt || '')
      const effectiveMs = Number.isFinite(stamp) ? stamp : -Infinity
      // A legacy response can inherit the most recent explicit update, including a clear.
      if (ev.role !== undefined && effectiveMs >= latestRoleMs) {
        latestRole = ev.role
        latestRoleMs = effectiveMs
      }
      if (ev.status === 'running') continue
      if (!latestSettled || effectiveMs >= latestSettledMs) {
        latestSettled = ev
        latestSettledMs = effectiveMs
      }
    }

    const latest = latestSettled ?? events[events.length - 1]
    const primary = runningLead ?? latest

    let earliestStart = primary.startedAt
    let earliestMs = Date.parse(earliestStart)
    let latestFinishMs = primary.finishedAt ? Date.parse(primary.finishedAt) : NaN
    let sumDurationMs = 0
    let hasDuration = false

    const role = primary.role === undefined ? latestRole : primary.role
    let targetTitle = primary.targetTitle
    let targetAgentId = primary.targetAgentId
    // Treat (targetModelId, targetEffort) as an atomic pair from the latest event carrying a model
    // so switching from an effort-enabled model to an effort-less model never inherits stale effort.
    let targetModelId = primary.targetModelId
    let targetEffort = primary.targetModelId ? primary.targetEffort : undefined
    let targetSessionId = primary.targetSessionId
    let targetHost = primary.targetHost
    let sourceAgentId = primary.sourceAgentId
    const isNative = events.some((ev) => ev.native === true) ? true : undefined
    let summary = primary.summary
    let targets = isNative ? undefined : primary.targets

    // Treat response-level state (targetStatus, timedOut, hasReply) as a coherent snapshot from the
    // latest completed response rather than smearing stale timedOut=true flags across subsequent successes.
    const stateSource = primary.status === 'running' ? primary : (latestSettled ?? primary)
    const targetStatus =
      stateSource.targetStatus === 'running' || stateSource.targetStatus === 'idle'
        ? stateSource.targetStatus
        : undefined
    const timedOut = stateSource.timedOut === true ? true : undefined
    const hasReply = typeof stateSource.hasReply === 'boolean' ? stateSource.hasReply : undefined
    const pollTarget = primary.action === 'get_session' ? resolveCollabTarget(primary, ctx) : undefined

    // Scope duration and cycle start to the latest dispatch cycle so multi-turn or next-day
    // follow-up polls never inflate wall-clock elapsed time across idle hours/days.
    // A standalone group may still display a rejection as its primary result. Keep its own
    // duration, and never use it as the start or continuation of a subsequent live poll.
    const timedEvents = isUnacceptedDispatch(primary) ? [primary] : events.filter((ev) => !isUnacceptedDispatch(ev))
    let lastDispatchIdx = -1
    for (let i = timedEvents.length - 1; i >= 0; i--) {
      if (DISPATCH_COLLAB_ACTIONS.has(timedEvents[i].action)) {
        lastDispatchIdx = i
        break
      }
    }
    const hasDispatch = lastDispatchIdx >= 0
    const cycleEvents = hasDispatch ? timedEvents.slice(lastDispatchIdx) : timedEvents

    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (!targetTitle && ev.targetTitle) targetTitle = ev.targetTitle
      if (!targetAgentId && ev.targetAgentId) targetAgentId = ev.targetAgentId
      if (!targetModelId && ev.targetModelId) {
        targetModelId = ev.targetModelId
        targetEffort = ev.targetEffort
      } else if (
        targetModelId &&
        targetEffort === undefined &&
        ev.targetModelId === targetModelId &&
        ev.targetEffort !== undefined
      ) {
        targetEffort = ev.targetEffort
      }
      if (!targetSessionId && ev.targetSessionId) targetSessionId = ev.targetSessionId
      if (!targetHost && ev.targetHost) targetHost = ev.targetHost
      if (!sourceAgentId && ev.sourceAgentId) sourceAgentId = ev.sourceAgentId
      if (!summary && ev.summary) summary = ev.summary
      if (!isNative && (!targets || targets.length === 0) && ev.targets?.length) targets = ev.targets
    }

    const CONTINUATION_GAP_MS = 60_000
    // Bound async wait=false continuation spans so a next-day status check never masquerades
    // as 24 hours of continuous execution without continuous-run evidence.
    const MAX_ASYNC_CONTINUATION_GAP_MS = 30 * 60_000
    earliestStart = cycleEvents[0]?.startedAt || primary.startedAt
    earliestMs = Date.parse(earliestStart)
    latestFinishMs = NaN
    sumDurationMs = 0
    hasDuration = false

    const intervals: Array<[number, number]> = []
    let maxFinishMs = NaN
    let prevTargetStatus: CollabMeta['targetStatus'] = undefined
    // An in-flight poll counts as live by itself. Check the settled probe instead so only
    // independent evidence of a running target can bridge a missing response status.
    const failedPoll = pollTarget?.liveRunning &&
      hasDispatch && isAcceptedDispatchEvent(cycleEvents[0])
      ? cycleEvents.find((ev) => ev.action === 'get_session' && ev.status === 'error' && !ev.targetStatus)
      : undefined
    const retryingLiveTarget = failedPoll && resolveCollabTarget(failedPoll, ctx).liveRunning
    const withinContinuationGap = (gapMs: number) => gapMs <= 0 || (prevTargetStatus !== 'idle' &&
      gapMs <= (prevTargetStatus === 'running' || retryingLiveTarget ? MAX_ASYNC_CONTINUATION_GAP_MS : CONTINUATION_GAP_MS))
    let brokeOnIdleGap = false
    for (let idx = 0; idx < cycleEvents.length; idx++) {
      const ev = cycleEvents[idx]
      const startMs = Date.parse(ev.startedAt)
      const finMs = ev.finishedAt ? Date.parse(ev.finishedAt) : NaN
      if (idx > 0 && hasDispatch && !DISPATCH_COLLAB_ACTIONS.has(ev.action)) {
        // Overlapping calls (startMs <= maxFinishMs) belong to the same active window and must
        // enter interval union rather than terminating the cycle. Only check idle gaps when > 0.
        const gapMs = Number.isFinite(startMs) && Number.isFinite(maxFinishMs) ? startMs - maxFinishMs : 0
        if (!withinContinuationGap(gapMs)) {
          brokeOnIdleGap = true
          break
        }
      }
      if (Number.isFinite(startMs) && (!Number.isFinite(earliestMs) || startMs < earliestMs)) {
        earliestMs = startMs
        earliestStart = ev.startedAt
      }
      if (Number.isFinite(finMs) && (!Number.isFinite(latestFinishMs) || finMs > latestFinishMs)) {
        latestFinishMs = finMs
      }
      if (Number.isFinite(startMs) && Number.isFinite(finMs) && finMs >= startMs) {
        intervals.push([startMs, finMs])
      } else if (typeof ev.durationMs === 'number' && Number.isFinite(ev.durationMs)) {
        sumDurationMs += ev.durationMs
        hasDuration = true
      }
      if (Number.isFinite(finMs) && (!Number.isFinite(maxFinishMs) || finMs > maxFinishMs)) {
        maxFinishMs = finMs
      }
      if (ev.targetStatus) prevTargetStatus = ev.targetStatus
    }
    // The live timer remains visible after a poll settles while its target is still running.
    // Keep the same time origin across that transition, including after history rotation.
    if ((primary.status === 'running' || pollTarget?.liveRunning) && !DISPATCH_COLLAB_ACTIONS.has(primary.action)) {
      if (!hasDispatch) {
        earliestStart = primary.startedAt
      } else {
        const primaryStartMs = Date.parse(primary.startedAt)
        const primaryGapMs =
          Number.isFinite(primaryStartMs) && Number.isFinite(maxFinishMs) ? primaryStartMs - maxFinishMs : 0
        if (brokeOnIdleGap || !withinContinuationGap(primaryGapMs)) {
          earliestStart = primary.startedAt
        }
      }
    }

    if (intervals.length > 0) {
      intervals.sort((a, b) => a[0] - b[0])
      let mergedUnionMs = 0
      let [curStart, curEnd] = intervals[0]
      for (let i = 1; i < intervals.length; i++) {
        const [s, e] = intervals[i]
        if (s <= curEnd) {
          if (e > curEnd) curEnd = e
        } else {
          mergedUnionMs += curEnd - curStart
          curStart = s
          curEnd = e
        }
      }
      mergedUnionMs += curEnd - curStart
      sumDurationMs += mergedUnionMs
      hasDuration = true
    }

    let totalDurationMs: number | undefined
    if (primary.status !== 'running') {
      if (!hasDispatch) {
        // Pure read-only probes (e.g. multiple get_session polls spaced minutes apart) must report
        // actual call duration, never the idle wall-clock gap between separate polls.
        if (typeof primary.durationMs === 'number' && Number.isFinite(primary.durationMs)) {
          totalDurationMs = primary.durationMs
        } else if (hasDuration) {
          totalDurationMs = sumDurationMs
        }
      } else if (Number.isFinite(earliestMs) && Number.isFinite(latestFinishMs) && latestFinishMs >= earliestMs) {
        const wallMs = latestFinishMs - earliestMs
        totalDurationMs = wallMs >= sumDurationMs ? wallMs : sumDurationMs
      } else if (hasDuration) {
        totalDurationMs = sumDurationMs
      } else if (typeof primary.durationMs === 'number') {
        totalDurationMs = primary.durationMs
      }
    }

    // Without finishedAt, startedAt is the only timestamp available for comparing the
    // returned failure with a session summary. Keep it intact through repeated merges.
    if (pollTarget && primary.status === 'error' && primary.targetStatus && !primary.finishedAt) {
      earliestStart = primary.startedAt
    }
    const merged: CollabMeta = {
      // Acceptance belongs to this call. Earlier accepted dispatches remain in events.
      ...primary,
      startedAt: earliestStart,
      ...(role !== undefined ? { role } : {}),
      ...(targetTitle ? { targetTitle } : {}),
      ...(targetAgentId ? { targetAgentId } : {}),
      ...(targetModelId ? { targetModelId } : {}),
      ...(targetEffort !== undefined ? { targetEffort } : {}),
      ...(isNative ? { targetSessionId: null } : targetSessionId ? { targetSessionId } : {}),
      ...(targetHost ? { targetHost } : {}),
      ...(sourceAgentId ? { sourceAgentId } : {}),
      ...(summary ? { summary } : {}),
      ...(isNative ? { targets: undefined } : targets ? { targets } : {}),
      targetStatus,
      timedOut,
      hasReply,
      ...(isNative ? { native: true } : {}),
      ...(totalDurationMs !== undefined ? { durationMs: totalDurationMs } : {}),
    }
    if (isNative) {
      delete merged.targets
    } else if (primary.status === 'error' && pollTarget && !pollTarget.liveRunning && !pollTarget.failed &&
      !thread?.supersededCollabIds.has(primary.id)) {
      // Keep live interruptions visible to the card. Reconcile only the idle display copy.
      merged.status = 'done'
      delete merged.error
      delete merged.timedOut
    }

    return {
      key,
      collab: merged,
      events,
      startedAt: earliestStart,
      totalDurationMs,
    }
  })
}

/** Select once across narrative blocks. A poll may inherit a live clock, never another card's settled duration. */
export function selectThreadLiveCollabs(
  entries: readonly AcpEntry[],
  collabs: readonly CollabMeta[] | undefined,
  ctx: CollabHostContext,
  lastUserAt = 0,
) {
  const bound = new Map<string, CollabMeta>()
  for (const entry of entries) {
    if (entry.kind === 'tool' && entry.collab) bound.set(entry.collab.id, entry.collab)
  }
  // An earlier stop or idle result still closes the lifecycle after its card leaves this turn.
  const unbound = (collabs ?? []).filter((c) => !bound.has(c.id))
  const calls = [...bound.values(), ...unbound]
  if (unbound.length) calls.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))

  const activeLiveCollabIds = new Set<string>()
  const liveStartedAtById = new Map<string, string>()
  const liveRoleById = new Map<string, string | null>()
  const supersededCollabIds = new Set<string>()
  for (const c of calls) {
    if (c.status === 'running') activeLiveCollabIds.add(c.id)
  }
  // Use the same completion ordering, stop/idle boundaries and continuation gaps as the workflow.
  const lifecycle = calls.filter(isSessionLifecycleEvent)
  for (const { collab, events, startedAt } of mergeCollabTimeline(lifecycle, ctx)) {
    for (const event of events) {
      if (event.status !== 'running' && event.id !== collab.id) supersededCollabIds.add(event.id)
    }
    // The latest card keeps explicit role updates even after its live clock stops.
    if (collab.role !== undefined) liveRoleById.set(collab.id, collab.role)
    const target = resolveCollabTarget(collab, ctx)
    if (collab.action === 'stop_session' || !(target.liveRunning || target.waiting)) continue
    activeLiveCollabIds.add(collab.id)
    if (collab.action === 'get_session') liveStartedAtById.set(collab.id, startedAt)
  }
  const visible = unbound.filter((c) => isRichCollabAction(c) &&
    (activeLiveCollabIds.has(c.id) || (Date.parse(c.startedAt) || 0) >= lastUserAt - 2000))
  const unboundLiveCollabs = mergeCollabTimeline(visible, ctx, { supersededCollabIds })
    .map((item) => item.collab)
    .filter((c) => !supersededCollabIds.has(c.id))
  return { unboundLiveCollabs, activeLiveCollabIds, supersededCollabIds, liveStartedAtById, liveRoleById }
}

/** Keep navigation pointed at the real target while freezing the status of superseded calls. */
export function resolveCollabCardState(
  collab: CollabMeta, ctx: CollabHostContext,
  activeLiveCollabIds?: ReadonlySet<string>, supersededCollabIds?: ReadonlySet<string>,
) {
  const resolved = resolveCollabTarget(collab, ctx)
  if (collab.status !== 'running' && supersededCollabIds?.has(collab.id)) {
    const failed = collab.status === 'error'
    return { ...resolved, failed, errored: failed, historical: true, liveRunning: false, waiting: false,
      running: false, transportInterruptedLive: false }
  }
  const historical = collab.status !== 'running' && activeLiveCollabIds !== undefined && !activeLiveCollabIds.has(collab.id)
  const liveRunning = !historical && resolved.liveRunning
  const waiting = resolved.waiting && (!historical || (collab.status === 'error' && resolved.failed))
  const sessionLive = liveRunning && (DISPATCH_COLLAB_ACTIONS.has(collab.action) || collab.action === 'get_session')
  const transportInterruptedLive = sessionLive && resolved.transportInterrupted
  const callRejected = collab.status === 'error' && resolved.failed && !transportInterruptedLive
  const running = !callRejected && !waiting && (collab.status === 'running' || sessionLive)
  const targetFailed = resolved.failed && !(historical && (resolved.liveRunning || resolved.waiting))
  const errored = callRejected || (!waiting && !running && targetFailed)
  return { ...resolved, liveRunning, waiting, running, errored, transportInterruptedLive, historical }
}

/**
 * Pure session-scoped delegation request guard that invalidates in-flight callbacks
 * across A -> B -> A session visits (not just A -> B), preventing stale RPC completions
 * from clearing a new draft or hijacking workflow node selection.
 */
export interface DelegationGuardState {
  activeSessionKey: string
  visitEpoch: number
  reqId: number
  pendingSelect: { sessionKey: string; visitEpoch: number; nodeKey: string; createdAt: number } | null
}

export function createDelegationGuard(initialSessionKey: string): DelegationGuardState {
  return {
    activeSessionKey: initialSessionKey,
    visitEpoch: 1,
    reqId: 0,
    pendingSelect: null,
  }
}

export function switchDelegationSession(state: DelegationGuardState, nextSessionKey: string): boolean {
  if (state.activeSessionKey === nextSessionKey) return false
  state.activeSessionKey = nextSessionKey
  state.visitEpoch++
  state.reqId++
  state.pendingSelect = null
  return true
}

export function beginDelegationRequest(state: DelegationGuardState): {
  sessionKey: string
  visitEpoch: number
  reqId: number
} {
  state.reqId++
  return {
    sessionKey: state.activeSessionKey,
    visitEpoch: state.visitEpoch,
    reqId: state.reqId,
  }
}

export function isDelegationRequestCurrent(
  state: DelegationGuardState,
  token: { sessionKey: string; visitEpoch: number; reqId: number },
): boolean {
  return (
    state.activeSessionKey === token.sessionKey &&
    state.visitEpoch === token.visitEpoch &&
    state.reqId === token.reqId
  )
}

export function setPendingWorkflowSelection(
  state: DelegationGuardState,
  nodeKey: string,
  now = Date.now(),
): void {
  state.pendingSelect = {
    sessionKey: state.activeSessionKey,
    visitEpoch: state.visitEpoch,
    nodeKey,
    createdAt: now,
  }
}

export function cancelPendingWorkflowSelection(state: DelegationGuardState): void {
  state.pendingSelect = null
}

export function consumePendingWorkflowSelection(
  state: DelegationGuardState,
  availableNodeKeys: readonly string[],
  now = Date.now(),
  ttlMs = 15_000,
): { matchedKey: string | null; stillWaiting: boolean } {
  const pending = state.pendingSelect
  if (!pending) return { matchedKey: null, stillWaiting: false }
  if (
    pending.sessionKey !== state.activeSessionKey ||
    pending.visitEpoch !== state.visitEpoch ||
    now - pending.createdAt > ttlMs
  ) {
    state.pendingSelect = null
    return { matchedKey: null, stillWaiting: false }
  }
  if (availableNodeKeys.includes(pending.nodeKey)) {
    state.pendingSelect = null
    return { matchedKey: pending.nodeKey, stillWaiting: false }
  }
  return { matchedKey: null, stillWaiting: true }
}

export function resolveRemoteOriginJump(
  origin: RemoteOriginRef | null | undefined,
  ctx: Pick<CollabHostContext, 'localHost' | 'remotePeers'>,
): { hostId: string; sessionId: string } | null {
  if (!origin?.sessionId) return null
  const hostId = resolveClientHostKey(origin.hostId, ctx)
  if (!hostId) return null
  return { hostId, sessionId: origin.sessionId }
}

export function formatCollabActionText(collab: CollabMeta, isEn: boolean): string {
  const running = collab.status === 'running'
  const errored = collab.status === 'error'
  const isDevice = collab.scope === 'device'
  const hostLabel = collab.targetHost?.hostName || (isEn ? 'remote device' : '远端设备')

  if (collab.native === true) {
    if (errored) return isEn ? 'Built-in sub-agent failed' : '内置子代理未完成'
    if (running) return isEn ? 'Built-in sub-agent running' : '内置子代理执行中'
    return isEn ? 'Built-in sub-agent completed' : '内置子代理已完成'
  }

  if (errored) {
    if (isDevice) return isEn ? `Cross-device call to ${hostLabel} failed` : `与「${hostLabel}」协作未完成`
    return isEn ? 'Sub-agent collaboration failed' : '子智能体协作未完成'
  }

  switch (collab.action) {
    case 'start_session':
      if (!running && collab.targetStatus === 'running') {
        return isDevice
          ? (isEn ? `Dispatched to ${hostLabel} (running)` : `已派发到「${hostLabel}」（后台运行中）`)
          : (isEn ? 'Sub-agent running in background' : '已委派子智能体（后台运行中）')
      }
      if (isDevice) {
        return running
          ? (isEn ? `Dispatching task to ${hostLabel}` : `正在向「${hostLabel}」派发任务`)
          : (isEn ? `Dispatched to ${hostLabel}` : `已在「${hostLabel}」执行任务`)
      }
      return running
        ? (isEn ? 'Delegating to sub-agent' : '正在委派子智能体执行')
        : (isEn ? 'Sub-agent task completed' : '子智能体已完成协作')
    case 'send_message':
      if (!running && collab.targetStatus === 'running') {
        return isDevice
          ? (isEn ? `Sent to ${hostLabel} (running)` : `已发送给「${hostLabel}」（运行中）`)
          : (isEn ? 'Sent to sub-agent (running)' : '已发送给子智能体（运行中）')
      }
      if (isDevice) {
        return running
          ? (isEn ? `Messaging ${hostLabel}` : `正在向「${hostLabel}」发送协作消息`)
          : (isEn ? `Synced message with ${hostLabel}` : `已与「${hostLabel}」完成消息交互`)
      }
      return running
        ? (isEn ? 'Messaging sub-agent' : '正在向子智能体发送指令')
        : (isEn ? 'Follow-up synced with sub-agent' : '已与子智能体完成接力')
    case 'get_session':
      if (running) {
        return isDevice
          ? (isEn ? `Awaiting result from ${hostLabel}` : `正在接收「${hostLabel}」执行结果`)
          : (isEn ? 'Awaiting sub-agent result' : '正在等待子智能体回报')
      }
      if (collab.timedOut) {
        return collab.targetStatus === 'running'
          ? (isEn ? 'Timed out waiting (still running)' : '等待结果超时（仍在运行）')
          : (isEn ? 'Timed out waiting earlier' : '当时等待结果超时')
      }
      if (collab.targetStatus === 'running') {
        return isDevice
          ? (isEn ? `Checked ${hostLabel} (running)` : `已查询「${hostLabel}」状态（运行中）`)
          : (isEn ? 'Checked sub-agent (running)' : '已查询子智能体状态（运行中）')
      }
      if (collab.hasReply === true) {
        if (isDevice) {
          return isEn ? `Received result from ${hostLabel}` : `已接收「${hostLabel}」执行结果`
        }
        return isEn ? 'Collected sub-agent result' : '已收回子智能体结论'
      }
      return isDevice
        ? (isEn ? `Checked status on ${hostLabel}` : `已查询「${hostLabel}」状态`)
        : (isEn ? 'Checked sub-agent status' : '已查询子智能体状态')
    case 'watch_sessions':
      return isEn ? 'Watching sub-agents to auto-continue' : '已挂载子智能体完成后自动继续'
    case 'stop_session':
      return isDevice
        ? (isEn ? `Stopped session on ${hostLabel}` : `已停止「${hostLabel}」上的会话`)
        : (isEn ? 'Stopped sub-agent session' : '已停止子智能体会话')
    case 'archive_session':
      return isDevice
        ? (isEn ? `Archived session on ${hostLabel}` : `已归档「${hostLabel}」上的会话`)
        : (isEn ? 'Archived sub-agent session' : '已归档子智能体会话')
    case 'send_attachment':
      return running
        ? (isEn ? `Transferring file to ${hostLabel}` : `正在向「${hostLabel}」跨设备传输文件`)
        : (isEn ? `Sent file to ${hostLabel}` : `已传输文件到「${hostLabel}」`)
    case 'schedule':
      return running
        ? (isEn ? `Updating schedule on ${hostLabel}` : `正在「${hostLabel}」配置定时任务`)
        : (isEn ? `Synced schedule on ${hostLabel}` : `已在「${hostLabel}」同步定时任务`)
    case 'connect_provider':
      return running
        ? (isEn ? `Configuring provider on ${hostLabel}` : `正在为「${hostLabel}」配置模型供应商`)
        : (isEn ? `Configured provider on ${hostLabel}` : `已为「${hostLabel}」配置模型供应商`)
    case 'list_targets':
      return running
        ? (isEn ? 'Checking online paired devices' : '正在探测在线配对设备')
        : (isEn ? 'Checked online paired devices' : '已确认在线配对设备')
    case 'list_agents':
      return isDevice
        ? (running
            ? (isEn ? `Checking agents on ${hostLabel}` : `正在查询「${hostLabel}」可用智能体`)
            : (isEn ? `Checked agents on ${hostLabel}` : `已获取「${hostLabel}」可用智能体`))
        : (isEn ? 'Checked local agents' : '已查看可用智能体')
    case 'list_workspace':
      return isDevice
        ? (running
            ? (isEn ? `Reading workspace on ${hostLabel}` : `正在查看「${hostLabel}」项目与工具`)
            : (isEn ? `Loaded workspace on ${hostLabel}` : `已读取「${hostLabel}」项目与工具`))
        : (isEn ? 'Loaded local workspace' : '已查看本地工作区')
    case 'list_sessions':
      return isDevice
        ? (running
            ? (isEn ? `Listing sessions on ${hostLabel}` : `正在获取「${hostLabel}」会话列表`)
            : (isEn ? `Listed sessions on ${hostLabel}` : `已获取「${hostLabel}」会话列表`))
        : (isEn ? 'Listed sessions' : '已查看会话列表')
  }
}

export function formatCollabDuration(ms: number | null | undefined, isEn: boolean, precise = false): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  if (precise && ms < 1000) return `${ms}ms`
  if (precise && ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 500) return ''
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  const sec = Math.round(ms / 1000)
  if (sec < 60) return isEn ? `${sec}s` : `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return isEn ? `${min}m ${rem}s` : `${min}分${rem}秒`
}

export function formatAgentShortName(agentId: string | null | undefined): string {
  const id = (agentId || '').trim().toLowerCase()
  switch (id) {
    case 'codex': return 'Codex'
    case 'claude': case 'claude-code': return 'Claude'
    case 'antigravity': return 'Antigravity'
    case 'gemini': return 'Gemini'
    case 'kimi': return 'Kimi'
    case 'opencode': return 'OpenCode'
    case 'qwen': return 'Qwen'
    default: return agentId ? agentId.slice(0, 18) : 'Agent'
  }
}

const EFFORT_SHORT_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
}

/**
 * Formats a model ID + optional effort into a concise studio label for topology cards
 * (e.g. `gemini-4-hydrogen` + `xhigh` -> `Gemini Hydrogen · XHigh`).
 */
export function formatModelShortName(
  modelId: string | null | undefined,
  effort?: string | null,
): string {
  const raw = (modelId || '').trim()
  if (!raw || raw.toLowerCase() === 'default' || raw.toLowerCase() === 'inherit') return ''

  let base = raw
  const slashIdx = base.lastIndexOf('/')
  if (slashIdx >= 0 && slashIdx < base.length - 1) {
    base = base.slice(slashIdx + 1)
  }

  let parsedEffort = (effort || '').trim().toLowerCase()
  const parenMatch = base.match(/\s*\((low|medium|high|xhigh|max|default)\)\s*$/i)
  if (parenMatch) {
    if (!parsedEffort) parsedEffort = parenMatch[1].toLowerCase()
    base = base.slice(0, parenMatch.index).trim()
  }

  const lower = base.toLowerCase()
  let label = base
  if (lower === 'gemini-4-neon') label = 'Gemini Neon'
  else if (lower === 'gemini-4-hydrogen') label = 'Gemini Hydrogen'
  else if (lower === 'gemini-4-carbon') label = 'Gemini Carbon'
  else if (lower === 'gemini-helium' || lower === 'gemini-4-helium') label = 'Gemini Helium'
  else if (lower === 'gemini-pro-orchestrator-neon') label = 'Orchestrator Neon'
  else if (lower === 'gemini-pro-orchestrator') label = 'Orchestrator Carbon'
  else if (/^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/i.test(base)) {
    const m = base.match(/^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/i)!
    label = `Claude ${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}.${m[3]}`
  } else if (/^claude-(opus|sonnet|haiku)-(\d+)$/i.test(base)) {
    const m = base.match(/^claude-(opus|sonnet|haiku)-(\d+)$/i)!
    label = `Claude ${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}`
  } else if (/^(opus|sonnet|haiku)$/i.test(base)) {
    label = `Claude ${base[0].toUpperCase()}${base.slice(1).toLowerCase()}`
  } else if (label.length > 26) {
    label = `${label.slice(0, 25)}…`
  }

  const effTag = parsedEffort && parsedEffort !== 'default' ? EFFORT_SHORT_LABELS[parsedEffort] : ''
  return effTag ? `${label} · ${effTag}` : label
}
