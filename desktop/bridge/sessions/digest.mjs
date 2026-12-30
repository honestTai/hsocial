import { sessionMetadata } from './metadata.mjs'
import { extractActiveCollab, formatActiveCollabLine, sanitizeRemoteOrigin } from './collab.mjs'
import { liveRetry, sanitizeSessionForClient } from './projection.mjs'
import { isScheduledSessionMeta, trimmedPreview } from './text.mjs'

export function cleanText(value, max = 64) {
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
  return trimmedPreview(clean, max)
}

const WRITE_HINT = /\b(publish|post|delete|remove|send|comment|reply|follow|unfollow|like|unlike|collect|coin|triple|upload|dm|message|forward|repost|rename|transfer|pay|order)\b|(发布|发帖|删除|撤销|移除|发送|发表|评论|回复|关注|取关|点赞|收藏|投币|三连|上传|私信|转发|分享|重命名|转账|支付|下单|写入|敏感|修改|不可撤销)/i

// The digest cache outlives the transcript that supplied this preview.
function firstLine(text, max = 80) {
  const clean = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`|]/g, ' ')
    .replace(/\s+/g, ' ')
  return trimmedPreview(clean, max)
}

export function digestSession(session, running) {
  const entries = Array.isArray(session?.entries) ? session.entries : []
  const pending = entries
    .filter((e) => e?.kind === 'permission' && e.status === 'pending' && !e.localOnly)
    .map((e) => ({
      id: e.id,
      command: cleanText(e.command, 400),
      ...(e.onceOnly ? { onceOnly: true } : {}),
      at: e.at,
      destructive: WRITE_HINT.test(String(e.command || '')),
    }))
  // Questions stay out of pending[]: paired clients answer that list with approve/reject.
  const questionCount = entries.filter((e) => e?.kind === 'question' && e.status === 'pending').length
  const activeCollab = running && extractActiveCollab(session)
  const remoteOrigin = sanitizeRemoteOrigin(session?.remoteOrigin)
  let line = ''
  let tone = 'idle'
  const tools = entries.filter((e) => e?.kind === 'tool')
  const lastTool = tools[tools.length - 1]
  const lastText = [...entries].reverse().find((e) => e?.kind === 'assistant' || e?.kind === 'error')
  if (pending.length > 0) {
    tone = 'waiting'
    line = pending[0].command
  } else if (questionCount > 0) {
    tone = 'waiting'
    line = '等你回答'
  } else if (running && session.retry) {
    tone = 'running'
    line = `模型服务暂时不可用，正在第 ${session.retry.attempt} 次重试`
  } else if (running) {
    tone = 'running'
    line = lastTool && lastTool.status === 'running' ? cleanText(lastTool.title || lastTool.command, 120) : firstLine(lastText?.text) || '正在执行…'
  } else if (lastText?.kind === 'error' || lastTool?.status === 'error') {
    tone = 'failed'
    line = firstLine(lastText?.kind === 'error' ? lastText.text : lastTool?.title) || '执行失败'
  } else {
    line = firstLine(lastText?.text) || (entries.length === 0 ? '还没有消息' : '')
  }
  return {
    id: session.id,
    title: cleanText(session.title, 120),
    ...sessionMetadata(session),
    ...(session.projectId ? { projectId: session.projectId, projectName: cleanText(session.projectName, 80) } : {}),
    ...(session.parentSessionId ? { parentSessionId: session.parentSessionId } : {}),
    ...(session.delegateRole ? { delegateRole: cleanText(session.delegateRole, 64) } : {}),
    agentId: session.agentId,
    modelId: session.modelId,
    effort: session.effort ?? null,
    permissionMode: session.permissionMode || 'readonly',
    ...(session.pinned === true ? { pinned: true } : {}),
    ...(session.archived === true ? { archived: true, archivedAt: session.archivedAt || session.updatedAt || session.createdAt } : {}),
    ...(session.recovered === true ? { recovered: true } : {}),
    ...(session.origin ? { origin: session.origin } : {}),
    ...(session.scheduleId ? { scheduleId: session.scheduleId, scheduleName: cleanText(session.scheduleName, 64) } : {}),
    ...(session.scheduleRunId ? { scheduleRunId: cleanText(session.scheduleRunId, 64) } : {}),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    entryCount: entries.length,
    running: Boolean(running),
    tone,
    line: activeCollab ? formatActiveCollabLine(activeCollab) : line,
    ...(activeCollab ? { activeCollab } : {}),
    ...(remoteOrigin ? { remoteOrigin } : {}),
    toolCount: tools.length,
    pending,
    questionCount,
    failed: entries.at(-1)?.kind === 'error',
    ...(running && session.plan ? { plan: session.plan } : {}),
  }
}

const digestLimit = 500

export function digestPage(items, totalCount = items.length) {
  const sessions = items.length > digestLimit ? prioritize(items) : items
  return { sessions, totalCount, truncated: totalCount > sessions.length }
}

export function prioritize(items) {
  const byTimeDesc = (a, b) => String(b?.updatedAt || '').localeCompare(String(a?.updatedAt || ''))
  if (items.length <= digestLimit) {
    return [...items].sort((a, b) => Number(Boolean(a?.archived)) - Number(Boolean(b?.archived)) || byTimeDesc(a, b))
  }
  const activeNormal = []
  const activeSchedule = []
  const archived = []
  for (const item of items) {
    if (item?.archived) archived.push(item)
    else if (isScheduledSessionMeta(item)) activeSchedule.push(item)
    else activeNormal.push(item)
  }
  activeNormal.sort(byTimeDesc)
  activeSchedule.sort(byTimeDesc)
  archived.sort(byTimeDesc)
  // Keep normal conversations visible even when hundreds of scheduled runs exist on a 24/7 node.
  const limit = digestLimit
  const half = limit / 2
  const normalTake = Math.min(activeNormal.length, Math.max(half, limit - activeSchedule.length))
  const scheduleTake = Math.min(activeSchedule.length, limit - normalTake)
  const chosenActive = [...activeNormal.slice(0, normalTake), ...activeSchedule.slice(0, scheduleTake)].sort(byTimeDesc)
  const remaining = limit - chosenActive.length
  return remaining > 0 ? [...chosenActive, ...archived.slice(0, remaining)] : chosenActive
}

const visibleKinds = new Set(['user', 'assistant', 'error', 'tool', 'thought', 'permission', 'question', 'compaction'])

// Pick by position (entry ids are optional), preserving original order and the
// actual final visible entry even if an adapter appended private metadata.
export function projectSessionDigest(session, running, sanitize = null) {
  const entries = Array.isArray(session.entries) ? session.entries : []
  let entryCount = 0, toolCount = 0, lastTool = -1, lastText = -1, last = -1
  const selected = new Set()
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (!visibleKinds.has(e?.kind)) continue
    last = i
    entryCount++
    if (e.kind === 'tool') { lastTool = i; toolCount++ }
    if (e.kind === 'assistant' || e.kind === 'error') lastText = i
    if ((e.kind === 'permission' && !e.localOnly && (!e.status || e.status === 'pending')) ||
        (e.kind === 'question' && !['answered', 'declined', 'cancelled'].includes(e.status))) selected.add(i)
  }
  for (const i of [lastTool, lastText, last]) if (i >= 0) selected.add(i)
  const subset = {
    ...session, queuedPrompts: [], artifacts: [], watch: null,
    entries: [...selected].sort((a, b) => a - b).map((i) => entries[i]),
  }
  const partial = sanitizeSessionForClient(sanitize ? sanitize(subset) : subset)
  if (liveRetry.has(session)) partial.retry = liveRetry.get(session)
  return { ...digestSession(partial, running), entryCount, toolCount }
}
