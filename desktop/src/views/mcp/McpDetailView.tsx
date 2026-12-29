import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Blocks,
  ChevronRight,
  Eye,
  EyeOff,
  FolderGit2,
  KeyRound,
  Loader2,
  MoreHorizontal,
  SlidersHorizontal,
  Trash2,
  Users,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AgentMark } from '../../components/AgentMark'
import { useDesktopI18n } from '../../lib/i18n'
import type {
  AcpAgentInfo,
  AgentMcpCapabilities,
  GoogleStatus,
  McpInstanceView,
  McpPolicyPatch,
  McpScope,
  WorkbenchProject,
} from '../../types'
import { McpAgentDropdown, McpInkSwitch, McpProjectDropdown } from './mcp-controls'
import {
  computeAgentPickerPatch,
  formatBindingCell,
  formatItemSubtitle,
  formatMcpAgentName,
  formatMcpHealthBadge,
  formatReasonCode,
  formatQuietRowStatus,
  formatScopeSummary,
  getEffectiveAgentInfo,
  getNativeSourceAgentIds,
  isScopeIdIncluded,
  mcpBrandVisual,
  toggleScopeId,
} from './mcp-helpers'

interface McpDetailViewProps {
  item: McpInstanceView
  agents: AcpAgentInfo[]
  agentCapabilities: AgentMcpCapabilities[]
  projects: Array<Pick<WorkbenchProject, 'id' | 'name'>>
  google: GoogleStatus | null
  isRemoteHost: boolean
  busy: boolean
  checking: boolean
  onBack: () => void
  onUpdatePolicy: (instanceId: string, patch: McpPolicyPatch, expectedRevision: number) => Promise<void>
  onSetEnabled: (instanceId: string, enabled: boolean, expectedRevision: number) => Promise<void>
  onSetSecret: (
    instanceId: string,
    key: string,
    value: string,
    target: 'env' | 'headers',
    expectedRevision: number,
  ) => Promise<void>
  onCheck: (instanceId: string) => Promise<void>
  onForget: (instanceId: string, expectedRevision: number) => Promise<void>
  onUnhide: (instanceId: string, expectedRevision: number) => Promise<void>
  onRemove: (item: McpInstanceView) => Promise<void>
  onGoogleSignIn: () => Promise<void>
  onGoogleSignOut: () => Promise<void>
  onOpenRuntime?: () => void
  onManageApp?: (pluginId: string) => void
}

