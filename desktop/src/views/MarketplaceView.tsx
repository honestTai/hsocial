import {
  AlertCircle,
  ArrowRight,
  BadgeCheck,
  Blocks,
  BookOpen,
  Check,
  Chrome,
  Download,
  Eye,
  FolderGit2,
  Link2,
  Loader2,
  Package,
  PlugZap,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { pickLocalPath, rpc, subscribeEvents } from '../lib/api'
import { useDesktopI18n } from '../lib/i18n'
import { classifyMarketplaceItem, normalizeVendorAuthor } from '../lib/marketplace-origin'
import { getPlatformVisual, type PlatformVisual } from '../lib/platform-meta'
import { formatWorkspaceAppPermissionLabel } from '../lib/workspace-apps'
import type {
  AcpAgentInfo,
  AuthOverviewResponse,
  MarketplacePlatformItem,
  MarketplaceSnapshot,
  PlatformAccountGroup,
  WorkbenchPlugin,
  WorkbenchProject,
  WorkbenchSkillItem,
  WorkbenchSnapshot,
} from '../types'

export type MarketplaceCategoryFilter = 'all' | 'workspace-app' | 'plugin' | 'skill' | 'workflow'

interface MarketplaceViewProps {
  agents?: AcpAgentInfo[]
  projects?: WorkbenchProject[]
  initialCategory?: MarketplaceCategoryFilter | null
  initialCategorySeq?: number
  onOpenAccounts?: (platformId?: string | null) => void
  onOpenWorkspaceApp?: (appId: string) => void
  onOpenMcpCenter?: () => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

type ViewTab = 'discover' | 'installed'

const BUILTIN_CORE_PLUGIN_IDS = new Set(['chrome-devtools', 'xcode', 'office-docs', 'github'])

function compareSemverClient(a: string, b: string): number {
  const parse = (v: string) => {
    const cleaned = v.trim().replace(/^v/i, '')
    const [main, pre = ''] = cleaned.split('-', 2)
    const nums = main.split('.').map((n) => {
      const parsed = Number.parseInt(n, 10)
      return Number.isFinite(parsed) ? parsed : 0
    })
    while (nums.length < 3) nums.push(0)
    return { nums, pre }
  }
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
    const diff = (pa.nums[i] || 0) - (pb.nums[i] || 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  if (pa.pre === pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  return pa.pre.localeCompare(pb.pre)
}

function isPluginUpdateAvailable(item: MarketplacePlatformItem): boolean {
  if (!item.installed || item.builtin || !item.hasRemotePackage) return false
  if (typeof item.updateAvailable === 'boolean') return item.updateAvailable
  if (item.availableVersion && item.version) {
    return compareSemverClient(item.availableVersion, item.version) > 0
  }
  return false
}

function isSafeRemoteIconUrl(raw?: string | null): raw is string {
  if (!raw) return false
  return /^https?:\/\/[^\s"'<>]+$/i.test(raw.trim())
}

function MarketplaceIconTile({
  icon,
  alt,
  fallback,
}: {
  icon?: string | null
  alt: string
  fallback: React.ReactNode
}) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [icon])

  if (isSafeRemoteIconUrl(icon) && !failed) {
    return (
      <img
        src={icon.trim()}
        alt={alt}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="h-9 w-9 shrink-0 rounded-[10px] object-cover"
        style={{
          background: '#14151c',
          boxShadow: 'inset 0 0 0 0.5px rgba(255,255,255,0.08), 0 1px 2px rgba(0,0,0,0.08)',
        }}
      />
    )
  }
  return <>{fallback}</>
}

function PlatformBrandBadge({
  platformId,
  vis,
  icon,
  alt = '',
}: {
  platformId: string
  vis: PlatformVisual
  icon?: string | null
  alt?: string
}) {
  const fallback = (() => {
    if (platformId === 'x') {
      return (
        <div
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
          style={{ background: 'linear-gradient(145deg, #27272a, #09090b)', color: '#ffffff' }}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
            <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
          </svg>
        </div>
      )
    }
    if (platformId === 'tiktok') {
      return (
        <div
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
          style={{ background: 'linear-gradient(145deg, #181823, #0b0d14)', color: '#ffffff' }}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" aria-hidden="true">
            <path
              d="M16.6 5.82A4.28 4.28 0 0 1 15.54 3h-3.09v12.4a2.59 2.59 0 0 1-2.59 2.5c-1.42 0-2.6-1.16-2.6-2.6 0-1.72 1.66-3.01 3.37-2.48V9.66c-3.45-.46-6.47 2.22-6.47 5.64 0 3.33 2.76 5.7 5.69 5.7 3.14 0 5.69-2.55 5.69-5.7V9.01a7.35 7.35 0 0 0 4.3 1.38V7.3s-1.88.09-3.24-1.48Z"
              fill="#25F4EE"
              transform="translate(-0.7 -0.4)"
            />
            <path
              d="M16.6 5.82A4.28 4.28 0 0 1 15.54 3h-3.09v12.4a2.59 2.59 0 0 1-2.59 2.5c-1.42 0-2.6-1.16-2.6-2.6 0-1.72 1.66-3.01 3.37-2.48V9.66c-3.45-.46-6.47 2.22-6.47 5.64 0 3.33 2.76 5.7 5.69 5.7 3.14 0 5.69-2.55 5.69-5.7V9.01a7.35 7.35 0 0 0 4.3 1.38V7.3s-1.88.09-3.24-1.48Z"
              fill="#FE2C55"
              transform="translate(0.7 0.4)"
            />
            <path
              d="M16.6 5.82A4.28 4.28 0 0 1 15.54 3h-3.09v12.4a2.59 2.59 0 0 1-2.59 2.5c-1.42 0-2.6-1.16-2.6-2.6 0-1.72 1.66-3.01 3.37-2.48V9.66c-3.45-.46-6.47 2.22-6.47 5.64 0 3.33 2.76 5.7 5.69 5.7 3.14 0 5.69-2.55 5.69-5.7V9.01a7.35 7.35 0 0 0 4.3 1.38V7.3s-1.88.09-3.24-1.48Z"
              fill="#FFFFFF"
            />
          </svg>
        </div>
      )
    }
    if (platformId === 'youtube') {
      return (
        <div
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
          style={{ background: 'linear-gradient(145deg, #ff2e26, #cc1610)', color: '#ffffff' }}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
            <path d="M21.58 7.19a2.5 2.5 0 0 0-1.76-1.77C18.25 5 12 5 12 5s-6.25 0-7.82.42a2.5 2.5 0 0 0-1.76 1.77C2 8.78 2 12 2 12s0 3.22.42 4.81a2.5 2.5 0 0 0 1.76 1.77C5.75 19 12 19 12 19s6.25 0 7.82-.42a2.5 2.5 0 0 0 1.76-1.77C22 15.22 22 12 22 12s0-3.22-.42-4.81ZM10 15.15V8.85L15.45 12 10 15.15Z" />
          </svg>
        </div>
      )
    }
    return (
      <div
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-[13px] font-bold tracking-tight"
        style={{ background: vis.tileBg, color: vis.tileFg }}
      >
        {vis.glyph}
      </div>
    )
  })()

  return <MarketplaceIconTile icon={icon} alt={alt} fallback={fallback} />
}

function SectionHeading({
  icon,
  title,
  subtitle,
  count,
  right,
}: {
  icon: React.ReactNode
  title: string
  subtitle?: string
  count: number
  right?: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <div
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
          style={{ background: 'var(--fox-soft)', color: 'var(--fox)' }}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-[14.5px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              {title}
            </h3>
            <span
              className="tabular rounded-full px-2 py-0.2 text-[11px] font-medium"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
            >
              {count}
            </span>
          </div>
          {subtitle && (
            <p className="truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              {subtitle}
            </p>
          )}
        </div>
      </div>
      {right ? <div className="flex flex-wrap items-center gap-2">{right}</div> : null}
    </div>
  )
}

export function MarketplaceView({
  initialCategory = null,
  initialCategorySeq = 0,
  onOpenAccounts,
  onOpenWorkspaceApp,
  onOpenMcpCenter,
  onToast,
}: MarketplaceViewProps) {
  const { t, isEn, lang } = useDesktopI18n()
  const [viewTab, setViewTab] = useState<ViewTab>('discover')
  const [category, setCategory] = useState<MarketplaceCategoryFilter>(() => initialCategory || 'all')
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (!initialCategory) return
    setViewTab('discover')
    setCategory(initialCategory)
  }, [initialCategory, initialCategorySeq])

  const [snap, setSnap] = useState<WorkbenchSnapshot>({
    projects: [],
    plugins: [],
    customPlugins: [],
    mcpCatalog: [],
    skills: [],
    updatedAt: '',
  })
  const [market, setMarket] = useState<MarketplaceSnapshot>({
    registryUrl: '',
    registryStatus: 'idle',
    registryError: null,
    registryName: null,
    lastSyncAt: null,
    installedExternalCount: 0,
    catalog: [],
    platforms: [],
    workspaceApps: [],
    loadErrors: [],
    updatedAt: '',
  })
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [authGroups, setAuthGroups] = useState<PlatformAccountGroup[]>([])
  const [autoBindingAll, setAutoBindingAll] = useState(false)
  const [updatingAllPlugins, setUpdatingAllPlugins] = useState(false)
  const [savingAutoUpdate, setSavingAutoUpdate] = useState(false)

  // Developer Local .tgz Install Modal
  const [showLocalPkgModal, setShowLocalPkgModal] = useState(false)
  const [pluginUrlOrPath, setPluginUrlOrPath] = useState('')
  const [installingPkg, setInstallingPkg] = useState(false)

  // Skill preview modal
  const [skillPreview, setSkillPreview] = useState<{ name: string; sourceLabel: string; content: string } | null>(null)

  const refresh = useCallback(
    async (force = false) => {
      setLoading(true)
      try {
        const [pRes, mRes, aRes] = await Promise.allSettled([
          rpc<WorkbenchSnapshot>(force ? 'plugins.refresh' : 'plugins.list'),
          rpc<MarketplaceSnapshot>(force ? 'marketplace.refresh' : 'marketplace.status'),
          rpc<AuthOverviewResponse>('auth.overview', { verifyOnline: false }),
        ])
        if (pRes.status === 'fulfilled') setSnap(pRes.value)
        if (mRes.status === 'fulfilled') setMarket(mRes.value)
        if (aRes.status === 'fulfilled') setAuthGroups(aRes.value?.platforms || [])
      } catch (err) {
        onToast('error', t('加载市场数据失败', 'Failed to load marketplace'), err instanceof Error ? err.message : String(err))
      } finally {
        setLoading(false)
      }
    },
    [onToast, t],
  )

  useEffect(() => {
    void refresh(false)
    return subscribeEvents(
      (ev) => {
        const ch = (ev as { channel?: string }).channel
        if (ch === 'workbench:updated') {
          setSnap(ev as unknown as WorkbenchSnapshot)
        } else if (ch === 'marketplace:updated') {
          const next = (ev as unknown as { marketplace?: MarketplaceSnapshot }).marketplace
          if (next) setMarket(next)
        }
      },
      () => {},
    )
  }, [refresh])

  const autoUpdateEnabled = market.autoUpdatePlugins !== false

  const allWorkspaceApps = useMemo(() => {
    const byId = new Map<string, MarketplacePlatformItem>()
    for (const item of market.workspaceApps || []) {
      byId.set(item.id, { ...item, kind: 'workspace-app' })
    }
    for (const item of market.catalog || []) {
      if (item.kind !== 'workspace-app' || byId.has(item.id)) continue
      byId.set(item.id, item)
    }
    return [...byId.values()]
  }, [market.workspaceApps, market.catalog])

  const allPlatforms = useMemo(() => market.platforms || [], [market.platforms])

  const remoteWorkflows = useMemo(
    () => (market.catalog || []).filter((item) => item.kind === 'workflow'),
    [market.catalog],
  )

  const remoteSkills = useMemo(
    () => (market.catalog || []).filter((item) => item.kind === 'skill'),
    [market.catalog],
  )

  const corePlugins: WorkbenchPlugin[] = useMemo(
    () => snap.plugins.filter((p) => BUILTIN_CORE_PLUGIN_IDS.has(p.id)),
    [snap.plugins],
  )

  const sortedLocalSkills = useMemo<WorkbenchSkillItem[]>(() => {
    const rank = (s: WorkbenchSkillItem) => (s.source === 'project' ? 0 : s.source === 'workbench' ? 1 : 2)
    return [...(snap.skills || [])].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  }, [snap.skills])

  const updatablePlugins = useMemo(
    () => [...allPlatforms, ...allWorkspaceApps].filter(isPluginUpdateAvailable),
    [allPlatforms, allWorkspaceApps],
  )

  const installedWorkspaceApps = useMemo(
    () => allWorkspaceApps.filter((a) => a.installed || a.builtin),
    [allWorkspaceApps],
  )
  const installedPlatforms = useMemo(
    () => allPlatforms.filter((p) => p.installed || p.builtin),
    [allPlatforms],
  )

  const installedCount =
    installedWorkspaceApps.filter((a) => !a.builtin || a.enabled).length +
    installedPlatforms.filter((p) => !p.builtin || p.enabled).length +
    corePlugins.length +
    sortedLocalSkills.length

  const q = query.trim().toLowerCase()
  const matchQuery = useCallback(
    (...parts: Array<string | null | undefined>) => {
      if (!q) return true
      return parts.some((s) => s && s.toLowerCase().includes(q))
    },
    [q],
  )

  const showKind = useCallback(
    (k: Exclude<MarketplaceCategoryFilter, 'all'>) => category === 'all' || category === k,
    [category],
  )

  const filteredDiscover = useMemo(() => {
    const apps = showKind('workspace-app')
      ? allWorkspaceApps.filter((a) => matchQuery(a.id, a.name, a.enName, a.description, a.enDescription, a.author, ...(a.tags || [])))
      : []
    const plugins = showKind('plugin')
      ? allPlatforms.filter((p) => matchQuery(p.id, p.name, p.enName, p.description, p.enDescription, p.author))
      : []
    const workflows = showKind('workflow')
      ? remoteWorkflows.filter((w) => matchQuery(w.name, w.enName, w.description, w.enDescription, w.author))
      : []
    const skills = showKind('skill')
      ? [
          ...remoteSkills.filter((s) => matchQuery(s.name, s.enName, s.description, s.enDescription, s.author)),
        ]
      : []
    const localSkills = showKind('skill')
      ? sortedLocalSkills.filter((s) => matchQuery(s.name, s.slug, s.description, s.sourceLabel))
      : []
    return {
      apps,
      plugins,
      workflows,
      remoteSkills: skills,
      localSkills,
      total: apps.length + plugins.length + workflows.length + skills.length + localSkills.length,
    }
  }, [allPlatforms, allWorkspaceApps, matchQuery, remoteSkills, remoteWorkflows, showKind, sortedLocalSkills])

  const filteredInstalled = useMemo(() => {
    const apps = showKind('workspace-app')
      ? installedWorkspaceApps.filter((a) => matchQuery(a.id, a.name, a.enName, a.description, a.enDescription, a.author))
      : []
    const plugins = showKind('plugin')
      ? installedPlatforms.filter((p) => matchQuery(p.id, p.name, p.enName, p.description, p.enDescription, p.author))
      : []
    const core = showKind('plugin')
      ? corePlugins.filter((cp) => matchQuery(cp.id, cp.name, cp.enName, cp.description, cp.enDescription))
      : []
    const localSkills = showKind('skill')
      ? sortedLocalSkills.filter((s) => matchQuery(s.name, s.slug, s.description, s.sourceLabel))
      : []
    return {
      apps,
      plugins,
      core,
      localSkills,
      total: apps.length + plugins.length + core.length + localSkills.length,
    }
  }, [corePlugins, installedPlatforms, installedWorkspaceApps, matchQuery, showKind, sortedLocalSkills])

  const authGroupMap = useMemo(() => {
    const map = new Map<string, PlatformAccountGroup>()
    for (const g of authGroups) map.set(g.platformId, g)
    return map
  }, [authGroups])

  // ==================== Actions ====================

  const handleInstallPlugin = async (item: MarketplacePlatformItem) => {
    const isUpdate = Boolean(item.installed)
    setBusyId(`plat:${item.id}`)
    try {
      await rpc('marketplace.install', { id: item.id })
      const targetVer = item.availableVersion || item.version || ''
      onToast(
        'success',
        isUpdate
          ? t(`已更新插件「${item.name}」${targetVer ? `至 v${targetVer}` : ''}`, `Updated "${item.enName}"${targetVer ? ` to v${targetVer}` : ''}`)
          : t(`已安装插件「${item.name}」`, `Installed "${item.enName}"`),
        item.kind === 'workspace-app'
          ? t('已自动热加载，工作台入口已添加到左侧边栏', 'Hot-loaded into the left sidebar')
          : t('已自动热加载至工作台与 CLI/MCP', 'Hot-loaded into workbench & CLI/MCP'),
      )
    } catch (err) {
      onToast(
        'error',
        isUpdate ? t(`更新「${item.name}」失败`, `Failed to update "${item.enName}"`) : t(`安装「${item.name}」失败`, `Failed to install "${item.enName}"`),
        err instanceof Error ? err.message : String(err),
      )
    } finally {
      setBusyId(null)
    }
  }

  const handleUpdateAllPlugins = async () => {
    if (updatablePlugins.length === 0) return
    setUpdatingAllPlugins(true)
    let okCount = 0
    const failed: string[] = []
    try {
      for (const item of updatablePlugins) {
        try {
          await rpc('marketplace.install', { id: item.id })
          okCount++
        } catch (err) {
          failed.push(`${isEn ? item.enName : item.name}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (okCount > 0 && failed.length === 0) {
        onToast('success', t(`已更新 ${okCount} 个插件`, `Updated ${okCount} plugin(s)`), t('全部已自动热加载生效', 'All updated plugins hot-loaded'))
      } else if (okCount > 0) {
        onToast('info', t(`已更新 ${okCount} 个，${failed.length} 个失败`, `Updated ${okCount}, ${failed.length} failed`), failed[0])
      } else if (failed.length > 0) {
        onToast('error', t('插件更新失败', 'Plugin update failed'), failed[0])
      }
    } finally {
      setUpdatingAllPlugins(false)
    }
  }

  const handleToggleAutoUpdatePlugins = async () => {
    const next = !autoUpdateEnabled
    setSavingAutoUpdate(true)
    try {
      const snapRes = await rpc<MarketplaceSnapshot>('marketplace.setAutoUpdate', { enabled: next })
      if (snapRes && Array.isArray(snapRes.platforms)) setMarket(snapRes)
      onToast(
        'info',
        next ? t('已开启官方插件自动更新', 'Plugin auto-update enabled') : t('已关闭官方插件自动更新', 'Plugin auto-update disabled'),
      )
    } catch (err) {
      onToast('error', t('设置自动更新失败', 'Failed to update setting'), err instanceof Error ? err.message : String(err))
    } finally {
      setSavingAutoUpdate(false)
    }
  }

  const handleUninstallPlugin = async (item: MarketplacePlatformItem) => {
    setBusyId(`plat:${item.id}`)
    try {
      await rpc('marketplace.uninstall', { id: item.id })
      onToast('info', t(`已卸载插件「${item.name}」`, `Uninstalled "${item.enName}"`))
    } catch (err) {
      onToast('error', t('卸载失败', 'Uninstall failed'), err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleTogglePlatform = async (item: MarketplacePlatformItem) => {
    setBusyId(`plat:${item.id}`)
    try {
      await rpc('marketplace.togglePlatform', { id: item.id, enabled: !item.enabled })
      onToast('info', !item.enabled ? t(`已启用 ${item.name}`, `Enabled ${item.enName}`) : t(`已停用 ${item.name}`, `Disabled ${item.enName}`))
    } catch (err) {
      onToast('error', t('切换失败', 'Toggle failed'), err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleInstallLocalOrUrlPkg = async () => {
    const raw = pluginUrlOrPath.trim()
    if (!raw) return
    setInstallingPkg(true)
    try {
      const payload = /^https?:\/\//i.test(raw) ? { packageUrl: raw } : { packagePath: raw }
      const res = await rpc<{ ok: boolean; pluginId: string }>('marketplace.install', payload)
      setPluginUrlOrPath('')
      setShowLocalPkgModal(false)
      setViewTab('installed')
      onToast('success', t(`已安装插件「${res.pluginId}」`, `Installed "${res.pluginId}"`))
    } catch (err) {
      onToast('error', t('插件包安装失败', 'Package install failed'), err instanceof Error ? err.message : String(err))
    } finally {
      setInstallingPkg(false)
    }
  }

  const handlePickLocalTgz = async () => {
    try {
      const picked = await pickLocalPath({ mode: 'file', title: t('选择 .tgz 插件包', 'Select .tgz plugin archive') })
      const pickedStr = typeof picked === 'string' ? picked : Array.isArray(picked) ? picked[0] : ''
      if (pickedStr) setPluginUrlOrPath(pickedStr)
    } catch {}
  }

  const handleToggleCorePlugin = async (p: WorkbenchPlugin) => {
    setBusyId(`core:${p.id}`)
    try {
      await rpc('plugins.toggle', { id: p.id, enabled: !p.enabled })
    } catch (err) {
      onToast('error', t('切换失败', 'Toggle failed'), err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleToggleSkill = async (skill: WorkbenchSkillItem) => {
    setBusyId(`skill:${skill.id}`)
    try {
      await rpc('skills.toggle', { id: skill.id, enabled: !skill.enabled })
    } catch (err) {
      onToast('error', t('切换技能失败', 'Failed to toggle skill'), err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handlePreviewSkill = async (skill: WorkbenchSkillItem) => {
    try {
      const res = await rpc<{ name: string; sourceLabel: string; content: string }>('skills.read', { id: skill.id })
      setSkillPreview(res)
    } catch (err) {
      onToast('error', t('读取技能文档失败', 'Failed to read skill'), err instanceof Error ? err.message : String(err))
    }
  }

  const handleQuickChromeBind = async (item: MarketplacePlatformItem) => {
    setBusyId(`bind:${item.id}`)
    try {
      const res = await rpc<{ status?: string; message?: string }>('browser.captureOneClick', {
        platform: item.id,
        accountMode: 'auto',
        confirm: true,
      })
      if (res?.status === 'saved') {
        onToast('success', t(`已通过 Chrome 绑定 ${item.name}`, `Bound ${item.enName} from Chrome`))
        const ov = await rpc<AuthOverviewResponse>('auth.overview', { verifyOnline: false }).catch(() => null)
        if (ov) setAuthGroups(ov.platforms || [])
      } else {
        onToast('info', t(`请在打开的页面完成 ${item.name} 登录`, `Finish signing into ${item.enName}`), res?.message)
        onOpenAccounts?.(item.id)
      }
    } catch (err) {
      onToast(
        'info',
        t(`未能直连桌面 Chrome，已为你打开 ${item.name} 账号配置`, `Opened ${item.enName} account setup`),
        err instanceof Error ? err.message : String(err),
      )
      onOpenAccounts?.(item.id)
    } finally {
      setBusyId(null)
    }
  }

  const handleAutoBindAllChrome = async () => {
    setAutoBindingAll(true)
    try {
      const res = await rpc<{ boundCount?: number }>('browser.autoBindAll', { confirm: true })
      const ov = await rpc<AuthOverviewResponse>('auth.overview', { verifyOnline: false }).catch(() => null)
      if (ov) setAuthGroups(ov.platforms || [])
      if ((res?.boundCount ?? 0) > 0) {
        onToast('success', t(`已从浏览器一键同步 ${res.boundCount} 个平台账号`, `Synced ${res.boundCount} platform account(s) from Chrome`))
      } else {
        onToast('info', t('未在当前 Chrome 检测到新的已登录平台', 'No newly logged-in platforms found in Chrome'))
        onOpenAccounts?.(null)
      }
    } catch (err) {
      onToast('info', t('请先连接桌面 Chrome 或使用独立浏览器登录', 'Connect desktop Chrome or use isolated browser login'), err instanceof Error ? err.message : String(err))
      onOpenAccounts?.(null)
    } finally {
      setAutoBindingAll(false)
    }
  }

  const categoryPills: Array<{ id: MarketplaceCategoryFilter; label: string }> = [
    { id: 'all', label: t('全部', 'All') },
    { id: 'workspace-app', label: t('工作台应用', 'Workspace Apps') },
    { id: 'plugin', label: t('平台插件', 'Platforms') },
    { id: 'skill', label: t('技能', 'Skills') },
    { id: 'workflow', label: t('工作流', 'Workflows') },
  ]

  // ==================== Card Renderers ====================

  const renderOfficialToolbar = () => {
    if (installedPlatforms.length === 0 && installedWorkspaceApps.length === 0) return null
    return (
      <>
        <label
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] border px-2 py-1 text-[11.5px]"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
        >
          <span>{t('自动更新', 'Auto-update')}</span>
          <button
            type="button"
            role="switch"
            aria-checked={autoUpdateEnabled}
            disabled={savingAutoUpdate}
            onClick={() => void handleToggleAutoUpdatePlugins()}
            className="hs-switch"
          >
            <span className="hs-switch-knob" />
          </button>
        </label>
        {updatablePlugins.length > 0 && (
          <button
            type="button"
            disabled={updatingAllPlugins}
            onClick={() => void handleUpdateAllPlugins()}
            className="hs-btn-primary flex items-center gap-1.5 !h-7 !px-2.5 text-[12px]"
          >
            {updatingAllPlugins ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            <span>{t(`全部更新 (${updatablePlugins.length})`, `Update All (${updatablePlugins.length})`)}</span>
          </button>
        )}
        {installedPlatforms.length > 0 && (
          <>
            <button
              type="button"
              disabled={autoBindingAll}
              onClick={() => void handleAutoBindAllChrome()}
              className="hs-btn-ghost flex items-center gap-1.5 !h-7 !px-2.5 text-[12px]"
            >
              {autoBindingAll ? <Loader2 size={12.5} className="animate-spin" /> : <Chrome size={12.5} style={{ color: 'var(--accent)' }} />}
              <span>{t('一键同步浏览器账号', 'Sync from Chrome')}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenAccounts?.(null)}
              className="flex items-center gap-1 text-[12px] font-medium transition hover:underline"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ShieldCheck size={13} style={{ color: 'var(--accent)' }} />
              <span>{t('管理平台账号', 'Accounts')}</span>
            </button>
          </>
        )}
      </>
    )
  }

  const renderWorkspaceAppCard = (item: MarketplacePlatformItem) => {
    const isBusy = busyId === `plat:${item.id}` || (updatingAllPlugins && isPluginUpdateAvailable(item))
    const hasUpdate = isPluginUpdateAvailable(item)
    const origin = item.origin || classifyMarketplaceItem(item)
    const displayAuthor =
      origin === 'hsocial'
        ? t('hsocial 官方', 'hsocial Official')
        : origin === 'local'
          ? (isEn ? item.enAuthor || item.author || 'Local Plugin' : item.author || '本地插件')
          : normalizeVendorAuthor(isEn ? item.enAuthor || item.author : item.author)
    const platformCount = item.provides?.platformIds?.length ?? 0
    const hasMcp = Boolean(item.provides?.mcp)
    const hasSkills = Boolean(item.provides?.skillsDir)
    const scheduleCount = item.schedules?.length ?? 0
    const perms = Array.isArray(item.permissions) ? item.permissions : []
    const permTooltip = perms.map((p) => formatWorkspaceAppPermissionLabel(p, isEn)).join(isEn ? ', ' : '、')

    return (
      <div
        key={item.id}
        className="flex flex-col justify-between rounded-[12px] border p-4 transition hover:border-[var(--border-strong)]"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <MarketplaceIconTile
                icon={item.icon}
                alt={isEn ? item.enName || item.name : item.name}
                fallback={
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]" style={{ background: 'var(--fox-soft)', color: 'var(--fox)' }}>
                    <Blocks size={17} />
                  </div>
                }
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {isEn ? item.enName || item.name : item.name}
                  </span>
                  <span className="shrink-0 rounded-full px-1.5 py-0.2 text-[10px] font-medium" style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}>
                    {t('工作台', 'App')}
                  </span>
                </div>
                <div className="truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  {displayAuthor}
                  {item.version ? ` · v${item.version}` : ''}
                  {hasUpdate && item.availableVersion && item.availableVersion !== item.version && (
                    <span className="ml-1 font-medium" style={{ color: 'var(--accent)' }}>→ v{item.availableVersion}</span>
                  )}
                </div>
              </div>
            </div>

            {hasUpdate ? (
              <button type="button" disabled={isBusy} onClick={() => void handleInstallPlugin(item)} className="hs-btn-primary flex shrink-0 items-center gap-1 !h-7 !px-2.5 text-[11.5px]">
                {isBusy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                <span>{t('更新', 'Update')}</span>
              </button>
            ) : item.installed ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ background: 'var(--success-tint)', color: 'var(--success)' }}>
                <Check size={11} />
                {t('已安装', 'Installed')}
              </span>
            ) : (
              <button type="button" disabled={isBusy} onClick={() => void handleInstallPlugin(item)} className="hs-btn-primary flex shrink-0 items-center gap-1 !h-7 !px-2.5 text-[11.5px]">
                {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                <span>{t('安装', 'Install')}</span>
              </button>
            )}
          </div>

          <p className="mt-2.5 line-clamp-2 text-[12px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {isEn ? item.enDescription || item.description : item.description}
          </p>

          {(platformCount > 0 || hasMcp || hasSkills || scheduleCount > 0 || perms.length > 0) && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {platformCount > 0 && (
                <span className="rounded-full px-2 py-0.5 text-[10.5px] font-medium" style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
                  {t(`${platformCount} 个内置平台`, `${platformCount} platform(s)`)}
                </span>
              )}
              {hasMcp && (
                <span className="rounded-full px-2 py-0.5 text-[10.5px] font-medium" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                  MCP
                </span>
              )}
              {hasSkills && (
                <span className="rounded-full px-2 py-0.5 text-[10.5px] font-medium" style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
                  Skills
                </span>
              )}
              {scheduleCount > 0 && (
                <span className="rounded-full px-2 py-0.5 text-[10.5px] font-medium" style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
                  {t(`${scheduleCount} 个定时模板`, `${scheduleCount} schedule(s)`)}
                </span>
              )}
              {perms.length > 0 && (
                <span title={permTooltip} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px]" style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}>
                  <ShieldCheck size={10.5} />
                  {t(`${perms.length} 项权限`, `${perms.length} perm(s)`)}
                </span>
              )}
            </div>
          )}
        </div>

        {(item.installed || item.builtin) && (
          <div className="mt-3 flex items-center justify-between gap-2 border-t pt-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center gap-2">
              {item.enabled && item.ui?.entry && onOpenWorkspaceApp && (
                <button
                  type="button"
                  onClick={() => onOpenWorkspaceApp(item.id)}
                  className="flex items-center gap-1 rounded-[7px] border px-2.5 py-1 text-[11.5px] font-medium transition hover:border-[var(--border-strong)]"
                  style={{ background: 'var(--fox-soft)', borderColor: 'var(--fox-border)', color: 'var(--fox-ink)' }}
                >
                  <Sparkles size={11.5} />
                  <span>{t('打开工作台', 'Open App')}</span>
                </button>
              )}
              <button type="button" role="switch" aria-checked={item.enabled} disabled={isBusy} onClick={() => void handleTogglePlatform(item)} className="hs-switch shrink-0">
                <span className="hs-switch-knob" />
              </button>
            </div>
            {!item.builtin && (
              <button type="button" disabled={isBusy} onClick={() => void handleUninstallPlugin(item)} className="flex items-center gap-1 text-[11.5px] transition hover:text-[var(--danger)]" style={{ color: 'var(--text-tertiary)' }}>
                <Trash2 size={12} />
                <span>{t('卸载', 'Uninstall')}</span>
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  const renderPlatformCard = (item: MarketplacePlatformItem) => {
    const vis = getPlatformVisual(item.id, item.name, lang)
    const isBusy = busyId === `plat:${item.id}` || (updatingAllPlugins && isPluginUpdateAvailable(item))
    const isBinding = busyId === `bind:${item.id}`
    const hasUpdate = isPluginUpdateAvailable(item)
    const origin = item.origin || classifyMarketplaceItem(item)
    const acctGroup = authGroupMap.get(item.id)
    const acctCount = acctGroup?.accountCount ?? 0
    const primaryAcct = acctGroup?.accounts?.find((a) => a.current) || acctGroup?.accounts?.[0] || null
    const primaryLabel = primaryAcct?.user?.name || primaryAcct?.label || primaryAcct?.account || null
    const displayAuthor =
      origin === 'hsocial'
        ? t('hsocial 官方', 'hsocial Official')
        : origin === 'local'
          ? (isEn ? item.enAuthor || item.author || 'Local Plugin' : item.author || '本地插件')
          : normalizeVendorAuthor(isEn ? item.enAuthor || item.author : item.author)

    return (
      <div
        key={item.id}
        className="flex flex-col justify-between rounded-[12px] border p-4 transition hover:border-[var(--border-strong)]"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <PlatformBrandBadge platformId={item.id} vis={vis} icon={item.icon} alt={isEn ? item.enName : item.name} />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {isEn ? item.enName : item.name}
                  </span>
                  {origin === 'local' && !item.builtin && (
                    <span className="shrink-0 rounded-full px-1.5 py-0.2 text-[10px] font-medium" style={{ background: 'var(--success-soft)', color: 'var(--success)' }}>
                      {t('本地', 'Local')}
                    </span>
                  )}
                </div>
                <div className="truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  {displayAuthor}
                  {item.version ? ` · v${item.version}` : ''}
                  {hasUpdate && item.availableVersion && item.availableVersion !== item.version && (
                    <span className="ml-1 font-medium" style={{ color: 'var(--accent)' }}>→ v{item.availableVersion}</span>
                  )}
                </div>
              </div>
            </div>

            {item.builtin ? (
              <button type="button" role="switch" aria-checked={item.enabled} disabled={isBusy} onClick={() => void handleTogglePlatform(item)} className="hs-switch shrink-0">
                <span className="hs-switch-knob" />
              </button>
            ) : hasUpdate ? (
              <button type="button" disabled={isBusy} onClick={() => void handleInstallPlugin(item)} className="hs-btn-primary flex shrink-0 items-center gap-1 !h-7 !px-2.5 text-[11.5px]">
                {isBusy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                <span>{t('更新', 'Update')}</span>
              </button>
            ) : item.installed ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ background: 'var(--success-tint)', color: 'var(--success)' }}>
                <Check size={11} />
                {t('已安装', 'Installed')}
              </span>
            ) : (
              <button type="button" disabled={isBusy} onClick={() => void handleInstallPlugin(item)} className="hs-btn-primary flex shrink-0 items-center gap-1 !h-7 !px-2.5 text-[11.5px]">
                {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                <span>{t('安装', 'Install')}</span>
              </button>
            )}
          </div>

          <p className="mt-2.5 line-clamp-2 text-[12px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {isEn ? item.enDescription : item.description}
          </p>

          {(item.installed || item.builtin) && (
            <div className="mt-2.5 flex items-center gap-1.5">
              {acctCount > 0 ? (
                <span className="inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ background: 'var(--success-tint)', color: 'var(--success)' }}>
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: 'var(--success)' }} />
                  <span className="truncate">
                    {t(`已配置：${primaryLabel || `${acctCount} 个账号`}`, `Connected: ${primaryLabel || `${acctCount} account(s)`}`)}
                    {acctCount > 1 ? ` +${acctCount - 1}` : ''}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px]" style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}>
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: 'var(--text-disabled)' }} />
                  <span>{t('未配置账号', 'No account linked')}</span>
                </span>
              )}
            </div>
          )}
        </div>

        {(item.installed || item.builtin) && (
          <div className="mt-3 flex items-center justify-between gap-2 border-t pt-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isBinding}
                onClick={() => void handleQuickChromeBind(item)}
                className="flex items-center gap-1 rounded-[7px] border px-2 py-1 text-[11.5px] font-medium transition hover:border-[var(--border-strong)]"
                style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              >
                {isBinding ? <Loader2 size={12} className="animate-spin" /> : <Chrome size={12} style={{ color: 'var(--accent)' }} />}
                <span>{t('浏览器一键配置', '1-Click Browser')}</span>
              </button>
              <button type="button" onClick={() => onOpenAccounts?.(item.id)} className="flex items-center gap-1 text-[11.5px] font-medium transition hover:underline" style={{ color: 'var(--text-secondary)' }}>
                <ShieldCheck size={12} style={{ color: 'var(--text-tertiary)' }} />
                <span>{t('账号管理', 'Manage')}</span>
              </button>
            </div>
            {!item.builtin && (
              <button type="button" disabled={isBusy} onClick={() => void handleUninstallPlugin(item)} className="flex items-center gap-1 text-[11.5px] transition hover:text-[var(--danger)]" style={{ color: 'var(--text-tertiary)' }}>
                <Trash2 size={12} />
                <span>{t('卸载', 'Uninstall')}</span>
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  const renderSkillCard = (sk: WorkbenchSkillItem) => {
    const isProjectSkill = sk.source === 'project'
    return (
      <div
        key={sk.id}
        className="flex flex-col justify-between rounded-[12px] border p-3.5 transition hover:border-[var(--border-strong)]"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {sk.name}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5">
                {isProjectSkill ? (
                  <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full px-1.5 py-0.2 text-[10.5px] font-medium" style={{ background: 'var(--success-soft)', color: 'var(--success)' }}>
                    <FolderGit2 size={10} className="shrink-0" />
                    <span className="truncate">{t(`项目 · ${sk.sourceLabel}`, `Project · ${sk.sourceLabel}`)}</span>
                  </span>
                ) : (
                  <span className="truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    {t('本机技能', 'Local Skill')} · {sk.sourceLabel}
                  </span>
                )}
              </div>
            </div>
            <button type="button" role="switch" aria-checked={sk.enabled} disabled={busyId === `skill:${sk.id}`} onClick={() => void handleToggleSkill(sk)} className="hs-switch shrink-0">
              <span className="hs-switch-knob" />
            </button>
          </div>
          <p className="mt-2 line-clamp-2 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
            {sk.description || sk.slug}
          </p>
        </div>
        <div className="mt-2.5 flex justify-end border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
          <button type="button" onClick={() => void handlePreviewSkill(sk)} className="flex items-center gap-1 text-[11.5px] font-medium hover:underline" style={{ color: 'var(--text-secondary)' }}>
            <Eye size={12} />
            <span>{t('查看文档', 'View')}</span>
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto px-6 py-6" style={{ background: 'var(--bg-canvas)' }}>
      <div className="mx-auto max-w-[1040px] space-y-5">
        {/* Top Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div>
              <h2 className="text-[22px] font-semibold tracking-tight leading-tight" style={{ color: 'var(--text-primary)' }}>
                {t('hsocial 市场', 'hsocial Market')}
              </h2>
              <p className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                {t('自营平台插件、工作台应用、官方工作流与统一技能库', 'First-party platform plugins, workspace apps, workflows & skills')}
              </p>
            </div>
            <div className="flex items-center rounded-[9px] p-0.5" style={{ background: 'var(--bg-subtle)' }}>
              <button
                type="button"
                onClick={() => setViewTab('discover')}
                className="h-[28px] rounded-[7px] px-3 text-[12.5px] font-medium transition"
                style={{
                  background: viewTab === 'discover' ? 'var(--bg-surface)' : 'transparent',
                  color: viewTab === 'discover' ? 'var(--text-primary)' : 'var(--text-secondary)',
                  boxShadow: viewTab === 'discover' ? '0 1px 2px rgba(0,0,0,0.06)' : undefined,
                }}
              >
                {t('发现', 'Discover')}
              </button>
              <button
                type="button"
                onClick={() => setViewTab('installed')}
                className="flex h-[28px] items-center gap-1.5 rounded-[7px] px-3 text-[12.5px] font-medium transition"
                style={{
                  background: viewTab === 'installed' ? 'var(--bg-surface)' : 'transparent',
                  color: viewTab === 'installed' ? 'var(--text-primary)' : 'var(--text-secondary)',
                  boxShadow: viewTab === 'installed' ? '0 1px 2px rgba(0,0,0,0.06)' : undefined,
                }}
              >
                <span>{t('已安装', 'Installed')}</span>
                <span className="tabular rounded-full px-1.5 py-0.2 text-[10.5px] font-semibold" style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}>
                  {installedCount}
                </span>
                {updatablePlugins.length > 0 && (
                  <span className="tabular rounded-full px-1.5 py-0.2 text-[10px] font-semibold" style={{ background: 'var(--accent)', color: '#ffffff' }}>
                    ↑{updatablePlugins.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search size={13.5} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" style={{ color: 'var(--text-tertiary)' }} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('搜索插件或技能…', 'Search plugins or skills…')}
                className="h-8 w-[190px] rounded-[8px] border pr-2.5 pl-8 text-[12.5px] outline-none sm:w-[230px]"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              />
            </div>

            <button
              type="button"
              onClick={() => setShowLocalPkgModal(true)}
              className="hs-btn-surface flex items-center gap-1.5 !h-8 !px-3 text-[12px]"
              title={t('安装开发者本地 .tgz 插件包或直链 URL', 'Install local .tgz developer package')}
            >
              <Upload size={13} />
              <span>{t('安装本地包', 'Local .tgz')}</span>
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => void refresh(true)}
              title={t('刷新市场目录', 'Refresh marketplace')}
              className="hs-icon-btn !h-8 !w-8 border"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {loading ? <Loader2 size={13.5} className="animate-spin" /> : <RefreshCw size={13.5} />}
            </button>
          </div>
        </div>

        {/* Dedicated Bridge Banner to MCP Control Center */}
        {onOpenMcpCenter && (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border px-4 py-2.5 text-[12px]"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px]" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                <PlugZap size={14} />
              </div>
              <div>
                <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t('第三方与本机已有 MCP 已独立迁至「MCP 管理中心」', 'Third-party & existing agent MCPs now live in MCP Control Center')}
                </span>
                <span className="ml-1.5 hidden md:inline" style={{ color: 'var(--text-tertiary)' }}>
                  {t('· 装过直接管理共享，不再重复安装', '· Manage & share without reinstalling')}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenMcpCenter}
              className="hs-btn-ghost flex items-center gap-1 !h-7 !px-2.5 text-[12px] font-medium"
              style={{ color: 'var(--accent)' }}
            >
              <span>{t('打开 MCP 管理中心', 'Open MCP Center')}</span>
              <ArrowRight size={13} />
            </button>
          </div>
        )}

        {/* Offline Fallback Notice */}
        {market.registryStatus === 'offline' && market.registryError && (
          <div
            className="flex items-center justify-between gap-3 rounded-[10px] border px-3.5 py-2 text-[12px]"
            style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            <div className="flex items-center gap-2">
              <AlertCircle size={14} style={{ color: 'var(--text-tertiary)' }} />
              <span>{t('官方市场目录暂时不可达，当前仅显示本地已安装插件与技能。', 'Marketplace catalog is unreachable; showing locally installed plugins & skills.')}</span>
            </div>
            <button type="button" onClick={() => void refresh(true)} className="shrink-0 font-medium underline" style={{ color: 'var(--text-primary)' }}>
              {t('重试', 'Retry')}
            </button>
          </div>
        )}

        {/* Filter Bar + Official Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center rounded-[9px] p-0.5" style={{ background: 'var(--bg-subtle)' }}>
            {categoryPills.map((pill) => {
              const active = category === pill.id
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setCategory(pill.id)}
                  className="h-[26px] rounded-[7px] px-2.5 text-[12px] font-medium transition"
                  style={{
                    background: active ? 'var(--bg-surface)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    boxShadow: active ? '0 1px 2px rgba(0,0,0,0.06)' : undefined,
                  }}
                >
                  {pill.label}
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">{renderOfficialToolbar()}</div>
        </div>

        {/* ==================== DISCOVER TAB ==================== */}
        {viewTab === 'discover' && (
          <div className="space-y-7">
            {filteredDiscover.apps.length > 0 && (
              <section className="space-y-3">
                <SectionHeading
                  icon={<Blocks size={15} />}
                  title={t('工作台应用', 'Workspace Apps')}
                  subtitle={t('一键热插拔的完整业务工作台、平台适配器与定时任务模板', 'Hot-loadable vertical apps with bundled platforms, tools & schedules')}
                  count={filteredDiscover.apps.length}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredDiscover.apps.map(renderWorkspaceAppCard)}
                </div>
              </section>
            )}

            {filteredDiscover.plugins.length > 0 && (
              <section className="space-y-3">
                <SectionHeading
                  icon={<Package size={15} />}
                  title={t('平台插件', 'Platform Plugins')}
                  subtitle={t('按需安装的社交与业务平台适配器，安装即热加载至工作台与 CLI', 'On-demand platform adapters hot-loaded into workbench & CLI')}
                  count={filteredDiscover.plugins.length}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredDiscover.plugins.map(renderPlatformCard)}
                </div>
              </section>
            )}

            {filteredDiscover.workflows.length > 0 && (
              <section className="space-y-3">
                <SectionHeading
                  icon={<Sparkles size={15} />}
                  title={t('官方工作流', 'Workflows')}
                  count={filteredDiscover.workflows.length}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredDiscover.workflows.map(renderPlatformCard)}
                </div>
              </section>
            )}

            {(filteredDiscover.remoteSkills.length > 0 || filteredDiscover.localSkills.length > 0) && (
              <section className="space-y-3">
                <SectionHeading
                  icon={<BookOpen size={15} />}
                  title={t('技能库 (Skills)', 'Skills Library')}
                  subtitle={t('统一发现项目内与本机 SKILL.md，跨智能体共享', 'Unified SKILL.md hub across projects and agents')}
                  count={filteredDiscover.remoteSkills.length + filteredDiscover.localSkills.length}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredDiscover.remoteSkills.map(renderPlatformCard)}
                  {filteredDiscover.localSkills.map(renderSkillCard)}
                </div>
              </section>
            )}

            {filteredDiscover.total === 0 && (
              <div className="rounded-[12px] border p-8 text-center text-[13px]" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}>
                {category === 'workspace-app' ? (
                  <div className="mx-auto flex max-w-[440px] flex-col items-center">
                    <div className="flex h-11 w-11 items-center justify-center rounded-[12px]" style={{ background: 'var(--fox-soft)', color: 'var(--fox)' }}>
                      <Blocks size={20} />
                    </div>
                    <div className="mt-3 text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {t('工作台插件热插拔宿主已就绪', 'Workspace Plugin Host Ready')}
                    </div>
                    <p className="mt-1.5 text-[12px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                      {t('官方发布工作台应用后将自动出现在此列表，安装即热加载到左侧边栏。你也可以直接安装本地 .tgz 插件包。', 'Published workspace apps appear here automatically. You can also install a local .tgz package now.')}
                    </p>
                    <button type="button" onClick={() => setShowLocalPkgModal(true)} className="hs-btn-primary mt-4 flex h-8 items-center gap-1.5 px-3.5 text-[12px]">
                      <Upload size={13} />
                      <span>{t('安装本地 .tgz 插件包', 'Install Local .tgz Package')}</span>
                    </button>
                  </div>
                ) : (
                  t('当前筛选条件下暂无市场内容。', 'No marketplace items match your filters.')
                )}
              </div>
            )}
          </div>
        )}

        {/* ==================== INSTALLED TAB ==================== */}
        {viewTab === 'installed' && (
          <div className="space-y-7">
            {filteredInstalled.apps.length > 0 && (
              <section className="space-y-3">
                <SectionHeading icon={<Blocks size={15} />} title={t('已安装工作台应用', 'Installed Workspace Apps')} count={filteredInstalled.apps.length} />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredInstalled.apps.map(renderWorkspaceAppCard)}
                </div>
              </section>
            )}

            {filteredInstalled.plugins.length > 0 && (
              <section className="space-y-3">
                <SectionHeading icon={<Package size={15} />} title={t('已安装平台插件', 'Installed Platform Plugins')} count={filteredInstalled.plugins.length} />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredInstalled.plugins.map(renderPlatformCard)}
                </div>
              </section>
            )}

            {filteredInstalled.core.length > 0 && (
              <section className="space-y-3">
                <SectionHeading
                  icon={<BadgeCheck size={15} />}
                  title={t('工作台内置能力', 'Built-in Workbench Capabilities')}
                  count={filteredInstalled.core.length}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {filteredInstalled.core.map((cp) => (
                    <div
                      key={cp.id}
                      className="flex flex-col justify-between rounded-[12px] border p-3.5"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                            <BadgeCheck size={14} className="shrink-0" style={{ color: 'var(--fox)' }} />
                            <span className="truncate">{isEn ? cp.enName : cp.name}</span>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={cp.enabled}
                            disabled={busyId === `core:${cp.id}`}
                            onClick={() => void handleToggleCorePlugin(cp)}
                            className="hs-switch shrink-0"
                          >
                            <span className="hs-switch-knob" />
                          </button>
                        </div>
                        <p className="mt-2 line-clamp-2 text-[11.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                          {isEn ? cp.enDescription : cp.description}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {filteredInstalled.localSkills.length > 0 && (
              <section className="space-y-3">
                <SectionHeading icon={<BookOpen size={15} />} title={t('项目与本机技能', 'Project & Local Skills')} count={filteredInstalled.localSkills.length} />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredInstalled.localSkills.map(renderSkillCard)}
                </div>
              </section>
            )}

            {filteredInstalled.total === 0 && (
              <div className="rounded-[12px] border p-8 text-center text-[13px]" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}>
                {t('当前筛选条件下暂无已安装插件或技能。', 'No installed plugins or skills match your filters.')}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Local .tgz Developer Install Modal */}
      {showLocalPkgModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={() => setShowLocalPkgModal(false)}>
          <div
            className="w-full max-w-[520px] overflow-hidden rounded-[14px] border shadow-2xl"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b px-5 py-3.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <h4 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('安装本地 .tgz 插件包', 'Install Local .tgz Package')}
              </h4>
              <button type="button" onClick={() => setShowLocalPkgModal(false)} className="hs-icon-btn !h-7 !w-7">
                <X size={14} />
              </button>
            </div>
            <div className="space-y-3.5 p-5 text-[12.5px]">
              <p style={{ color: 'var(--text-secondary)' }}>
                {t('面向插件开发者：可直接选择本机打包好的 .tgz 插件包或输入直链 URL 进行安装与热加载。', 'For plugin developers: select a local .tgz archive or direct URL to install and hot-load.')}
              </p>
              <div className="flex gap-2">
                <input
                  value={pluginUrlOrPath}
                  onChange={(e) => setPluginUrlOrPath(e.target.value)}
                  placeholder={t('本机 .tgz 路径或 https://…', 'Local .tgz path or https://…')}
                  className="font-mono-code h-9 flex-1 rounded-[8px] border px-2.5 text-[12px] outline-none"
                  style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                />
                <button type="button" onClick={() => void handlePickLocalTgz()} className="hs-btn-ghost flex items-center gap-1.5 !h-9 !px-3 text-[12px]">
                  <Upload size={13} />
                  <span>{t('选择文件', 'Browse')}</span>
                </button>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowLocalPkgModal(false)} className="hs-btn-ghost !h-8 !px-3 text-[12.5px]">
                  {t('取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  disabled={installingPkg || !pluginUrlOrPath.trim()}
                  onClick={() => void handleInstallLocalOrUrlPkg()}
                  className="hs-btn-primary flex items-center gap-1.5 !h-8 !px-3.5 text-[12.5px]"
                >
                  {installingPkg ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />}
                  <span>{t('立即安装', 'Install')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Skill Preview Modal */}
      {skillPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={() => setSkillPreview(null)}>
          <div
            className="flex max-h-[80vh] w-full max-w-[680px] flex-col overflow-hidden rounded-[14px] border shadow-2xl"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b px-5 py-3.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <div>
                <h4 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>{skillPreview.name}</h4>
                <p className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>{skillPreview.sourceLabel}</p>
              </div>
              <button type="button" onClick={() => setSkillPreview(null)} className="hs-icon-btn !h-7 !w-7">
                <X size={14} />
              </button>
            </div>
            <pre className="font-mono-code flex-1 overflow-auto whitespace-pre-wrap p-5 text-[12px] leading-relaxed" style={{ color: 'var(--text-primary)' }}>
              {skillPreview.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  )
}
