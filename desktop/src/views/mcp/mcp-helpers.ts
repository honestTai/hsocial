import type {
  GoogleStatus,
  McpBinding,
  McpInstanceView,
  McpOwner,
  McpPolicyPatch,
  McpReasonCode,
  McpScope,
  McpTemplate,
} from '../../types'

export const MCP_AGENT_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  kimi: 'Kimi Code',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  qwen: 'Qwen Code',
}

export function formatMcpAgentName(agentId: string, knownName?: string | null): string {
  if (knownName?.trim()) return knownName.trim()
  return MCP_AGENT_LABELS[agentId] || agentId
}

export function mcpBrandVisual(id: string, name = ''): { bg: string; fg: string; glyph: string } {
  const full = `${id} ${name}`.toLowerCase()
  if (full.includes('context7')) return { bg: '#0f766e', fg: '#ffffff', glyph: 'C7' }
  if (full.includes('memory')) return { bg: '#7c3aed', fg: '#ffffff', glyph: 'MG' }
  if (full.includes('sequential')) return { bg: '#0284c7', fg: '#ffffff', glyph: 'ST' }
  if (full.includes('playwright')) return { bg: '#15803d', fg: '#ffffff', glyph: 'PW' }
  if (full.includes('cloudflare')) return { bg: '#f97316', fg: '#ffffff', glyph: 'CF' }
  if (full.includes('notion')) return { bg: '#18181b', fg: '#ffffff', glyph: 'N' }
  if (full.includes('linear')) return { bg: '#4f46e5', fg: '#ffffff', glyph: 'LN' }
  if (full.includes('atlassian') || full.includes('jira')) return { bg: '#0052cc', fg: '#ffffff', glyph: 'AT' }
  if (full.includes('sentry')) return { bg: '#5b21b6', fg: '#ffffff', glyph: 'SE' }
  if (full.includes('stripe')) return { bg: '#635bff', fg: '#ffffff', glyph: 'S' }
  if (full.includes('vercel')) return { bg: '#09090b', fg: '#ffffff', glyph: '▲' }
  if (full.includes('figma')) return { bg: '#1e1e24', fg: '#f472b6', glyph: 'FG' }
  if (full.includes('supabase')) return { bg: '#059669', fg: '#ffffff', glyph: 'SB' }
  if (full.includes('neon')) return { bg: '#00a86b', fg: '#ffffff', glyph: 'NE' }
  if (full.includes('postgres')) return { bg: '#336791', fg: '#ffffff', glyph: 'PG' }
  if (full.includes('gitlab')) return { bg: '#e24329', fg: '#ffffff', glyph: 'GL' }
  if (full.includes('tavily')) return { bg: '#0891b2', fg: '#ffffff', glyph: 'TV' }
  if (full.includes('firecrawl')) return { bg: '#ea580c', fg: '#ffffff', glyph: 'FC' }
  if (full.includes('exa')) return { bg: '#4338ca', fg: '#ffffff', glyph: 'EX' }
  if (full.includes('brave')) return { bg: '#fb542b', fg: '#ffffff', glyph: 'BR' }
  if (full.includes('slack')) return { bg: '#4a154b', fg: '#ffffff', glyph: 'SL' }
  if (full.includes('lark') || full.includes('feishu') || full.includes('飞书')) return { bg: '#2563eb', fg: '#ffffff', glyph: '飞' }
  if (full.includes('amap') || full.includes('高德')) return { bg: '#0284c7', fg: '#ffffff', glyph: '高' }
  if (full.includes('chrome')) return { bg: '#2563eb', fg: '#ffffff', glyph: 'CR' }
  if (full.includes('xcode')) return { bg: '#1d4ed8', fg: '#ffffff', glyph: 'XC' }
  if (full.includes('google')) return { bg: '#1a73e8', fg: '#ffffff', glyph: 'G' }
  if (full.includes('github')) return { bg: '#18181b', fg: '#ffffff', glyph: 'GH' }
  const clean = (name || id).replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '').slice(0, 2).toUpperCase()
  return { bg: '#3f3f46', fg: '#ffffff', glyph: clean || 'MC' }
}

