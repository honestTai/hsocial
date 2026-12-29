import { Check, ExternalLink, KeyRound, Loader2, Plus, Share2, ShieldAlert, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { openExternalUrl } from '../../lib/api'
import { useDesktopI18n } from '../../lib/i18n'
import type {
  AcpAgentInfo,
  GoogleServiceId,
  GoogleStatus,
  McpCatalogCategory,
  McpInstanceView,
  McpScope,
  McpTemplate,
} from '../../types'
import { McpAgentDropdown } from './mcp-controls'
import {
  classifyTemplateAuthGroup,
  formatMcpAgentName,
  formatMcpCategoryLabel,
  isScopeIdIncluded,
  isTrustedOfficialTemplate,
  matchTemplateInstances,
  mcpBrandVisual,
  normalizeMcpCategory,
  partitionCatalogTemplates,
  resolveCatalogCategories,
  toggleScopeId,
} from './mcp-helpers'

type DirectoryAuthFilter = 'all' | 'oauth' | 'instant' | 'api_key'

interface McpDiscoverViewProps {
  templates: McpTemplate[]
  categories?: McpCatalogCategory[]
  items: McpInstanceView[]
  agents: AcpAgentInfo[]
  google: GoogleStatus | null
  isRemoteHost: boolean
  query: string
  busyId: string | null
  onManageInstance: (instanceId: string) => void
  onShareAllInstance: (item: McpInstanceView) => Promise<void>
  onAddTemplate: (
    template: McpTemplate,
    opts?: { env?: Record<string, string>; agents?: McpScope; forceNew?: boolean; startOAuth?: boolean },
  ) => Promise<void>
  onStartOAuth: (instanceId: string) => Promise<void>
  onGoogleSignIn: (serviceIds?: GoogleServiceId[]) => Promise<void>
  onGoogleSignOut: () => Promise<void>
  onOpenCustomAdd: (mode?: 'remote' | 'manual' | 'paste') => void
}

function authOrder(tpl: McpTemplate): number {
  const group = classifyTemplateAuthGroup(tpl)
  if (group === 'oauth') return 0
  if (group === 'instant') return 1
  return 2
}

export function McpDiscoverView({
  templates,
  categories,
  items,
  agents,
  google,
  isRemoteHost,
  query,
  busyId,
  onManageInstance,
  onShareAllInstance,
  onAddTemplate,
  onStartOAuth,
  onGoogleSignIn,
  onGoogleSignOut,
  onOpenCustomAdd,
}: McpDiscoverViewProps) {
  const { t, isEn } = useDesktopI18n()
  const [authFilter, setAuthFilter] = useState<DirectoryAuthFilter>('all')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [keyTemplate, setKeyTemplate] = useState<McpTemplate | null>(null)
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({})
  const [keyAgentScope, setKeyAgentScope] = useState<McpScope>({ mode: 'all' })
  const [savingKeyAdd, setSavingKeyAdd] = useState(false)

  useEffect(() => {
    if (!keyTemplate) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        setKeyTemplate(null)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [keyTemplate])

  const resolvedCategories = useMemo(() => resolveCatalogCategories(categories), [categories])
  const knownCategoryIds = useMemo(() => new Set(resolvedCategories.map((c) => c.id)), [resolvedCategories])

  const q = query.trim().toLowerCase()
  const installedAgents = useMemo(() => agents.filter((a) => a.installed), [agents])
  const allAgentIds = useMemo(() => installedAgents.map((a) => a.id), [installedAgents])

  const queryMatchedTemplates = useMemo(
    () =>
      templates.filter((tpl) => {
        if (!q) return true
        const catZh = formatMcpCategoryLabel(tpl.category, false, resolvedCategories)
        const catEn = formatMcpCategoryLabel(tpl.category, true, resolvedCategories)
        return `${tpl.name} ${tpl.enName} ${tpl.description} ${tpl.enDescription} ${tpl.author} ${tpl.category} ${catZh} ${catEn} ${tpl.authMode}`
          .toLowerCase()
          .includes(q)
      }),
    [q, resolvedCategories, templates],
  )

  // P0-07: Strictly separate verified built-in/official templates from untrusted community marketplace entries
  const trustedQueryMatched = useMemo(
    () => queryMatchedTemplates.filter(isTrustedOfficialTemplate),
    [queryMatchedTemplates],
  )
  const communityQueryMatched = useMemo(
    () => queryMatchedTemplates.filter((tpl) => !isTrustedOfficialTemplate(tpl)),
    [queryMatchedTemplates],
  )

  const showGoogleForQuery =
    !q ||
    'google workspace gmail calendar drive docs sheets slides tasks contacts chat forms meet classroom youtube oauth 谷歌 日历 邮件 文档 表格 幻灯片 表单 会议 课堂 视频 办公协作 全家桶'
      .includes(q)

  // P2-07: Use unified classifyTemplateAuthGroup across filters, counts, and sections
  const authMatchedTemplates = useMemo(() => {
    if (authFilter === 'all') return trustedQueryMatched
    return trustedQueryMatched.filter((tpl) => classifyTemplateAuthGroup(tpl) === authFilter)
  }, [authFilter, trustedQueryMatched])

  const showGoogleForAuth = showGoogleForQuery && (authFilter === 'all' || authFilter === 'oauth')

  // Category counts respecting current search + auth filter (trusted official catalog + built-in Google)
  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const tpl of authMatchedTemplates) {
      const cat = normalizeMcpCategory(tpl.category, knownCategoryIds)
      map.set(cat, (map.get(cat) || 0) + 1)
    }
    if (showGoogleForAuth) {
      map.set('workspace', (map.get('workspace') || 0) + 1)
    }
    return map
  }, [authMatchedTemplates, knownCategoryIds, showGoogleForAuth])

  // Auth mode counts respecting current search + category filter
  const authCounts = useMemo(() => {
    const inCat =
      categoryFilter === 'all'
        ? trustedQueryMatched
        : trustedQueryMatched.filter((tpl) => normalizeMcpCategory(tpl.category, knownCategoryIds) === categoryFilter)
    const googleInCat = showGoogleForQuery && (categoryFilter === 'all' || categoryFilter === 'workspace')
    const parts = partitionCatalogTemplates(inCat)
    return {
      all: inCat.length + (googleInCat ? 1 : 0),
      oauth: parts.oauth.length + (googleInCat ? 1 : 0),
      instant: parts.instant.length,
      api_key: parts.apiKey.length,
    }
  }, [categoryFilter, knownCategoryIds, showGoogleForQuery, trustedQueryMatched])

  const finalTemplates = useMemo(() => {
    const list =
      categoryFilter === 'all'
        ? authMatchedTemplates
        : authMatchedTemplates.filter((tpl) => normalizeMcpCategory(tpl.category, knownCategoryIds) === categoryFilter)
    return [...list].sort((a, b) => {
      const ao = authOrder(a) - authOrder(b)
      if (ao !== 0) return ao
      if (a.featured !== b.featured) return a.featured ? -1 : 1
      return (isEn ? a.enName : a.name).localeCompare(isEn ? b.enName : b.name, 'en', { sensitivity: 'base' })
    })
  }, [authMatchedTemplates, categoryFilter, isEn, knownCategoryIds])

  const finalCommunityTemplates = useMemo(() => {
    const authFiltered =
      authFilter === 'all'
        ? communityQueryMatched
        : communityQueryMatched.filter((tpl) => classifyTemplateAuthGroup(tpl) === authFilter)
    const catFiltered =
      categoryFilter === 'all'
        ? authFiltered
        : authFiltered.filter((tpl) => normalizeMcpCategory(tpl.category, knownCategoryIds) === categoryFilter)
    return [...catFiltered].sort((a, b) =>
      (isEn ? a.enName : a.name).localeCompare(isEn ? b.enName : b.name, 'en', { sensitivity: 'base' }),
    )
  }, [authFilter, categoryFilter, communityQueryMatched, isEn, knownCategoryIds])

  const { oauth: oauthTemplates, instant: instantTemplates, apiKey: apiKeyTemplates } = useMemo(
    () => partitionCatalogTemplates(finalTemplates),
    [finalTemplates],
  )

  const showGoogle = showGoogleForAuth && (categoryFilter === 'all' || categoryFilter === 'workspace')
  const googleInstance = useMemo(() => items.find((i) => i.id === 'google') || null, [items])
  const googleConnected = Boolean(google?.connected)
  const googleTotalCount = google?.services?.length ?? 0
  const googleGrantedCount = useMemo(
    () => (google?.services || []).filter((s) => s.granted).length,
    [google],
  )

  const showOAuthSection = (authFilter === 'all' || authFilter === 'oauth') && (showGoogle || oauthTemplates.length > 0)
  const showInstantSection = (authFilter === 'all' || authFilter === 'instant') && instantTemplates.length > 0
  const showApiKeySection = (authFilter === 'all' || authFilter === 'api_key') && apiKeyTemplates.length > 0

  const startTemplateAdd = (tpl: McpTemplate) => {
    if (tpl.requiredEnvKeys.length > 0) {
      const init: Record<string, string> = {}
      for (const k of tpl.requiredEnvKeys) init[k] = ''
      setKeyDrafts(init)
      setKeyAgentScope({ mode: 'all' })
      setKeyTemplate(tpl)
      return
    }
    void onAddTemplate(tpl, { startOAuth: tpl.authMode === 'oauth' })
  }

  const submitKeyTemplate = async (skipKeys = false) => {
    if (!keyTemplate) return
    setSavingKeyAdd(true)
    try {
      const env: Record<string, string> = {}
      if (!skipKeys) {
        for (const [k, v] of Object.entries(keyDrafts)) {
          if (v.trim()) env[k] = v.trim()
        }
      }
      await onAddTemplate(keyTemplate, { env, agents: keyAgentScope })
      setKeyTemplate(null)
    } finally {
      setSavingKeyAdd(false)
    }
  }

  const keyAgentLabel = useMemo(() => {
    if (keyAgentScope.mode === 'all') return t('全部智能体', 'All agents')
    if (keyAgentScope.mode === 'none') return t('暂不分配', 'No agents')
    const picked = installedAgents.filter((a) => isScopeIdIncluded(keyAgentScope, a.id))
    if (picked.length === 0) return t('未选择', 'None')
    if (picked.length <= 2) return picked.map((a) => formatMcpAgentName(a.id, a.name)).join(', ')
    return t(`${picked.length} 个智能体`, `${picked.length} agents`)
  }, [installedAgents, keyAgentScope, t])

  const renderGoogleCard = () => (
    <div
      key="builtin:google"
      onClick={() => {
        if (googleInstance) onManageInstance(googleInstance.id)
      }}
      className={`flex flex-col justify-between rounded-[12px] border p-4 transition hover:border-[var(--border-strong)] ${googleInstance ? 'cursor-pointer' : ''}`}
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      <div>
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] text-[13px] font-bold text-white"
              style={{ background: '#1a73e8' }}
            >
              G
            </div>
            <div className="min-w-0">
              <div className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                Google Workspace
              </div>
              <div className="truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                Google · OAuth · {formatMcpCategoryLabel('workspace', isEn, resolvedCategories)}
              </div>
            </div>
          </div>

          {googleConnected ? (
            <span
              className="inline-flex h-7 shrink-0 items-center gap-1 text-[11.5px] font-medium"
              style={{ color: 'var(--success)' }}
            >
              <Check size={12} />
              <span>{t('已连接', 'Connected')}</span>
            </span>
          ) : (
            <button
              type="button"
              disabled={busyId === 'google' || !google?.available}
              onClick={(e) => {
                e.stopPropagation()
                void onGoogleSignIn()
              }}
              className="hs-btn-primary flex h-7 shrink-0 items-center gap-1 !px-3 text-[11.5px]"
            >
              {(busyId === 'google' || google?.signingIn) && <Loader2 size={11.5} className="animate-spin" />}
              <span>
                {google?.expired
                  ? t('重新连接', 'Reconnect')
                  : isRemoteHost
                    ? t('代办连接', 'Authorize')
                    : t('连接', 'Connect')}
              </span>
            </button>
          )}
        </div>

        <p className="mt-2.5 line-clamp-2 text-[12px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          {t(
            'Gmail、日历、云端硬盘、文档、表格、幻灯片、待办、通讯录、表单、Meet、Classroom 与 YouTube。',
            'Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks, Contacts, Forms, Meet, Classroom & YouTube.',
          )}
        </p>
      </div>

      <div
        className="mt-3 flex items-center justify-between gap-2 border-t pt-2 text-[11px]"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
      >
        <span className="truncate">
          {googleConnected
            ? `${google?.email || ''} · ${t(`已授权 ${googleGrantedCount}/${googleTotalCount} 项`, `${googleGrantedCount}/${googleTotalCount} apps`)}`
            : google && !google.available
              ? t('当前主机未配置 Google Client', 'Google client unavailable on host')
              : isRemoteHost
                ? t('支持本机浏览器为远程主机代办授权', 'Browser OAuth proxied for remote host')
                : t('点击管理 13 项 Google 全家桶服务', 'Manage all Google suite services')}
        </span>
        {googleConnected && (
          <button
            type="button"
            disabled={busyId === 'google'}
            onClick={(e) => {
              e.stopPropagation()
              void onGoogleSignOut()
            }}
            className="shrink-0 transition hover:underline"
            style={{ color: 'var(--text-secondary)' }}
          >
            {t('退出', 'Sign out')}
          </button>
        )}
      </div>
    </div>
  )

  const renderTemplateCard = (tpl: McpTemplate, isCommunity = false) => {
    const vis = mcpBrandVisual(tpl.id, tpl.name)
    const matched = matchTemplateInstances(tpl, items)
    const primary = matched[0] || null
    const isBusy = busyId === `tpl:${tpl.id}` || (primary && busyId === primary.id)
    const sourceAgentNames = primary
      ? [...new Set(primary.sources.map((s) => (s.agentId ? formatMcpAgentName(s.agentId, s.agentName) : '')).filter(Boolean))]
      : []
    const canShare = Boolean(
      primary &&
        primary.owner === 'agent' &&
        !primary.policy.shareWithOtherAgents &&
        primary.actions.canShare,
    )
    const needsOAuthLogin = Boolean(
      primary &&
        !canShare &&
        tpl.authMode === 'oauth' &&
        primary.actions.canOAuth &&
        primary.oauth?.state !== 'connected' &&
        primary.health.status !== 'connected',
    )
    const isSigningIn = primary?.oauth?.state === 'signing_in'
    const catLabel = formatMcpCategoryLabel(tpl.category, isEn, resolvedCategories)
    const isArchived = tpl.maintenanceStatus === 'archived'
    const authLabel =
      tpl.authMode === 'oauth'
        ? 'OAuth'
        : tpl.authMode === 'api_key'
          ? tpl.requiredEnvKeys.includes('ALLOWED_DIR')
            ? t('目录配置', 'Path')
            : 'API Key'
          : tpl.transport.toUpperCase()

    const footerHint = (() => {
      if (primary && sourceAgentNames.length > 0 && canShare) {
        return t(`已在 ${sourceAgentNames[0]} 中配置`, `Configured in ${sourceAgentNames[0]}`)
      }
      if (primary) {
        return t('点击管理共享与工具', 'Click to manage sharing & tools')
      }
      if (isCommunity) {
        return t('第三方来源 · 添加前请确认', 'Third-party · Confirm before adding')
      }
      if (tpl.requiresCustomClient) {
        return t('需自定义 OAuth Client', 'Requires custom OAuth client')
      }
      if (tpl.authMode === 'oauth') {
        return isRemoteHost
          ? t('支持本机浏览器代办远程授权', 'Remote OAuth via this browser')
          : t('浏览器一键授权', 'Browser OAuth sign-in')
      }
      if (tpl.requiredEnvKeys.includes('ALLOWED_DIR')) {
        return t('需指定允许访问的本地目录', 'Requires local folder path')
      }
      if (tpl.requiredEnvKeys.length > 0) {
        return t(`需 ${tpl.requiredEnvKeys.length} 项密钥`, `${tpl.requiredEnvKeys.length} key(s) required`)
      }
      return t('免配置，添加即用', 'Zero config')
    })()

    return (
      <div
        key={tpl.id}
        onClick={() => {
          if (primary) onManageInstance(primary.id)
        }}
        className={`flex flex-col justify-between rounded-[12px] border p-4 transition hover:border-[var(--border-strong)] ${primary ? 'cursor-pointer' : ''}`}
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] text-[12px] font-bold"
                style={{ background: vis.bg, color: vis.fg }}
              >
                {vis.glyph}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {isEn ? tpl.enName : tpl.name}
                  </span>
                  {isArchived && (
                    <span
                      className="shrink-0 rounded px-1.5 py-0.2 text-[10px] font-medium"
                      style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                    >
                      {t('已归档', 'Archived')}
                    </span>
                  )}
                </div>
                <div className="truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                  {tpl.author} · {authLabel} · {catLabel}
                </div>
              </div>
            </div>

            {primary ? (
              canShare ? (
                <button
                  type="button"
                  disabled={Boolean(isBusy)}
                  onClick={(e) => {
                    e.stopPropagation()
                    void onShareAllInstance(primary)
                  }}
                  className="hs-btn-surface flex h-7 shrink-0 items-center gap-1 px-2.5 text-[11.5px]"
                >
                  {isBusy ? <Loader2 size={11.5} className="animate-spin" /> : <Share2 size={11} />}
                  <span>{t('共享给全部', 'Share')}</span>
                </button>
              ) : isSigningIn ? (
                <span className="inline-flex h-7 shrink-0 items-center gap-1 text-[11.5px]" style={{ color: 'var(--warning)' }}>
                  <Loader2 size={11.5} className="animate-spin" />
                  <span>{t('授权中', 'Authorizing')}</span>
                </span>
              ) : needsOAuthLogin ? (
                <button
                  type="button"
                  disabled={Boolean(isBusy)}
                  onClick={(e) => {
                    e.stopPropagation()
                    void onStartOAuth(primary.id)
                  }}
                  className="hs-btn-primary flex h-7 shrink-0 items-center gap-1 !px-2.5 text-[11.5px]"
                >
                  {isBusy && <Loader2 size={11.5} className="animate-spin" />}
                  <span>{isRemoteHost ? t('代办授权', 'Authorize') : t('授权登录', 'Sign in')}</span>
                </button>
              ) : (
                <span
                  className="inline-flex h-7 shrink-0 items-center gap-1 text-[11.5px] font-medium"
                  style={{ color: 'var(--success)' }}
                >
                  <Check size={12} />
                  <span>{tpl.authMode === 'oauth' ? t('已连接', 'Connected') : t('已添加', 'Installed')}</span>
                </span>
              )
            ) : (
              <button
                type="button"
                disabled={Boolean(isBusy) || (isRemoteHost && !tpl.trusted)}
                onClick={(e) => {
                  e.stopPropagation()
                  startTemplateAdd(tpl)
                }}
                className={
                  tpl.authMode === 'oauth' && !isCommunity
                    ? 'hs-btn-primary flex h-7 shrink-0 items-center gap-1 !px-3 text-[11.5px]'
                    : 'hs-btn-surface flex h-7 shrink-0 items-center gap-1 px-2.5 text-[11.5px]'
                }
              >
                {isBusy && <Loader2 size={11.5} className="animate-spin" />}
                <span>
                  {tpl.authMode === 'oauth' && !isCommunity
                    ? isRemoteHost
                      ? t('添加并授权', 'Add & Auth')
                      : t('连接', 'Connect')
                    : tpl.requiredEnvKeys.length > 0
                      ? t('配置', 'Configure')
                      : t('添加', 'Add')}
                </span>
              </button>
            )}
          </div>

          <p className="mt-2.5 line-clamp-2 text-[12px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {isEn ? tpl.enDescription : tpl.description}
          </p>
        </div>

        <div
          className="mt-3 flex items-center justify-between gap-2 border-t pt-2 text-[11px]"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
        >
          <span className="truncate">{footerHint}</span>
          {(tpl.keyUrl || tpl.docsUrl) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                openExternalUrl(tpl.keyUrl || tpl.docsUrl!)
              }}
              className="inline-flex shrink-0 items-center gap-0.5 transition hover:underline"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span>{tpl.keyUrl ? t('获取 Key', 'Get key') : t('文档', 'Docs')}</span>
              <ExternalLink size={10.5} />
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {/* Row 1: Auth Mode Filter + Custom Add Entry */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {([
            { id: 'all', label: t('全部方式', 'All'), count: authCounts.all },
            { id: 'oauth', label: t('官方 OAuth', 'Official OAuth'), count: authCounts.oauth },
            { id: 'instant', label: t('免配置即用', 'Zero Config'), count: authCounts.instant },
            { id: 'api_key', label: t('API Key / 参数', 'API Key'), count: authCounts.api_key },
          ] as const).map((pill) => {
            const active = authFilter === pill.id
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setAuthFilter(pill.id)}
                className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] font-medium transition"
                style={{
                  background: active ? 'var(--fill-ink)' : 'var(--bg-surface)',
                  borderColor: active ? 'var(--fill-ink)' : 'var(--border-subtle)',
                  color: active ? 'var(--on-fill)' : 'var(--text-secondary)',
                }}
              >
                <span>{pill.label}</span>
                <span className="tabular text-[11px] opacity-70">{pill.count}</span>
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => onOpenCustomAdd('remote')}
          className="hs-btn-surface inline-flex h-7.5 items-center gap-1.5 px-2.5 text-[12px]"
        >
          <Plus size={13} />
          <span>{t('连接其他远程 / 自定义 MCP', 'Connect custom remote / local MCP')}</span>
        </button>
      </div>

      {/* Row 2: Domain Category Filter Strip (from backend catalog categories with fallback) */}
      <div
        className="flex flex-wrap items-center gap-1 border-b pb-3"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <button
          type="button"
          onClick={() => setCategoryFilter('all')}
          className="inline-flex h-6.5 items-center gap-1 rounded-[6px] px-2.5 text-[12px] font-medium transition"
          style={{
            background: categoryFilter === 'all' ? 'var(--bg-selected)' : 'transparent',
            color: categoryFilter === 'all' ? 'var(--text-primary)' : 'var(--text-tertiary)',
          }}
        >
          <span>{t('全部分类', 'All Categories')}</span>
        </button>

        {resolvedCategories.map((cat) => {
          const count = categoryCounts.get(cat.id) || 0
          if (count === 0 && categoryFilter !== cat.id) return null
          const active = categoryFilter === cat.id
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setCategoryFilter(cat.id)}
              className="inline-flex h-6.5 items-center gap-1 rounded-[6px] px-2.5 text-[12px] font-medium transition hover:bg-[var(--bg-hover)]"
              style={{
                background: active ? 'var(--bg-selected)' : 'transparent',
                color: active ? 'var(--text-primary)' : 'var(--text-tertiary)',
              }}
            >
              <span>{isEn ? cat.en : cat.zh}</span>
              <span className="tabular text-[11px] opacity-65">{count}</span>
            </button>
          )
        })}
      </div>

      {/* Official Trusted Directory */}
      {categoryFilter !== 'all' ? (
        finalTemplates.length > 0 || showGoogle ? (
          <section className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {formatMcpCategoryLabel(categoryFilter, isEn, resolvedCategories)}
                <span className="ml-1.5 text-[12.5px] font-normal" style={{ color: 'var(--text-tertiary)' }}>
                  {finalTemplates.length + (showGoogle ? 1 : 0)}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  setCategoryFilter('all')
                  setAuthFilter('all')
                }}
                className="text-[12px] transition hover:underline"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {t('重置筛选', 'Reset filters')}
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {showGoogle && renderGoogleCard()}
              {finalTemplates.map((tpl) => renderTemplateCard(tpl, false))}
            </div>
          </section>
        ) : finalCommunityTemplates.length === 0 ? (
          <div
            className="rounded-[12px] border p-8 text-center text-[12.5px]"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
          >
            {t('当前分类下没有匹配的 MCP 服务。', 'No matching MCP servers in this category.')}
          </div>
        ) : null
      ) : (
        <div className="space-y-6">
          {/* Section 1: Official OAuth Connectors */}
          {showOAuthSection && (
            <section className="space-y-3">
              <div>
                <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t('官方 OAuth 连接器', 'Official OAuth Connectors')}
                  <span className="ml-1.5 text-[12.5px] font-normal" style={{ color: 'var(--text-tertiary)' }}>
                    {oauthTemplates.length + (showGoogle ? 1 : 0)}
                  </span>
                </h3>
                <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t(
                    '点击「连接」打开官方浏览器授权；一次登录后，所有勾选的智能体均可共享调用。',
                    'Sign in once in your browser — every selected agent can use the connection through hsocial Hub.',
                  )}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {showGoogle && renderGoogleCard()}
                {oauthTemplates.map((tpl) => renderTemplateCard(tpl, false))}
              </div>
            </section>
          )}

          {/* Section 2: Zero-Config Instant Tools */}
          {showInstantSection && (
            <section className="space-y-3">
              <div>
                <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t('免配置常用工具', 'Instant Zero-Config Tools')}
                  <span className="ml-1.5 text-[12.5px] font-normal" style={{ color: 'var(--text-tertiary)' }}>
                    {instantTemplates.length}
                  </span>
                </h3>
                <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t('无需账号或 API Key，一键添加即可在全部智能体中使用。', 'No credentials required — add once and use immediately across agents.')}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {instantTemplates.map((tpl) => renderTemplateCard(tpl, false))}
              </div>
            </section>
          )}

          {/* Section 3: API Key Integrations */}
          {showApiKeySection && (
            <section className="space-y-3">
              <div>
                <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t('API Key / 参数接入服务', 'API Key & Configured Integrations')}
                  <span className="ml-1.5 text-[12.5px] font-normal" style={{ color: 'var(--text-tertiary)' }}>
                    {apiKeyTemplates.length}
                  </span>
                </h3>
                <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t('密钥仅保存在目标主机 0600 私有文件中，支持 ${ENV_VAR} 引用。', 'Stored on the target host (mode 0600) with ${ENV_VAR} reference support.')}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {apiKeyTemplates.map((tpl) => renderTemplateCard(tpl, false))}
              </div>
            </section>
          )}

          {!showOAuthSection && !showInstantSection && !showApiKeySection && finalCommunityTemplates.length === 0 && (
            <div
              className="rounded-[12px] border p-8 text-center text-[12.5px]"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
            >
              {t('没有匹配的官方目录项，可以点击右上角「+ 添加 MCP」直接接入任意远程或本地服务。', 'No matching catalog entries. Click "+ Add MCP" to connect any remote or local server.')}
            </div>
          )}
        </div>
      )}

      {/* P0-07: Distinct Community / Untrusted Marketplace Section */}
      {finalCommunityTemplates.length > 0 && (
        <section className="space-y-3 border-t pt-5" style={{ borderColor: 'var(--border-subtle)' }}>
          <div>
            <div className="flex items-center gap-1.5">
              <ShieldAlert size={14} style={{ color: 'var(--text-tertiary)' }} />
              <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('社区 / 第三方市场服务', 'Community & Marketplace Servers')}
                <span className="ml-1.5 text-[12.5px] font-normal" style={{ color: 'var(--text-tertiary)' }}>
                  {finalCommunityTemplates.length}
                </span>
              </h3>
            </div>
            <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
              {t(
                '来自外部市场或社区源（非内置验签官方目录），添加前请确认其端点或命令可信。',
                'From external or community sources outside the built-in official catalog. Verify the endpoint or command before adding.',
              )}
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {finalCommunityTemplates.map((tpl) => renderTemplateCard(tpl, true))}
          </div>
        </section>
      )}

      {/* Template Key Input Modal */}
      {keyTemplate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'var(--scrim)' }}
          onClick={() => setKeyTemplate(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t(`配置 ${keyTemplate.name}`, `Configure ${keyTemplate.enName}`)}
            className="w-full max-w-[460px] rounded-[16px] border p-5"
            style={{
              background: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              boxShadow: 'var(--shadow-modal)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <KeyRound size={15} style={{ color: 'var(--text-secondary)' }} />
                <h4 className="truncate text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t(`配置 ${keyTemplate.name}`, `Configure ${keyTemplate.enName}`)}
                </h4>
              </div>
              <button type="button" onClick={() => setKeyTemplate(null)} className="hs-icon-btn !h-7 !w-7">
                <X size={14} />
              </button>
            </div>

            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
              <span>
                {isRemoteHost
                  ? t('仅保存在目标主机 0600 私有文件中，支持 ${ENV_VAR}', 'Saved on target host (mode 0600, supports ${ENV_VAR})')
                  : t('仅保存在本机 0600 私有文件中，支持 ${ENV_VAR}', 'Saved locally (mode 0600, supports ${ENV_VAR})')}
              </span>
              {(keyTemplate.keyUrl || keyTemplate.docsUrl) && (
                <button
                  type="button"
                  onClick={() => openExternalUrl(keyTemplate.keyUrl || keyTemplate.docsUrl!)}
                  className="inline-flex items-center gap-1 font-medium underline"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <span>{keyTemplate.keyUrl ? t('前往获取 Key', 'Get API Key') : t('官方指南', 'Docs')}</span>
                  <ExternalLink size={11} />
                </button>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                void submitKeyTemplate(false)
              }}
              className="space-y-3"
            >
              {keyTemplate.requiredEnvKeys.map((k, idx) => {
                const isDirField = k === 'ALLOWED_DIR'
                return (
                  <div key={k}>
                    <label className="font-mono-code mb-1 block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      {isDirField ? `${k} · ${t('允许访问的本地目录', 'Allowed local folder')}` : k}
                    </label>
                    <input
                      autoFocus={idx === 0}
                      type={isDirField ? 'text' : 'password'}
                      value={keyDrafts[k] || ''}
                      onChange={(e) => setKeyDrafts((prev) => ({ ...prev, [k]: e.target.value }))}
                      placeholder={
                        isDirField
                          ? t('输入绝对目录路径（不可为磁盘根目录或符号链接）', 'Absolute folder path (no root dir or symlink)')
                          : t('粘贴 API Key 或 ${ENV_VAR}', 'Paste API Key or ${ENV_VAR}')
                      }
                      className="hs-input font-mono-code h-9 w-full px-3 text-[12px]"
                    />
                  </div>
                )
              })}

              {installedAgents.length > 0 && (
                <div
                  className="flex items-center justify-between gap-3 rounded-[9px] border px-3 py-2"
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}
                >
                  <span className="text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                    {t('共享给智能体', 'Share with agents')}
                  </span>
                  <McpAgentDropdown
                    label={keyAgentLabel}
                    isAll={keyAgentScope.mode === 'all'}
                    isNone={keyAgentScope.mode === 'none'}
                    options={installedAgents.map((a) => ({
                      id: a.id,
                      name: a.name,
                      selected: isScopeIdIncluded(keyAgentScope, a.id),
                    }))}
                    onSelectAll={() => setKeyAgentScope({ mode: 'all' })}
                    onToggleAgent={(agentId) =>
                      setKeyAgentScope((prev) => toggleScopeId(prev, allAgentIds, agentId))
                    }
                  />
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  disabled={savingKeyAdd}
                  onClick={() => void submitKeyTemplate(true)}
                  className="text-[12px] transition hover:underline"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  {t('先添加，稍后填写', 'Add without key')}
                </button>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setKeyTemplate(null)} className="hs-btn-ghost !h-8.5 !px-3.5 text-[12.5px]">
                    {t('取消', 'Cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={savingKeyAdd}
                    className="hs-btn-primary flex items-center gap-1.5 !h-8.5 !px-4 text-[12.5px]"
                  >
                    {savingKeyAdd && <Loader2 size={12.5} className="animate-spin" />}
                    <span>{t('保存并添加', 'Save & Add')}</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
