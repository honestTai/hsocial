import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Blocks,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  FolderGit2,
  Globe,
  KeyRound,
  Laptop,
  Loader2,
  LogOut,
  MoreHorizontal,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AgentMark } from '../../components/AgentMark'
import { openExternalUrl } from '../../lib/api'
import { useDesktopI18n } from '../../lib/i18n'
import type {
  AcpAgentInfo,
  AgentMcpCapabilities,
  GoogleServiceId,
  GoogleServiceStatus,
  GoogleStatus,
  McpInstanceView,
  McpPolicyPatch,
  McpScope,
  WorkbenchProject,
} from '../../types'
import { McpInkSwitch, McpProjectDropdown } from './mcp-controls'
import {
  computeAgentPickerPatch,
  formatAuthModeLabel,
  formatBindingCell,
  formatItemSubtitle,
  formatMcpAgentName,
  formatMcpHealthBadge,
  formatQuietRowStatus,
  formatReasonCode,
  formatScopeSummary,
  getEffectiveAgentInfo,
  getNativeSourceAgentIds,
  isScopeIdIncluded,
  mcpBrandVisual,
  toggleScopeId,
} from './mcp-helpers'

export interface McpDetailFocusIntent {
  instanceId: string
  action: 'credentials' | 'custom_oauth'
  seq: number
}

interface McpDetailViewProps {
  item: McpInstanceView
  agents: AcpAgentInfo[]
  agentCapabilities: AgentMcpCapabilities[]
  projects: Array<Pick<WorkbenchProject, 'id' | 'name'>>
  google: GoogleStatus | null
  isRemoteHost: boolean
  canSyncToDevices?: boolean
  busy: boolean
  checking: boolean
  oauthBusy?: boolean
  focusIntent?: McpDetailFocusIntent | null
  onClose: () => void
  onOpenSyncModal?: (item: McpInstanceView) => void
  onOpenDirectoryQuery?: (query: string) => void
  onUpdatePolicy: (instanceId: string, patch: McpPolicyPatch, expectedRevision: number) => Promise<void>
  onSetEnabled: (instanceId: string, enabled: boolean, expectedRevision: number) => Promise<void>
  onSetSecret: (
    instanceId: string,
    key: string,
    value: string,
    target: 'env' | 'headers',
    expectedRevision: number,
  ) => Promise<boolean>
  onCheck: (instanceId: string) => Promise<void>
  onForget: (instanceId: string, expectedRevision: number) => Promise<void>
  onUnhide: (instanceId: string, expectedRevision: number) => Promise<void>
  onRemove: (item: McpInstanceView) => Promise<void>
  onStartOAuth: (
    instanceId: string,
    opts?: { clientId?: string; clientSecret?: string; clearCustomClient?: boolean; force?: boolean; expectedRevision?: number },
  ) => Promise<void>
  onReopenOAuthUrl?: (instanceId: string) => Promise<void>
  onCancelOAuth: (instanceId: string, flowId?: string | null) => Promise<void>
  onSignOutOAuth: (instanceId: string, expectedRevision?: number) => Promise<void>
  onGoogleSignIn: (serviceIds?: GoogleServiceId[]) => Promise<void>
  onGoogleSetServices?: (serviceIds: GoogleServiceId[]) => Promise<void>
  onGoogleSignOut: () => Promise<void>
  onOpenRuntime?: () => void
  onManageApp?: (pluginId: string) => void
}

const GOOGLE_SERVICE_GROUPS: Array<{ id: string; zh: string; en: string }> = [
  { id: 'workspace', zh: '核心办公套件', en: 'Core Workspace' },
  { id: 'workspace_extra', zh: '扩展协作', en: 'Extended Workspace' },
  { id: 'media', zh: '媒体与内容', en: 'Media & Content' },
]

