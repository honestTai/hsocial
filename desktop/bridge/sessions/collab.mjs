import { scrubInternalToolDetails, trimmedPreview } from './text.mjs'

export const COLLAB_SCOPES = new Set(['device', 'agent'])
export const COLLAB_ACTIONS = new Set([
  'start_session', 'send_message', 'get_session', 'watch_sessions', 'stop_session', 'archive_session',
  'send_attachment', 'schedule', 'connect_provider', 'list_targets', 'list_agents', 'list_workspace', 'list_sessions',
])
export const COLLAB_DIRECTIONS = new Set(['outbound', 'inbound', 'sync'])
export const COLLAB_STATUSES = new Set(['running', 'done', 'error'])

// Legacy titles may contain a role, but words like "token" and "password" also occur in prose.
// Mask the full title before truncation.
export function sanitizeCollabTitle(value) {
  if (typeof value !== 'string' || !value) return ''
  // Normalize separators before redaction so flattening a legacy title cannot expose a credential.
  const title = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, ' ')
  return scrubInternalToolDetails(title)
    .replace(/(?:-----BEGIN [^-]*PRIVATE KEY|(?:cookie|authorization|password|passkey|secret|token|api[ _-]?key|private[ _-]?key|access[ _-]?key|prompt)["']?\s*[:=：]).*$/i, '***')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|glpat-|AIza)[\w-]{6,}/gi, '***')
}

// Card titles retain prose but still share the metadata path and length restrictions.
const titleFields = new Set(['title', 'targetTitle', 'sessionTitle'])
function clean(value, max, field) {
  if (typeof value !== 'string' || !value) return ''
  const text = sanitizeCollabTitle(value).slice(0, 2048)
  const label = titleFields.has(field) ? text : text.replace(/\b(?:bearer|api[ _-]?key|token|password|cookie)\s+.*$/i, '***')
  const safe = label.replace(/(?:[a-z]:[\\/]|\\\\|(?:^|[^a-z0-9_.-])(?:~|\.{1,2})?[\\/]|file:\/\/).*$/i, ' [路径]')
  return trimmedPreview(safe.replace(/\s+/g, ' '), max)
}

export function sanitizeCollabRole(role) {
  return clean(role, 48) || null
}

export function collabSessionLabels(session) {
  return { title: sanitizeCollabTitle(session.title), role: sanitizeCollabRole(session.delegateRole) }
}

// Older peers can return raw labels. A missing field carries no update, while null clears it.
export function sanitizeCollabResultLabels(result) {
  if (!result || typeof result !== 'object') return result
  const labels = (item) => {
    if (item?.role === undefined && item?.title === undefined && item?.delegateRole === undefined) return item
    return {
      ...item,
      ...(item.title !== undefined ? { title: sanitizeCollabTitle(item.title) } : {}),
      ...(item.role !== undefined ? { role: sanitizeCollabRole(item.role) } : {}),
      ...(item.delegateRole !== undefined ? { delegateRole: sanitizeCollabRole(item.delegateRole) } : {}),
    }
  }
  const safe = labels(result)
  return Array.isArray(safe.sessions) ? { ...safe, sessions: safe.sessions.map(labels) } : safe
}

const nativeEfforts = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'default'])
const modelId = /^[a-z0-9][a-z0-9_-]*(?:\.\d+[a-z0-9_-]*)*$/i
const modelName = /^(?:gemini (?:\d+(?:\.\d+)? )?(?:neon|hydrogen|pro|flash(?: lite)?)|claude (?:opus|sonnet|haiku)(?: \d+(?:\.\d+)?)?|(?:gpt[- ]?\d+(?:\.\d+)?|codex|kimi|k\d+(?:\.\d+)?) (?:mini|nano|pro|astra|codex|code))$/i

export function sanitizeNativeLabels({ targetEffort, targetModelId, role }) {
  const labels = {}
  if (nativeEfforts.has(targetEffort)) labels.targetEffort = targetEffort
  if (typeof targetModelId === 'string' && targetModelId.length <= 48 && !/^inherit$/i.test(targetModelId) &&
      (modelId.test(targetModelId) || modelName.test(targetModelId)) && clean(targetModelId, 48) === targetModelId) {
    labels.targetModelId = targetModelId
  }
  if (typeof role === 'string' && /^[a-z0-9\u4e00-\u9fff][a-z0-9_\u4e00-\u9fff-]{0,31}$/i.test(role) && clean(role, 32) === role) {
    labels.role = role
    labels.targetTitle = role
  }
  return labels
}

