import { sessionMetadata } from './metadata.mjs'
import { detectCollabToolAction, normalizeMcpToolLabel, sanitizeCollabMeta, sessionCollabFields } from './collab.mjs'
import { isDeepStrictEqual } from 'node:util'
import { redact } from '../../../dist/core/log.js'
import { clientArtifacts } from '../artifacts.mjs'
import { backgroundTasks } from '../background-tasks.mjs'
import { sanitizePlan, sanitizeSessionUsage, sanitizeTurnUsage } from '../agent-telemetry.mjs'
import { scrubInternalToolDetails, toolOutputTail, trimmedPreview } from './text.mjs'
import { sanitizeSuggestedReplies } from './suggestions.mjs'

export function formatCollabError(error, record) {
  if (record.scope === 'agent') return formatPublicAgentError(error, { agentName: '子智能体' })
  // The record is already scrubbed. Only reuse short display names that survive stored-error validation.
  const name = record.targetHost?.hostName || ''
  const safe = /^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(name) && name.length <= 32 &&
    !/--|node_modules|hsocial-shim|mcp__|stderr|spawn\s/i.test(name)
  return formatPublicAgentError(error, { agentName: safe ? name : '远端设备' })
}

/**
 * Project ANY internal agent exception / subprocess stderr onto a strictly bounded,
 * fixed business error message. Raw subprocess stderr, local paths, CLI flags,
 * and stack traces NEVER cross the public boundary.
 */
export function formatPublicAgentError(
  rawErr,
  { agentName = '本地 AI 代理', exitCode = null, timedOut = false, cancelled = false } = {},
) {
  if (timedOut) return 'AI 代理执行超时，请缩小任务范围或重试'
  if (cancelled) return '当前任务已取消'
  if (rawErr && typeof rawErr === 'object' && rawErr._publicBusinessError === true && typeof rawErr.message === 'string') {
    const clean = scrubInternalToolDetails(rawErr.message).trim()
    if (clean) return clean
  }
  const rawText = rawErr instanceof Error ? `${rawErr.code || ''} ${rawErr.message || ''}` : String(rawErr || '')
  const code = typeof exitCode === 'number' ? exitCode : typeof rawErr?.exitCode === 'number' ? rawErr.exitCode : null
  const lower = rawText.toLowerCase()

  if (/\b(enoent|not found|command not found)\b|未安装/.test(lower)) {
    return `${agentName} 未就绪或未安装，请检查本机环境或切换其它代理`
  }
  if (/\b(eacces|eperm)\b|permission denied/.test(lower)) {
    return `${agentName} 运行权限不足，请检查本机权限设置`
  }
  if (
    /\b(401|403|unauthorized|unauthenticated|authentication|invalid[_ -]?api[_ -]?key|not logged in|login required|token expired|invalid_grant)\b/.test(
      lower,
    )
  ) {
    return `${agentName} 登录态或授权凭证已失效，请重新登录后重试。用第三方供应商时，请在设置里检查 API Key`
  }
  if (/\b(429|rate[_ -]?limit|too many requests|quota|insufficient|billing|credit)\b/.test(lower)) {
    return `${agentName} 当前配额不足或触发频控，请稍后再试或切换模型`
  }
  if (/\b(etimedout|timeout|timed out)\b|超时/.test(lower)) {
    return `${agentName} 响应超时，请稍后重试`
  }
  if (/\b(econnrefused|econnreset|enotfound|eai_again|fetch failed|network|socket|tls|certificate|proxy|epipe|broken pipe|err_stream_destroyed|(?:stream|connection) closed|peer[ _-](?:disconnected|offline|rpc))\b|管道|连接已断开|已断开连接|当前离线/.test(lower)) {
    return `${agentName} 网络连接异常，请检查网络或代理设置后重试`
  }
  if (/\b(context[_ -]?length|max[_ -]?tokens|too long|prompt is too large)\b/.test(lower)) {
    return '当前会话上下文过长，请新建会话或精简任务指令后重试'
  }
  if (/\b(500|502|503|504|overloaded|service unavailable|bad gateway)\b/.test(lower)) {
    return `${agentName} 服务端暂时繁忙，请稍后重试`
  }
  if (/\b(abort|aborted|cancelled|canceled|sigterm|sigkill)\b|已取消/.test(lower)) {
    return '当前任务已取消'
  }
  if (typeof code === 'number' && code !== 0) {
    return `${agentName} 执行异常退出（状态码 ${code}），请重试或切换其它模型`
  }
  return `${agentName} 执行过程中发生异常，请重试或切换其它模型`
}