export function formatMcpOwnerBadge(owner: McpOwner, isEn: boolean): { label: string; bg: string; fg: string } {
  switch (owner) {
    case 'agent':
      return {
        label: isEn ? 'Agent Native' : 'Agent 原生',
        bg: 'var(--bg-subtle)',
        fg: 'var(--text-secondary)',
      }
    case 'hsocial':
      return {
        label: isEn ? 'hsocial Added' : 'hsocial 添加',
        bg: 'var(--bg-subtle)',
        fg: 'var(--text-secondary)',
      }
    case 'workspace_app':
      return {
        label: isEn ? 'Workspace App' : '工作台应用',
        bg: 'var(--fox-soft)',
        fg: 'var(--fox-ink)',
      }
    case 'builtin':
      return {
        label: isEn ? 'Built-in' : '内置连接器',
        bg: 'var(--bg-subtle)',
        fg: 'var(--text-secondary)',
      }
  }
}

export function needsAttention(item: McpInstanceView): boolean {
  if (item.policy.mode === 'disabled') return false
  if (item.missingTarget) return true
  if (item.credentials.missingKeys.length > 0) return true
  return ['needs_auth', 'needs_config', 'missing_dependency', 'source_missing', 'error'].includes(item.health.status)
}

/**
 * Whether an MCP belongs in the lower "Discovered in other Agents" section:
 * external agent-native configs that are still native-only (not yet adopted/shared across agents),
 * healthy, enabled, and visible.
 */
export function isDiscoveredUnshared(item: McpInstanceView): boolean {
  return (
    item.owner === 'agent' &&
    !item.policy.shareWithOtherAgents &&
    item.policy.mode === 'follow_native' &&
    !item.policy.hidden &&
    !needsAttention(item)
  )
}

/** Splits MCP instances cleanly into top "Installed / Managed" and lower "Discovered in other Agents". */
export function partitionMcpItems(items: McpInstanceView[]): {
  installed: McpInstanceView[]
  discovered: McpInstanceView[]
} {
  const installed: McpInstanceView[] = []
  const discovered: McpInstanceView[] = []
  for (const item of items) {
    if (isDiscoveredUnshared(item)) discovered.push(item)
    else installed.push(item)
  }
  return { installed, discovered }
}

/** Unique native source agent IDs for an instance. */
export function getNativeSourceAgentIds(item: McpInstanceView): string[] {
  return [...new Set(item.sources.map((s) => s.agentId).filter((id): id is string => Boolean(id)))]
}

export interface EffectiveAgentInfo {
  isAll: boolean
  agentIds: string[]
  label: string
}

/**
 * Honest, unified view of "which agents can use this MCP" — never claims "All agents"
 * when an external agent-native MCP has not been shared across other agents yet.
 */
export function getEffectiveAgentInfo(
  item: McpInstanceView,
  knownAgents: Array<{ id: string; name?: string }>,
  isEn: boolean,
): EffectiveAgentInfo {
  const nameMap = new Map(knownAgents.map((a) => [a.id, a.name]))
  const knownIds = knownAgents.map((a) => a.id)
  const nativeIds = getNativeSourceAgentIds(item)

  if (item.policy.agents.mode === 'none') {
    return {
      isAll: false,
      agentIds: [],
      label: isEn ? 'No agents' : '未分配智能体',
    }
  }

  // External agent-native MCP without cross-agent sharing is ONLY usable by its native source agent(s)
  if (item.owner === 'agent' && !item.policy.shareWithOtherAgents) {
    const allowedNative = nativeIds.filter((id) => isScopeIdIncluded(item.policy.agents, id))
    if (allowedNative.length === 0) {
      return {
        isAll: false,
        agentIds: [],
        label: isEn ? 'No agents' : '未分配智能体',
      }
    }
    const names = allowedNative.map((id) => formatMcpAgentName(id, nameMap.get(id)))
    return {
      isAll: false,
      agentIds: allowedNative,
      label:
        allowedNative.length === 1
          ? isEn
            ? `${names[0]} only`
            : `仅 ${names[0]}`
          : names.slice(0, 2).join(', ') + (names.length > 2 ? ` +${names.length - 2}` : ''),
    }
  }

  if (item.policy.agents.mode === 'all') {
    return {
      isAll: true,
      agentIds: knownIds,
      label: isEn ? 'All agents' : '全部智能体',
    }
  }

  const allowedIds = knownIds.length > 0
    ? knownIds.filter((id) => isScopeIdIncluded(item.policy.agents, id))
    : item.policy.agents.mode === 'include'
      ? item.policy.agents.ids
      : []

  if (allowedIds.length === 0) {
    return {
      isAll: false,
      agentIds: [],
      label: isEn ? 'No agents' : '未分配智能体',
    }
  }

  if (knownIds.length > 0 && knownIds.every((id) => allowedIds.includes(id))) {
    return {
      isAll: true,
      agentIds: allowedIds,
      label: isEn ? 'All agents' : '全部智能体',
    }
  }

  const names = allowedIds.map((id) => formatMcpAgentName(id, nameMap.get(id)))
  return {
    isAll: false,
    agentIds: allowedIds,
    label:
      allowedIds.length === 1
        ? isEn
          ? `${names[0]} only`
          : `仅 ${names[0]}`
        : allowedIds.length <= 2
          ? names.join(', ')
          : isEn
            ? `${allowedIds.length} agents`
            : `${allowedIds.length} 个智能体`,
  }
}

