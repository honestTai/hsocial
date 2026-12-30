import { attentionFromDigest, attentionFromEntries } from '../lib/session-attention.ts'
import type {
  AcpPermissionMode,
  AcpSessionDetail,
  AcpSessionSummary,
  ActiveCollabSummary,
  RemoteOriginRef,
} from '../types'

export function activeCollabFromSession(session: AcpSessionDetail): ActiveCollabSummary | null {
  const list = session.collabs
  if (!Array.isArray(list) || list.length === 0) return null
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i]
    if (c?.status !== 'running') continue
    return {
      id: c.id,
      scope: c.scope,
      action: c.action,
      direction: c.direction,
      ...(c.targetHost
        ? {
            targetHostId: c.targetHost.hostId,
            targetHostName: c.targetHost.hostName,
            targetPlatform: c.targetHost.platform,
          }
        : {}),
      ...(c.targetAgentId ? { targetAgentId: c.targetAgentId } : {}),
      ...(c.targetSessionId ? { targetSessionId: c.targetSessionId } : {}),
      ...(c.targetTitle ? { targetTitle: c.targetTitle } : {}),
      ...(c.role ? { role: c.role } : {}),
      startedAt: c.startedAt,
    }
  }
  return null
}

/**
 * Canonical converter from a full AcpSessionDetail to AcpSessionSummary.
 * Preserves worktree, import, schedule, pin, archive, and collab fields identically
 * across initial loads, real-time events, and peer syncs.
 */
export function sessionSummaryFromDetail(
  session: AcpSessionDetail,
  remote = false,
  running = true,
): AcpSessionSummary {
  const activeCollab = running ? activeCollabFromSession(session) : null
  return {
    id: session.id,
    title: session.title,
    agentId: session.agentId,
    modelId: session.modelId,
    effort: session.effort,
    permissionMode: session.permissionMode,
    projectId: session.projectId ?? null,
    projectName: session.projectName ?? null,
    projectPath: session.projectPath ?? null,
    parentSessionId: session.parentSessionId ?? null,
    delegateRole: session.delegateRole ?? null,
    ...(session.worktreePath ? { worktreePath: session.worktreePath } : {}),
    ...(session.worktreeBranch ? { worktreeBranch: session.worktreeBranch } : {}),
    ...(session.worktreeRemoved ? { worktreeRemoved: true } : {}),
    ...(session.importedExternalId ? { importedExternalId: session.importedExternalId } : {}),
    ...(session.origin ? { origin: session.origin } : {}),
    ...(session.scheduleId ? { scheduleId: session.scheduleId } : {}),
    ...(session.scheduleName ? { scheduleName: session.scheduleName } : {}),
    ...(session.scheduleRunId ? { scheduleRunId: session.scheduleRunId } : {}),
    ...(session.pinned ? { pinned: true } : {}),
    ...(session.archived ? { archived: true, archivedAt: session.archivedAt ?? null } : {}),
    ...(session.recovered ? { recovered: true } : {}),
    ...(session.remoteOrigin ? { remoteOrigin: session.remoteOrigin } : {}),
    ...(activeCollab ? { activeCollab } : {}),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...attentionFromEntries(session.entries, remote),
    entryCount: session.entries.length,
    ...(session.plan ? { plan: session.plan } : {}),
  }
}