export function McpDetailView({
  item,
  agents,
  agentCapabilities,
  projects,
  google,
  isRemoteHost,
  busy,
  checking,
  onBack,
  onUpdatePolicy,
  onSetEnabled,
  onSetSecret,
  onCheck,
  onForget,
  onUnhide,
  onRemove,
  onGoogleSignIn,
  onGoogleSignOut,
  onOpenRuntime,
  onManageApp,
}: McpDetailViewProps) {
  const { t, isEn } = useDesktopI18n()
  const [menuOpen, setMenuOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({})
  const [newSecretKey, setNewSecretKey] = useState('')
  const [newSecretVal, setNewSecretVal] = useState('')
  const [savingSecretKey, setSavingSecretKey] = useState<string | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const advancedRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setSecretDrafts({})
    setNewSecretKey('')
    setNewSecretVal('')
    setSavingSecretKey(null)
    setMenuOpen(false)
    setAdvancedOpen(false)
  }, [item.id])

  useEffect(() => {
    if (!menuOpen) return
    const handlePointer = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        setMenuOpen(false)
      }
    }
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', handlePointer)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('keydown', handleKey)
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
  const editableSecretKeys = useMemo(
    () => [...new Set([...item.credentials.envKeys, ...item.credentials.missingKeys])],
    [item.credentials.envKeys, item.credentials.missingKeys],
  )

  const vis = mcpBrandVisual(item.catalogId || item.id, item.name)
  const status = formatQuietRowStatus(item, item.id === 'google' ? google : null, isEn)
  const healthBadge = formatMcpHealthBadge(item, isEn)
  const subtitle = formatItemSubtitle(item, isEn)
  const rev = item.policy.revision
  const enabled = item.policy.mode !== 'disabled'
  const presentSources = item.sources.filter((s) => s.status === 'present')
  const disabledToolsSet = new Set(item.policy.disabledTools)
  const activeToolCount = Math.max(0, item.health.tools.length - disabledToolsSet.size)
  const hasUnsuppressible = item.bindings.some((b) => b.reasonCode === 'cannot_suppress')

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

  const handleSaveOneSecret = async (key: string, val: string) => {
    const k = key.trim()
    const v = val.trim()
    if (!k || !v) return
    setSavingSecretKey(k)
    try {
      await onSetSecret(item.id, k, v, 'env', rev)
      setSecretDrafts((prev) => ({ ...prev, [k]: '' }))
      if (k === newSecretKey.trim()) {
        setNewSecretKey('')
        setNewSecretVal('')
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
    <div className="mx-auto max-w-[820px] space-y-6 pb-8">
      {/* Back breadcrumb */}
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-[13px] font-medium transition hover:opacity-75"
        style={{ color: 'var(--text-tertiary)' }}
      >
        <ArrowLeft size={14} />
        <span>MCP</span>
      </button>

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <div
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[11px] text-[14px] font-bold"
            style={{ background: vis.bg, color: vis.fg }}
          >
            {vis.glyph}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-[21px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              {item.name}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
              <span>{subtitle}</span>
              <span>·</span>
              <span className="font-mono-code text-[12px]">{item.transport}</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1.5" style={{ color: status.tone === 'off' ? 'var(--text-tertiary)' : 'var(--text-secondary)' }}>
                <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: statusDotColor }} />
                <span>{status.label}</span>
              </span>
            </div>
          </div>
        </div>

        {/* Right Primary Controls: Ink Switch + ··· Menu */}
        <div className="flex shrink-0 items-center gap-2.5 pt-1">
          <McpInkSwitch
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
              className="hs-btn-surface flex h-8 w-8 items-center justify-center"
            >
              <MoreHorizontal size={15} />
            </button>

            {menuOpen && (
              <div
                role="menu"
                className="absolute top-full right-0 z-40 mt-1.5 min-w-[176px] overflow-hidden rounded-[11px] border p-1"
                style={{
                  background: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  boxShadow: 'var(--picker-shadow)',
                }}
              >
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
                    <span>{t('检查连接', 'Check connection')}</span>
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
                    <Blocks size={13.5} style={{ color: 'var(--fox)' }} />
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
        </div>
      </div>

      {item.description && (
        <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          {item.description}
        </p>
      )}

      {/* Google Built-in Connector Account Bar */}
      {item.id === 'google' && !isRemoteHost && google && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border px-4 py-3 text-[12.5px]"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
              {google.connected
                ? t(`已连接 Google 账号：${google.email || ''}`, `Connected to Google: ${google.email || ''}`)
                : google.expired
                  ? t('Google 登录授权已过期，请重新连接', 'Google authorization expired — please reconnect')
                  : t('尚未登录 Google 账号', 'Not signed in to Google')}
            </div>
            <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              {t('覆盖 Gmail、Google 日历、云端硬盘、文档与表格', 'Covers Gmail, Calendar, Drive, Docs, and Sheets')}
            </div>
          </div>
          {google.connected ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onGoogleSignOut()}
              className="hs-btn-ghost !h-8 !px-3 text-[12px]"
            >
              {t('退出登录', 'Sign out')}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !google.available}
              onClick={() => void onGoogleSignIn()}
              className="hs-btn-primary !h-8 !px-3.5 text-[12px]"
            >
              {t('连接 Google 账号', 'Connect Google')}
            </button>
          )}
        </div>
      )}

      {/* Actionable Diagnostics Banner (only when genuinely needed) */}
      {(item.missingTarget || item.health.error || hasUnsuppressible) && (
        <div
          className="flex items-start justify-between gap-3 rounded-[12px] border px-4 py-3 text-[12.5px]"
          style={{
            borderColor: 'var(--border-subtle)',
            background: 'var(--warning-tint)',
            color: 'var(--warning)',
          }}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" />
            <div className="space-y-1">
              {item.missingTarget && (
                <div>{t('本地可执行程序或脚本路径不存在，请检查原始配置。', 'Local executable or script path does not exist on this host.')}</div>
              )}
              {item.health.error && <div>{item.health.error}</div>}
              {hasUnsuppressible && (
                <div>
                  {t(
                    '已停止 hsocial 注入；部分原生直连型 Agent 在启动时仍会读取其自身配置文件。',
                    'hsocial injection is stopped, though native agents may still load their own config file on startup.',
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
              className="hs-btn-surface shrink-0 !h-7 px-2.5 text-[11.5px]"
            >
              {checking ? t('检测中…', 'Checking…') : t('重试', 'Retry')}
            </button>
          )}
        </div>
      )}

      {/* Section 1: Who Can Use (Kettu 2-row hairline tray) */}
      <section className="space-y-2.5">
        <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
          {t('谁可以使用', 'Who can use it')}
        </h3>
        <div
          className="divide-y rounded-[12px] border"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          {/* Agents Row */}
          <div className="flex items-center justify-between gap-3 px-4 py-3" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center gap-2.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
              <Users size={15} style={{ color: 'var(--text-tertiary)' }} />
              <span>{t('智能体', 'Agents')}</span>
            </div>

            <McpAgentDropdown
              label={effectiveAgents.label}
              isAll={effectiveAgents.isAll}
              isNone={item.policy.agents.mode === 'none'}
              disabled={busy || !item.actions.canEditPolicy}
              options={visibleAgents.map((ag) => {
                const cap = capMap.get(ag.id)
                const binding = bindingMap.get(ag.id)
                const unsupported = cap?.supportsSessionMcp === false || binding?.mode === 'unsupported'
                const selected = effectiveAgents.isAll || effectiveAgents.agentIds.includes(ag.id)
                return {
                  id: ag.id,
                  name: ag.name,
                  isNative: nativeIds.has(ag.id),
                  unsupported,
                  selected,
                }
              })}
              onSelectAll={() =>
                void onUpdatePolicy(item.id, computeAgentPickerPatch(item, allAgentIds, { type: 'all' }), rev)
              }
              onSelectNone={() =>
                void onUpdatePolicy(item.id, computeAgentPickerPatch(item, allAgentIds, { type: 'none' }), rev)
              }
              onToggleAgent={(agentId) =>
                void onUpdatePolicy(
                  item.id,
                  computeAgentPickerPatch(item, allAgentIds, { type: 'toggle', agentId }),
                  rev,
                )
              }
            />
          </div>

          {/* Projects Row */}
          {projects.length > 0 && (
            <div className="flex items-center justify-between gap-3 px-4 py-3" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center gap-2.5 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                <FolderGit2 size={15} style={{ color: 'var(--text-tertiary)' }} />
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
        </div>
      </section>

      {/* Section 2: Credentials (only shown directly for hsocial-owned editable configs) */}
      {item.actions.canEditCredentials && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('密钥与环境变量', 'Credentials & Env Vars')}
              </h3>
              {item.credentials.missingKeys.length > 0 && (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                  style={{ background: 'var(--warning-tint)', color: 'var(--warning)' }}
                >
                  <KeyRound size={11} />
                  <span>{t(`缺少 ${item.credentials.missingKeys.length} 项`, `${item.credentials.missingKeys.length} missing`)}</span>
                </span>
              )}
            </div>
            <span className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              {t('仅存于目标主机 0600 私有文件', 'Stored locally (mode 0600)')}
            </span>
          </div>

          <div
            className="space-y-3 rounded-[12px] border p-4"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            {editableSecretKeys.map((k) => {
              const missing = item.credentials.missingKeys.includes(k)
              return (
                <div key={k} className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center justify-between text-[11.5px]">
                      <span className="font-mono-code font-medium" style={{ color: 'var(--text-primary)' }}>
                        {k}
                      </span>
                      <span style={{ color: missing ? 'var(--warning)' : 'var(--success)' }}>
                        {missing ? t('待填写', 'Missing') : t('已保存', 'Saved')}
                      </span>
                    </div>
                    <input
                      type="password"
                      value={secretDrafts[k] || ''}
                      onChange={(e) => setSecretDrafts((prev) => ({ ...prev, [k]: e.target.value }))}
                      placeholder={missing ? t('粘贴密钥或 ${ENV_VAR}', 'Paste secret or ${ENV_VAR}') : t('输入新值覆盖', 'Enter new value to update')}
                      className="hs-input font-mono-code h-8.5 w-full px-2.5 text-[12px]"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={savingSecretKey === k || !(secretDrafts[k] || '').trim()}
                    onClick={() => void handleSaveOneSecret(k, secretDrafts[k] || '')}
                    className="hs-btn-surface h-8.5 shrink-0 px-3 text-[12px]"
                  >
                    {savingSecretKey === k ? <Loader2 size={12.5} className="animate-spin" /> : t('保存', 'Save')}
                  </button>
                </div>
              )
            })}

            <div
              className={`flex items-center gap-2 ${editableSecretKeys.length > 0 ? 'border-t pt-3' : ''}`}
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <input
                value={newSecretKey}
                onChange={(e) => setNewSecretKey(e.target.value)}
                placeholder="ENV_KEY"
                className="hs-input font-mono-code h-8 w-[140px] px-2.5 text-[11.5px]"
              />
              <input
                type="password"
                value={newSecretVal}
                onChange={(e) => setNewSecretVal(e.target.value)}
                placeholder={t('值或 ${ENV_VAR}', 'Value or ${ENV_VAR}')}
                className="hs-input font-mono-code h-8 flex-1 px-2.5 text-[11.5px]"
              />
              <button
                type="button"
                disabled={savingSecretKey === newSecretKey.trim() || !newSecretKey.trim() || !newSecretVal.trim()}
                onClick={() => void handleSaveOneSecret(newSecretKey, newSecretVal)}
                className="hs-btn-ghost !h-8 shrink-0 !px-3 text-[12px]"
              >
                {t('新增', 'Add')}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Section 3: Tool Permissions (2-column hairline card matching v3-detail) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('工具权限', 'Tools')}
            </h3>
            {item.health.tools.length > 0 && (
              <span className="tabular text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
                {t(`${activeToolCount} / ${item.health.tools.length} 已启用`, `${activeToolCount} / ${item.health.tools.length} enabled`)}
              </span>
            )}
          </div>

          {item.actions.canCheck && (
            <button
              type="button"
              disabled={checking}
              onClick={() => void onCheck(item.id)}
              className="hs-btn-surface flex h-7.5 items-center gap-1.5 px-3 text-[12px]"
            >
              {checking && <Loader2 size={12} className="animate-spin" />}
              <span>{item.health.tools.length > 0 ? t('重新检测', 'Re-check') : t('检测工具', 'Check tools')}</span>
            </button>
          )}
        </div>

        {item.health.tools.length === 0 ? (
          <div
            className="rounded-[12px] border px-4 py-6 text-center text-[12.5px]"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
          >
            {item.actions.canCheck
              ? t(
                  '尚未获取工具列表。点击右上角「检测工具」可手动拉取并按需关闭不需要的工具以节省上下文。',
                  'No tool list cached yet. Click "Check tools" to inspect and toggle individual tools.',
                )
              : t('当前服务暂不支持手动探测工具列表。', 'Tool probing is currently unavailable for this server.')}
          </div>
        ) : (
          <div
            className="grid grid-cols-1 overflow-hidden rounded-[12px] border sm:grid-cols-2"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            {item.health.tools.map((tool, index) => {
              const on = !disabledToolsSet.has(tool.name)
              return (
                <div
                  key={tool.name}
                  className={`flex items-center justify-between gap-3 px-4 py-3 ${
                    index > 0 ? 'border-t' : ''
                  } ${index === 1 ? 'sm:border-t-0' : ''} ${index % 2 === 1 ? 'sm:border-l' : ''}`}
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="min-w-0 flex-1">
                    <div
                      className="font-mono-code truncate text-[12.5px] font-semibold"
                      style={{ color: on ? 'var(--text-primary)' : 'var(--text-tertiary)' }}
                      title={tool.name}
                    >
                      {tool.name}
                    </div>
                    {tool.description && (
                      <div
                        className="mt-0.5 truncate text-[11.5px]"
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
        className="overflow-hidden rounded-[12px] border"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-[var(--bg-hover)]"
        >
          <span className="flex items-center gap-2 text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
            <ChevronRight
              size={14}
              className="transition-transform duration-150"
              style={{
                color: 'var(--text-tertiary)',
                transform: advancedOpen ? 'rotate(90deg)' : undefined,
              }}
            />
            <span>{t('高级设置与诊断', 'Advanced Settings & Diagnostics')}</span>
          </span>
          <span className="text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
            {t('运行模式 · 隔离策略 · 来源文件', 'Mode · Isolation · Sources')}
          </span>
        </button>

        {advancedOpen && (
          <div className="space-y-5 border-t px-4 py-4 text-[12.5px]" style={{ borderColor: 'var(--border-subtle)' }}>
            {/* Execution mode for native agent */}
            {item.owner === 'agent' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {t('原 Agent 运行模式', 'Execution mode for native agent')}
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    {t('默认跟随原 Agent 配置；切换为托管后，工具级开关也会在原 Agent 生效。', 'Follow native by default; switch to Managed to enforce tool toggles on the native agent too.')}
                  </div>
                </div>
                <div
                  className="flex items-center rounded-[8px] border p-0.5 text-[12px]"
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
                        className="rounded-[6px] px-2.5 py-1 font-medium transition"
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

            {/* Upstream Isolation Policy */}
            {item.transport !== 'builtin' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {t('进程与连接隔离', 'Process Isolation')}
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    {t('控制多个会话同时调用该 MCP 时是否复用上游进程', 'Controls whether concurrent sessions share upstream MCP processes')}
                  </div>
                </div>
                <div
                  className="flex items-center rounded-[8px] border p-0.5 text-[12px]"
                  style={{ background: 'var(--segment-track)', borderColor: 'var(--segment-track-border)' }}
                >
                  {([
                    { id: 'session', label: t('会话隔离', 'Per Session') },
                    { id: 'project', label: t('项目隔离', 'Per Project') },
                    { id: 'shared', label: t('跨会话复用', 'Shared') },
                  ] as const).map((opt) => {
                    const active = item.policy.isolation === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={busy}
                        onClick={() => void onUpdatePolicy(item.id, { isolation: opt.id }, rev)}
                        className="rounded-[6px] px-2.5 py-1 font-medium transition"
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

            {/* Configuration Sources */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t(`配置来源 (${item.sources.length})`, `Sources (${item.sources.length})`)}
                </div>
                {item.displayTarget && !isRemoteHost && (
                  <span className="font-mono-code max-w-[320px] truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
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
                      className="flex items-center justify-between gap-2 rounded-[9px] border px-3 py-2"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {src.agentId ? <AgentMark agentId={src.agentId} size={14} /> : <Blocks size={13} style={{ color: 'var(--fox)' }} />}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                              {src.agentId ? formatMcpAgentName(src.agentId, src.agentName) : src.label}
                            </span>
                            <span className="font-mono-code rounded px-1.5 py-0.2 text-[10px]" style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}>
                              {src.nativeName}
                            </span>
                          </div>
                          <div className="font-mono-code truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                            {src.label}
                          </div>
                        </div>
                      </div>
                      {presentSources.length > 1 && src.status === 'present' && item.owner === 'agent' ? (
                        <button
                          type="button"
                          disabled={busy || isPreferred}
                          onClick={() => void onUpdatePolicy(item.id, { preferredSourceId: src.id }, rev)}
                          className="hs-btn-surface shrink-0 !h-6.5 px-2.5 text-[11px]"
                        >
                          {isPreferred ? t('当前主来源', 'Primary') : t('设为主来源', 'Use this')}
                        </button>
                      ) : isPreferred && presentSources.length > 0 ? (
                        <span className="shrink-0 text-[11px]" style={{ color: 'var(--success)' }}>
                          {t('生效中', 'Active')}
                        </span>
                      ) : null}
                    </div>
                  )
                })}
              </div>
              {!item.actions.canEditCredentials && item.owner === 'agent' && (
                <p className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t(
                    '此服务来自外部 Agent 配置文件，hsocial 只读引用，不复制外部密钥；如需修改密钥请更新原配置文件。',
                    'Read-only reference from an external agent config. Update secrets in the original config file.',
                  )}
                </p>
              )}
            </div>

            {/* Honest Probe Status & Per-Agent Effective Binding Diagnostics */}
            <div className="space-y-2 border-t pt-3.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t('连接探测与各智能体生效诊断', 'Probe & Per-Agent Diagnostics')}
                </span>
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                  style={{ background: healthBadge.bg, color: healthBadge.fg }}
                >
                  {healthBadge.label}
                </span>
              </div>

              {item.bindings.length > 0 && (
                <div className="space-y-1.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                  {item.bindings.slice(0, 12).map((b) => {
                    const pill = formatBindingCell(b, item.owner, isEn)
                    return (
                      <div key={b.agentId} className="flex items-center justify-between gap-3">
                        <span className="flex shrink-0 items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
                          <AgentMark agentId={b.agentId} size={13} />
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
  )
}