/**
 * Single-step policy patch builder for the unified "Agents" picker.
 * Automatically turns on `shareWithOtherAgents` when the user grants an external MCP to non-native
 * agents (or "All agents"), eliminating the separate-toggle confusion.
 */
export function computeAgentPickerPatch(
  item: McpInstanceView,
  allKnownIds: string[],
  action: { type: 'all' } | { type: 'none' } | { type: 'toggle'; agentId: string },
): McpPolicyPatch {
  const uniqueAll = [...new Set(allKnownIds)]
  const nativeIds = getNativeSourceAgentIds(item)

  if (action.type === 'all') {
    return item.owner === 'agent'
      ? { agents: { mode: 'all' }, shareWithOtherAgents: true }
      : { agents: { mode: 'all' } }
  }

  if (action.type === 'none') {
    return item.owner === 'agent'
      ? { agents: { mode: 'none' }, shareWithOtherAgents: false }
      : { agents: { mode: 'none' } }
  }

  // Toggle a single agent relative to the currently effective agent set
  let currentIds: string[]
  if (item.owner === 'agent' && !item.policy.shareWithOtherAgents) {
    currentIds = nativeIds.filter((id) => isScopeIdIncluded(item.policy.agents, id))
  } else if (item.policy.agents.mode === 'all') {
    currentIds = [...uniqueAll]
  } else if (item.policy.agents.mode === 'none') {
    currentIds = []
  } else {
    currentIds = uniqueAll.filter((id) => isScopeIdIncluded(item.policy.agents, id))
  }

  const hasTarget = currentIds.includes(action.agentId)
  const nextIds = hasTarget
    ? currentIds.filter((id) => id !== action.agentId)
    : [...new Set([...currentIds, action.agentId])]

  let nextScope: McpScope
  if (nextIds.length === 0) {
    nextScope = { mode: 'none' }
  } else if (uniqueAll.length > 0 && uniqueAll.every((id) => nextIds.includes(id))) {
    nextScope = { mode: 'all' }
  } else {
    nextScope = { mode: 'include', ids: nextIds }
  }

  if (item.owner === 'agent') {
    const includesNonNative = nextIds.some((id) => !nativeIds.includes(id))
    return {
      agents: nextScope,
      shareWithOtherAgents: includesNonNative,
    }
  }

  return { agents: nextScope }
}

export interface QuietRowStatus {
  tone: 'ok' | 'warn' | 'danger' | 'off'
  label: string
  action: 'configure' | 'google_signin' | null
}

/**
 * Calm Kettu-style row status: no noisy gray "Unchecked" badges on healthy items.
 * Honest probe state remains available via `formatMcpHealthBadge` in detail diagnostics.
 */
export function formatQuietRowStatus(
  item: McpInstanceView,
  google: GoogleStatus | null,
  isEn: boolean,
): QuietRowStatus {
  if (item.policy.mode === 'disabled') {
    return { tone: 'off', label: isEn ? 'Off' : '已关闭', action: null }
  }
  if (item.id === 'google' && google) {
    if (google.connected) {
      return {
        tone: 'ok',
        label: isEn ? 'Connected' : '已连接',
        action: null,
      }
    }
    return {
      tone: 'warn',
      label: google.expired
        ? isEn
          ? 'Sign-in expired'
          : '登录已过期'
        : isEn
          ? 'Sign-in required'
          : '需登录授权',
      action: 'google_signin',
    }
  }
  if (item.credentials.missingKeys.length > 0 || item.health.status === 'needs_config') {
    return {
      tone: 'warn',
      label: isEn ? 'Needs key' : '需填写密钥',
      action: 'configure',
    }
  }
  if (item.health.status === 'needs_auth') {
    return {
      tone: 'warn',
      label: isEn ? 'Sign-in required' : '需授权登录',
      action: 'configure',
    }
  }
  if (item.missingTarget || item.health.status === 'missing_dependency') {
    return {
      tone: 'danger',
      label: isEn ? 'Path missing' : '路径失效',
      action: 'configure',
    }
  }
  if (item.health.status === 'source_missing') {
    return {
      tone: 'danger',
      label: isEn ? 'Source missing' : '来源失效',
      action: 'configure',
    }
  }
  if (item.health.status === 'error') {
    return {
      tone: 'danger',
      label: isEn ? 'Check failed' : '连接失败',
      action: 'configure',
    }
  }
  if (item.health.status === 'connected') {
    const total = item.health.tools.length
    const active = Math.max(0, total - item.policy.disabledTools.length)
    return {
      tone: 'ok',
      label:
        total > 0
          ? isEn
            ? `Connected · ${active} tools`
            : `已连接 · ${active} 工具`
          : isEn
            ? 'Connected'
            : '已连接',
      action: null,
    }
  }
  return { tone: 'ok', label: isEn ? 'On' : '已开启', action: null }
}