export function sessionSummaryFromPeerDigest(
  s: Record<string, unknown>,
  includeRunningCollab = true,
): AcpSessionSummary {
  return {
    id: String(s.id),
    title: typeof s.title === 'string' && s.title.trim() ? s.title : String(s.id),
    agentId: typeof s.agentId === 'string' ? s.agentId : 'codex',
    modelId: typeof s.modelId === 'string' ? s.modelId : '',
    effort: typeof s.effort === 'string' ? s.effort : null,
    permissionMode: (
      s.permissionMode === 'readonly' ||
      s.permissionMode === 'confirm_writes' ||
      s.permissionMode === 'full'
        ? s.permissionMode
        : 'readonly'
    ) as AcpPermissionMode,
    projectId: typeof s.projectId === 'string' ? s.projectId : null,
    projectName: typeof s.projectName === 'string' ? s.projectName : null,
    parentSessionId: typeof s.parentSessionId === 'string' ? s.parentSessionId : null,
    delegateRole: typeof s.delegateRole === 'string' ? s.delegateRole : null,
    ...(typeof s.worktreePath === 'string' && s.worktreePath ? { worktreePath: s.worktreePath } : {}),
    ...(typeof s.worktreeBranch === 'string' && s.worktreeBranch ? { worktreeBranch: s.worktreeBranch } : {}),
    ...(s.worktreeRemoved === true ? { worktreeRemoved: true } : {}),
    ...(typeof s.importedExternalId === 'string' && s.importedExternalId
      ? { importedExternalId: s.importedExternalId }
      : {}),
    ...(s.origin === 'user' || s.origin === 'schedule' || s.origin === 'bot' || s.origin === 'delegate'
      ? { origin: s.origin as AcpSessionSummary['origin'] }
      : {}),
    ...(typeof s.scheduleId === 'string' && s.scheduleId ? { scheduleId: s.scheduleId } : {}),
    ...(typeof s.scheduleName === 'string' && s.scheduleName ? { scheduleName: s.scheduleName } : {}),
    ...(typeof s.scheduleRunId === 'string' && s.scheduleRunId ? { scheduleRunId: s.scheduleRunId } : {}),
    ...(s.pinned === true ? { pinned: true } : {}),
    ...(s.archived === true
      ? { archived: true, archivedAt: typeof s.archivedAt === 'string' ? s.archivedAt : null }
      : {}),
    ...(s.recovered === true ? { recovered: true } : {}),
    createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
    updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : new Date().toISOString(),
    ...attentionFromDigest(s),
    entryCount: typeof s.entryCount === 'number' ? s.entryCount : 0,
    ...(s.plan && Array.isArray((s.plan as { entries?: unknown }).entries)
      ? { plan: s.plan as AcpSessionSummary['plan'] }
      : {}),
    ...(s.remoteOrigin && typeof s.remoteOrigin === 'object'
      ? { remoteOrigin: s.remoteOrigin as RemoteOriginRef }
      : {}),
    ...(includeRunningCollab && s.activeCollab && typeof s.activeCollab === 'object'
      ? { activeCollab: s.activeCollab as ActiveCollabSummary }
      : {}),
  }
}

export function buildPlaceholderSessionFromSummary(summary: AcpSessionSummary): AcpSessionDetail {
  return {
    id: summary.id,
    title: summary.title,
    agentId: summary.agentId,
    modelId: summary.modelId,
    effort: summary.effort ?? null,
    permissionMode: summary.permissionMode,
    projectId: summary.projectId ?? null,
    projectName: summary.projectName ?? null,
    projectPath: summary.projectPath ?? null,
    parentSessionId: summary.parentSessionId ?? null,
    delegateRole: summary.delegateRole ?? null,
    ...(summary.pinned ? { pinned: true } : {}),
    ...(summary.archived ? { archived: true, archivedAt: summary.archivedAt ?? null } : {}),
    ...(summary.recovered ? { recovered: true } : {}),
    ...(summary.worktreePath ? { worktreePath: summary.worktreePath } : {}),
    ...(summary.worktreeBranch ? { worktreeBranch: summary.worktreeBranch } : {}),
    ...(summary.worktreeRemoved ? { worktreeRemoved: true } : {}),
    ...(summary.importedExternalId ? { importedExternalId: summary.importedExternalId } : {}),
    ...(summary.remoteOrigin ? { remoteOrigin: summary.remoteOrigin } : {}),
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    entries: [],
    ...(summary.plan ? { plan: summary.plan } : {}),
  }
}