export function McpDetailView({
  item,
  agents,
  agentCapabilities,
  projects,
  google,
  isRemoteHost,
  canSyncToDevices = false,
  busy,
  checking,
  oauthBusy = false,
  focusIntent = null,
  onClose,
  onOpenSyncModal,
  onOpenDirectoryQuery,
  onUpdatePolicy,
  onSetEnabled,
  onSetSecret,
  onCheck,
  onForget,
  onUnhide,
  onRemove,
  onStartOAuth,
  onReopenOAuthUrl,
  onCancelOAuth,
  onSignOutOAuth,
  onGoogleSignIn,
  onGoogleSetServices,
  onGoogleSignOut,
  onOpenRuntime,
  onManageApp,
}: McpDetailViewProps) {
  const { t, isEn } = useDesktopI18n()
  const [menuOpen, setMenuOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [customOAuthOpen, setCustomOAuthOpen] = useState(false)
  const [oauthClientId, setOauthClientId] = useState('')
  const [oauthClientSecret, setOauthClientSecret] = useState('')
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({})
  const [newSecretTarget, setNewSecretTarget] = useState<'env' | 'headers'>(item.transport === 'http' ? 'headers' : 'env')
  const [newSecretKey, setNewSecretKey] = useState('')
  const [newSecretVal, setNewSecretVal] = useState('')
  const [savingSecretKey, setSavingSecretKey] = useState<string | null>(null)
  const [toolQuery, setToolQuery] = useState('')
  const menuRef = useRef<HTMLDivElement>(null)
  const advancedRef = useRef<HTMLDivElement>(null)
  const credentialsRef = useRef<HTMLElement>(null)

  useEffect(() => {
    setSecretDrafts({})
    setNewSecretTarget(item.transport === 'http' ? 'headers' : 'env')
    setNewSecretKey('')
    setNewSecretVal('')
    setSavingSecretKey(null)
    setMenuOpen(false)
    setAdvancedOpen(false)
    setCustomOAuthOpen(false)
    setOauthClientId('')
    setOauthClientSecret('')
    setToolQuery('')
  }, [item.id, item.transport])

  // P2-05: Target-bound one-shot intent — never leaks onto another instance
  useEffect(() => {
    if (!focusIntent || focusIntent.instanceId !== item.id) return
    if (focusIntent.action === 'custom_oauth') {
      setCustomOAuthOpen(true)
      return
    }
    if (focusIntent.action === 'credentials') {
      const timer = window.setTimeout(() => {
        credentialsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        const firstInput = credentialsRef.current?.querySelector<HTMLInputElement>('input')
        firstInput?.focus()
      }, 60)
      return () => window.clearTimeout(timer)
    }
  }, [focusIntent, item.id])

  // P2-04: Stop Escape propagation when closing the overflow menu so inspector stays open
  useEffect(() => {
    if (!menuOpen) return
    const handlePointer = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        setMenuOpen(false)
      }
    }
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointer)
    document.addEventListener('keydown', handleKey, true)
    return () => {
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('keydown', handleKey, true)
    }
  }, [menuOpen])

  const capMap = useMemo(() => new Map(agentCapabilities.map((c) => [c.agentId, c])), [agentCapabilities])
  const agentNameMap = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents])

  const visibleAgents = useMemo(() => {
    const installed = agents.filter((a) => a.installed)
    const ids = new Set(installed.map((a) => a.id))
    const extras: Array<{ id: string; name: string }> = []
    for (const b of item.bindings) {
      if (!ids.has(b.agentId)) {
        ids.add(b.agentId)
        extras.push({ id: b.agentId, name: formatMcpAgentName(b.agentId, agentNameMap.get(b.agentId)) })
      }
    }
    return [...installed.map((a) => ({ id: a.id, name: a.name })), ...extras]
  }, [agentNameMap, agents, item.bindings])

  const bindingMap = useMemo(() => new Map(item.bindings.map((b) => [b.agentId, b])), [item.bindings])
  const nativeIds = useMemo(() => new Set(getNativeSourceAgentIds(item)), [item])
  const allAgentIds = useMemo(() => visibleAgents.map((a) => a.id), [visibleAgents])
  const allProjectIds = useMemo(() => projects.map((p) => p.id), [projects])
  const effectiveAgents = useMemo(
    () => getEffectiveAgentInfo(item, visibleAgents, isEn),
    [isEn, item, visibleAgents],
  )

  // P1-11: Expose BOTH envKeys and headerKeys (e.g. Authorization Bearer tokens) for editing & rotation
  const editableHeaderKeys = useMemo(() => [...new Set(item.credentials.headerKeys)], [item.credentials.headerKeys])
  const headerKeySet = useMemo(() => new Set(editableHeaderKeys), [editableHeaderKeys])
  const editableEnvKeys = useMemo(
    () => [...new Set([...item.credentials.envKeys, ...item.credentials.missingKeys.filter((k) => !headerKeySet.has(k))])],
    [headerKeySet, item.credentials.envKeys, item.credentials.missingKeys],
  )
  const hasAnyCredentialRow = editableEnvKeys.length > 0 || editableHeaderKeys.length > 0

  const vis = mcpBrandVisual(item.catalogId || item.id, item.name)
  const status = formatQuietRowStatus(item, item.id === 'google' ? google : null, isEn)
  const healthBadge = formatMcpHealthBadge(item, isEn)
  const subtitle = formatItemSubtitle(item, isEn)
  const rev = item.policy.revision
  const enabled = item.policy.mode !== 'disabled'
  const presentSources = item.sources.filter((s) => s.status === 'present')
  const disabledToolsSet = useMemo(() => new Set(item.policy.disabledTools), [item.policy.disabledTools])
  const activeToolCount = Math.max(0, item.health.tools.length - disabledToolsSet.size)
  const hasUnsuppressible = item.bindings.some((b) => b.reasonCode === 'cannot_suppress')
  const oauth = item.oauth
  const oauthState = oauth?.state
  const showOAuthCard = item.id !== 'google' && item.actions.canOAuth
  const showSyncButton = Boolean(canSyncToDevices && onOpenSyncModal && item.transport !== 'builtin')

  // Google Suite grouping & incremental OAuth calculations
  const googleServices = useMemo<GoogleServiceStatus[]>(() => google?.services || [], [google])
  const googleEnabledIds = useMemo(() => {
    if (Array.isArray(google?.enabledServiceIds)) return google.enabledServiceIds
    return googleServices.filter((s) => s.enabled !== false).map((s) => s.id)
  }, [google?.enabledServiceIds, googleServices])
  const googleEnabledSet = useMemo(() => new Set(googleEnabledIds), [googleEnabledIds])
  const googleGroupedServices = useMemo(() => {
    const byGroup = new Map<string, GoogleServiceStatus[]>()
    for (const svc of googleServices) {
      const g = svc.group || 'workspace'
      const list = byGroup.get(g) || []
      list.push(svc)
      byGroup.set(g, list)
    }
    const ordered: Array<{ id: string; label: string; items: GoogleServiceStatus[] }> = []
    for (const meta of GOOGLE_SERVICE_GROUPS) {
      const list = byGroup.get(meta.id)
      if (list && list.length > 0) {
        ordered.push({ id: meta.id, label: isEn ? meta.en : meta.zh, items: list })
        byGroup.delete(meta.id)
      }
    }
    for (const [id, list] of byGroup.entries()) {
      if (list.length > 0) ordered.push({ id, label: id, items: list })
    }
    return ordered
  }, [googleServices, isEn])
  const googlePendingGrantIds = useMemo(
    () => googleServices.filter((s) => googleEnabledSet.has(s.id) && !s.granted).map((s) => s.id),
    [googleEnabledSet, googleServices],
  )
  const googleUngrantedCount = useMemo(
    () => googleServices.filter((s) => !s.granted).length,
    [googleServices],
  )

  const filteredTools = useMemo(() => {
    const q = toolQuery.trim().toLowerCase()
    if (!q) return item.health.tools
    return item.health.tools.filter(
      (tool) => tool.name.toLowerCase().includes(q) || (tool.description || '').toLowerCase().includes(q),
    )
  }, [item.health.tools, toolQuery])

  const statusDotColor =
    status.tone === 'ok'
      ? 'var(--success)'
      : status.tone === 'warn'
        ? 'var(--warning)'
        : status.tone === 'danger'
          ? 'var(--danger)'
          : 'var(--text-disabled)'

  const projectDropdownLabel = useMemo(() => {
    if (item.policy.projects.mode === 'all') return t('全部项目', 'All projects')
    if (item.policy.projects.mode === 'none') return t('禁止全部项目', 'No projects')
    const picked = projects.filter((p) => isScopeIdIncluded(item.policy.projects, p.id))
    if (picked.length === 0) return t('禁止全部项目', 'No projects')
    if (picked.length <= 2) return picked.map((p) => p.name).join(', ')
    return formatScopeSummary(item.policy.projects, 'project', isEn)
  }, [isEn, item.policy.projects, projects, t])

  const applyProjectsScope = (nextScope: McpScope) => {
    void onUpdatePolicy(item.id, { projects: nextScope }, rev)
  }

  // P1-11: Only clear draft input when backend confirms save succeeded
  const handleSaveOneSecret = async (key: string, val: string, target: 'env' | 'headers') => {
    const k = key.trim()
    const v = val.trim()
    if (!k || !v) return
    const draftKey = `${target}:${k}`
    setSavingSecretKey(draftKey)
    try {
      const ok = await onSetSecret(item.id, k, v, target, rev)
      if (ok) {
        setSecretDrafts((prev) => ({ ...prev, [draftKey]: '' }))
        if (k === newSecretKey.trim() && target === newSecretTarget) {
          setNewSecretKey('')
          setNewSecretVal('')
        }
      }
    } finally {
      setSavingSecretKey(null)
    }
  }

  const jumpToAdvanced = () => {
    setMenuOpen(false)
    setAdvancedOpen(true)
    window.setTimeout(() => {
      advancedRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }, 60)
  }

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--bg-surface)' }}>
      {/* Sticky Inspector Header */}
      <div
        className="flex shrink-0 items-start justify-between gap-3 border-b px-5 py-4"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] text-[13px] font-bold"
            style={{ background: vis.bg, color: vis.fg }}
          >
            {vis.glyph}
          </div>
          <div className="min-w-0">
            <h3 className="truncate text-[15.5px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              {item.name}
            </h3>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              <span>{subtitle}</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1" style={{ color: status.tone === 'off' ? 'var(--text-tertiary)' : 'var(--text-secondary)' }}>
                <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: statusDotColor }} />
                <span>{status.label}</span>
              </span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {showSyncButton && (
            <button
              type="button"
              onClick={() => onOpenSyncModal?.(item)}
              title={t('同步此 MCP 到其他配对设备', 'Sync this MCP to other paired devices')}
              className="hs-btn-surface inline-flex h-7.5 items-center gap-1 px-2 text-[11.5px]"
            >
              <Laptop size={12.5} />
              <span className="hidden sm:inline">{t('同步', 'Sync')}</span>
            </button>
          )}

          <McpInkSwitch
            size="sm"
            checked={enabled}
            disabled={busy || !item.actions.canToggle}
            ariaLabel={t(`开关 ${item.name}`, `Toggle ${item.name}`)}
            onToggle={() => void onSetEnabled(item.id, !enabled, rev)}
          />

          <div ref={menuRef} className="relative">
            <button
              type="button"
              aria-label={t('更多操作', 'More actions')}
              onClick={() => setMenuOpen((v) => !v)}
              className="hs-icon-btn !h-7.5 !w-7.5"
            >
              <MoreHorizontal size={15} />
            </button>

            {menuOpen && (
              <div
                role="menu"
                className="absolute top-full right-0 z-40 mt-1.5 min-w-[184px] overflow-hidden rounded-[11px] border p-1"
                style={{
                  background: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  boxShadow: 'var(--picker-shadow)',
                }}
              >
                {showSyncButton && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      onOpenSyncModal?.(item)
                    }}
                    className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <Laptop size={13.5} style={{ color: 'var(--text-secondary)' }} />
                    <span>{t('同步到其他设备', 'Sync to other devices')}</span>
                  </button>
                )}

                {item.actions.canCheck && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={checking}
                    onClick={() => {
                      setMenuOpen(false)
                      void onCheck(item.id)
                    }}
                    className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {checking ? <Loader2 size={13.5} className="animate-spin" /> : <Activity size={13.5} style={{ color: 'var(--text-secondary)' }} />}
                    <span>{t('检查连接与工具', 'Check connection')}</span>
                  </button>
                )}

                {item.docsUrl && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      openExternalUrl(item.docsUrl!)
                    }}
                    className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <ExternalLink size={13.5} style={{ color: 'var(--text-secondary)' }} />
                    <span>{t('官方文档', 'Documentation')}</span>
                  </button>
                )}

                {onOpenRuntime && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      onOpenRuntime()
                    }}
                    className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <Activity size={13.5} style={{ color: 'var(--text-secondary)' }} />
                    <span>{t('查看运行状态', 'Runtime status')}</span>
                  </button>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={jumpToAdvanced}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <SlidersHorizontal size={13.5} style={{ color: 'var(--text-secondary)' }} />
                  <span>{t('高级设置', 'Advanced settings')}</span>
                </button>

                {item.actions.canManageApp && item.pluginId && onManageApp && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      onManageApp(item.pluginId!)
                    }}
                    className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <Blocks size={13.5} style={{ color: 'var(--text-secondary)' }} />
                    <span>{t('管理所属应用', 'Manage app')}</span>
                  </button>
                )}

                {(item.actions.canForget || item.actions.canRemove) && (
                  <div className="my-1 h-px" style={{ background: 'var(--border-subtle)' }} />
                )}

                {item.actions.canForget &&
                  (item.policy.hidden ? (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={busy}
                      onClick={() => {
                        setMenuOpen(false)
                        void onUnhide(item.id, rev)
                      }}
                      className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      <Eye size={13.5} />
                      <span>{t('恢复显示', 'Restore to list')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={busy}
                      onClick={() => {
                        setMenuOpen(false)
                        void onForget(item.id, rev)
                      }}
                      className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
                      style={{ color: 'var(--danger)' }}
                    >
                      <EyeOff size={13.5} />
                      <span>{t('从列表隐藏', 'Hide from list')}</span>
                    </button>
                  ))}

                {item.actions.canRemove && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy}
                    onClick={() => {
                      setMenuOpen(false)
                      void onRemove(item)
                    }}
                    className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--danger)' }}
                  >
                    <Trash2 size={13.5} />
                    <span>{t('删除配置', 'Delete config')}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            aria-label={t('关闭详情', 'Close inspector')}
            onClick={onClose}
            className="hs-icon-btn !h-7.5 !w-7.5"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Scrollable Inspector Body */}
      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {item.description && (
          <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {item.description}
          </p>
        )}

        {/* Built-in Google Suite OAuth & Per-Service Controls (works on BOTH local and remote hosts) */}
        {item.id === 'google' && google && (
          <section
            className="space-y-3.5 rounded-[11px] border p-3.5 text-[12.5px]"
            style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {google.connected
                    ? t('Google 账号已授权', 'Google Account Connected')
                    : google.expired
                      ? t('Google 授权已过期', 'Google Authorization Expired')
                      : t('需要 Google OAuth 授权', 'Google Sign-in Required')}
                </div>
                <div className="mt-0.5 text-[11.5px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                  {google.connected
                    ? google.email || t('已授权 Google 全家桶服务', 'Authorized for Google suite services')
                    : isRemoteHost
                      ? t('将通过本机浏览器代办 OAuth 授权，令牌仅加密存储在目标主机。', 'Authorizes via your browser; tokens are stored strictly on the target host.')
                      : t('支持按需勾选 Gmail、日历、云盘、文档、表格、Forms、Meet、Classroom、YouTube 等服务。', 'Enable and authorize Workspace apps plus Forms, Meet, Classroom & YouTube.')}
                </div>
              </div>
              <span className="shrink-0 font-mono-code text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                OAuth
              </span>
            </div>

            {/* Grouped Google Service Toggles */}
            {googleGroupedServices.length > 0 && (
              <div className="space-y-2.5">
                {googleGroupedServices.map((grp) => (
                  <div key={grp.id} className="space-y-1">
                    <div className="text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                      {grp.label}
                    </div>
                    <div
                      className="divide-y overflow-hidden rounded-[9px] border"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      {grp.items.map((svc) => {
                        const isEnabled = googleEnabledSet.has(svc.id)
                        return (
                          <div
                            key={svc.id}
                            className="flex items-center justify-between gap-2.5 px-3 py-2"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="truncate text-[12px] font-medium"
                                  style={{ color: isEnabled ? 'var(--text-primary)' : 'var(--text-tertiary)' }}
                                >
                                  {isEn ? svc.enName || svc.name : svc.name}
                                </span>
                                <span
                                  className="shrink-0 text-[10.5px]"
                                  style={{
                                    color: svc.granted
                                      ? 'var(--success)'
                                      : isEnabled
                                        ? 'var(--warning)'
                                        : 'var(--text-tertiary)',
                                  }}
                                >
                                  {svc.granted
                                    ? t('已授权', 'Granted')
                                    : isEnabled
                                      ? t('待授权', 'Pending')
                                      : t('未开启', 'Off')}
                                </span>
                              </div>
                              {(isEn ? svc.enDescription || svc.description : svc.description) && (
                                <div className="truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                                  {isEn ? svc.enDescription || svc.description : svc.description}
                                </div>
                              )}
                            </div>

                            {onGoogleSetServices && (
                              <McpInkSwitch
                                size="sm"
                                checked={isEnabled}
                                disabled={busy}
                                ariaLabel={isEn ? svc.enName || svc.name : svc.name}
                                onToggle={() => {
                                  const next = isEnabled
                                    ? googleEnabledIds.filter((id) => id !== svc.id)
                                    : [...new Set([...googleEnabledIds, svc.id])]
                                  void onGoogleSetServices(next)
                                }}
                              />
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {!google.connected ? (
                <button
                  type="button"
                  disabled={busy || !google.available}
                  onClick={() => void onGoogleSignIn(googleEnabledIds.length > 0 ? googleEnabledIds : undefined)}
                  className="hs-btn-primary inline-flex h-8 items-center gap-1.5 !px-3.5 text-[12px]"
                >
                  {busy || google.signingIn ? <Loader2 size={12.5} className="animate-spin" /> : <ExternalLink size={12.5} />}
                  <span>
                    {isRemoteHost
                      ? t('代办连接 Google 账号', 'Authorize Google for host')
                      : t('浏览器连接 Google 账号', 'Sign in with Google')}
                  </span>
                </button>
              ) : (
                <>
                  {googlePendingGrantIds.length > 0 ? (
                    <button
                      type="button"
                      disabled={busy || !google.available}
                      onClick={() => void onGoogleSignIn(googleEnabledIds)}
                      className="hs-btn-primary inline-flex h-8 items-center gap-1.5 !px-3.5 text-[12px]"
                    >
                      {busy || google.signingIn ? <Loader2 size={12.5} className="animate-spin" /> : <ExternalLink size={12.5} />}
                      <span>
                        {t(
                          `授权新增的 ${googlePendingGrantIds.length} 项服务`,
                          `Authorize ${googlePendingGrantIds.length} new service(s)`,
                        )}
                      </span>
                    </button>
                  ) : googleUngrantedCount > 0 ? (
                    <button
                      type="button"
                      disabled={busy || !google.available}
                      onClick={() => void onGoogleSignIn(googleServices.map((s) => s.id))}
                      className="hs-btn-surface inline-flex h-8 items-center gap-1.5 px-3 text-[12px]"
                    >
                      <ExternalLink size={12} />
                      <span>{t('授权全部 Google 服务', 'Authorize all services')}</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onGoogleSignOut()}
                    className="hs-btn-surface inline-flex h-8 items-center gap-1.5 px-3 text-[12px]"
                  >
                    <LogOut size={12.5} />
                    <span>{t('退出登录', 'Sign out')}</span>
                  </button>
                </>
              )}
            </div>

            {onOpenDirectoryQuery && (
              <div
                className="flex items-center justify-between gap-2 border-t pt-2.5 text-[11.5px]"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
              >
                <span className="truncate">
                  {t('需要 BigQuery、Maps、Analytics、Cloud Run 等云服务？', 'Need BigQuery, Maps, Analytics, or Cloud Run?')}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenDirectoryQuery('google')}
                  className="inline-flex shrink-0 items-center gap-0.5 font-medium transition hover:underline"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <span>{t('在目录查看', 'View catalog')}</span>
                  <ArrowRight size={11.5} />
                </button>
              </div>
            )}
          </section>
        )}

        {/* Native MCP OAuth 2.1 Card (Local + Remote OAuth, P2-02 no signingInUrl in snapshot, P1-06 honest mode note) */}
        {showOAuthCard && oauth && (
          <section
            className="space-y-3 rounded-[11px] border p-3.5 text-[12.5px]"
            style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--text-primary)' }}>
                {oauthState === 'refreshing' ? (
                  <Loader2 size={13.5} className="animate-spin" style={{ color: 'var(--warning)' }} />
                ) : (
                  <Globe size={13.5} style={{ color: 'var(--text-secondary)' }} />
                )}
                <span>
                  {oauthState === 'signing_in'
                    ? t('正在等待浏览器完成授权…', 'Waiting for browser authorization…')
                    : oauthState === 'refreshing'
                      ? t('正在刷新 OAuth 令牌…', 'Refreshing OAuth token…')
                      : oauthState === 'connected'
                        ? t('已通过 OAuth 2.1 授权', 'Authorized via OAuth 2.1')
                        : oauthState === 'expired'
                          ? t('OAuth 授权已过期', 'OAuth Token Expired')
                          : t('OAuth 2.1 账号授权', 'OAuth 2.1 Authorization')}
                </span>
              </div>
              <p className="mt-1 text-[11.5px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                {oauthState === 'connected'
                  ? isRemoteHost
                    ? t('令牌保存在目标主机 0600 私有目录，下方勾选的智能体均可直接调用。', 'Tokens are stored on the target host (mode 0600) and shared with selected agents.')
                    : t('令牌保存在本机 0600 私有目录，下方勾选的智能体均可直接调用。', 'Tokens are stored locally (mode 0600) and shared with selected agents.')
                  : isRemoteHost
                    ? t('将通过本机浏览器为当前远程主机代办 OAuth 授权，令牌仅加密保存在目标主机。', 'Authorizes via this browser while saving OAuth tokens strictly on the target host.')
                    : t('在浏览器中登录官方账号，一次授权后全智能体均可共享调用。', 'Sign in via browser once; all selected agents share the authorized connection.')}
              </p>
              {item.owner === 'agent' && item.policy.mode === 'follow_native' && oauthState === 'connected' && (
                <p className="mt-1 text-[11px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                  {t(
                    '当前为「跟随原生」模式：原 Agent 沿用其原生配置，其他勾选智能体将通过此 OAuth 授权经由 McpHub 调用。',
                    'In Follow Native mode, the native agent uses its own config while shared agents use this OAuth session via McpHub.',
                  )}
                </p>
              )}
            </div>

            {oauthState === 'signing_in' ? (
              <div className="flex flex-wrap items-center gap-2">
                {onReopenOAuthUrl && (
                  <button
                    type="button"
                    disabled={oauthBusy}
                    onClick={() => void onReopenOAuthUrl(item.id)}
                    className="hs-btn-surface inline-flex h-8 items-center gap-1.5 px-3 text-[12px]"
                  >
                    <ExternalLink size={12} />
                    <span>{t('重新打开授权页', 'Re-open browser')}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={oauthBusy}
                  onClick={() => void onCancelOAuth(item.id, oauth.flowId)}
                  className="hs-btn-ghost !h-8 !px-3 text-[12px]"
                >
                  {t('取消授权', 'Cancel')}
                </button>
              </div>
            ) : oauthState === 'connected' ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={oauthBusy}
                  onClick={() => void onStartOAuth(item.id, { force: true, expectedRevision: rev })}
                  className="hs-btn-surface inline-flex h-8 items-center gap-1.5 px-3 text-[12px]"
                >
                  {oauthBusy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                  <span>{t('重新授权', 'Re-authenticate')}</span>
                </button>
                <button
                  type="button"
                  disabled={oauthBusy}
                  onClick={() => void onSignOutOAuth(item.id, rev)}
                  className="hs-btn-ghost inline-flex !h-8 items-center gap-1.5 !px-3 text-[12px]"
                >
                  <LogOut size={12} />
                  <span>{t('断开授权', 'Disconnect')}</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={oauthBusy || oauthState === 'refreshing'}
                    onClick={() => void onStartOAuth(item.id, { expectedRevision: rev })}
                    className="hs-btn-primary inline-flex h-8 items-center gap-1.5 !px-3.5 text-[12px]"
                  >
                    {oauthBusy ? <Loader2 size={12.5} className="animate-spin" /> : <ExternalLink size={12.5} />}
                    <span>
                      {isRemoteHost ? t('代办浏览器授权', 'Authorize for host') : t('浏览器授权登录', 'Sign in with OAuth')}
                    </span>
                  </button>
                  {item.docsUrl && (
                    <button
                      type="button"
                      onClick={() => openExternalUrl(item.docsUrl!)}
                      className="hs-btn-ghost inline-flex !h-8 items-center gap-1 !px-2.5 text-[12px]"
                    >
                      <span>{t('官方指引', 'Guide')}</span>
                      <ExternalLink size={11} />
                    </button>
                  )}
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => setCustomOAuthOpen((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium transition hover:opacity-80"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    <ChevronRight
                      size={12.5}
                      className="transition-transform duration-150"
                      style={{ transform: customOAuthOpen ? 'rotate(90deg)' : undefined }}
                    />
                    <span>
                      {oauth.hasCustomClient
                        ? t('已配置自定义 OAuth Client（修改）', 'Custom OAuth client configured (edit)')
                        : t('自定义 OAuth Client（可选，适用于企业应用）', 'Custom OAuth client (optional)')}
                    </span>
                  </button>

                  {customOAuthOpen && (
                    <div className="mt-2 space-y-2">
                      <input
                        value={oauthClientId}
                        onChange={(e) => setOauthClientId(e.target.value)}
                        placeholder="Client ID"
                        className="hs-input font-mono-code h-8 w-full px-2.5 text-[11.5px]"
                        style={{ background: 'var(--bg-surface)' }}
                      />
                      <input
                        type="password"
                        value={oauthClientSecret}
                        onChange={(e) => setOauthClientSecret(e.target.value)}
                        placeholder={t('Client Secret（公开客户端可留空）', 'Client Secret (optional for public clients)')}
                        className="hs-input font-mono-code h-8 w-full px-2.5 text-[11.5px]"
                        style={{ background: 'var(--bg-surface)' }}
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={oauthBusy || !oauthClientId.trim()}
                          onClick={() =>
                            void onStartOAuth(item.id, {
                              clientId: oauthClientId.trim(),
                              clientSecret: oauthClientSecret.trim() || undefined,
                              force: true,
                              expectedRevision: rev,
                            })
                          }
                          className="hs-btn-surface h-7.5 px-3 text-[11.5px]"
                        >
                          {t('保存并授权登录', 'Save & Sign in')}
                        </button>
                        {oauth.hasCustomClient && (
                          <button
                            type="button"
                            disabled={oauthBusy}
                            onClick={() => void onStartOAuth(item.id, { clearCustomClient: true, force: true, expectedRevision: rev })}
                            className="hs-btn-ghost !h-7.5 !px-2.5 text-[11.5px]"
                          >
                            {t('恢复自动注册', 'Reset to Auto')}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Diagnostics Warning Banner (only for genuine issues) */}
        {(item.missingTarget || (item.health.error && item.health.status !== 'needs_auth') || hasUnsuppressible) && (
          <div
            className="flex items-start justify-between gap-2.5 rounded-[10px] border px-3.5 py-2.5 text-[12px]"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--warning-tint)',
              color: 'var(--warning)',
            }}
          >
            <div className="flex items-start gap-2">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <div className="space-y-1">
                {item.missingTarget && (
                  <div>{t('本地可执行程序或脚本路径不存在，请检查原始配置。', 'Local executable or script path does not exist on this host.')}</div>
                )}
                {item.health.error && item.health.status !== 'needs_auth' && <div>{item.health.error}</div>}
                {hasUnsuppressible && (
                  <div>
                    {t(
                      '已停止 hsocial 注入；原生直连型 Agent 仍可能读取其自身配置文件。',
                      'hsocial injection is off, though native agents may still read their own config file.',
                    )}
                  </div>
                )}
              </div>
            </div>
            {item.actions.canCheck && (
              <button
                type="button"
                disabled={checking}
                onClick={() => void onCheck(item.id)}
                className="hs-btn-surface shrink-0 !h-6.5 px-2 text-[11px]"
              >
                {checking ? t('检测中…', 'Checking…') : t('重试', 'Retry')}
              </button>
            )}
          </div>
        )}

        {/* Section 1: Direct Visual Agent Sharing Matrix */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('共享给智能体', 'Shared with Agents')}
            </h4>
            <div className="flex items-center gap-1.5 text-[11.5px]">
              <button
                type="button"
                disabled={busy || !item.actions.canEditPolicy || effectiveAgents.isAll}
                onClick={() =>
                  void onUpdatePolicy(item.id, computeAgentPickerPatch(item, allAgentIds, { type: 'all' }), rev)
                }
                className="transition hover:underline disabled:opacity-40"
                style={{ color: 'var(--text-secondary)' }}
              >
                {t('全选', 'All')}
              </button>
              <span style={{ color: 'var(--border-strong)' }}>·</span>
              <button
                type="button"
                disabled={busy || !item.actions.canEditPolicy || item.policy.agents.mode === 'none'}
                onClick={() =>
                  void onUpdatePolicy(item.id, computeAgentPickerPatch(item, allAgentIds, { type: 'none' }), rev)
                }
                className="transition hover:underline disabled:opacity-40"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {t('清空', 'None')}
              </button>
            </div>
          </div>

          <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
            {item.owner === 'agent'
              ? t(
                  '打开任意其他智能体的开关，即可通过 hsocial MCP Hub 共享此服务，不会改写原配置文件。',
                  'Toggle any agent below to share this server via hsocial Hub without modifying native config files.',
                )
              : t(
                  '勾选的智能体在 hsocial 会话中可直接调用此 MCP 服务。',
                  'Enabled agents automatically receive this MCP server in hsocial sessions.',
                )}
          </p>

          <div
            className="divide-y overflow-hidden rounded-[11px] border"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            {visibleAgents.length === 0 ? (
              <div className="px-3.5 py-3 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                {t('当前主机暂未检测到已安装的智能体。', 'No installed agents detected on this host.')}
              </div>
            ) : (
              visibleAgents.map((ag) => {
                const cap = capMap.get(ag.id)
                const binding = bindingMap.get(ag.id)
                const unsupported = cap?.supportsSessionMcp === false || binding?.mode === 'unsupported'
                const isNative = nativeIds.has(ag.id)
                const selected = !unsupported && (effectiveAgents.isAll || effectiveAgents.agentIds.includes(ag.id))
                const stateHint = unsupported
                  ? t('不支持注入', 'Unsupported')
                  : isNative
                    ? t('原装来源', 'Native')
                    : selected
                      ? t('已共享', 'Shared')
                      : t('未共享', 'Not shared')

                return (
                  <div
                    key={ag.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <AgentMark agentId={ag.id} size={15} />
                      <span
                        className="truncate text-[12.5px] font-medium"
                        style={{ color: unsupported ? 'var(--text-disabled)' : 'var(--text-primary)' }}
                      >
                        {ag.name}
                      </span>
                      <span
                        className="shrink-0 text-[11px]"
                        style={{
                          color: isNative
                            ? 'var(--text-secondary)'
                            : selected
                              ? 'var(--success)'
                              : 'var(--text-tertiary)',
                        }}
                      >
                        {stateHint}
                      </span>
                    </div>

                    <McpInkSwitch
                      size="sm"
                      checked={selected}
                      disabled={busy || unsupported || !item.actions.canEditPolicy}
                      ariaLabel={`${item.name} · ${ag.name}`}
                      onToggle={() =>
                        void onUpdatePolicy(
                          item.id,
                          computeAgentPickerPatch(item, allAgentIds, { type: 'toggle', agentId: ag.id }),
                          rev,
                        )
                      }
                    />
                  </div>
                )
              })
            )}
          </div>

          {/* Project Scope Compact Row */}
          {projects.length > 0 && (
            <div
              className="flex items-center justify-between gap-3 rounded-[10px] border px-3.5 py-2"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center gap-2 text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                <FolderGit2 size={14} style={{ color: 'var(--text-tertiary)' }} />
                <span>{t('项目范围', 'Projects')}</span>
              </div>

              <McpProjectDropdown
                label={projectDropdownLabel}
                isAll={item.policy.projects.mode === 'all'}
                isNone={item.policy.projects.mode === 'none'}
                disabled={busy || !item.actions.canEditPolicy}
                options={projects.map((pr) => ({
                  id: pr.id,
                  name: pr.name,
                  selected: isScopeIdIncluded(item.policy.projects, pr.id),
                }))}
                onSelectAll={() => applyProjectsScope({ mode: 'all' })}
                onSelectNone={() => applyProjectsScope({ mode: 'none' })}
                onToggleProject={(projectId) =>
                  applyProjectsScope(toggleScopeId(item.policy.projects, allProjectIds, projectId))
                }
              />
            </div>
          )}
        </section>

        {/* Section 2: Credentials, Env Vars & HTTP Headers (P1-11) */}
        {item.actions.canEditCredentials &&
          (hasAnyCredentialRow || item.authMode === 'api_key' || item.transport === 'stdio' || item.transport === 'http') && (
            <section ref={credentialsRef} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <h4 className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {item.transport === 'http'
                      ? t('请求头与凭证', 'Headers & Credentials')
                      : t('密钥与环境变量', 'Credentials & Env Vars')}
                  </h4>
                  {item.credentials.missingKeys.length > 0 && (
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                      style={{ background: 'var(--warning-tint)', color: 'var(--warning)' }}
                    >
                      <KeyRound size={10} />
                      <span>{t(`缺 ${item.credentials.missingKeys.length} 项`, `${item.credentials.missingKeys.length} missing`)}</span>
                    </span>
                  )}
                </div>
                {item.keyUrl ? (
                  <button
                    type="button"
                    onClick={() => openExternalUrl(item.keyUrl!)}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium underline"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <span>{t('获取 Key', 'Get key')}</span>
                    <ExternalLink size={10.5} />
                  </button>
                ) : (
                  <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    {isRemoteHost ? t('目标主机 0600 存储', 'Target host 0600') : t('本机 0600 存储', 'Local mode 0600')}
                  </span>
                )}
              </div>

              <div
                className="space-y-2.5 rounded-[11px] border p-3.5"
                style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              >
                {editableHeaderKeys.map((k) => {
                  const draftKey = `headers:${k}`
                  const missing = item.credentials.missingKeys.includes(k)
                  return (
                    <div key={draftKey} className="flex items-end gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="mb-1 flex items-center justify-between text-[11px]">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="font-mono-code truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                              {k}
                            </span>
                            <span
                              className="shrink-0 rounded px-1 py-0.2 text-[9.5px] uppercase"
                              style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                            >
                              Header
                            </span>
                          </span>
                          <span style={{ color: missing ? 'var(--warning)' : 'var(--success)' }}>
                            {missing ? t('待填写', 'Missing') : t('已保存', 'Saved')}
                          </span>
                        </div>
                        <input
                          type="password"
                          value={secretDrafts[draftKey] || ''}
                          onChange={(e) => setSecretDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && (secretDrafts[draftKey] || '').trim()) {
                              e.preventDefault()
                              void handleSaveOneSecret(k, secretDrafts[draftKey] || '', 'headers')
                            }
                          }}
                          placeholder={
                            k.toLowerCase() === 'authorization'
                              ? t('输入新值覆盖，如 Bearer sk-...', 'Enter new value, e.g. Bearer sk-...')
                              : t('输入新请求头值覆盖', 'Enter new header value')
                          }
                          className="hs-input font-mono-code h-8 w-full px-2.5 text-[11.5px]"
                          style={{ background: 'var(--bg-surface)' }}
                        />
                      </div>
                      <button
                        type="button"
                        disabled={savingSecretKey === draftKey || !(secretDrafts[draftKey] || '').trim()}
                        onClick={() => void handleSaveOneSecret(k, secretDrafts[draftKey] || '', 'headers')}
                        className="hs-btn-surface h-8 shrink-0 px-2.5 text-[11.5px]"
                      >
                        {savingSecretKey === draftKey ? <Loader2 size={12} className="animate-spin" /> : t('保存', 'Save')}
                      </button>
                    </div>
                  )
                })}

                {editableEnvKeys.map((k) => {
                  const draftKey = `env:${k}`
                  const missing = item.credentials.missingKeys.includes(k)
                  return (
                    <div key={draftKey} className="flex items-end gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="mb-1 flex items-center justify-between text-[11px]">
                          <span className="font-mono-code truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                            {k}
                          </span>
                          <span style={{ color: missing ? 'var(--warning)' : 'var(--success)' }}>
                            {missing ? t('待填写', 'Missing') : t('已保存', 'Saved')}
                          </span>
                        </div>
                        <input
                          type={k === 'ALLOWED_DIR' ? 'text' : 'password'}
                          value={secretDrafts[draftKey] || ''}
                          onChange={(e) => setSecretDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && (secretDrafts[draftKey] || '').trim()) {
                              e.preventDefault()
                              void handleSaveOneSecret(k, secretDrafts[draftKey] || '', 'env')
                            }
                          }}
                          placeholder={
                            k === 'ALLOWED_DIR'
                              ? t('绝对目录路径（不可为磁盘根目录）', 'Absolute folder path (no root dir)')
                              : missing
                                ? t('粘贴密钥或 ${ENV_VAR}', 'Paste secret or ${ENV_VAR}')
                                : t('输入新值覆盖', 'Enter new value')
                          }
                          className="hs-input font-mono-code h-8 w-full px-2.5 text-[11.5px]"
                          style={{ background: 'var(--bg-surface)' }}
                        />
                      </div>
                      <button
                        type="button"
                        disabled={savingSecretKey === draftKey || !(secretDrafts[draftKey] || '').trim()}
                        onClick={() => void handleSaveOneSecret(k, secretDrafts[draftKey] || '', 'env')}
                        className="hs-btn-surface h-8 shrink-0 px-2.5 text-[11.5px]"
                      >
                        {savingSecretKey === draftKey ? <Loader2 size={12} className="animate-spin" /> : t('保存', 'Save')}
                      </button>
                    </div>
                  )
                })}

                <div
                  className={`flex items-center gap-1.5 ${hasAnyCredentialRow ? 'border-t pt-2.5' : ''}`}
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {item.transport === 'http' && (
                    <select
                      aria-label={t('凭证类型', 'Credential target')}
                      value={newSecretTarget}
                      onChange={(e) => setNewSecretTarget(e.target.value as 'env' | 'headers')}
                      className="hs-input h-7.5 w-[74px] shrink-0 px-1.5 text-[11px]"
                      style={{ background: 'var(--bg-surface)' }}
                    >
                      <option value="headers">Header</option>
                      <option value="env">Env</option>
                    </select>
                  )}
                  <input
                    value={newSecretKey}
                    onChange={(e) => setNewSecretKey(e.target.value)}
                    placeholder={newSecretTarget === 'headers' ? 'Authorization' : 'ENV_KEY'}
                    className="hs-input font-mono-code h-7.5 w-[108px] px-2 text-[11px]"
                    style={{ background: 'var(--bg-surface)' }}
                  />
                  <input
                    type="password"
                    value={newSecretVal}
                    onChange={(e) => setNewSecretVal(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newSecretKey.trim() && newSecretVal.trim()) {
                        e.preventDefault()
                        void handleSaveOneSecret(newSecretKey, newSecretVal, newSecretTarget)
                      }
                    }}
                    placeholder={newSecretTarget === 'headers' ? 'Bearer ...' : t('值或 ${ENV_VAR}', 'Value')}
                    className="hs-input font-mono-code h-7.5 flex-1 px-2 text-[11px]"
                    style={{ background: 'var(--bg-surface)' }}
                  />
                  <button
                    type="button"
                    disabled={
                      savingSecretKey === `${newSecretTarget}:${newSecretKey.trim()}` ||
                      !newSecretKey.trim() ||
                      !newSecretVal.trim()
                    }
                    onClick={() => void handleSaveOneSecret(newSecretKey, newSecretVal, newSecretTarget)}
                    className="hs-btn-ghost !h-7.5 shrink-0 !px-2.5 text-[11.5px]"
                  >
                    {t('新增', 'Add')}
                  </button>
                </div>
              </div>
            </section>
          )}

        {/* Section 3: Tool Permissions */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h4 className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('工具权限', 'Tools')}
              </h4>
              {item.health.tools.length > 0 && (
                <>
                  <span className="tabular text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    {activeToolCount}/{item.health.tools.length}
                  </span>
                  {item.actions.canEditPolicy && (
                    <span className="flex items-center gap-1 text-[11px]">
                      <button
                        type="button"
                        disabled={busy || disabledToolsSet.size === 0}
                        onClick={() => void onUpdatePolicy(item.id, { disabledTools: [] }, rev)}
                        className="transition hover:underline disabled:opacity-40"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {t('全开', 'All on')}
                      </button>
                      <span style={{ color: 'var(--border-strong)' }}>·</span>
                      <button
                        type="button"
                        disabled={busy || activeToolCount === 0}
                        onClick={() =>
                          void onUpdatePolicy(
                            item.id,
                            { disabledTools: item.health.tools.map((tool) => tool.name) },
                            rev,
                          )
                        }
                        className="transition hover:underline disabled:opacity-40"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        {t('全关', 'All off')}
                      </button>
                    </span>
                  )}
                </>
              )}
            </div>

            {item.actions.canCheck && (
              <button
                type="button"
                disabled={checking}
                onClick={() => void onCheck(item.id)}
                className="hs-btn-surface flex h-7 items-center gap-1.5 px-2.5 text-[11.5px]"
              >
                {checking && <Loader2 size={11.5} className="animate-spin" />}
                <span>{item.health.tools.length > 0 ? t('重新检测', 'Re-check') : t('检测工具', 'Check tools')}</span>
              </button>
            )}
          </div>

          {item.health.tools.length > 6 && (
            <div className="relative">
              <Search
                size={12.5}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
                style={{ color: 'var(--text-tertiary)' }}
              />
              <input
                value={toolQuery}
                onChange={(e) => setToolQuery(e.target.value)}
                placeholder={t('筛选工具名称…', 'Filter tools…')}
                className="hs-input h-7.5 w-full pr-2.5 pl-7.5 text-[11.5px]"
              />
            </div>
          )}

          {item.health.tools.length === 0 ? (
            <div
              className="rounded-[11px] border px-3.5 py-5 text-center text-[12px]"
              style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
            >
              {item.actions.canCheck
                ? t('点击「检测工具」拉取工具列表，可按需关闭单个工具以节省上下文。', 'Click "Check tools" to inspect and toggle individual tools.')
                : t('当前服务暂不支持手动探测工具列表。', 'Tool probing is unavailable for this server.')}
            </div>
          ) : (
            <div
              className="max-h-[300px] divide-y overflow-y-auto rounded-[11px] border"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              {filteredTools.map((tool) => {
                const on = !disabledToolsSet.has(tool.name)
                return (
                  <div
                    key={tool.name}
                    className="flex items-center justify-between gap-2.5 px-3.5 py-2.5"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        className="font-mono-code truncate text-[12px] font-medium"
                        style={{ color: on ? 'var(--text-primary)' : 'var(--text-tertiary)' }}
                        title={tool.name}
                      >
                        {tool.name}
                      </div>
                      {tool.description && (
                        <div
                          className="mt-0.5 truncate text-[11px]"
                          style={{ color: 'var(--text-tertiary)' }}
                          title={tool.description}
                        >
                          {tool.description}
                        </div>
                      )}
                    </div>
                    <McpInkSwitch
                      size="sm"
                      checked={on}
                      disabled={busy || !item.actions.canEditPolicy}
                      ariaLabel={tool.name}
                      onToggle={() => {
                        const next = new Set(disabledToolsSet)
                        if (on) next.add(tool.name)
                        else next.delete(tool.name)
                        void onUpdatePolicy(item.id, { disabledTools: [...next] }, rev)
                      }}
                    />
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {/* Section 4: Collapsed Advanced Settings & Diagnostics */}
        <div
          ref={advancedRef}
          className="overflow-hidden rounded-[11px] border"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-1.5 text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
              <ChevronRight
                size={13.5}
                className="transition-transform duration-150"
                style={{
                  color: 'var(--text-tertiary)',
                  transform: advancedOpen ? 'rotate(90deg)' : undefined,
                }}
              />
              <span>{t('高级设置与来源', 'Advanced & Sources')}</span>
            </span>
            <span className="font-mono-code text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
              {formatAuthModeLabel(item.authMode, item.transport, isEn)}
            </span>
          </button>

          {advancedOpen && (
            <div className="space-y-4 border-t px-3.5 py-3.5 text-[12px]" style={{ borderColor: 'var(--border-subtle)' }}>
              {item.owner === 'agent' && (
                <div className="space-y-1.5">
                  <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {t('原 Agent 运行模式', 'Native Agent Mode')}
                  </div>
                  <div
                    className="grid grid-cols-2 rounded-[8px] border p-0.5 text-[11.5px]"
                    style={{ background: 'var(--segment-track)', borderColor: 'var(--segment-track-border)' }}
                  >
                    {([
                      { id: 'follow_native', label: t('跟随原生', 'Follow Native') },
                      { id: 'managed', label: t('hsocial 托管', 'Managed') },
                    ] as const).map((opt) => {
                      const active = item.policy.mode === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={busy}
                          onClick={() => void onUpdatePolicy(item.id, { mode: opt.id }, rev)}
                          className="rounded-[6px] py-1 font-medium transition"
                          style={{
                            background: active ? 'var(--segment-thumb)' : 'transparent',
                            color: active ? 'var(--segment-text-active)' : 'var(--segment-text)',
                            boxShadow: active ? 'var(--segment-thumb-shadow)' : undefined,
                          }}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {item.transport !== 'builtin' && (
                <div className="space-y-1.5">
                  <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {t('进程与连接隔离', 'Process Isolation')}
                  </div>
                  <div
                    className="grid grid-cols-3 rounded-[8px] border p-0.5 text-[11.5px]"
                    style={{ background: 'var(--segment-track)', borderColor: 'var(--segment-track-border)' }}
                  >
                    {([
                      { id: 'session', label: t('会话隔离', 'Session') },
                      { id: 'project', label: t('项目隔离', 'Project') },
                      { id: 'shared', label: t('跨会话复用', 'Shared') },
                    ] as const).map((opt) => {
                      const active = item.policy.isolation === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={busy}
                          onClick={() => void onUpdatePolicy(item.id, { isolation: opt.id }, rev)}
                          className="rounded-[6px] py-1 font-medium transition"
                          style={{
                            background: active ? 'var(--segment-thumb)' : 'transparent',
                            color: active ? 'var(--segment-text-active)' : 'var(--segment-text)',
                            boxShadow: active ? 'var(--segment-thumb-shadow)' : undefined,
                          }}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Sources */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {t(`配置来源 (${item.sources.length})`, `Sources (${item.sources.length})`)}
                  </span>
                  {item.displayTarget && !isRemoteHost && (
                    <span className="font-mono-code max-w-[180px] truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                      {item.displayTarget}
                    </span>
                  )}
                </div>
                <div className="space-y-1.5">
                  {item.sources.map((src) => {
                    const isPreferred = item.policy.preferredSourceId
                      ? item.policy.preferredSourceId === src.id
                      : presentSources[0]?.id === src.id
                    return (
                      <div
                        key={src.id}
                        className="flex items-center justify-between gap-2 rounded-[8px] border px-2.5 py-2"
                        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {src.agentId ? <AgentMark agentId={src.agentId} size={13.5} /> : <Blocks size={12.5} style={{ color: 'var(--text-secondary)' }} />}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                                {src.agentId ? formatMcpAgentName(src.agentId, src.agentName) : src.label}
                              </span>
                              <span className="font-mono-code rounded px-1 py-0.2 text-[10px]" style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}>
                                {src.nativeName}
                              </span>
                            </div>
                            <div className="font-mono-code truncate text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                              {src.label}
                            </div>
                          </div>
                        </div>
                        {presentSources.length > 1 && src.status === 'present' && item.owner === 'agent' ? (
                          <button
                            type="button"
                            disabled={busy || isPreferred}
                            onClick={() => void onUpdatePolicy(item.id, { preferredSourceId: src.id }, rev)}
                            className="hs-btn-surface shrink-0 !h-6 px-2 text-[10.5px]"
                          >
                            {isPreferred ? t('主来源', 'Primary') : t('设为首选', 'Use')}
                          </button>
                        ) : isPreferred && presentSources.length > 0 ? (
                          <span className="shrink-0 text-[10.5px]" style={{ color: 'var(--success)' }}>
                            {t('生效中', 'Active')}
                          </span>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
                {!item.actions.canEditCredentials && item.owner === 'agent' && (
                  <p className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    {t(
                      'hsocial 对外部 Agent 配置保持只读引用，不复制外部密钥；如需修改请编辑原配置文件。',
                      'Read-only reference to an external config. Edit secrets in the original config file.',
                    )}
                  </p>
                )}
              </div>

              {/* Diagnostics */}
              <div className="space-y-1.5 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {t('生效诊断', 'Diagnostics')}
                  </span>
                  <span
                    className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                    style={{ background: healthBadge.bg, color: healthBadge.fg }}
                  >
                    {healthBadge.label}
                  </span>
                </div>
                {item.bindings.length > 0 && (
                  <div className="space-y-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    {item.bindings.slice(0, 12).map((b) => {
                      const pill = formatBindingCell(b, item.owner, isEn)
                      return (
                        <div key={b.agentId} className="flex items-center justify-between gap-2">
                          <span className="flex shrink-0 items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
                            <AgentMark agentId={b.agentId} size={12.5} />
                            <span>{formatMcpAgentName(b.agentId, agentNameMap.get(b.agentId))}</span>
                          </span>
                          <span className="truncate text-right" title={pill.title}>
                            {formatReasonCode(b.reasonCode, isEn)}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