/** Concise subtitle under each MCP name in the list row. */
export function formatItemSubtitle(item: McpInstanceView, isEn: boolean): string {
  if (item.owner === 'builtin') return isEn ? 'Built-in connector' : '内置连接器'
  if (item.owner === 'workspace_app') return isEn ? 'Workspace app' : '工作台应用'
  if (item.owner === 'agent') {
    const names = getNativeSourceAgentIds(item).map((id) => formatMcpAgentName(id))
    if (names.length > 0) {
      const joined = names.slice(0, 2).join(', ') + (names.length > 2 ? ` +${names.length - 2}` : '')
      if (item.policy.shareWithOtherAgents) {
        return isEn ? `Shared from ${joined}` : `共享自 ${joined}`
      }
      return isEn ? `From ${joined}` : `来自 ${joined}`
    }
    return isEn ? 'Agent config' : '来自本地配置'
  }
  if (item.publisher) return item.publisher
  return item.transport === 'http' ? 'HTTP' : 'STDIO'
}

/** Build a normalized rawInput string from the Codex-style manual STDIO/HTTP form. */
export function buildManualMcpRawInput(opts: {
  transport: 'stdio' | 'http'
  commandOrUrl: string
}): string {
  return opts.commandOrUrl.trim()
}

export function formatMcpHealthBadge(
  item: McpInstanceView,
  isEn: boolean,
): { label: string; bg: string; fg: string; tone: 'success' | 'warning' | 'danger' | 'neutral' } {
  if (item.policy.mode === 'disabled') {
    return {
      label: isEn ? 'Disabled' : '已停用',
      bg: 'var(--bg-subtle)',
      fg: 'var(--text-tertiary)',
      tone: 'neutral',
    }
  }
  const st = item.health.status
  if (st === 'connected') {
    const total = item.health.tools.length
    const disabled = item.policy.disabledTools.length
    const active = Math.max(0, total - disabled)
    return {
      label: total > 0
        ? (isEn ? `Connected · ${active}/${total}` : `已连接 · ${active}/${total} 工具`)
        : (isEn ? 'Connected' : '已连接'),
      bg: 'var(--success-tint)',
      fg: 'var(--success)',
      tone: 'success',
    }
  }
  if (st === 'needs_config' || item.credentials.missingKeys.length > 0) {
    const n = item.credentials.missingKeys.length
    return {
      label: n > 0
        ? (isEn ? `Missing ${n} key(s)` : `待填 ${n} 项密钥`)
        : (isEn ? 'Needs Config' : '待配置'),
      bg: 'var(--warning-tint)',
      fg: 'var(--warning)',
      tone: 'warning',
    }
  }
  if (st === 'needs_auth') {
    return {
      label: isEn ? 'Sign-in Required' : '需授权登录',
      bg: 'var(--warning-tint)',
      fg: 'var(--warning)',
      tone: 'warning',
    }
  }
  if (st === 'missing_dependency' || item.missingTarget) {
    return {
      label: isEn ? 'Path Missing' : '路径缺失',
      bg: 'var(--danger-tint)',
      fg: 'var(--danger)',
      tone: 'danger',
    }
  }
  if (st === 'source_missing') {
    return {
      label: isEn ? 'Source Missing' : '来源失效',
      bg: 'var(--danger-tint)',
      fg: 'var(--danger)',
      tone: 'danger',
    }
  }
  if (st === 'error') {
    return {
      label: isEn ? 'Check Failed' : '检测失败',
      bg: 'var(--danger-tint)',
      fg: 'var(--danger)',
      tone: 'danger',
    }
  }
  // Honest untested state: never claim "Ready" without an actual handshake.
  return {
    label: isEn ? 'Unchecked' : '未检测',
    bg: 'var(--bg-subtle)',
    fg: 'var(--text-secondary)',
    tone: 'neutral',
  }
}