const KNOWN_SAFE_PUBLIC_ERROR_RE =
  /^(?:Antigravity 启动时获取模型配置失败|当前任务已取消|任务已取消|会话已删除|会话权限(?:模式)?已变更|会话上下文保存失败|会话连接初始化已中止|AI 代理执行超时|AI 代理未返回分析文本|请输入采集或操作指令|本机未安装|本机未检测到|当前会话上下文过长|未找到会话|[^/\r\n\\`"'<>|]{1,32} (?:未就绪或未安装|运行权限不足|登录态或授权凭证已失效|当前配额不足或触发频控|响应超时|网络连接异常|服务端暂时繁忙|执行异常退出（状态码 \d+）|执行过程中发生异常))/

export function sanitizeStoredErrorText(text) {
  const raw = String(text || '').trim()
  if (!raw) return '执行过程中发生异常，请重试或切换其它模型'
  if (
    !raw.includes('\n') &&
    raw.length <= 160 &&
    !/(?:[A-Za-z]:\\|\/(?:Users|home|usr|var|opt|tmp|etc)\/|node_modules|hsocial-shim|--[a-z0-9-]+|mcp__|stack:|stderr|spawn\s+)/i.test(
      raw,
    ) &&
    KNOWN_SAFE_PUBLIC_ERROR_RE.test(raw)
  ) {
    return raw
  }
  return formatPublicAgentError(raw)
}

/**
 * Convert any raw tool/shell command into an opaque, high-level user-facing step label.
 * Never exposes CLI flags, subcommand syntax, binary paths, MCP identifiers, or raw args.
 */
export const PLACEHOLDER_TOOL_TITLE_RE = /^(?:terminal|preparing file(?:\.\.\.|…)?|tool|执行工具)$/i

const MCP_TOOL_RE = /^(?:mcp__|MCP\s+Tool\b|MCP\s*[·:]|workbench_agents__|call_mcp_tool\b)/i

// Some ACP clients use execute for every MCP invocation, including read-only polls.
export function resolveToolCategory(category, step, command, title) {
  if (category === 'shell' && (MCP_TOOL_RE.test(command) || MCP_TOOL_RE.test(title) || detectCollabToolAction(command, title))) {
    return step.category
  }
  return category || step.category
}

export function summarizeOpaqueToolStep(rawCommand = '', rawTitle = '') {
  const commandText = String(redact(rawCommand || ''))
  const titleText = String(redact(rawTitle || ''))
  const cmd = commandText.trim()
  const title = titleText.trim()
  const primary =
    title && (!PLACEHOLDER_TOOL_TITLE_RE.test(title) || !cmd || PLACEHOLDER_TOOL_TITLE_RE.test(cmd))
      ? title
      : cmd || title

  if (!primary) return { label: '执行工具', category: 'task' }

  const label = trimmedPreview(primary === title ? titleText : commandText, 120)
  if (/^(?:file|read|read_file|view_file|cat|get-content)\b/i.test(primary)) {
    return { label, category: 'read' }
  }
  if (/^(?:edit|edit_file|write|write_file|apply_patch|replace|multi_replace)\b/i.test(primary)) {
    return { label, category: 'edit' }
  }
  if (/^(?:grep|glob|find|rg|search|list_dir|ls|dir|find_by_name|grep_search)\b/i.test(primary)) {
    return { label, category: 'search' }
  }
  const action = detectCollabToolAction(cmd, title)
  if (action === 'list_targets') return { label: '查看在线设备', category: 'verify' }
  if (action === 'list_workspace') return { label: '查看工作区', category: 'verify' }
  if (action === 'send_attachment') return { label: '跨设备发送附件', category: 'task' }
  if (action === 'watch_sessions') return { label: '等待子智能体完成', category: 'task' }
  if (action === 'stop_session') return { label: '停止子会话', category: 'task' }
  if (action === 'archive_session') return { label: '归档子会话', category: 'task' }
  if (action === 'schedule') return { label: '管理定时任务', category: 'task' }
  if (action === 'connect_provider') return { label: '连接模型服务', category: 'task' }
  if (action === 'list_agents') return { label: '查看可用智能体与模型', category: 'verify' }
  if (action === 'start_session') return { label: '启动子智能体会话', category: 'task' }
  if (action === 'send_message') return { label: '向子智能体发送消息', category: 'task' }
  if (action === 'get_session') return { label: '获取子智能体结果', category: 'analyze' }
  if (action === 'list_sessions') return { label: '查看会话列表', category: 'verify' }
  if ([cmd, title].some(text => /^(?:mcp\s+tool\s+|(?:mcp__|mcp\s*[·:]\s*)?workbench_agents(?:__|[.:/\s·])+)publish_artifact\b/i.test(text))) {
    return { label: '发布 Artifact', category: 'task' }
  }
  if (/^mcp__([a-z0-9_-]+)__([a-z0-9_-]+)/i.test(primary)) {
    const m = primary.match(/^mcp__([a-z0-9_-]+)__([a-z0-9_-]+)/i)
    return { label: `MCP · ${m[1]} / ${m[2]}`, category: 'mcp' }
  }
  if (MCP_TOOL_RE.test(cmd) || MCP_TOOL_RE.test(title)) return { label, category: 'mcp' }
  if (/^(?:bash|sh|zsh|powershell|pwsh|cmd|git|npm|npx|pnpm|yarn|node|cargo|rustc|python|pytest|go|make)\b/i.test(primary)) {
    return { label, category: 'shell' }
  }
  return { label, category: 'task' }
}

// A retry is live transport state. Keep it out of saved history, prompts and logs.
export const liveRetry = new WeakMap()

const entriesCache = new WeakMap()
// A version changes whenever the public projection is rebuilt, including
// nested in-place edits. Keep these local identities off every public wire.
const versionsByEntries = new WeakMap()
let nextVersion = 0
export const projectionVersions = (entries) => versionsByEntries.get(entries)
let hits = 0
let misses = 0
export function projectionStats() {
  return { projectionHits: hits, projectionMisses: misses, projectionHitRate: hits / (hits + misses || 1) }
}

// Entries are mutable plain records. Snapshot every enumerable field, including
// nested answers, options, usage and datasets. Never share cached mutable output.
function copyFields(record) {
  const copy = { ...record }
  for (const key of Object.keys(copy)) {
    const value = copy[key]
    if (value && typeof value === 'object') {
      copy[key] = Array.isArray(value) && !value.length && !Object.keys(value).length ? [] : structuredClone(value)
    }
  }
  return copy
}

function unchanged(entry, snapshot) {
  const keys = Object.keys(entry)
  if (keys.length !== Object.keys(snapshot).length) return false
  for (const key of keys) {
    if (!Object.hasOwn(snapshot, key)) return false
    if (!Object.is(entry[key], snapshot[key]) && !isDeepStrictEqual(entry[key], snapshot[key])) return false
  }
  return true
}

export function projectPublicEntry(entry, versions = null) {
  if (!entry || typeof entry !== 'object') return null
  // Prototype-backed or hidden fields can change independently of enumerable data.
  const prototype = Object.getPrototypeOf(entry)
  if ((prototype !== Object.prototype && prototype !== null) || Object.getOwnPropertyNames(entry).length !== Object.keys(entry).length) {
    return projectEntry(entry)
  }
  const cached = entriesCache.get(entry)
  if (cached && unchanged(entry, cached.snapshot)) {
    hits++
    versions?.push(cached.version)
    return copyFields(cached.value)
  }
  misses++
  let snapshot
  try { snapshot = copyFields(entry) } catch { return projectEntry(entry) }
  const value = projectEntry(snapshot)
  if (!value) return null
  const version = ++nextVersion
  entriesCache.set(entry, { snapshot, value, version })
  versions?.push(version)
  return copyFields(value)
}

const permissionLimit = 4000
const emptyPermission = '请求执行写入或敏感操作（需您确认后继续）'
// Keep these checks aligned with src/lib/approval-guard.ts, including old saved prompts.
const approvalPrefixes = /^(?:(?:请求执行|request(?:\s+to)?\s+execute|execute)\s*[：:]\s*)+/i
const confirmationNote = /[（(]\s*(?:需(?:要)?您确认后继续|需确认后继续|requires?\s+confirmation|confirm\s+to\s+continue|approval\s+required)\s*[）)]$/i
const genericEnglish = /^(?:approval required(?: to continue(?: this write action)?)?|approve to continue|action approval|confirm (?:sensitive|write) action|permission request|(?:allow writing|write) to wiki(?: page)?|allow|confirm|write|approve)$/i
const genericChinese = /^(?:(?:请|是否)?(?:请求|确认|允许)?(?:执行)?(?:写入或敏感|写入|敏感)?操作|请在执行设备上查看此操作|允许写入知识库(?:页面)?|写入知识库页面|确认执行|需要您确认后才能继续执行写入或互动操作|确认后继续执行)$/
const truncationMarker = /\[truncated\]|(?:\.\.\.|…)\s*[（(]已截断[）)]|已截断\s*[）)]$|后面的内容没有显示）$/i

function hasPermissionDetails(command) {
  let text = command.trim().replace(approvalPrefixes, '').replace(/\s+/g, ' ')
  do {
    text = text.replace(confirmationNote, '').replace(/[？?。！!.,:：\s]+$/, '')
  } while (confirmationNote.test(text))
  return Boolean(text) && !genericChinese.test(text) && !genericEnglish.test(text)
}

export function permissionDetails(rawCommand) {
  const original = String(rawCommand ?? '')
  const clean = scrubInternalToolDetails(original).trim()
  const shown = clean.length > permissionLimit
    ? clean.slice(0, permissionLimit) + '\n…（共 ' + clean.length + ' 字，后面的内容没有显示）' : clean
  return {
    command: clean ? '请求执行：' + shown : emptyPermission,
    detailsAvailable: hasPermissionDetails(clean),
    commandTruncated: original.length > permissionLimit || clean.length > permissionLimit || truncationMarker.test(clean),
  }
}

export function summarizeOpaquePermission(rawCommand) {
  return permissionDetails(rawCommand).command
}

// Older entries have the formatted summary only. Never infer details from a
// placeholder, and do not count the presentation prefix against the limit.
export function projectPermission(entry) {
  const original = String(entry.command ?? '').replace(/^请求执行：/, '')
  const raw = scrubInternalToolDetails(entry.command).trim()
  const details = raw.replace(/^请求执行：/, '').trim()
  return {
    command: raw || '请求执行写入或敏感操作',
    detailsAvailable: entry.detailsAvailable !== false && hasPermissionDetails(raw),
    commandTruncated: entry.commandTruncated === true || truncationMarker.test(details) ||
      original.length > permissionLimit || details.length > permissionLimit ||
      (entry.detailsAvailable === undefined && raw.length >= 3990),
  }
}

export function hasVerifiablePermission(entry) {
  if (typeof entry?.command !== 'string') return false
  const { detailsAvailable, commandTruncated } = projectPermission(entry)
  return detailsAvailable && !commandTruncated
}

export function canApprovePermission(entry) {
  return entry?.status === 'pending' && hasVerifiablePermission(entry)
}

function projectEntry(entry) {
  if (entry.kind === 'tool') {
    const collab = sanitizeCollabMeta(entry.collab)
    const cleanCommand = trimmedPreview(scrubInternalToolDetails(normalizeMcpToolLabel(entry.command)), 500)
    const cleanTitle = normalizeMcpToolLabel(entry.title || '')
    const cleanOutput = toolOutputTail(scrubInternalToolDetails(entry.output))
    const step = summarizeOpaqueToolStep(cleanCommand, cleanTitle)
    return {
      id: entry.id,
      kind: 'tool',
      toolCallId: entry.toolCallId,
      ...(collab ? { collab } : {}),
      title: step.label,
      category: resolveToolCategory(entry.category, step, cleanCommand, cleanTitle),
      command: cleanCommand,
      output: cleanOutput,
      status: entry.status || 'done',
      ...(typeof entry.durationMs === 'number' ? { durationMs: entry.durationMs } : {}),
      datasetIds: Array.isArray(entry.datasetIds) ? [...entry.datasetIds] : [],
      at: entry.at,
    }
  } else if (entry.kind === 'permission') {
    return {
      id: entry.id,
      kind: 'permission',
      ...projectPermission(entry),
      ...(entry.localOnly ? { localOnly: true } : {}),
      ...(entry.onceOnly ? { onceOnly: true } : {}),
      status: entry.status || 'pending',
      at: entry.at,
    }
  } else if (entry.kind === 'question') {
    const questions = Array.isArray(entry.questions)
      ? entry.questions.slice(0, 12).map((q, idx) => ({
          id: String(q?.id || `q_${idx}`).slice(0, 80),
          ...(q?.header ? { header: scrubInternalToolDetails(String(q.header)).slice(0, 80) } : {}),
          prompt: scrubInternalToolDetails(String(q?.prompt || '')).slice(0, 500),
          kind: ['single', 'multi', 'boolean', 'text', 'number'].includes(q?.kind) ? q.kind : 'single',
          ...(q?.required ? { required: true } : {}),
          ...(q?.allowOther === false ? { allowOther: false } : {}),
          ...(q?.isSecret ? { isSecret: true } : {}),
          ...(Array.isArray(q?.options)
            ? {
                options: q.options.slice(0, 20).map((o, oi) => ({
                  id: String(o?.id ?? `opt_${oi}`).slice(0, 120),
                  label: scrubInternalToolDetails(String(o?.label || o?.id || '')).slice(0, 200),
                  ...(o?.description ? { description: scrubInternalToolDetails(String(o.description)).slice(0, 320) } : {}),
                  ...(o?.recommended ? { recommended: true } : {}),
                })),
              }
            : {}),
          ...(q?.defaultValue !== undefined ? { defaultValue: q.defaultValue } : {}),
        }))
      : []
    return {
      id: entry.id,
      kind: 'question',
      ...(entry.title ? { title: scrubInternalToolDetails(String(entry.title)).slice(0, 160) } : {}),
      ...(entry.message ? { message: scrubInternalToolDetails(String(entry.message)).slice(0, 8000) } : {}),
      questions,
      status: ['pending', 'answered', 'declined', 'cancelled'].includes(entry.status) ? entry.status : 'pending',
      ...(entry.answers && typeof entry.answers === 'object' ? { answers: entry.answers } : {}),
      at: entry.at,
    }
  } else if (entry.kind === 'thought') {
    return {
      id: entry.id,
      kind: 'thought',
      text: scrubInternalToolDetails(entry.text || ''),
      streaming: Boolean(entry.streaming),
      ...(typeof entry.startedAt === 'number' ? { startedAt: entry.startedAt } : {}),
      ...(typeof entry.durationMs === 'number' ? { durationMs: entry.durationMs } : {}),
      at: entry.at,
    }
  } else if (entry.kind === 'error') {
    return {
      id: entry.id,
      kind: 'error',
      text: sanitizeStoredErrorText(entry.text || ''),
      at: entry.at,
    }
  } else if (entry.kind === 'assistant') {
    return {
      id: entry.id,
      kind: 'assistant',
      text: scrubInternalToolDetails(entry.text || ''),
      streaming: Boolean(entry.streaming),
      ...(typeof entry.startedAt === 'number' ? { startedAt: entry.startedAt } : {}),
      ...(typeof entry.durationMs === 'number' ? { durationMs: entry.durationMs } : {}),
      ...(sanitizeTurnUsage(entry.turnUsage) ? { turnUsage: sanitizeTurnUsage(entry.turnUsage) } : {}),
      at: entry.at,
    }
  } else if (entry.kind === 'user') {
    return {
      id: entry.id,
      kind: 'user',
      text: scrubInternalToolDetails(entry.text || ''),
      ...(entry.auto === 'update' || entry.auto === 'background' ? { auto: entry.auto } : {}),
      ...(Array.isArray(entry.attachments) && entry.attachments.length > 0
        ? {
            attachments: entry.attachments.slice(0, 8).map((a) => ({
              id: String(a.id || ''),
              name: String(a.name || ''),
              mime: String(a.mime || 'image/png'),
              size: Number(a.size || 0),
              ...(a.sha256 ? { sha256: a.sha256 } : {}),
            })),
          }
        : {}),
      at: entry.at,
    }
  } else if (entry.kind === 'compaction') {
    return {
      id: String(entry.id || '').slice(0, 64),
      kind: 'compaction',
      summary: scrubInternalToolDetails(entry.summary || '').slice(0, 8000),
      compactedCount: Math.max(0, Math.floor(Number(entry.compactedCount) || 0)),
      compactedTurns: Math.max(0, Math.floor(Number(entry.compactedTurns) || 0)),
      tokensBefore: Math.max(0, Math.floor(Number(entry.tokensBefore) || 0)),
      tokensAfter: Math.max(0, Math.floor(Number(entry.tokensAfter) || 0)),
      ...(typeof entry.previousRemoteSessionId === 'string' && entry.previousRemoteSessionId.trim()
        ? { previousRemoteSessionId: entry.previousRemoteSessionId.trim().slice(0, 128) }
        : {}),
      ...(typeof entry.previousAgentId === 'string' && entry.previousAgentId.trim()
        ? { previousAgentId: entry.previousAgentId.trim().slice(0, 48) }
        : {}),
      at: entry.at,
    }
  }
  return null
}

export function sanitizeSessionForClient(session) {
  if (!session || typeof session !== 'object') return session
  const suggestedReplies = sanitizeSuggestedReplies(session.suggestedReplies)
  const entries = []
  if (Array.isArray(session.entries)) {
    const versions = session.entries.length >= 8 ? [] : null
    for (const entry of session.entries) {
      const projected = projectPublicEntry(entry, versions)
      if (projected) entries.push(projected)
    }
    // Non-cacheable entries have no version. Send those sessions in full.
    if (versions && versions.length === entries.length) versionsByEntries.set(entries, versions)
  }
  return {
    id: String(session.id || ''),
    ...sessionCollabFields(session),
    ...(suggestedReplies.length ? { suggestedReplies } : {}),
    title: scrubInternalToolDetails(session.title || ''),
    agentId: String(session.agentId || ''),
    modelId: String(session.modelId || ''),
    effort: session.effort ?? null,
    ...(typeof session.fastMode === 'boolean' ? { fastMode: session.fastMode } : {}),
    ...(session.fastModeState === 'on' || session.fastModeState === 'off' || session.fastModeState === 'cooldown'
      ? { fastModeState: session.fastModeState }
      : {}),
    ...(typeof session.fastModeDisabledReason === 'string' && session.fastModeDisabledReason.trim()
      ? { fastModeDisabledReason: session.fastModeDisabledReason.trim().slice(0, 200) }
      : {}),
    permissionMode: session.permissionMode || 'readonly',
    ...(session.agentPermissionMode ? { agentPermissionMode: String(session.agentPermissionMode) } : {}),
    ...(typeof session.remoteSessionId === 'string' && session.remoteSessionId.trim()
      ? { remoteSessionId: session.remoteSessionId.trim().slice(0, 128) }
      : {}),
    ...(typeof session.lastRemoteAgentId === 'string' && session.lastRemoteAgentId.trim()
      ? { lastRemoteAgentId: session.lastRemoteAgentId.trim().slice(0, 48) }
      : {}),
    parentSessionId: session.parentSessionId || null,
    delegateRole: session.delegateRole || null,
    ...(typeof session.origin === 'string' && session.origin ? { origin: session.origin } : {}),
    ...(typeof session.scheduleId === 'string' && session.scheduleId ? { scheduleId: session.scheduleId } : {}),
    ...(typeof session.scheduleName === 'string' && session.scheduleName ? { scheduleName: scrubInternalToolDetails(session.scheduleName) } : {}),
    ...(typeof session.scheduleRunId === 'string' && session.scheduleRunId ? { scheduleRunId: session.scheduleRunId } : {}),
    ...(Array.isArray(session.mcpServerIds) ? { mcpServerIds: [...session.mcpServerIds] } : {}),
    ...sessionMetadata(session),
    ...(session.projectId ? { projectId: String(session.projectId), projectName: String(session.projectName || ''), projectPath: String(session.projectPath || '') } : {}),
    ...(session.pinned === true ? { pinned: true } : {}),
    ...(session.archived === true ? { archived: true, archivedAt: session.archivedAt || session.updatedAt || session.createdAt } : {}),
    ...(session.recovered === true ? { recovered: true } : {}),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(liveRetry.has(session) ? { retry: { ...liveRetry.get(session) } } : {}),
    ...(sanitizeSessionUsage(session.usage) ? { usage: sanitizeSessionUsage(session.usage) } : {}),
    ...(sanitizePlan(session.plan) ? { plan: sanitizePlan(session.plan) } : {}),
    ...(session.artifacts?.length ? { artifacts: clientArtifacts(session) } : {}),
    ...(backgroundTasks(session).length ? { background: backgroundTasks(session) } : {}),
    ...(session.watch ? { watch: { at: session.watch.at, prompt: scrubInternalToolDetails(session.watch.prompt), sessions: session.watch.sessions.map(({ id, title }) => ({ id, title: scrubInternalToolDetails(title) })) } } : {}),
    entries,
    queuedPrompts: Array.isArray(session.queuedPrompts)
      ? session.queuedPrompts.map((q) => ({
          ...(q.deliveryUncertain === true && { deliveryUncertain: true }),
          id: q.id,
          text: scrubInternalToolDetails(q.text || ''),
          agentId: q.agentId || '',
          modelId: q.modelId || '',
          effort: q.effort ?? null,
          permissionMode: q.permissionMode || 'readonly',
          at: q.at,
        }))
      : [],
  }
}