function fields(raw, limits) {
  const out = {}
  for (const [key, limit] of Object.entries(limits)) {
    const value = clean(raw?.[key], limit, key)
    if (value) out[key] = value
  }
  return out
}

function iso(value) {
  if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d\d-\d\dT/.test(value)) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

export function sanitizeCollabHost(raw) {
  if (!raw || typeof raw !== 'object') return null
  const host = fields(raw, { hostId: 64, hostName: 64, platform: 24 })
  if (!host.hostId || !host.hostName) return null
  if (typeof raw.headless === 'boolean') host.headless = raw.headless
  return host
}

export function sanitizeRemoteOrigin(raw) {
  const host = sanitizeCollabHost(raw)
  if (!host) return null
  return { ...host, ...fields(raw, { sessionId: 128, sessionTitle: 96, agentId: 48, collabId: 64 }) }
}

export function sanitizeCollabMeta(raw) {
  if (!COLLAB_SCOPES.has(raw?.scope) || !COLLAB_ACTIONS.has(raw.action) ||
      !COLLAB_DIRECTIONS.has(raw.direction) || !COLLAB_STATUSES.has(raw.status)) return null
  const id = clean(raw.id, 64)
  const startedAt = iso(raw.startedAt)
  const sourceHost = sanitizeCollabHost(raw.sourceHost)
  if (!id || !startedAt || !sourceHost) return null
  const targetHost = sanitizeCollabHost(raw.targetHost)
  const finishedAt = iso(raw.finishedAt)
  const labels = raw.native === true
    ? { native: true, targetSessionId: null, ...sanitizeNativeLabels(raw) }
    : fields(raw, { targetSessionId: 128, targetModelId: 120, targetEffort: 24, targetTitle: 96, summary: 120 })
  if (raw.native !== true && raw.role !== undefined) labels.role = sanitizeCollabRole(raw.role)
  if (labels.targetModelId && raw.targetEffort === null) labels.targetEffort = null
  const targets = Array.isArray(raw.targets) ? raw.targets.slice(0, 8).map((item) =>
    fields(item, { sessionId: 128, title: 80, agentId: 48, hostId: 64, hostName: 64 }),
  ).filter((item) => item.sessionId && item.title) : []
  return {
    id, scope: raw.scope, action: raw.action, direction: raw.direction, status: raw.status, sourceHost,
    ...(targetHost ? { targetHost } : {}),
    ...labels,
    ...(raw.dispatchAccepted === true ? { dispatchAccepted: true } : {}),
    ...(raw.targetStatus === 'running' || raw.targetStatus === 'idle' ? { targetStatus: raw.targetStatus } : {}),
    ...(raw.timedOut === true ? { timedOut: true } : {}),
    ...(typeof raw.hasReply === 'boolean' ? { hasReply: raw.hasReply } : {}),
    ...fields(raw, { sourceAgentId: 48, targetAgentId: 48, error: 160, toolEntryId: 256 }),
    ...(raw.native !== true && targets.length ? { targets } : {}), startedAt,
    ...(finishedAt ? { finishedAt } : {}),
    ...(Number.isSafeInteger(raw.durationMs) && raw.durationMs >= 0 ? { durationMs: raw.durationMs } : {}),
  }
}

export function appendCollab(list, record, max = 40) {
  list.push(record)
  while (list.length > max) {
    let index = list.findIndex((item) => item.status !== 'running' && item.action !== 'start_session' && item.action !== 'send_message')
    if (index < 0) index = list.findIndex((item) => item.status !== 'running')
    list.splice(Math.max(0, index), 1)
  }
}

export function sanitizeCollabList(list, max = 40) {
  if (!Array.isArray(list) || !Number.isInteger(max) || max <= 0) return []
  const result = []
  for (const item of list) {
    const record = sanitizeCollabMeta(item)
    if (record) appendCollab(result, record, max)
  }
  return result
}