export function formatReasonCode(code: McpReasonCode, isEn: boolean): string {
  switch (code) {
    case 'no_session_mcp':
      return isEn ? 'Agent does not accept session MCP servers' : '该 Agent 不支持会话级 MCP 注入'
    case 'disabled':
      return isEn ? 'Disabled in hsocial policy' : '已在 hsocial 策略中停用'
    case 'not_selected':
      return isEn ? 'Excluded by session selection' : '当前会话未选择'
    case 'out_of_scope':
      return isEn ? 'Outside allowed Agent or Project scope' : '不在允许的 Agent 或项目范围内'
    case 'source_unavailable':
      return isEn ? 'Original config source is missing or disabled' : '原始配置来源不可用或已禁用'
    case 'unavailable':
      return isEn ? 'Runtime capability not available on this host' : '当前主机未就绪'
    case 'not_shared':
      return isEn ? 'Kept native only — click Share to allow other agents' : '仅原 Agent 自用，纳入共享后可供其他 Agent 使用'
    case 'follow_native':
      return isEn ? 'Runs via the agent’s own native configuration' : '由该 Agent 原生配置直接运行'
    case 'needs_config':
      return isEn ? 'Missing required credentials / environment variables' : '缺少必填密钥或环境变量'
    case 'cannot_suppress':
      return isEn ? 'Disabled in hsocial, but this agent still loads its own native config' : '已停止 hsocial 注入，但该 Agent 仍会读取自身原生配置'
    case 'missing_dependency':
      return isEn ? 'Local executable or script path does not exist' : '本地可执行程序或脚本路径不存在'
    case 'strict_config':
      return isEn ? 'Mounted through McpHub under strict session config' : '严格会话模式下经由 McpHub 托管挂载'
    case 'managed':
      return isEn ? 'Mounted and filtered through hsocial McpHub' : '经由 hsocial McpHub 统一托管与过滤'
    case 'chrome_duplicate':
      return isEn ? 'Superseded by managed Chrome or explicit endpoint' : '已由受控 Chrome 通道或显式端点替代'
  }
}

export function formatBindingCell(
  binding: McpBinding | undefined,
  owner: McpOwner,
  isEn: boolean,
): { label: string; bg: string; fg: string; title: string } {
  if (!binding) {
    return {
      label: '—',
      bg: 'transparent',
      fg: 'var(--text-disabled)',
      title: isEn ? 'No binding information' : '无绑定信息',
    }
  }
  const title = formatReasonCode(binding.reasonCode, isEn)
  if (binding.mode === 'native') {
    return {
      label: isEn ? 'Native' : '原生',
      bg: 'var(--accent-soft)',
      fg: 'var(--accent)',
      title,
    }
  }
  if (binding.mode === 'managed') {
    const isSharedExternal = owner === 'agent' && binding.reasonCode !== 'strict_config'
    return {
      label: isSharedExternal ? (isEn ? 'Shared' : '已共享') : (isEn ? 'Managed' : '已托管'),
      bg: 'var(--success-tint)',
      fg: 'var(--success)',
      title,
    }
  }
  if (binding.mode === 'unshared') {
    return {
      label: isEn ? 'Unshared' : '未共享',
      bg: 'var(--bg-subtle)',
      fg: 'var(--text-tertiary)',
      title,
    }
  }
  if (binding.mode === 'unsupported') {
    return {
      label: isEn ? 'N/A' : '不支持',
      bg: 'var(--bg-subtle)',
      fg: 'var(--text-disabled)',
      title,
    }
  }
  if (binding.enforcement === 'external' || binding.reasonCode === 'cannot_suppress') {
    return {
      label: isEn ? 'Native Only' : '原生残留',
      bg: 'var(--warning-tint)',
      fg: 'var(--warning)',
      title,
    }
  }
  return {
    label: isEn ? 'Off' : '已关闭',
    bg: 'var(--bg-subtle)',
    fg: 'var(--text-tertiary)',
    title,
  }
}

