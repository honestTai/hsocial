import { paired } from './registry.mjs'
import { sanitizeSessionForClient } from '../sessions/projection.mjs'

function botIds(manager) {
  return (manager?.bots || []).map((b) => b.mainSessionId).filter((id) => typeof id === 'string' && id.length > 0)
}

export const sessionsRpc = {
  id: 'sessions',
  methods: {
    'acp.sessions': paired('read', (_, { store, acpHost, botManager }, target) => ({
      // Legacy daemon callers expect complete sanitized sessions. Mobile lists
      // bypass this method and use the bounded digest reader directly.
      sessions: target === 'daemon'
        ? (store.state.acpSessions || []).map(sanitizeSessionForClient).filter(Boolean)
        : store.listSessions(),
      activeSessionIds: [...acpHost.activeRuns.keys()],
      botSessionIds: botIds(botManager),
    })),
    'acp.getSession': paired('read', (params, { acpHost }, target) => {
      const sid = String(params.sessionId || '')
      return {
        session: acpHost.getSanitizedSession(sid), running: acpHost.activeRuns.has(sid),
        ...(target === 'desktop' && { latestEventSeq: acpHost.getSessionLatestEventSeq(sid) }),
      }
    }),
    'acp.createSession': paired('write', async (params, { acpHost }, target) => {
      const daemon = target === 'daemon'
      const session = await acpHost.createSession(daemon ? {
        useWorktree: params.useWorktree, worktreeBranch: params.worktreeBranch,
        title: params.title, projectId: params.projectId, mcpServerIds: params.mcpServerIds,
        agentId: params.agentId, modelId: params.modelId, effort: params.effort,
        fastMode: typeof params.fastMode === 'boolean' ? params.fastMode : undefined,
        permissionMode: params.permissionMode || 'confirm_writes',
      } : { ...params, remoteOrigin: undefined })
      return { session: acpHost.enrichSessionForClient(session), ...(daemon && { running: false }) }
    }),
    'acp.updateSession': paired('write', (params, { acpHost }) => {
      const session = acpHost.updateSessionConfig(params)
      return { session: session ? acpHost.enrichSessionForClient(session) : null, running: !!session && acpHost.activeRuns.has(session.id) }
    }),
    'acp.compactSession': paired('write', (params, { acpHost }) => {
      const res = acpHost.compactSession(String(params.sessionId || ''))
      return {
        session: res.session ? acpHost.enrichSessionForClient(res.session) : null,
        compacted: res.compacted, removedCount: res.removedCount, running: false,
      }
    }),
    'acp.deleteSession': paired('write', (params, { acpHost }) => ({ ok: acpHost.deleteSession(String(params.sessionId || '')) })),
    'acp.archiveSessions': paired('write', (params, { acpHost, botManager, store }) => {
      const res = acpHost.archiveSessions({
        sessionIds: Array.isArray(params.sessionIds) ? params.sessionIds : null,
        olderThanDays: params.olderThanDays !== undefined ? Number(params.olderThanDays) : null,
        projectId: params.projectId,
        scheduleId: params.scheduleId,
        scope: typeof params.scope === 'string' ? params.scope : 'all',
        keepRecent: params.keepRecent !== undefined ? Number(params.keepRecent) : 0,
        keepRecentPerProject: params.keepRecentPerProject !== undefined ? Number(params.keepRecentPerProject) : 0,
        keepRecentPerSchedule: params.keepRecentPerSchedule !== undefined ? Number(params.keepRecentPerSchedule) : 0,
        excludeIds: botIds(botManager),
      })
      return { ...res, sessions: store.listSessions() }
    }),
    'acp.prompt': paired('write', (params, { acpHost }) => acpHost.sendPrompt(params)),
    'acp.queueAction': paired('write', (params, { acpHost }) => acpHost.queueAction(params)),
    'acp.cancel': paired('write', (params, { acpHost }, target) => {
      const result = acpHost.cancelPrompt(String(params.sessionId || ''))
      return target === 'daemon' ? { ok: true } : result
    }),
    'acp.dequeue': paired('write', (params, { acpHost }, target) => acpHost.dequeuePrompt({
      sessionId: String(params.sessionId || ''),
      queueId: params.queueId ? String(params.queueId) : target === 'daemon' && params.promptId ? String(params.promptId) : undefined,
    })),
    'acp.permission': paired('write', (params, { acpHost }, target, remote) => acpHost.respondPermission({
      sessionId: String(params.sessionId || ''), permissionId: String(params.permissionId || ''),
      decision: String(params.decision || 'reject'), remote: remote || target === 'daemon' || Boolean(params.remote),
    })),
    'acp.answerQuestion': paired('write', (params, { acpHost }) => acpHost.respondQuestion({
      sessionId: String(params.sessionId || ''), questionId: String(params.questionId || ''),
      action: String(params.action || 'cancel'), answers: params.answers && typeof params.answers === 'object' ? params.answers : {},
    })),
  },
}