export function sessionCollabFields(session) {
  const collabs = sanitizeCollabList(session.collabs)
  const remoteOrigin = sanitizeRemoteOrigin(session.remoteOrigin)
  return { ...(collabs.length ? { collabs } : {}), ...(remoteOrigin ? { remoteOrigin } : {}) }
}

export function extractActiveCollab(session) {
  const list = session?.collabs
  if (!Array.isArray(list)) return null
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.status !== 'running') continue
    const record = sanitizeCollabMeta(list[i])
    if (!record) continue
    const { id, scope, action, direction, targetHost, startedAt } = record
    return {
      id, scope, action, direction, startedAt,
      ...(targetHost ? { targetHostId: targetHost.hostId, targetHostName: targetHost.hostName } : {}),
      ...(targetHost?.platform ? { targetPlatform: targetHost.platform } : {}),
      ...fields(record, { targetAgentId: 48, targetSessionId: 128, targetTitle: 96 }),
      ...(record.role !== undefined ? { role: record.role } : {}),
    }
  }
  return null
}

export function formatActiveCollabLine(active) {
  if (!active) return ''
  const name = clean(active.targetHostName, 64)
  const who = active.scope === 'agent' ? '子智能体' : name ? `「${name}」` : '其他设备'
  if (active.action === 'send_attachment') return `正在向${who}发送文件`
  if (active.action === 'list_targets') return '正在查看在线设备'
  const label = clean(active.role, 48) || clean(active.targetTitle, 96, 'targetTitle')
  return `正在与${who}协作${label ? ` · ${label}` : ''}`
}