export function isScopeIdIncluded(scope: McpScope, id: string): boolean {
  if (scope.mode === 'all') return true
  if (scope.mode === 'none') return false
  if (scope.mode === 'include') return scope.ids.includes(id)
  return !scope.ids.includes(id)
}

/**
 * Pure explicit Scope toggler.
 * Crucially NEVER collapses an empty selection back to `{ mode: 'all' }` — turning off
 * the last allowed ID explicitly produces `{ mode: 'none' }`.
 */
export function toggleScopeId(current: McpScope, allKnownIds: string[], targetId: string): McpScope {
  const uniqueAll = [...new Set(allKnownIds)]
  let nextIncluded: string[]
  if (current.mode === 'all') {
    nextIncluded = uniqueAll.filter((x) => x !== targetId)
  } else if (current.mode === 'none') {
    nextIncluded = [targetId]
  } else if (current.mode === 'include') {
    nextIncluded = current.ids.includes(targetId)
      ? current.ids.filter((x) => x !== targetId)
      : [...current.ids, targetId]
  } else {
    // exclude
    const excluded = new Set(current.ids)
    if (excluded.has(targetId)) excluded.delete(targetId)
    else excluded.add(targetId)
    nextIncluded = uniqueAll.filter((x) => !excluded.has(x))
  }
  const dedup = [...new Set(nextIncluded)]
  if (dedup.length === 0) return { mode: 'none' }
  if (uniqueAll.length > 0 && uniqueAll.every((x) => dedup.includes(x))) return { mode: 'all' }
  return { mode: 'include', ids: dedup }
}

export function formatScopeSummary(scope: McpScope, kind: 'agent' | 'project', isEn: boolean): string {
  if (scope.mode === 'all') return kind === 'agent' ? (isEn ? 'All agents' : '全部智能体') : (isEn ? 'All projects' : '全部项目')
  if (scope.mode === 'none') return kind === 'agent' ? (isEn ? 'No agents' : '禁止全部智能体') : (isEn ? 'No projects' : '禁止全部项目')
  if (scope.mode === 'include') {
    return kind === 'agent'
      ? (isEn ? `${scope.ids.length} agent(s)` : `仅 ${scope.ids.length} 个智能体`)
      : (isEn ? `${scope.ids.length} project(s)` : `仅 ${scope.ids.length} 个项目`)
  }
  return kind === 'agent'
    ? (isEn ? `All except ${scope.ids.length}` : `排除 ${scope.ids.length} 个智能体`)
    : (isEn ? `All except ${scope.ids.length}` : `排除 ${scope.ids.length} 个项目`)
}

/** Pure backend-driven template match (no frontend heuristic guessing). */
export function matchTemplateInstances(template: McpTemplate, items: McpInstanceView[]): McpInstanceView[] {
  return items.filter(
    (item) => item.catalogId === template.id || item.definitionId === template.id,
  )
}

export function summarizeItemUsage(item: McpInstanceView, isEn: boolean): string {
  if (item.policy.mode === 'disabled') return isEn ? 'Disabled' : '已停用'
  const activeBindings = item.bindings.filter((b) => b.mode === 'native' || b.mode === 'managed')
  const nativeCount = activeBindings.filter((b) => b.mode === 'native').length
  const managedCount = activeBindings.filter((b) => b.mode === 'managed').length
  if (activeBindings.length === 0) {
    return item.policy.agents.mode === 'none'
      ? (isEn ? 'No agents' : '未分配 Agent')
      : (isEn ? 'Not mounted' : '未生效')
  }
  if (item.owner === 'agent' && !item.policy.shareWithOtherAgents && managedCount === 0) {
    const names = [...new Set(item.sources.map((s) => formatMcpAgentName(s.agentId || '', s.agentName)).filter(Boolean))]
    return names.length > 0
      ? (isEn ? `${names.slice(0, 2).join(', ')} native` : `仅 ${names.slice(0, 2).join(' / ')} 原生`)
      : (isEn ? `${nativeCount} native` : `${nativeCount} 个原生`)
  }
  if (managedCount > 0 && nativeCount > 0) {
    return isEn ? `${nativeCount} native · ${managedCount} shared` : `${nativeCount} 原生 · ${managedCount} 共享`
  }
  if (managedCount > 0) {
    return isEn ? `${managedCount} agent(s) via Hub` : `${managedCount} 个 Agent 托管`
  }
  return isEn ? `${nativeCount} agent(s) native` : `${nativeCount} 个 Agent 原生`
}