export function normalizeMcpToolLabel(text, canonicalAction = false) {
  if (typeof text !== 'string') return text
  const label = text.trimStart()
  const tool = label.match(/^mcp\s+tool\s+([^\s({\[]*)/i)
  if (tool) {
    if (!tool[1]) return 'MCP Tool'
    const action = tool[1].toLowerCase()
    return canonicalAction && COLLAB_ACTIONS.has(action) ? `workbench_agents__${action}` : `MCP Tool ${tool[1]}`
  }
  const namespaced = label.match(/^mcp__[^\s({\[]+?__[^\s({\[]+/i)
  if (namespaced) return namespaced[0]
  const workbench = label.match(/^workbench_agents(?:__|\.)([^\s({\[]+)/i)
  if (workbench) return `workbench_agents__${workbench[1]}`
  const display = label.match(/^mcp\s*·\s*([^\s/]+)\s*\/\s*([^\s({\[]+)/i)
  if (display) return `MCP · ${display[1]} / ${display[2]}`
  const readPrefix = label.match(/^(?:file|read|read_file|view_file|cat|get-content)\s+/i)
  if (readPrefix || /^["']?[^\s\\/]*[\\/]/.test(label)) {
    const path = readPrefix ? label.slice(readPrefix[0].length) : label
    const schema = path.match(/(?:^["']?|[\\/])mcp[\\/][^\\/]+[\\/]([^\\/\s"']+\.json)\b/i)
    if (schema) return `File ${schema[1]}`
  }
  return text
}

// ACP may label MCP calls as shell executions. Bare executable names are ambiguous.
const MCP_TOOL_RE = /^\s*(?:mcp__|MCP\s+Tool\b|MCP\s*[·:]|workbench_agents(?:__|[.:·])|call_mcp_tool\b)/i

export function hasMcpIdentity(command, title) {
  return MCP_TOOL_RE.test(command) || MCP_TOOL_RE.test(title)
}

// Match tool names only. A shell command or another MCP tool's arguments may
// mention any of these actions without actually invoking them.
export function detectCollabToolAction(rawCommand, rawTitle, category) {
  if (category === 'shell' && !hasMcpIdentity(rawCommand, rawTitle)) return null
  for (const text of [rawCommand, rawTitle]) {
    if (typeof text !== 'string') continue
    const name = normalizeMcpToolLabel(text, true).trim()
    const match = name.match(/^(?:(?:mcp__|mcp\s*[·:]\s*)?workbench_agents(?:__|[.:/\s·])+)?([a-z_]+)(?=$|[\s({])/i)
    const action = match?.[1]?.toLowerCase()
    if (COLLAB_ACTIONS.has(action)) return action
    if (/^(?:mcp__|(?:file|read|read_file|view_file|rg|grep|cat|get-content)\b)/i.test(name)) return null
  }
  return null
}

const toolHints = new WeakMap()
const collabTurns = new WeakMap()
export const externalMcpEntries = new WeakSet()

export function noteCollabTurn(item, turnId) {
  if (turnId) collabTurns.set(item, turnId)
}

export function toolBelongsToTurn(entry, turnId) {
  const owner = collabTurns.get(entry) || entry._turnId
  return owner ? owner === turnId : !turnId || entry.status === 'running'
}

export function noteCollabHints(entry, input) {
  if (!input || typeof input !== 'object') return
  const limits = { session_id: 128, host: 64, role: 48, title: 96 }
  const args = input.ToolArgs || input.Arguments || input.arguments
  toolHints.set(entry, { ...toolHints.get(entry), ...fields(input, limits), ...fields(args, limits) })
}

function matchScore(record, entry) {
  const hints = toolHints.get(entry)
  if (!hints) return 0
  let score = 0
  if (hints.host) {
    const host = record.targetHost || record.sourceHost
    const aliases = record.targetHost ? [] : ['local', 'self']
    if (![host?.hostId, host?.hostName, ...aliases].some(name => name?.toLowerCase() === hints.host.toLowerCase())) return -1
    score += 4
  }
  if (hints.session_id && record.targetSessionId) {
    if (hints.session_id !== record.targetSessionId) return -1
    score += 8
  }
  if (hints.role && record.role) {
    if (hints.role !== record.role) return -1
    score += 2
  }
  if (hints.title && record.targetTitle) {
    if (hints.title !== record.targetTitle) return -1
    score++
  }
  return score
}

export function findCollabMatch(session, { record, entry }) {
  const candidates = record ? session.entries : session.collabs
  const turnId = collabTurns.get(record || entry)
  const now = Date.now()
  let best = null
  let bestScore = -1
  for (let index = (candidates?.length ?? 0) - 1; index >= 0; index--) {
    const candidate = candidates[index]
    if (turnId !== collabTurns.get(candidate)) continue
    if (record) {
      if (candidate.kind !== 'tool' || candidate._collabId || candidate.collab || candidate.status !== 'running') continue
      if (candidate.category === 'shell' || externalMcpEntries.has(candidate)) continue
      if ((candidate._collabAction || detectCollabToolAction(candidate.command, candidate.title)) !== record.action) continue
    } else {
      if (candidate.toolEntryId || candidate.action !== entry._collabAction) continue
      const age = now - Date.parse(candidate.startedAt)
      if (!(age >= 0 && age <= 120_000)) continue
    }
    const score = matchScore(record || candidate, entry || candidate)
    if (score > bestScore) {
      best = candidate
      bestScore = score
    }
  }
  return best
}

export function bindCollab(record, entry) {
  record.toolEntryId = clean(entry.id, 256)
  entry._collabId = record.id
  entry.collab = sanitizeCollabMeta(record)
}

export function finishCollab(record, error = null, now = Date.now()) {
  if (record.status !== 'running') return
  record.status = error ? 'error' : 'done'
  if (record.native) record.targetStatus = 'idle'
  if (error) record.error = clean(error, 160)
  record.finishedAt = new Date(now).toISOString()
  record.durationMs = Math.max(0, now - Date.parse(record.startedAt))
}

// The entry snapshot can outlive the bounded history, or be the only surviving
// copy in a recovered detail. Close both without depending on object identity.
export function finishRunningCollabs(session, error = null) {
  const now = Date.now()
  let changed = false
  for (const record of session.collabs || []) {
    if (record.status !== 'running') continue
    finishCollab(record, error, now)
    changed = true
  }
  for (const entry of session.entries || []) {
    if (entry.kind !== 'tool' || entry.collab?.status !== 'running') continue
    finishCollab(entry.collab, error, now)
    changed = true
  }
  return changed
}
