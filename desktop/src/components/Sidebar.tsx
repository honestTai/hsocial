import { formatShortcut } from '../lib/shortcut'
import { DeviceMetricsBadge } from '../features/sidebar/DeviceMetricsBadge'
import { buildSidebarSessionIndex } from '../features/sidebar/sidebar-index'
import { BrandOrbitLoader } from './BrandOrbitLoader'
import { SmoothCollapse } from './SmoothCollapse'
import {
  Archive,
  ArchiveRestore,
  BarChart3,
  Blocks,
  BookOpen,
  Bug,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clapperboard,
  CornerDownRight,
  Download,
  ExternalLink,
  Film,
  FolderKanban,
  FolderPlus,
  Globe,
  LayoutGrid,
  Megaphone,
  Network,
  Palette,
  PlugZap,
  Puzzle,
  Radio,
  Rocket,
  Sliders,
  Sparkles,
  Bot,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Smartphone,
  SquarePen,
  Star,
  Store,
  Trash2,
  TrendingUp,
  Tv,
  Video,
  Wand2,
  Wrench,
  X,
} from 'lucide-react'
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ConfirmRequest } from './ConfirmModal'
import { isMacDesktop, openExternalUrl } from '../lib/api'
import {
  HSOCIAL_GITHUB_REPO_URL,
  shouldShowSidebarStarEntry,
  useGitHubStarPromptPrefs,
} from '../lib/github-star'
import { useDesktopI18n } from '../lib/i18n'
import { SidebarGitHubStarEntry } from './GitHubStarPrompts'
import {
  filterEnabledSidebarWorkspaceApps,
  resolveWorkspaceAppSidebarMode,
} from '../lib/workspace-apps'
import type {
  AcpAgentInfo,
  AcpSessionSummary,
  DoctorCheck,
  NavTab,
  RemotePeerSummary,
  StarPromptStatus,
  ThemeMode,
  UpdaterStatusSnapshot,
  WorkbenchProject,
  WorkspaceAppDescriptor,
} from '../types'
import { AgentMark } from './AgentMark'
import { selectVisibleSidebarChildren } from '../features/sessions/subagents/subagent-bar-model'
import { DeviceScopePicker } from './DeviceScopePicker'
import { DeviceTools } from './DeviceTools'
import { HostProjects, type RenderSessionsOptions } from './HostProjects'
import { NeedsYou } from './NeedsYou'
import { resolveScopeHost, type NeedsYouItem } from '../lib/session-attention'
import {
  buildSessionTree,
  DEFAULT_VISIBLE_PER_PROJECT,
  getScheduleGroupInfo,
  groupByTimeBucket,
  isEscalatedScheduleTitle,
  matchesSessionQuery,
  sliceVisibleRoots,
  stripScheduleTitlePrefix,
  timeBucketLabel,
  treeHasMatchingDescendant,
  type SessionTreeNode,
  type SessionViewFilter,
} from '../lib/session-organize'
import { OsGlyph, peerTransportLabel } from './OsGlyph'

export type SidebarPanel = 'sessions' | 'devices'

interface SidebarProps {
  updaterStatus?: UpdaterStatusSnapshot
  updateNotice?: ReactNode
  onOpenUpdates: () => void
  collapsed: boolean
  pinned?: boolean
  onTogglePin?: () => void
  isOverlay?: boolean
  onCloseOverlay?: () => void
  onToggleCollapse: () => void
  activePanel?: SidebarPanel
  onSelectPanel?: (panel: SidebarPanel) => void
  canBack: boolean
  canForward: boolean
  onBack: () => void
  onForward: () => void
  activeTab: NavTab
  onSelectTab: (tab: NavTab) => void
  localPlatform?: string
  acpSessions: AcpSessionSummary[]
  activeSessionId: string | null
  activeSessionHostId?: string
  selectedHostId?: string
  /** Device scope = the host new sessions start on. */
  onSelectHost?: (hostId: string) => void
  runningSessionIds: Set<string>
  remotePeers?: RemotePeerSummary[]
  /** Sessions waiting on the user, across every device. */
  needsYouItems: NeedsYouItem[]
  peerSessionsByHost?: Record<string, AcpSessionSummary[]>
  peerRunningIdsByHost?: Record<string, string[]>
  onSelectAcpSession: (sessionId: string) => void
  onSelectPeerSession?: (hostId: string, sessionId: string) => void
  onNewAcpSession: (targetHostId?: string, agent?: AcpAgentInfo) => void
  onDeleteAcpSession: (sessionId: string) => void
  onDeletePeerSession?: (hostId: string, sessionId: string) => void
  onExpandPeerHost?: (hostId: string) => void
  onRequestConfirm?: (req: ConfirmRequest) => void
  onRenameSession?: (hostId: string, sessionId: string, title: string) => void
  onTogglePinSession?: (hostId: string, sessionId: string, pinned: boolean) => void
  onToggleArchiveSession?: (hostId: string, sessionId: string, archived: boolean) => void
  onArchiveSessions?: (
    hostId: string,
    opts: {
      sessionIds?: string[]
      olderThanDays?: number
      projectId?: string | null
      scheduleId?: string | null
      scope?: 'all' | 'normal' | 'schedule'
      keepRecent?: number
      keepRecentPerProject?: number
      keepRecentPerSchedule?: number
    },
  ) => void
  onOpenSchedule?: (hostId: string, scheduleId?: string | null) => void
  doctorChecks: DoctorCheck[]
  version: string
  themeMode: ThemeMode
  onCycleTheme: () => void
  onOpenSettings: () => void
  onOpenFeedback?: () => void
  onOpenOnboarding?: () => void
  agentUpdatesCount?: number
  onlinePeerCount?: number
  scheduleActiveCount?: number
  scheduleAttentionCount?: number
  todayTokens?: number
  projects?: WorkbenchProject[]
  selectedProjectId?: string | null
  onStartProject: (hostId: string, projectId: string) => void
  onPickProjectFolder?: () => void
  workspaceApps?: WorkspaceAppDescriptor[]
  activeWorkspaceAppId?: string | null
  workspaceAppBadges?: Record<string, number>
  onSelectWorkspaceApp?: (appId: string) => void
  onOpenWorkspaceAppsMarketplace?: () => void
  starStatus?: StarPromptStatus | null
  onStarAction?: (action: 'open_star' | 'mark_starred' | 'dismiss') => void
  onOpenImportSessions?: () => void
  splitLayout?: 1 | 2 | 4
  onToggleSplitMonitor?: () => void
}

function WorkspaceAppIcon({ name, size = 14, color }: { name?: string | null; size?: number; color?: string }) {
  const key = String(name || '').trim().toLowerCase()
  const props = { size, style: color ? { color } : undefined, className: 'shrink-0' }
  switch (key) {
    case 'megaphone':
      return <Megaphone {...props} />
    case 'sparkles':
      return <Sparkles {...props} />
    case 'video':
      return <Video {...props} />
    case 'film':
      return <Film {...props} />
    case 'clapperboard':
      return <Clapperboard {...props} />
    case 'bar-chart':
    case 'barchart':
    case 'analytics':
      return <BarChart3 {...props} />
    case 'trending-up':
    case 'trending':
      return <TrendingUp {...props} />
    case 'globe':
      return <Globe {...props} />
    case 'radio':
      return <Radio {...props} />
    case 'tv':
      return <Tv {...props} />
    case 'palette':
      return <Palette {...props} />
    case 'wand':
    case 'wand2':
      return <Wand2 {...props} />
    case 'rocket':
      return <Rocket {...props} />
    case 'puzzle':
      return <Puzzle {...props} />
    case 'layout-grid':
      return <LayoutGrid {...props} />
    case 'folder-kanban':
    case 'kanban':
      return <FolderKanban {...props} />
    case 'wrench':
      return <Wrench {...props} />
    case 'sliders':
      return <Sliders {...props} />
    default:
      return <Blocks {...props} />
  }
}

function ExplorerSection({
  id,
  title,
  count,
  children,
  action,
}: {
  id: string
  title: string
  count?: number
  children: ReactNode
  action?: ReactNode
}) {
  const key = `hsocial-explorer-folded-${id}`
  const [open, setOpen] = useState(() => localStorage.getItem(key) !== '1')
  return (
    <section className="mb-1.5 min-w-0">
      <div className="flex h-7 items-center gap-1 px-2 text-[var(--text-tertiary)]">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            localStorage.setItem(key, open ? '1' : '0')
            setOpen(!open)
          }}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-[11px] font-semibold tracking-wide uppercase hover:bg-[var(--bg-hover)]"
        >
          <ChevronRight size={11} className={`shrink-0 transition-transform duration-200 ease-out ${open ? 'rotate-90' : ''}`} />
          <span className="truncate">{title}</span>
          {count !== undefined && <span className="ml-auto text-[10.5px] font-medium tabular-nums">{count}</span>}
        </button>
        {action}
      </div>
      <SmoothCollapse open={open} unmountOnExit>
        {children}
      </SmoothCollapse>
    </section>
  )
}

function formatRelativeShort(iso: string, isEn: boolean): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
  if (diffSec < 60) return isEn ? 'now' : '刚刚'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`
  return `${Math.floor(diffSec / 86400)}d`
}

function formatScheduleRunStamp(iso: string, isEn: boolean): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const d = new Date(ts)
  const now = new Date()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startItem = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const dayDiff = Math.floor((startToday - startItem) / 86_400_000)
  if (dayDiff === 0) return isEn ? `Today ${hh}:${mm}` : `今天 ${hh}:${mm}`
  if (dayDiff === 1) return isEn ? `Yesterday ${hh}:${mm}` : `昨天 ${hh}:${mm}`
  const mon = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${mon}-${day} ${hh}:${mm}`
}

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`
  return String(Math.round(tokens))
}

/**
 * Single-column left sidebar:
 * - Clean macOS titlebar clearance with Back/Forward/Collapse controls
 * - Unified Sessions & Workspaces tree (no redundant double 50px icon rail or cramped left terminal)
 * - Compact workspace nav strip (Marketplace / Usage / Devices) + Settings footer
 */
export const Sidebar = memo(function Sidebar({
  collapsed,
  pinned = true,
  isOverlay = false,
  onCloseOverlay,
  onToggleCollapse,
  activePanel,
  onSelectPanel,
  canBack,
  canForward,
  onBack,
  onForward,
  activeTab,
  onSelectTab,
  localPlatform,
  acpSessions,
  activeSessionId,
  activeSessionHostId = 'local',
  selectedHostId = 'local',
  onSelectHost,
  runningSessionIds,
  needsYouItems,
  remotePeers = [],
  peerSessionsByHost = {},
  peerRunningIdsByHost = {},
  onSelectAcpSession,
  onSelectPeerSession,
  onNewAcpSession,
  onDeleteAcpSession,
  onDeletePeerSession,
  onExpandPeerHost,
  onRequestConfirm,
  onRenameSession,
  onTogglePinSession,
  onToggleArchiveSession,
  onArchiveSessions,
  onOpenSchedule,
  doctorChecks,
  version,
  updaterStatus,
  updateNotice,
  onOpenUpdates,
  themeMode,
  onCycleTheme,
  onOpenSettings,
  onOpenFeedback,
  onOpenOnboarding,
  agentUpdatesCount = 0,
  onlinePeerCount = 0,
  scheduleActiveCount = 0,
  scheduleAttentionCount = 0,
  todayTokens = 0,
  projects = [],
  selectedProjectId = null,
  onStartProject,
  onPickProjectFolder,
  workspaceApps = [],
  activeWorkspaceAppId = null,
  workspaceAppBadges = {},
  onSelectWorkspaceApp,
  onOpenWorkspaceAppsMarketplace,
  starStatus = null,
  onStarAction,
  onOpenImportSessions,
  splitLayout = 1,
  onToggleSplitMonitor,
}: SidebarProps) {
  const { isEn, toggleLang, t } = useDesktopI18n()
  const { prefs: starPrefs, markStarred: markLocalStarred, dismissSidebar: dismissLocalSidebarStar } =
    useGitHubStarPromptPrefs()
  const showSidebarStar = shouldShowSidebarStarEntry(starPrefs, starStatus?.state)
  const handleSidebarStarOpen = () => {
    markLocalStarred()
    if (onStarAction) onStarAction('open_star')
    else void openExternalUrl(starStatus?.repoUrl || HSOCIAL_GITHUB_REPO_URL)
  }
  const handleSidebarStarDismiss = () => {
    dismissLocalSidebarStar()
    onStarAction?.('dismiss')
  }
  const [workspaceAppsExpanded, setWorkspaceAppsExpanded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('hsocial-sidebar-workspace-apps-folded') !== '1'
    } catch {
      return true
    }
  })
  const sidebarWorkspaceApps = useMemo(() => filterEnabledSidebarWorkspaceApps(workspaceApps), [workspaceApps])
  const workspaceAppsMode = resolveWorkspaceAppSidebarMode(sidebarWorkspaceApps.length)
  const [expandedHosts, setExpandedHosts] = useState<Set<string>>(() => new Set((localStorage.getItem('hsocial-folded-devices') ?? '').includes('"local"') ? [] : ['local']))
  const [internalPanel, setInternalPanel] = useState<SidebarPanel>('sessions')
  const panel = activePanel ?? internalPanel
  const setPanel = (next: SidebarPanel) => {
    setInternalPanel(next)
    onSelectPanel?.(next)
  }

  const [width, setWidth] = useState(() =>
    Math.max(236, Math.min(380, Number(localStorage.getItem('hsocial-left-width')) || 266)),
  )
  const [pins, setPins] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('hsocial-pins') || '[]')
      return Array.isArray(saved) ? saved : []
    } catch {
      return []
    }
  })
  const [searchQuery, setSearchQuery] = useState('')
  const [viewFilter, setViewFilter] = useState<SessionViewFilter>('active')
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set())
  const [foldedScheduleGroups, setFoldedScheduleGroups] = useState<Set<string>>(() => new Set())
  const [expandedParents, setExpandedParents] = useState<Set<string>>(() => new Set())
  const [expandedAllChildrenParents, setExpandedAllChildrenParents] = useState<Set<string>>(() => new Set())
  const [archivedLimit, setArchivedLimit] = useState(30)
  const [tidyMenuOpen, setTidyMenuOpen] = useState(false)
  const tidyRef = useRef<HTMLDivElement>(null)

  const deferredSearchQuery = useDeferredValue(searchQuery)
  const visiblePeers = useMemo(() => remotePeers.filter((p) => !p.revoked), [remotePeers])
  const pinSet = useMemo(() => new Set(pins), [pins])
  const [showAllPref, setShowAllPref] = useState(() => localStorage.getItem('hsocial-device-scope-v2') !== 'one')
  const showAll = showAllPref && visiblePeers.length > 0
  const scopeHost = resolveScopeHost(selectedHostId, visiblePeers.map((p) => p.hostId))
  const contextHost = showAll && activeTab === 'session' ? activeSessionHostId : scopeHost
  const setShowAll = (next: boolean) => {
    setShowAllPref(next)
    localStorage.setItem('hsocial-device-scope-v2', next ? 'all' : 'one')
  }
  // Devices are open when they first show up online; folding one is remembered.
  const [foldedHosts, setFoldedHosts] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem('hsocial-folded-devices') || '[]') as string[]) } catch { return new Set() }
  })
  const openedHosts = useRef(new Set<string>())
  const onlineHosts = visiblePeers.filter((p) => p.online).map((p) => p.hostId).join()
  useEffect(() => {
    if (!showAll) return
    const fresh = onlineHosts.split(',').filter((id) => id && !openedHosts.current.has(id) && !foldedHosts.has(id))
    if (!fresh.length) return
    for (const id of fresh) { openedHosts.current.add(id); onExpandPeerHost?.(id) }
    setExpandedHosts((prev) => new Set([...prev, ...fresh]))
  }, [showAll, onlineHosts, foldedHosts, onExpandPeerHost])
  // One menu for every session action: opened from the row's ⋯ button or by right-click.
  const [rowMenu, setRowMenu] = useState<{
    hostId: string
    sessionId: string
    title: string
    pinned: boolean
    archived: boolean
    running: boolean
    canDelete: boolean
    canEdit: boolean
    x: number
    y: number
  } | null>(null)
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!rowMenu) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e instanceof MouseEvent && menuRef.current?.contains(e.target as Node)) return
      setRowMenu(null)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', close)
      window.removeEventListener('blur', close)
    }
  }, [rowMenu])
  useEffect(() => {
    if (!tidyMenuOpen) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e instanceof MouseEvent && tidyRef.current?.contains(e.target as Node)) return
      setTidyMenuOpen(false)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', close)
    }
  }, [tidyMenuOpen])
  useEffect(() => {
    localStorage.setItem('hsocial-left-width', String(width))
  }, [width])
  useEffect(() => {
    localStorage.setItem('hsocial-pins', JSON.stringify(pins))
  }, [pins])

  const allDevices = useMemo(
    () => [
      { hostId: 'local', name: t('本机', 'This device'), online: true, grant: 'full' as const },
      ...visiblePeers.map((p) => ({ hostId: p.hostId, name: p.name, online: p.online, grant: p.grant })),
    ],
    [t, visiblePeers],
  )

  const isSearching = deferredSearchQuery.trim().length > 0
  const {
    activeScopedRows,
    scheduledScopedRows,
    archivedScopedRows,
    runningScopedRows,
    runningScheduledCount,
    pinnedSessions,
    pinnedKeySet,
    pinnedScheduledSessions,
    pinnedScheduledKeySet,
    scheduledKeySet,
  } = useMemo(
    () =>
      buildSidebarSessionIndex({
        allDevices,
        acpSessions,
        peerSessionsByHost,
        runningSessionIds,
        peerRunningIdsByHost,
        pinSet,
        showAll,
        scopeHost,
        searchQuery: deferredSearchQuery,
      }),
    [allDevices, acpSessions, peerSessionsByHost, runningSessionIds, peerRunningIdsByHost, pinSet, showAll, scopeHost, deferredSearchQuery],
  )

  const runningByHost = useMemo(() => {
    const counts: Record<string, number> = { local: runningSessionIds.size }
    for (const p of visiblePeers) counts[p.hostId] = peerRunningIdsByHost[p.hostId]?.length ?? 0
    return counts
  }, [peerRunningIdsByHost, runningSessionIds.size, visiblePeers])

  function togglePinSession(hostId: string, sessionId: string, currentlyPinned: boolean) {
    const key = `${hostId}:${sessionId}`
    const nextPinned = !currentlyPinned
    if (onTogglePinSession) {
      onTogglePinSession(hostId, sessionId, nextPinned)
      setPins((prev) => (nextPinned ? prev : prev.filter((k) => k !== key)))
    } else {
      setPins((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
    }
  }

  function toggleGroupExpanded(groupKey: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }

  function toggleScheduleGroupFolded(groupKey: string) {
    setFoldedScheduleGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }

  function toggleParentExpanded(parentKey: string) {
    setExpandedParents((prev) => {
      const next = new Set(prev)
      if (next.has(parentKey)) next.delete(parentKey)
      else next.add(parentKey)
      return next
    })
  }

  function autoHideIfOverlay() {
    if (!pinned || isOverlay) {
      onCloseOverlay?.()
    }
  }

  function openSessionByHost(hostId: string, sessionId: string) {
    if (hostId === 'local') onSelectAcpSession(sessionId)
    else onSelectPeerSession?.(hostId, sessionId)
    autoHideIfOverlay()
  }

  function group(id: string, label: string, items: typeof pinnedSessions) {
    return (
      <ExplorerSection id={id} title={label} count={items.length}>
        <div className="space-y-0.5 px-2">
          {items.map(({ key, s, device, running, isPinned }) => {
            const selected =
              activeTab === 'session' && activeSessionHostId === device.hostId && s.id === activeSessionId
            const canEdit = device.hostId === 'local' || (device.online && device.grant !== 'readonly')
            const canDelete = device.hostId === 'local' || (canEdit && Boolean(onDeletePeerSession))
            const sub = [showAll && device.hostId !== 'local' ? device.name : '', s.projectName || ''].filter(Boolean).join(' · ')
            return (
              <div
                key={key}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setRowMenu({
                    hostId: device.hostId,
                    sessionId: s.id,
                    title: s.title,
                    pinned: isPinned,
                    archived: Boolean(s.archived),
                    running,
                    canDelete,
                    canEdit,
                    x: e.clientX,
                    y: e.clientY,
                  })
                }}
                className="group flex items-center rounded-[8px] px-2 transition hover:bg-[var(--bg-hover)]"
                style={{ background: selected || rowMenu?.sessionId === s.id ? 'var(--bg-selected)' : undefined }}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left text-[12.5px]"
                  style={{
                    color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                    fontWeight: selected ? 550 : 450,
                  }}
                  onClick={() => openSessionByHost(device.hostId, s.id)}
                >
                  <AgentMark agentId={s.agentId} size={14} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{s.title}</span>
                    {sub && <span className="block truncate text-[10.5px] text-[var(--text-tertiary)]">{sub}</span>}
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-0.5">
                  {running && (
                    <span
                      className="ks-turn-dot mr-1 h-[6.5px] w-[6.5px] rounded-full group-hover:hidden"
                      style={{ background: 'var(--loading-ember)' }}
                    />
                  )}
                  <button
                    type="button"
                    className="hs-icon-btn hidden !h-5 !w-5 group-hover:inline-flex focus:inline-flex"
                    title={t('取消置顶', 'Unpin')}
                    onClick={() => togglePinSession(device.hostId, s.id, true)}
                  >
                    <PinOff size={12} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </ExplorerSection>
    )
  }

  const toggleHostExpanded = (hostId: string) => {
    setFoldedHosts((prev) => {
      const next = new Set(prev)
      if (expandedHosts.has(hostId)) next.add(hostId)
      else next.delete(hostId)
      localStorage.setItem('hsocial-folded-devices', JSON.stringify([...next]))
      return next
    })
    setExpandedHosts((prev) => {
      const next = new Set(prev)
      if (next.has(hostId)) {
        next.delete(hostId)
      } else {
        next.add(hostId)
        if (hostId !== 'local') onExpandPeerHost?.(hostId)
      }
      return next
    })
  }

  useEffect(() => {
    if (contextHost) setExpandedHosts((prev) => (prev.has(contextHost) ? prev : new Set(prev).add(contextHost)))
  }, [contextHost, activeSessionId, selectedProjectId])

  if (collapsed) return null

  const startProject = (hostId: string, projectId: string) => {
    onStartProject(hostId, projectId)
    autoHideIfOverlay()
  }

  const isMacNative = isMacDesktop()
  const hostPlatform = localPlatform || (isMacNative ? 'darwin' : 'win32')
  const needsYou = (
    <NeedsYou
      items={needsYouItems}
      onOpen={(item) => {
        if (item.hostId === 'local') onSelectAcpSession(item.sessionId)
        else onSelectPeerSession?.(item.hostId, item.sessionId)
        autoHideIfOverlay()
      }}
    />
  )
  const doctorOk = doctorChecks.length === 0 || doctorChecks.every((c) => c.ok)
  const floating = !pinned || isOverlay

  return (
    <aside
      aria-label={t('会话与工作区侧边栏', 'Sessions & workspace sidebar')}
      className={`flex h-full shrink-0 select-none flex-col ${
 floating ? 'fixed inset-y-0 left-0 z-30 max-w-[85vw] border-r' : 'relative'
 }`}
      style={{
        width,
        background: 'var(--bg-sidebar)',
        borderColor: floating ? 'var(--border-strong)' : 'transparent',
      }}
    >
      {/* Top Window Bar (macOS traffic-light safe) */}
      <div
        data-tauri-drag-region
        className={`flex h-[46px] shrink-0 items-center justify-between gap-1 px-2.5 ${
 isMacNative ? 'pl-[76px]' : ''
 }`}
      >
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={onToggleCollapse}
            title={`${t('收起侧边栏', 'Hide sidebar')} (${formatShortcut('mod+b')})`}
            className="hs-icon-btn !h-7 !w-7"
          >
            <PanelLeftClose size={15} />
          </button>
          <button
            type="button"
            onClick={onBack}
            disabled={!canBack}
            title={t('后退', 'Back')}
            className="hs-icon-btn !h-7 !w-7"
          >
            <ChevronLeft size={14.5} />
          </button>
          <button
            type="button"
            onClick={onForward}
            disabled={!canForward}
            title={t('前进', 'Forward')}
            className="hs-icon-btn !h-7 !w-7"
          >
            <ChevronRight size={14.5} />
          </button>
        </div>

        <div className="flex items-center gap-0.5">
          {onToggleSplitMonitor && (
            <button
              type="button"
              onClick={() => {
                onToggleSplitMonitor()
                autoHideIfOverlay()
              }}
              title={splitLayout > 1 ? t('返回单窗会话', 'Back to single session') : t('实时会话拓扑与分屏监控', 'Live session topology & split monitor')}
              className="hs-icon-btn !h-7 !w-7"
              style={splitLayout > 1 ? { background: 'var(--bg-selected)', color: 'var(--fox)' } : undefined}
            >
              <Network size={14} />
            </button>
          )}
          {onOpenImportSessions && (
            <button
              type="button"
              onClick={() => {
                onOpenImportSessions()
                autoHideIfOverlay()
              }}
              title={t('一键导入 Claude Code / Codex / T3 Code 历史会话', 'Import Claude Code / Codex / T3 Code sessions')}
              className="hs-icon-btn !h-7 !w-7"
            >
              <Download size={13.5} />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onNewAcpSession(contextHost)
              autoHideIfOverlay()
            }}
            title={`${t('新建会话', 'New session')} (${formatShortcut('mod+n')})`}
            className="flex h-7 items-center gap-1.5 rounded-[8px] px-2 text-[12px] font-medium transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-primary)' }}
          >
            <SquarePen size={14} style={{ color: 'var(--fox)' }} />
            <span>{t('新建', 'New')}</span>
          </button>
        </div>
      </div>

      {/* Optional compact Sessions / Devices pill switcher when user has paired devices or opens devices */}
      {(
        <div className="shrink-0 px-2.5 pb-1.5">
          <div className="hs-seg grid w-full grid-cols-2">
            <button
              type="button"
              onClick={() => setPanel('sessions')}
              className={`hs-seg-btn !h-[24px] justify-center !text-[11.5px] ${panel === 'sessions' ? 'hs-seg-btn-active' : ''}`}
            >
              <span>{t('会话', 'Sessions')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPanel('devices')
                for (const p of visiblePeers) if (p.online) onExpandPeerHost?.(p.hostId)
              }}
              className={`hs-seg-btn !h-[24px] justify-center !text-[11.5px] ${panel === 'devices' ? 'hs-seg-btn-active' : ''}`}
            >
              <Bot size={12} className="mr-1" />
              <span>{t('智能体', 'Agents')}</span>
            </button>
          </div>
        </div>
      )}

      <div className="shrink-0 space-y-0.5 px-2 pb-1">
        {([
          { id: 'bots', label: t('助理', 'Assistant'), Icon: Sparkles, alertBadge: 0, countBadge: 0 },
          { id: 'schedules', label: t('定时', 'Schedules'), Icon: CalendarClock, alertBadge: scheduleAttentionCount, countBadge: scheduleActiveCount },
          { id: 'wiki', label: t('知识库', 'Wiki'), Icon: BookOpen, alertBadge: 0, countBadge: 0 },
          { id: 'artifacts', label: 'Artifact', Icon: LayoutGrid, alertBadge: 0, countBadge: 0 },
          { id: 'mcp', label: 'MCP', Icon: PlugZap, alertBadge: 0, countBadge: 0 },
        ] as const).map(({ id, label, Icon, alertBadge, countBadge }) => (
          <button
            key={id}
            type="button"
            aria-current={activeTab === id ? 'page' : undefined}
            onClick={() => {
              onSelectTab(id)
              autoHideIfOverlay()
            }}
            className="flex h-8 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[12.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{ background: activeTab === id ? 'var(--bg-selected)' : undefined, color: activeTab === id ? 'var(--text-primary)' : 'var(--text-secondary)' }}
          >
            <Icon size={14} style={{ color: activeTab === id ? 'var(--fox)' : 'var(--icon-default)' }} />
            <span className="flex-1 truncate">{label}</span>
            {alertBadge > 0 ? (
              <span className="tabular-nums rounded-full px-1.5 py-0.2 text-[10px] font-semibold" style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}>
                {alertBadge}
              </span>
            ) : countBadge > 0 ? (
              <span className="tabular-nums rounded-full px-1.5 py-0.2 text-[10px] font-medium" style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}>
                {countBadge}
              </span>
            ) : null}
          </button>
        ))}

        {/* Workspace App Plugins Slot: below Artifact, above All Devices */}
        {workspaceAppsMode === 'empty' ? (
          <button
            type="button"
            onClick={() => {
              onOpenWorkspaceAppsMarketplace?.()
              autoHideIfOverlay()
            }}
            title={t('前往市场探索并安装工作台插件', 'Explore and install workspace plugins in Marketplace')}
            className="group flex h-8 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[12.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Blocks size={14} className="shrink-0" style={{ color: 'var(--icon-default)' }} />
            <span className="flex-1 truncate">{t('插件', 'Plugins')}</span>
            <span
              className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium transition-colors group-hover:bg-[var(--fox-soft)] group-hover:text-[var(--fox-ink)]"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
            >
              {t('去市场', 'Market')}
            </span>
          </button>
        ) : workspaceAppsMode === 'flat' ? (
          <div className="space-y-0.5">
            {sidebarWorkspaceApps.map((app, idx) => {
              const active = activeTab === 'workspace-app' && activeWorkspaceAppId === app.id
              const badge = workspaceAppBadges[app.id] ?? 0
              const label = isEn ? app.sidebar?.enLabel || app.enName || app.name : app.sidebar?.label || app.name
              return (
                <div key={app.id} className="flex items-center gap-0.5">
                  <button
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      onSelectWorkspaceApp?.(app.id)
                      autoHideIfOverlay()
                    }}
                    className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2.5 text-left text-[12.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: active ? 'var(--bg-selected)' : undefined,
                      color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    <WorkspaceAppIcon
                      name={app.sidebar?.icon}
                      size={14}
                      color={active ? 'var(--fox)' : 'var(--icon-default)'}
                    />
                    <span className="flex-1 truncate">{label}</span>
                    {badge > 0 && (
                      <span
                        className="tabular-nums rounded-full px-1.5 py-0.2 text-[10px] font-semibold"
                        style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
                      >
                        {badge > 99 ? '99+' : badge}
                      </span>
                    )}
                  </button>
                  {idx === 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenWorkspaceAppsMarketplace?.()
                        autoHideIfOverlay()
                      }}
                      title={t('在市场中发现更多工作台插件', 'Browse more workspace plugins')}
                      aria-label={t('发现更多工作台插件', 'Browse more workspace plugins')}
                      className="flex h-8 w-7 shrink-0 items-center justify-center rounded-[8px] transition-colors hover:bg-[var(--bg-hover)]"
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      <Plus size={13} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="pt-0.5">
            <div className="flex h-7 items-center gap-0.5 px-1">
              <button
                type="button"
                aria-expanded={workspaceAppsExpanded}
                onClick={() => {
                  const next = !workspaceAppsExpanded
                  setWorkspaceAppsExpanded(next)
                  try {
                    localStorage.setItem('hsocial-sidebar-workspace-apps-folded', next ? '0' : '1')
                  } catch {}
                }}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[7px] px-1.5 text-left text-[11px] font-semibold transition-colors hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {workspaceAppsExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <span className="truncate">{t('工作台插件', 'Workspace Plugins')}</span>
                <span className="ml-auto text-[10.5px] font-medium tabular-nums">
                  {sidebarWorkspaceApps.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onOpenWorkspaceAppsMarketplace?.()
                  autoHideIfOverlay()
                }}
                title={t('在市场中发现更多工作台插件', 'Browse more workspace plugins')}
                aria-label={t('发现更多工作台插件', 'Browse more workspace plugins')}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] transition-colors hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-tertiary)' }}
              >
                <Plus size={12.5} />
              </button>
            </div>
            {workspaceAppsExpanded && (
              <div className="mt-0.5 space-y-0.5">
                {sidebarWorkspaceApps.map((app) => {
                  const active = activeTab === 'workspace-app' && activeWorkspaceAppId === app.id
                  const badge = workspaceAppBadges[app.id] ?? 0
                  const label = isEn ? app.sidebar?.enLabel || app.enName || app.name : app.sidebar?.label || app.name
                  return (
                    <button
                      key={app.id}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => {
                        onSelectWorkspaceApp?.(app.id)
                        autoHideIfOverlay()
                      }}
                      className="flex h-8 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[12.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: active ? 'var(--bg-selected)' : undefined,
                        color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                      }}
                    >
                      <WorkspaceAppIcon
                        name={app.sidebar?.icon}
                        size={14}
                        color={active ? 'var(--fox)' : 'var(--icon-default)'}
                      />
                      <span className="flex-1 truncate">{label}</span>
                      {badge > 0 && (
                        <span
                          className="tabular-nums rounded-full px-1.5 py-0.2 text-[10px] font-semibold"
                          style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
                        >
                          {badge > 99 ? '99+' : badge}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Scroll Area */}
      {panel === 'devices' ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {needsYou}
          <DeviceTools
            key={contextHost}
            initialHost={contextHost}
            peers={visiblePeers}
            platform={localPlatform}
            onManage={() => {
              onSelectTab('mobile')
              autoHideIfOverlay()
            }}
            onNew={(host, agent) => {
              onNewAcpSession(host, agent)
              autoHideIfOverlay()
            }}
          />
        </div>
      ) : (
        <>
        <DeviceScopePicker
          localPlatform={hostPlatform}
          peers={visiblePeers}
          hostId={scopeHost}
          showAll={showAll}
          runningByHost={runningByHost}
          onSelect={(hostId) => {
            setShowAll(false)
            onSelectHost?.(hostId)
          }}
          onShowAll={() => {
            setShowAll(true)
            for (const p of visiblePeers) if (p.online) onExpandPeerHost?.(p.hostId)
          }}
          onManage={() => {
            onSelectTab('mobile')
            autoHideIfOverlay()
          }}
        />

        {/* Compact Search & View Filter Strip */}
        <div className="shrink-0 space-y-1.5 px-2.5 pb-1.5">
          <div
            className="flex h-[28px] items-center gap-1.5 rounded-[8px] border px-2 transition focus-within:border-[var(--border-strong)]"
            style={{ background: 'var(--bg-hover)', borderColor: 'var(--border-subtle)' }}
          >
            <Search size={12.5} className="shrink-0" style={{ color: 'var(--text-tertiary)' }} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && searchQuery) {
                  e.stopPropagation()
                  setSearchQuery('')
                }
              }}
              placeholder={
                viewFilter === 'archived'
                  ? t('搜索归档会话…', 'Search archived…')
                  : viewFilter === 'scheduled'
                    ? t('搜索定时会话或任务名…', 'Search scheduled…')
                    : t('搜索会话、项目或模型…', 'Filter sessions…')
              }
              aria-label={t('搜索会话', 'Search sessions')}
              className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--text-placeholder)]"
              style={{ color: 'var(--text-primary)' }}
            />
            {searchQuery && (
              <button
                type="button"
                aria-label={t('清空搜索', 'Clear search')}
                onClick={() => setSearchQuery('')}
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-[var(--bg-selected)]"
                style={{ color: 'var(--text-tertiary)' }}
              >
                <X size={11} />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex min-w-0 flex-wrap items-center gap-0.5">
              {(
                [
                  { id: 'active' as const, label: t('活跃', 'Active'), count: activeScopedRows.length, show: true, title: t('正常对话会话', 'Normal conversations') },
                  {
                    id: 'scheduled' as const,
                    label: t('定时', 'Scheduled'),
                    count: scheduledScopedRows.length,
                    show: true,
                    title: t('定时任务产生的会话', 'Sessions created by scheduled tasks'),
                  },
                  {
                    id: 'running' as const,
                    label: t('进行中', 'Running'),
                    count: runningScopedRows.length,
                    show: runningScopedRows.length > 0 || viewFilter === 'running',
                    title: t('正在运行中的会话', 'Running sessions'),
                  },
                  { id: 'archived' as const, label: t('归档', 'Archived'), count: archivedScopedRows.length, show: true, title: t('已归档会话', 'Archived sessions') },
                ] as const
              )
                .filter((tab) => tab.show)
                .map((tab) => {
                  const active = viewFilter === tab.id
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      title={tab.title}
                      onClick={() => {
                        setViewFilter(tab.id)
                        setTidyMenuOpen(false)
                        if (tab.id === 'archived') setArchivedLimit(30)
                      }}
                      className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[6px] px-1.5 text-[11px] font-medium transition hover:bg-[var(--bg-hover)]"
                      style={{
                        background: active ? 'var(--bg-selected)' : undefined,
                        color: active ? 'var(--text-primary)' : 'var(--text-tertiary)',
                      }}
                    >
                      {((tab.id === 'running' && runningScopedRows.length > 0) ||
                        (tab.id === 'scheduled' && runningScheduledCount > 0)) && (
                        <span className="ks-turn-dot h-[5.5px] w-[5.5px] rounded-full" style={{ background: 'var(--loading-ember)' }} />
                      )}
                      <span>{tab.label}</span>
                      {tab.count > 0 && (
                        <span
                          className="tabular-nums text-[10px]"
                          style={{ color: active ? 'var(--text-secondary)' : 'var(--text-disabled)' }}
                        >
                          {tab.count}
                        </span>
                      )}
                    </button>
                  )
                })}
            </div>

            {onArchiveSessions &&
              ((viewFilter === 'active' && activeScopedRows.length > DEFAULT_VISIBLE_PER_PROJECT) ||
                (viewFilter === 'scheduled' && scheduledScopedRows.length > 0)) && (
              <div ref={tidyRef} className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setTidyMenuOpen((v) => !v)}
                  title={
                    viewFilter === 'scheduled'
                      ? t('收纳旧定时会话到归档', 'Tidy scheduled sessions into archive')
                      : t('收纳旧会话到归档', 'Tidy older sessions into archive')
                  }
                  aria-label={viewFilter === 'scheduled' ? t('收纳定时会话', 'Tidy scheduled sessions') : t('收纳旧会话', 'Tidy old sessions')}
                  aria-expanded={tidyMenuOpen}
                  className="flex h-[22px] items-center gap-1 rounded-[6px] px-1.5 text-[11px] transition hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  <Archive size={11.5} />
                  <span>{t('收纳', 'Tidy')}</span>
                </button>
                {tidyMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 z-40 mt-1 w-[210px] rounded-[10px] border p-1 text-[12px]"
                    style={{
                      background: 'var(--bg-card)',
                      borderColor: 'var(--border-strong)',
                    }}
                  >
                    <div className="px-2 py-1 text-[10.5px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                      {viewFilter === 'scheduled'
                        ? t('一键归档空闲定时会话（保留置顶与运行中）', 'Archive idle scheduled runs (keeps pinned & running)')
                        : t('一键归档空闲旧会话（保留置顶与运行中）', 'Archive idle sessions (keeps pinned & running)')}
                    </div>
                    {(viewFilter === 'scheduled'
                      ? [
                          {
                            label: t('每个定时任务只留最近 5 条', 'Keep 5 latest per schedule'),
                            opts: { scope: 'schedule' as const, keepRecentPerSchedule: DEFAULT_VISIBLE_PER_PROJECT },
                          },
                          {
                            label: t('归档 3 天前定时会话', 'Archive scheduled > 3 days'),
                            opts: { scope: 'schedule' as const, olderThanDays: 3, keepRecent: 3 },
                          },
                          {
                            label: t('归档全部已完成定时会话', 'Archive all finished scheduled'),
                            opts: { scope: 'schedule' as const, keepRecent: 0 },
                          },
                        ]
                      : [
                          {
                            label: t('每个项目只留最近 5 条', 'Keep 5 latest per project'),
                            opts: { scope: 'normal' as const, keepRecentPerProject: DEFAULT_VISIBLE_PER_PROJECT },
                          },
                          {
                            label: t('归档 3 天前空闲会话', 'Archive idle > 3 days'),
                            opts: { scope: 'normal' as const, olderThanDays: 3, keepRecent: 3 },
                          },
                          {
                            label: t('归档 7 天前空闲会话', 'Archive idle > 7 days'),
                            opts: { scope: 'normal' as const, olderThanDays: 7, keepRecent: 3 },
                          },
                        ]
                    ).map((action) => (
                      <button
                        key={action.label}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setTidyMenuOpen(false)
                          if (viewFilter === 'scheduled' && showAll) {
                            const hostIds = Array.from(
                              new Set(
                                scheduledScopedRows
                                  .filter((r) => r.device.hostId === 'local' || (r.device.online && r.device.grant !== 'readonly'))
                                  .map((r) => r.device.hostId),
                              ),
                            )
                            const targets = hostIds.length > 0 ? hostIds : [contextHost]
                            for (const hid of targets) onArchiveSessions(hid, action.opts)
                          } else {
                            onArchiveSessions(contextHost, action.opts)
                          }
                        }}
                        className="flex h-7 w-full items-center gap-2 rounded-[7px] px-2 text-left transition hover:bg-[var(--bg-hover)]"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <Archive size={12} style={{ color: 'var(--text-tertiary)' }} />
                        <span className="truncate">{action.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-0.5">
          {viewFilter === 'active' && needsYou}
          {viewFilter === 'active' && !!pinnedSessions.length && group('pinned', t('置顶', 'Pinned'), pinnedSessions)}
          {viewFilter === 'scheduled' && !!pinnedScheduledSessions.length && group('pinned-scheduled', t('置顶定时', 'Pinned'), pinnedScheduledSessions)}

          {viewFilter === 'scheduled' ? (
            <section aria-label={t('定时任务会话', 'Scheduled sessions')} className="px-2 pb-3">
              {(() => {
                const matched = scheduledScopedRows.filter(({ key, s, device }) => {
                  if (!isSearching && pinnedScheduledKeySet.has(key)) return false
                  if (isSearching && !matchesSessionQuery(s, deferredSearchQuery, device.name)) return false
                  return true
                })
                if (matched.length === 0 && pinnedScheduledSessions.length === 0) {
                  const archivedMatches = isSearching
                    ? archivedScopedRows.filter(({ s, device }) => matchesSessionQuery(s, deferredSearchQuery, device.name)).length
                    : 0
                  return (
                    <div className="px-3 py-8 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                      <div className="mb-1.5 flex justify-center">
                        <CalendarClock size={18} style={{ color: 'var(--text-disabled)' }} />
                      </div>
                      <div>
                        {isSearching
                          ? t('定时会话中没有匹配项', 'No scheduled sessions match')
                          : t('还没有定时任务产生的会话', 'No scheduled sessions yet')}
                      </div>
                      {!isSearching ? (
                        <>
                          <p className="mt-1 text-[11px] leading-relaxed" style={{ color: 'var(--text-disabled)' }}>
                            {t('定时任务触发 AI 执行后，产生的会话会自动收纳在这里，不会打扰正常会话。', 'Sessions started by scheduled jobs appear here so your main chats stay uncluttered.')}
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              onSelectTab('schedules')
                              autoHideIfOverlay()
                            }}
                            className="mt-2.5 inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
                            style={{ color: 'var(--fox)' }}
                          >
                            <CalendarClock size={12} />
                            <span>{t('管理定时任务', 'Open Schedules')}</span>
                          </button>
                        </>
                      ) : archivedMatches > 0 ? (
                        <button
                          type="button"
                          onClick={() => setViewFilter('archived')}
                          className="mt-2 inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
                          style={{ color: 'var(--fox)' }}
                        >
                          <Archive size={12} />
                          <span>{t(`在归档中找到 ${archivedMatches} 条，点击查看`, `View ${archivedMatches} match(es) in Archived`)}</span>
                        </button>
                      ) : null}
                    </div>
                  )
                }

                interface ScheduleGroupBucket {
                  groupKey: string
                  hostId: string
                  deviceName: string
                  online: boolean
                  grant: 'readonly' | 'confirm_writes' | 'full'
                  label: string
                  scheduleId: string | null
                  latestUpdatedAt: string
                  items: AcpSessionSummary[]
                }

                const groupMap = new Map<string, ScheduleGroupBucket>()
                for (const row of matched) {
                  const info = getScheduleGroupInfo(row.s, isEn)
                  const gk = `${row.device.hostId}:${info.key}`
                  let bucket = groupMap.get(gk)
                  if (!bucket) {
                    bucket = {
                      groupKey: gk,
                      hostId: row.device.hostId,
                      deviceName: row.device.name,
                      online: row.device.online,
                      grant: row.device.grant,
                      label: info.label,
                      scheduleId: info.scheduleId,
                      latestUpdatedAt: row.s.updatedAt,
                      items: [],
                    }
                    groupMap.set(gk, bucket)
                  }
                  bucket.items.push(row.s)
                  if (row.s.updatedAt > bucket.latestUpdatedAt) bucket.latestUpdatedAt = row.s.updatedAt
                }
                const groups = [...groupMap.values()].sort((a, b) => b.latestUpdatedAt.localeCompare(a.latestUpdatedAt))

                return (
                  <div className="space-y-1.5">
                    {groups.map((grp) => {
                      const runSet =
                        grp.hostId === 'local'
                          ? runningSessionIds
                          : new Set(grp.online ? peerRunningIdsByHost[grp.hostId] ?? [] : [])
                      const canEdit = grp.hostId === 'local' || (grp.online && grp.grant !== 'readonly')
                      const canDelete = grp.hostId === 'local' || (canEdit && Boolean(onDeletePeerSession))
                      const hasRunning = grp.items.some((s) => runSet.has(s.id))
                      const hasSelected = activeTab === 'session' && activeSessionHostId === grp.hostId && grp.items.some((s) => s.id === activeSessionId)
                      const open = isSearching || hasSelected || !foldedScheduleGroups.has(grp.groupKey)
                      const roots = buildSessionTree(grp.items)
                      const listExpanded = isSearching || expandedGroups.has(`sched:${grp.groupKey}`)
                      const { visible, hiddenCount } = sliceVisibleRoots(roots, {
                        limit: DEFAULT_VISIBLE_PER_PROJECT,
                        expanded: listExpanded,
                        runningIds: runSet,
                        selectedId: activeTab === 'session' && activeSessionHostId === grp.hostId ? activeSessionId : null,
                      })

                      const renderScheduleNode = (node: SessionTreeNode, depth: number): ReactNode => {
                        const s = node.session
                        const key = `${grp.hostId}:${s.id}`
                        const selected = activeTab === 'session' && activeSessionHostId === grp.hostId && s.id === activeSessionId
                        const isRunning = runSet.has(s.id)
                        const isPinned = s.pinned === true || (s.pinned !== false && pinSet.has(key))
                        const hasChildren = node.children.length > 0
                        const anyChildImportant =
                          hasChildren &&
                          treeHasMatchingDescendant(
                            node,
                            (c) =>
                              runSet.has(c.id) ||
                              (activeTab === 'session' && activeSessionHostId === grp.hostId && c.id === activeSessionId) ||
                              (c.pendingCount ?? 0) > 0,
                          )
                        const anyChildRunning = hasChildren && treeHasMatchingDescendant(node, (c) => runSet.has(c.id))
                        const childrenOpen = hasChildren && (expandedParents.has(key) || isSearching || anyChildImportant)
                        const stripped = stripScheduleTitlePrefix(s.title)
                        const runStamp = formatScheduleRunStamp(s.createdAt || s.updatedAt, isEn)
                        const escalated = isEscalatedScheduleTitle(s.title)
                        const showStampAsTitle = depth === 0 && (!stripped || stripped === grp.label) && Boolean(runStamp)
                        const displayLabel = showStampAsTitle ? runStamp : stripped || s.title
                        const rowTooltip = `${s.title}${runStamp ? ` · ${runStamp}` : ''}`

                        return (
                          <div key={key}>
                            <div>
                              <div
                                className="group relative flex h-[32px] w-full items-center rounded-[8px] transition hover:bg-[var(--bg-hover)]"
                                onContextMenu={(e) => {
                                  e.preventDefault()
                                  setRowMenu({
                                    hostId: grp.hostId,
                                    sessionId: s.id,
                                    title: s.title,
                                    pinned: isPinned,
                                    archived: Boolean(s.archived),
                                    running: isRunning,
                                    canDelete,
                                    canEdit,
                                    x: e.clientX,
                                    y: e.clientY,
                                  })
                                }}
                                style={{
                                  background: selected || rowMenu?.sessionId === s.id ? 'var(--bg-selected)' : undefined,
                                }}
                              >
                                {renaming?.key === key ? (
                                  <input
                                    autoFocus
                                    value={renaming.value}
                                    aria-label={t('重命名会话', 'Rename session')}
                                    onChange={(e) => setRenaming({ key: renaming.key, value: e.target.value })}
                                    onBlur={() => setRenaming(null)}
                                    onKeyDown={(e) => {
                                      if (e.nativeEvent.isComposing) return
                                      if (e.key === 'Escape') setRenaming(null)
                                      if (e.key === 'Enter') {
                                        const next = renaming.value.trim()
                                        if (next && next !== s.title) onRenameSession?.(grp.hostId, s.id, next)
                                        setRenaming(null)
                                      }
                                    }}
                                    className="hs-input mx-1 h-[24px] min-w-0 flex-1 px-2 text-[12.5px]"
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    title={rowTooltip}
                                    onClick={() => openSessionByHost(grp.hostId, s.id)}
                                    className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2.5 text-left text-[12.3px]"
                                    style={{
                                      color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                                      fontWeight: selected ? 550 : 440,
                                    }}
                                  >
                                    {depth > 0 && (
                                      <CornerDownRight
                                        size={11}
                                        className="shrink-0"
                                        style={{ color: 'var(--text-disabled)' }}
                                        aria-hidden="true"
                                      />
                                    )}
                                    <BrandOrbitLoader
                                      kind="agent"
                                      agentId={s.agentId}
                                      size={depth > 0 ? 17 : 19}
                                      loading={isRunning}
                                      tone={grp.hostId !== 'local' ? 'remote' : 'fox'}
                                    />
                                    <span className="min-w-0 flex-1 truncate">{displayLabel}</span>
                                    {escalated && (
                                      <span
                                        className="shrink-0 rounded px-1 py-0.2 text-[9.5px] font-medium"
                                        style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
                                      >
                                        {t('诊断', 'Diag')}
                                      </span>
                                    )}
                                    {!isRunning && (s.pendingCount ?? 0) > 0 && (
                                      <span
                                        className="shrink-0 rounded px-1 py-0.2 text-[9.5px] font-medium"
                                        style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
                                      >
                                        {t('待确认', 'Action')}
                                      </span>
                                    )}
                                    {!isRunning && (s.pendingCount ?? 0) === 0 && s.failed && (
                                      <span
                                        className="h-[6px] w-[6px] shrink-0 rounded-full"
                                        style={{ background: 'var(--danger)' }}
                                        title={t('执行失败', 'Failed')}
                                      />
                                    )}
                                    {isRunning && s.activeCollab && (
                                      <span
                                        className="inline-flex max-w-[92px] shrink-0 items-center gap-1 rounded-[5px] border px-1.5 py-0.2 text-[9.5px] font-medium"
                                        style={{
                                          background: 'var(--bg-surface)',
                                          borderColor: 'var(--border-subtle)',
                                          color: 'var(--text-secondary)',
                                        }}
                                        title={
                                          s.activeCollab.scope === 'device'
                                            ? t(`正在与「${s.activeCollab.targetHostName || '配对设备'}」协作`, `Collaborating with ${s.activeCollab.targetHostName || 'paired device'}`)
                                            : t('正在与子智能体协作', 'Collaborating with sub-agent')
                                        }
                                      >
                                        <BrandOrbitLoader
                                          size={12}
                                          tone={s.activeCollab.scope === 'device' ? 'remote' : 'fox'}
                                        />
                                        <span className="truncate">
                                          {s.activeCollab.scope === 'device'
                                            ? s.activeCollab.targetHostName || t('跨机', 'Peer')
                                            : s.activeCollab.role || s.activeCollab.targetAgentId || t('协作', 'Agent')}
                                        </span>
                                      </span>
                                    )}
                                    {s.delegateRole && (
                                      <span
                                        className="max-w-[74px] shrink-0 truncate rounded px-1 py-0.2 text-[9.5px] font-medium"
                                        style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                                        title={s.delegateRole}
                                      >
                                        {s.delegateRole}
                                      </span>
                                    )}
                                  </button>
                                )}

                                {hasChildren && renaming?.key !== key && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      toggleParentExpanded(key)
                                    }}
                                    aria-expanded={childrenOpen}
                                    title={
                                      childrenOpen
                                        ? t('收起子会话', 'Collapse subtasks')
                                        : t(`展开 ${node.descendantCount} 个子会话`, `Show ${node.descendantCount} subtask(s)`)
                                    }
                                    className="mr-0.5 flex h-[18px] shrink-0 items-center gap-0.5 rounded px-1 text-[10px] font-medium transition hover:bg-[var(--bg-selected)]"
                                    style={{
                                      background: childrenOpen ? 'var(--bg-selected)' : 'var(--bg-subtle)',
                                      color: anyChildRunning ? 'var(--attention)' : 'var(--text-tertiary)',
                                    }}
                                  >
                                    <CornerDownRight size={9.5} />
                                    <span className="tabular-nums">{node.descendantCount}</span>
                                  </button>
                                )}

                                <div className="flex w-[30px] shrink-0 items-center justify-end pr-2">
                                  {isRunning ? (
                                    <span
                                      className="ks-turn-dot h-[7px] w-[7px] rounded-full group-hover:hidden"
                                      style={{ background: 'var(--attention-dot)' }}
                                      title={t('正在执行…', 'Running…')}
                                    />
                                  ) : (
                                    <span className="tabular text-[10.5px] group-hover:hidden" style={{ color: 'var(--text-disabled)' }}>
                                      {isPinned ? <Pin size={10} className="inline" /> : formatRelativeShort(s.updatedAt, isEn)}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    aria-label={t('会话操作', 'Session actions')}
                                    aria-haspopup="menu"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      const r = e.currentTarget.getBoundingClientRect()
                                      setRowMenu({
                                        hostId: grp.hostId,
                                        sessionId: s.id,
                                        title: s.title,
                                        pinned: isPinned,
                                        archived: Boolean(s.archived),
                                        running: isRunning,
                                        canDelete,
                                        canEdit,
                                        x: r.left,
                                        y: r.bottom + 4,
                                      })
                                    }}
                                    className="hidden h-5 w-5 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-selected)] hover:text-[var(--text-primary)] focus:inline-flex group-hover:inline-flex"
                                  >
                                    <MoreHorizontal size={13} />
                                  </button>
                                </div>
                              </div>
                            </div>
                            {hasChildren && (
                              <SmoothCollapse open={childrenOpen} unmountOnExit>
                                {(() => {
                                  const { visible: visibleChildren, hiddenCount } = selectVisibleSidebarChildren(node.children, {
                                    expandedAll: expandedAllChildrenParents.has(key),
                                    isSearching,
                                    activeSessionId: activeSessionHostId === grp.hostId ? activeSessionId : null,
                                    runningSet: runSet,
                                  })
                                  return (
                                    <div
                                      className="mt-0.5 mb-1 ml-[16px] space-y-0.5 border-l pl-2"
                                      style={{ borderColor: 'var(--border-default)' }}
                                    >
                                      {visibleChildren.map((child) => renderScheduleNode(child, depth + 1))}
                                      {(hiddenCount > 0 || expandedAllChildrenParents.has(key)) && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedAllChildrenParents((prev) => {
                                              const next = new Set(prev)
                                              if (next.has(key)) next.delete(key)
                                              else next.add(key)
                                              return next
                                            })
                                          }
                                          className="flex h-[24px] w-full items-center rounded-[6px] px-2 text-[11px] transition hover:bg-[var(--bg-hover)]"
                                          style={{ color: 'var(--text-tertiary)' }}
                                        >
                                          {hiddenCount > 0
                                            ? t(`展开其余 ${hiddenCount} 个子 Agent`, `Show ${hiddenCount} more sub-agents`)
                                            : t('收起部分子 Agent', 'Show fewer sub-agents')}
                                        </button>
                                      )}
                                    </div>
                                  )
                                })()}
                              </SmoothCollapse>
                            )}
                          </div>
                        )
                      }

                      return (
                        <div key={grp.groupKey} className="space-y-0.5">
                          <div className="group/sched flex h-7 items-center gap-1 rounded-[7px] pr-1 pl-1.5 hover:bg-[var(--bg-hover)]">
                            <button
                              type="button"
                              className="hs-icon-btn !h-5 !w-4 shrink-0"
                              aria-expanded={open}
                              onClick={() => toggleScheduleGroupFolded(grp.groupKey)}
                              title={open ? t(`收起「${grp.label}」`, `Collapse ${grp.label}`) : t(`展开「${grp.label}」`, `Expand ${grp.label}`)}
                            >
                              <ChevronRight size={11.5} className={`transition-transform duration-200 ease-out ${open ? 'rotate-90' : ''}`} />
                            </button>
                            <button
                              type="button"
                              aria-expanded={open}
                              onClick={() => toggleScheduleGroupFolded(grp.groupKey)}
                              className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-[12.2px] font-medium"
                              style={{ color: 'var(--text-primary)' }}
                              title={showAll && grp.hostId !== 'local' ? `${grp.deviceName} · ${grp.label}` : grp.label}
                            >
                              <CalendarClock
                                size={12.5}
                                className="shrink-0"
                                style={{ color: hasRunning ? 'var(--fox)' : 'var(--accent)' }}
                              />
                              <span className="min-w-0 flex-1 truncate">{grp.label}</span>
                              {showAll && grp.hostId !== 'local' && (
                                <span className="max-w-[66px] shrink-0 truncate text-[10px] font-normal" style={{ color: 'var(--text-tertiary)' }}>
                                  {grp.deviceName}
                                </span>
                              )}
                            </button>
                            {hasRunning && !open && (
                              <span className="ks-turn-dot h-[6px] w-[6px] shrink-0 rounded-full" style={{ background: 'var(--attention-dot)' }} />
                            )}
                            <span className="text-[10px] tabular-nums" style={{ color: 'var(--text-disabled)' }}>
                              {grp.items.length}
                            </span>
                            {onOpenSchedule && (
                              <button
                                type="button"
                                onClick={() => {
                                  onOpenSchedule(grp.hostId, grp.scheduleId)
                                  autoHideIfOverlay()
                                }}
                                title={t('打开此定时任务配置', 'Open schedule settings')}
                                className="hs-icon-btn !h-5 !w-5 shrink-0 opacity-0 transition-opacity group-hover/sched:opacity-100 focus:opacity-100"
                              >
                                <ExternalLink size={11} />
                              </button>
                            )}
                          </div>
                          <SmoothCollapse open={open} unmountOnExit>
                            <div className="space-y-0.5 pt-0.5 pl-2.5">
                              {visible.map((node) => renderScheduleNode(node, 0))}
                              {!isSearching && roots.length > DEFAULT_VISIBLE_PER_PROJECT && (
                                <div className="flex items-center justify-between px-1 pt-0.5">
                                  <button
                                    type="button"
                                    onClick={() => toggleGroupExpanded(`sched:${grp.groupKey}`)}
                                    className="flex h-[24px] items-center gap-1 rounded-[6px] px-1.5 text-[11px] transition hover:bg-[var(--bg-hover)]"
                                    style={{ color: 'var(--text-tertiary)' }}
                                  >
                                    {hiddenCount > 0 ? (
                                      <>
                                        <ChevronDown size={11.5} />
                                        <span>{t(`展开其余 ${hiddenCount} 条`, `Show ${hiddenCount} more`)}</span>
                                      </>
                                    ) : (
                                      <>
                                        <ChevronUp size={11.5} />
                                        <span>{t('收起', 'Show less')}</span>
                                      </>
                                    )}
                                  </button>
                                  {hiddenCount === 0 && onArchiveSessions && canEdit && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (grp.scheduleId) {
                                          onArchiveSessions(grp.hostId, {
                                            scope: 'schedule',
                                            scheduleId: grp.scheduleId,
                                            keepRecent: DEFAULT_VISIBLE_PER_PROJECT,
                                          })
                                        } else {
                                          const olderIds = roots
                                            .slice(DEFAULT_VISIBLE_PER_PROJECT)
                                            .map((n) => n.session.id)
                                          if (olderIds.length > 0) {
                                            onArchiveSessions(grp.hostId, { sessionIds: olderIds })
                                          }
                                        }
                                      }}
                                      title={t(`归档此任务第 ${DEFAULT_VISIBLE_PER_PROJECT} 条之后的空闲记录`, `Archive idle runs beyond the latest ${DEFAULT_VISIBLE_PER_PROJECT}`)}
                                      className="flex h-[22px] items-center gap-1 rounded-[6px] px-1.5 text-[10.5px] transition hover:bg-[var(--bg-hover)]"
                                      style={{ color: 'var(--text-tertiary)' }}
                                    >
                                      <Archive size={10.5} />
                                      <span>{t('归档更早', 'Archive older')}</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </SmoothCollapse>
                        </div>
                      )
                    })}
                  </div>
                )
              })()}
            </section>
          ) : viewFilter === 'running' ? (
            <section aria-label={t('运行中会话', 'Running sessions')} className="px-2 pb-2">
              {(() => {
                const list = runningScopedRows.filter(
                  ({ s, device }) => !isSearching || matchesSessionQuery(s, deferredSearchQuery, device.name),
                )
                if (list.length === 0) {
                  return (
                    <div className="px-3 py-8 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                      <div>{isSearching ? t('没有匹配的运行中会话', 'No matching running sessions') : t('当前没有运行中的会话', 'No sessions running right now')}</div>
                      <button
                        type="button"
                        onClick={() => setViewFilter('active')}
                        className="mt-2 text-[11.5px] font-medium hover:underline"
                        style={{ color: 'var(--fox)' }}
                      >
                        {t('返回活跃会话', 'Back to active sessions')}
                      </button>
                    </div>
                  )
                }
                return (
                  <div className="space-y-0.5">
                    {list.map(({ key, s, device, isScheduled }) => {
                      const selected = activeTab === 'session' && activeSessionHostId === device.hostId && s.id === activeSessionId
                      const sub = [showAll && device.hostId !== 'local' ? device.name : '', s.projectName || ''].filter(Boolean).join(' · ')
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => openSessionByHost(device.hostId, s.id)}
                          className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
                          style={{
                            background: selected ? 'var(--bg-selected)' : undefined,
                            color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                          }}
                        >
                          <AgentMark agentId={s.agentId} size={14} />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1">
                              {isScheduled && (
                                <CalendarClock
                                  size={11}
                                  className="shrink-0"
                                  style={{ color: 'var(--fox)' }}
                                  aria-label={t('定时任务会话', 'Scheduled session')}
                                />
                              )}
                              <span className="truncate font-medium">{s.title}</span>
                            </span>
                            {sub && <span className="block truncate text-[10.5px] text-[var(--text-tertiary)]">{sub}</span>}
                          </span>
                          <span className="ks-turn-dot h-[7px] w-[7px] shrink-0 rounded-full" style={{ background: device.hostId === 'local' ? 'var(--loading-ember)' : 'var(--loading-remote)' }} />
                        </button>
                      )
                    })}
                  </div>
                )
              })()}
            </section>
          ) : viewFilter === 'archived' ? (
            <section aria-label={t('归档会话', 'Archived sessions')} className="px-2 pb-3">
              {(() => {
                const matched = archivedScopedRows.filter(
                  ({ s, device }) => !isSearching || matchesSessionQuery(s, deferredSearchQuery, device.name),
                )
                if (matched.length === 0) {
                  return (
                    <div className="px-3 py-8 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                      <div>
                        {isSearching
                          ? t('归档中没有匹配的会话', 'No archived sessions match')
                          : t('还没有归档会话', 'No archived sessions yet')}
                      </div>
                      {!isSearching && (
                        <p className="mt-1 text-[11px] leading-relaxed" style={{ color: 'var(--text-disabled)' }}>
                          {t('在会话菜单里点击「归档」即可收纳历史对话，随时找回。', 'Archive older chats from the row menu to keep your sidebar clean.')}
                        </p>
                      )}
                    </div>
                  )
                }
                const visibleSlice = isSearching ? matched : matched.slice(0, archivedLimit)
                const remaining = matched.length - visibleSlice.length
                const buckets = groupByTimeBucket(visibleSlice, (r) => r.s.updatedAt)
                return (
                  <div className="space-y-2">
                    {buckets.map((bucket) => (
                      <div key={bucket.key} className="space-y-0.5">
                        <div className="flex items-center justify-between px-2 pt-1 pb-0.5 text-[10.5px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                          <span>{timeBucketLabel(bucket.key, isEn)}</span>
                          <span className="tabular-nums" style={{ color: 'var(--text-disabled)' }}>{bucket.items.length}</span>
                        </div>
                        {bucket.items.map(({ key, s, device, running, isScheduled }) => {
                          const selected =
                            activeTab === 'session' && activeSessionHostId === device.hostId && s.id === activeSessionId
                          const canEdit = device.hostId === 'local' || (device.online && device.grant !== 'readonly')
                          const canDelete = device.hostId === 'local' || (canEdit && Boolean(onDeletePeerSession))
                          const sub = [
                            showAll && device.hostId !== 'local' ? device.name : '',
                            s.projectName || '',
                          ]
                            .filter(Boolean)
                            .join(' · ')
                          const rowTip = s.recovered
                            ? t(`${s.title}（已从历史日志自动找回）`, `${s.title} (recovered from history log)`)
                            : s.title
                          return (
                            <div
                              key={key}
                              onContextMenu={(e) => {
                                e.preventDefault()
                                setRowMenu({
                                  hostId: device.hostId,
                                  sessionId: s.id,
                                  title: s.title,
                                  pinned: false,
                                  archived: true,
                                  running,
                                  canDelete,
                                  canEdit,
                                  x: e.clientX,
                                  y: e.clientY,
                                })
                              }}
                              className="group relative flex min-h-[30px] w-full items-center rounded-[8px] transition hover:bg-[var(--bg-hover)]"
                              style={{ background: selected || rowMenu?.sessionId === s.id ? 'var(--bg-selected)' : undefined }}
                            >
                              {renaming?.key === key ? (
                                <input
                                  autoFocus
                                  value={renaming.value}
                                  aria-label={t('重命名会话', 'Rename session')}
                                  onChange={(e) => setRenaming({ key: renaming.key, value: e.target.value })}
                                  onBlur={() => setRenaming(null)}
                                  onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing) return
                                    if (e.key === 'Escape') setRenaming(null)
                                    if (e.key === 'Enter') {
                                      const next = renaming.value.trim()
                                      if (next && next !== s.title) onRenameSession?.(device.hostId, s.id, next)
                                      setRenaming(null)
                                    }
                                  }}
                                  className="hs-input mx-1 h-[24px] min-w-0 flex-1 px-2 text-[12.5px]"
                                />
                              ) : (
                                <button
                                  type="button"
                                  title={rowTip}
                                  onClick={() => openSessionByHost(device.hostId, s.id)}
                                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-left text-[12.3px]"
                                  style={{
                                    color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                                    fontWeight: selected ? 550 : 440,
                                  }}
                                >
                                  <AgentMark agentId={s.agentId} size={13.5} />
                                  <span className="min-w-0 flex-1">
                                    <span className="flex items-center gap-1">
                                      {isScheduled && (
                                        <CalendarClock
                                          size={11}
                                          className="shrink-0"
                                          style={{ color: 'var(--text-tertiary)' }}
                                          aria-label={t('定时任务会话', 'Scheduled session')}
                                        />
                                      )}
                                      <span className="truncate">{s.title}</span>
                                    </span>
                                    {sub && <span className="block truncate text-[10.5px] text-[var(--text-tertiary)]">{sub}</span>}
                                  </span>
                                </button>
                              )}
                              <div className="flex shrink-0 items-center justify-end gap-0.5 pr-1.5">
                                <span className="tabular pr-0.5 text-[10.5px] group-hover:hidden" style={{ color: 'var(--text-disabled)' }}>
                                  {formatRelativeShort(s.updatedAt, isEn)}
                                </span>
                                {canEdit && onToggleArchiveSession && (
                                  <button
                                    type="button"
                                    aria-label={t('移回活跃列表', 'Restore to active')}
                                    title={t('移回活跃列表', 'Restore to active')}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      onToggleArchiveSession(device.hostId, s.id, false)
                                    }}
                                    className="hidden h-5 w-5 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-selected)] hover:text-[var(--text-primary)] focus:inline-flex group-hover:inline-flex"
                                  >
                                    <ArchiveRestore size={12.5} />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  aria-label={t('会话操作', 'Session actions')}
                                  aria-haspopup="menu"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    const r = e.currentTarget.getBoundingClientRect()
                                    setRowMenu({
                                      hostId: device.hostId,
                                      sessionId: s.id,
                                      title: s.title,
                                      pinned: false,
                                      archived: true,
                                      running,
                                      canDelete,
                                      canEdit,
                                      x: r.left,
                                      y: r.bottom + 4,
                                    })
                                  }}
                                  className="hidden h-5 w-5 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-selected)] hover:text-[var(--text-primary)] focus:inline-flex group-hover:inline-flex"
                                >
                                  <MoreHorizontal size={13} />
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    ))}
                    {remaining > 0 && (
                      <button
                        type="button"
                        onClick={() => setArchivedLimit((n) => n + 40)}
                        className="flex h-7 w-full items-center justify-center gap-1 rounded-[7px] text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        <ChevronDown size={12} />
                        <span>{t(`显示更多归档（还有 ${remaining} 条）`, `Show more (${remaining} left)`)}</span>
                      </button>
                    )}
                  </div>
                )
              })()}
            </section>
          ) : (
          <section aria-label={t('项目与会话', 'Projects & sessions')} className="mb-1.5 min-w-0">
            <div className="px-2">
              {(() => {
                const localExpanded = !showAll || expandedHosts.has('local')
                const localHasActive =
                  (activeTab === 'session' && activeSessionHostId === 'local') ||
                  (activeTab === 'new-session' && selectedHostId === 'local' && visiblePeers.length > 0)
                const localRunningCount = runningSessionIds.size

                const filterActiveHostSessions = (list: AcpSessionSummary[], hostId: string, hostName: string) =>
                  list.filter((s) => {
                    if (s.archived) return false
                    if (scheduledKeySet.has(`${hostId}:${s.id}`)) return false
                    if (!isSearching && pinnedKeySet.has(`${hostId}:${s.id}`)) return false
                    if (isSearching && !matchesSessionQuery(s, deferredSearchQuery, hostName)) return false
                    return true
                  })

                const localFilteredSessions = filterActiveHostSessions(acpSessions, 'local', t('本机', 'This device'))
                const totalMatchedActive =
                  pinnedSessions.length +
                  (showAll || scopeHost === 'local' ? localFilteredSessions.length : 0) +
                  visiblePeers
                    .filter((p) => showAll || p.hostId === scopeHost)
                    .reduce((sum, peer) => sum + filterActiveHostSessions(peerSessionsByHost[peer.hostId] ?? [], peer.hostId, peer.name).length, 0)

                if (isSearching && totalMatchedActive === 0) {
                  const scheduledMatches = scheduledScopedRows.filter(({ s, device }) =>
                    matchesSessionQuery(s, deferredSearchQuery, device.name),
                  ).length
                  const archivedMatches = archivedScopedRows.filter(({ s, device }) =>
                    matchesSessionQuery(s, deferredSearchQuery, device.name),
                  ).length
                  return (
                    <div className="px-3 py-8 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                      <div>{t('活跃列表中没有匹配的会话', 'No active sessions match')}</div>
                      <div className="mt-2 flex flex-col items-center gap-1">
                        {scheduledMatches > 0 && (
                          <button
                            type="button"
                            onClick={() => setViewFilter('scheduled')}
                            className="inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
                            style={{ color: 'var(--fox)' }}
                          >
                            <CalendarClock size={12} />
                            <span>{t(`在定时会话中找到 ${scheduledMatches} 条，点击查看`, `View ${scheduledMatches} match(es) in Scheduled`)}</span>
                          </button>
                        )}
                        {archivedMatches > 0 && (
                          <button
                            type="button"
                            onClick={() => setViewFilter('archived')}
                            className="inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
                            style={{ color: 'var(--fox)' }}
                          >
                            <Archive size={12} />
                            <span>{t(`在归档中找到 ${archivedMatches} 条，点击查看`, `View ${archivedMatches} match(es) in Archived`)}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )
                }

                const renderSessionRows = (
                  list: AcpSessionSummary[],
                  hostId: string,
                  runningSet: Set<string>,
                  onOpen: (sid: string) => void,
                  onDel: ((sid: string) => void) | undefined,
                  opts: RenderSessionsOptions,
                  canEdit: boolean,
                ) => {
                  if (list.length === 0) {
                    if (isSearching) return null
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          onNewAcpSession(hostId)
                          autoHideIfOverlay()
                        }}
                        className="flex w-full items-center gap-2 rounded-[8px] px-3 py-1.5 text-left text-[12px] transition hover:bg-[var(--bg-hover)]"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        <Plus size={12.5} />
                        <span className="truncate">
                          {hostId === 'local'
                            ? t('开始第一个会话', 'Start your first session')
                            : t('在此设备发起新会话', 'Start a session on this device')}
                        </span>
                      </button>
                    )
                  }

                  const roots = buildSessionTree(list)
                  const groupExpanded = Boolean(opts.forceExpanded || isSearching || expandedGroups.has(opts.groupKey))
                  const { visible, hiddenCount } = sliceVisibleRoots(roots, {
                    limit: DEFAULT_VISIBLE_PER_PROJECT,
                    expanded: groupExpanded,
                    runningIds: runningSet,
                    selectedId: activeTab === 'session' && activeSessionHostId === hostId ? activeSessionId : null,
                  })

                  const renderNode = (node: SessionTreeNode, depth: number): ReactNode => {
                    const s = node.session
                    const key = `${hostId}:${s.id}`
                    const selected =
                      activeTab === 'session' && activeSessionHostId === hostId && s.id === activeSessionId
                    const isRunning = runningSet.has(s.id)
                    const isPinned = s.pinned === true || (s.pinned !== false && pinSet.has(key))
                    const hasChildren = node.children.length > 0
                    const anyChildImportant =
                      hasChildren &&
                      treeHasMatchingDescendant(
                        node,
                        (c) =>
                          runningSet.has(c.id) ||
                          (activeTab === 'session' && activeSessionHostId === hostId && c.id === activeSessionId) ||
                          (c.pendingCount ?? 0) > 0,
                      )
                    const anyChildRunning = hasChildren && treeHasMatchingDescendant(node, (c) => runningSet.has(c.id))
                    const childrenOpen = hasChildren && (expandedParents.has(key) || isSearching || anyChildImportant)

                    return (
                      <div key={key}>
                        <div>
                          <div
                            className="group relative flex h-[32px] w-full items-center rounded-[8px] transition hover:bg-[var(--bg-hover)]"
                            onContextMenu={(e) => {
                              e.preventDefault()
                              setRowMenu({
                                hostId,
                                sessionId: s.id,
                                title: s.title,
                                pinned: isPinned,
                                archived: Boolean(s.archived),
                                running: isRunning,
                                canDelete: !!onDel,
                                canEdit,
                                x: e.clientX,
                                y: e.clientY,
                              })
                            }}
                            style={{
                              background: selected || rowMenu?.sessionId === s.id ? 'var(--bg-selected)' : undefined,
                            }}
                          >
                            {renaming?.key === key ? (
                              <input
                                autoFocus
                                value={renaming.value}
                                aria-label={t('重命名会话', 'Rename session')}
                                onChange={(e) => setRenaming({ key: renaming.key, value: e.target.value })}
                                onBlur={() => setRenaming(null)}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing) return
                                  if (e.key === 'Escape') setRenaming(null)
                                  if (e.key === 'Enter') {
                                    const next = renaming.value.trim()
                                    if (next && next !== s.title) onRenameSession?.(hostId, s.id, next)
                                    setRenaming(null)
                                  }
                                }}
                                className="hs-input mx-1 h-[24px] min-w-0 flex-1 px-2 text-[12.5px]"
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  onOpen(s.id)
                                  autoHideIfOverlay()
                                }}
                                className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2.5 text-left text-[12.5px]"
                                style={{
                                  color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                                  fontWeight: selected ? 550 : 440,
                                }}
                              >
                                {depth > 0 && (
                                  <CornerDownRight
                                    size={11}
                                    className="shrink-0"
                                    style={{ color: 'var(--text-disabled)' }}
                                    aria-hidden="true"
                                  />
                                )}
                                <BrandOrbitLoader
                                  kind="agent"
                                  agentId={s.agentId}
                                  size={depth > 0 ? 17 : 19}
                                  loading={isRunning}
                                  tone={hostId !== 'local' ? 'remote' : 'fox'}
                                />
                                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                                {isRunning && s.activeCollab && (
                                  <span
                                    className="inline-flex max-w-[92px] shrink-0 items-center gap-1 rounded-[5px] border px-1.5 py-0.2 text-[9.5px] font-medium"
                                    style={{
                                      background: 'var(--bg-surface)',
                                      borderColor: 'var(--border-subtle)',
                                      color: 'var(--text-secondary)',
                                    }}
                                    title={
                                      s.activeCollab.scope === 'device'
                                        ? t(`正在与「${s.activeCollab.targetHostName || '配对设备'}」协作`, `Collaborating with ${s.activeCollab.targetHostName || 'paired device'}`)
                                        : t('正在与子智能体协作', 'Collaborating with sub-agent')
                                    }
                                  >
                                    <BrandOrbitLoader
                                      size={12}
                                      tone={s.activeCollab.scope === 'device' ? 'remote' : 'fox'}
                                    />
                                    <span className="truncate">
                                      {s.activeCollab.scope === 'device'
                                        ? s.activeCollab.targetHostName || t('跨机', 'Peer')
                                        : s.activeCollab.role || s.activeCollab.targetAgentId || t('协作', 'Agent')}
                                    </span>
                                  </span>
                                )}
                                {s.delegateRole && (
                                  <span
                                    className="max-w-[74px] shrink-0 truncate rounded px-1 py-0.2 text-[9.5px] font-medium"
                                    style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                                    title={s.delegateRole}
                                  >
                                    {s.delegateRole}
                                  </span>
                                )}
                              </button>
                            )}

                            {hasChildren && renaming?.key !== key && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  toggleParentExpanded(key)
                                }}
                                aria-expanded={childrenOpen}
                                title={
                                  childrenOpen
                                    ? t('收起子会话', 'Collapse subtasks')
                                    : t(`展开 ${node.descendantCount} 个子会话`, `Show ${node.descendantCount} subtask(s)`)
                                }
                                className="mr-0.5 flex h-[18px] shrink-0 items-center gap-0.5 rounded px-1 text-[10px] font-medium transition hover:bg-[var(--bg-selected)]"
                                style={{
                                  background: childrenOpen ? 'var(--bg-selected)' : 'var(--bg-subtle)',
                                  color: anyChildRunning ? 'var(--attention)' : 'var(--text-tertiary)',
                                }}
                              >
                                <CornerDownRight size={9.5} />
                                <span className="tabular-nums">{node.descendantCount}</span>
                              </button>
                            )}

                            {/* Status sits in a fixed slot; ⋯ only swaps in on hover so nothing shifts */}
                            <div className="flex w-[30px] shrink-0 items-center justify-end pr-2">
                              {isRunning ? (
                                <span
                                  className="ks-turn-dot h-[7px] w-[7px] rounded-full group-hover:hidden"
                                  style={{ background: hostId === 'local' ? 'var(--loading-ember)' : 'var(--loading-remote)' }}
                                  title={t('正在执行…', 'Running…')}
                                />
                              ) : (
                                <span className="tabular text-[10.5px] group-hover:hidden" style={{ color: 'var(--text-disabled)' }}>
                                  {isPinned ? <Pin size={10} className="inline" /> : formatRelativeShort(s.updatedAt, isEn)}
                                </span>
                              )}
                              <button
                                type="button"
                                aria-label={t('会话操作', 'Session actions')}
                                aria-haspopup="menu"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  const r = e.currentTarget.getBoundingClientRect()
                                  setRowMenu({
                                    hostId,
                                    sessionId: s.id,
                                    title: s.title,
                                    pinned: isPinned,
                                    archived: Boolean(s.archived),
                                    running: isRunning,
                                    canDelete: !!onDel,
                                    canEdit,
                                    x: r.left,
                                    y: r.bottom + 4,
                                  })
                                }}
                                className="hidden h-5 w-5 items-center justify-center rounded-[5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-selected)] hover:text-[var(--text-primary)] focus:inline-flex group-hover:inline-flex"
                              >
                                <MoreHorizontal size={13} />
                              </button>
                            </div>
                          </div>
                        </div>
                        {hasChildren && (
                          <SmoothCollapse open={childrenOpen} unmountOnExit>
                            {(() => {
                              const { visible: visibleChildren, hiddenCount } = selectVisibleSidebarChildren(node.children, {
                                expandedAll: expandedAllChildrenParents.has(key),
                                isSearching,
                                activeSessionId: activeSessionHostId === hostId ? activeSessionId : null,
                                runningSet,
                              })
                              return (
                                <div
                                  className="mt-0.5 mb-1 ml-[16px] space-y-0.5 border-l pl-2"
                                  style={{ borderColor: 'var(--border-default)' }}
                                >
                                  {visibleChildren.map((child) => renderNode(child, depth + 1))}
                                  {(hiddenCount > 0 || expandedAllChildrenParents.has(key)) && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedAllChildrenParents((prev) => {
                                          const next = new Set(prev)
                                          if (next.has(key)) next.delete(key)
                                          else next.add(key)
                                          return next
                                        })
                                      }
                                      className="flex h-[24px] w-full items-center rounded-[6px] px-2 text-[11px] transition hover:bg-[var(--bg-hover)]"
                                      style={{ color: 'var(--text-tertiary)' }}
                                    >
                                      {hiddenCount > 0
                                        ? t(`展开其余 ${hiddenCount} 个子 Agent`, `Show ${hiddenCount} more sub-agents`)
                                        : t('收起部分子 Agent', 'Show fewer sub-agents')}
                                    </button>
                                  )}
                                </div>
                              )
                            })()}
                          </SmoothCollapse>
                        )}
                      </div>
                    )
                  }

                  const buckets = groupByTimeBucket(visible, (node) => node.session.updatedAt)
                  const showBucketHeaders = (opts.showTimeGroups || groupExpanded) && buckets.length > 1

                  return (
                    <div className="space-y-0.5 pb-1">
                      {showBucketHeaders
                        ? buckets.map((bucket) => (
                            <div key={bucket.key} className="space-y-0.5">
                              <div className="px-2.5 pt-1.5 pb-0.5 text-[10px] font-medium" style={{ color: 'var(--text-disabled)' }}>
                                {timeBucketLabel(bucket.key, isEn)}
                              </div>
                              {bucket.items.map((node) => renderNode(node, 0))}
                            </div>
                          ))
                        : visible.map((node) => renderNode(node, 0))}

                      {!isSearching && !opts.forceExpanded && roots.length > DEFAULT_VISIBLE_PER_PROJECT && (
                        <div className="flex items-center justify-between px-1 pt-0.5">
                          <button
                            type="button"
                            onClick={() => toggleGroupExpanded(opts.groupKey)}
                            className="flex h-[24px] items-center gap-1 rounded-[6px] px-1.5 text-[11px] transition hover:bg-[var(--bg-hover)]"
                            style={{ color: 'var(--text-tertiary)' }}
                          >
                            {hiddenCount > 0 ? (
                              <>
                                <ChevronDown size={11.5} />
                                <span>{t(`展开其余 ${hiddenCount} 条`, `Show ${hiddenCount} more`)}</span>
                              </>
                            ) : (
                              <>
                                <ChevronUp size={11.5} />
                                <span>{t('收起', 'Show less')}</span>
                              </>
                            )}
                          </button>
                          {hiddenCount === 0 && opts.onArchiveOlder && canEdit && (
                            <button
                              type="button"
                              onClick={opts.onArchiveOlder}
                              title={t(`归档此分组中第 ${DEFAULT_VISIBLE_PER_PROJECT} 条之后的空闲会话`, `Archive idle sessions beyond the latest ${DEFAULT_VISIBLE_PER_PROJECT}`)}
                              className="flex h-[22px] items-center gap-1 rounded-[6px] px-1.5 text-[10.5px] transition hover:bg-[var(--bg-hover)]"
                              style={{ color: 'var(--text-tertiary)' }}
                            >
                              <Archive size={10.5} />
                              <span>{t('归档更早', 'Archive older')}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                }

                return (
                  <div>
                    {/* Local Machine Group */}
                    {(showAll || scopeHost === 'local') && (!isSearching || localFilteredSessions.length > 0) && <div>
                      {showAll && <div className="group flex h-[31px] items-center justify-between rounded-[8px] px-2 transition hover:bg-[var(--bg-hover)]">
                        <button
                          type="button"
                          onClick={() => toggleHostExpanded('local')}
                          className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <OsGlyph
                            platform={hostPlatform}
                            size={13.5}
                            style={{ color: 'var(--text-primary)' }}
                          />
                          <span className="truncate text-[12.8px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {t('本机', 'This device')}
                          </span>
                          <ChevronRight
                            size={12.5}
                            className={`shrink-0 transition-transform duration-200 ease-out ${localExpanded ? 'rotate-90' : ''}`}
                            style={{ color: 'var(--text-tertiary)' }}
                          />
                        </button>

                        <div className="flex shrink-0 items-center gap-1 pr-0.5">
                          <DeviceMetricsBadge hostId="local" />
                          {localRunningCount > 0 && !localExpanded && (
                            <span className="ks-turn-dot h-[6.5px] w-[6.5px] rounded-full" style={{ background: 'var(--loading-ember)' }} />
                          )}
                          {localHasActive && visiblePeers.length > 0 && (
                            <span className="h-[6.5px] w-[6.5px] rounded-full" style={{ background: '#2563EB' }} />
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              onNewAcpSession('local')
                              autoHideIfOverlay()
                            }}
                            title={t('在本机新建会话', 'New session on this device')}
                            className="hs-icon-btn !h-5.5 !w-5.5 opacity-0 transition-opacity group-hover:opacity-100"
                          >
                            <Plus size={12.5} />
                          </button>
                        </div>
                      </div>}

                      <SmoothCollapse open={localExpanded || isSearching} unmountOnExit>
                        <HostProjects
                          projects={projects}
                          sessions={localFilteredSessions}
                          running={runningSessionIds}
                          selectedId={localHasActive || (activeTab === 'new-session' && selectedHostId === 'local') ? selectedProjectId : null}
                          filtering={isSearching}
                          onStart={(id) => startProject('local', id)}
                          onArchiveProjectOlder={
                            onArchiveSessions
                              ? (pid) => onArchiveSessions('local', { scope: 'normal', projectId: pid, keepRecent: DEFAULT_VISIBLE_PER_PROJECT })
                              : undefined
                          }
                          renderSessions={(items, opts) =>
                            renderSessionRows(items, 'local', runningSessionIds, onSelectAcpSession, onDeleteAcpSession, opts, true)
                          }
                        />
                      </SmoothCollapse>
                    </div>}

                    {/* Paired Remote Machine Groups */}
                    {visiblePeers.filter((p) => showAll || p.hostId === scopeHost).map((peer) => {
                      const expanded = !showAll || expandedHosts.has(peer.hostId) || isSearching
                      const pSessions = filterActiveHostSessions(peerSessionsByHost[peer.hostId] ?? [], peer.hostId, peer.name)
                      if (isSearching && pSessions.length === 0) return null
                      const pRunningSet = new Set(peer.online ? peerRunningIdsByHost[peer.hostId] ?? [] : [])
                      const isFocused =
                        (activeTab === 'session' && activeSessionHostId === peer.hostId) ||
                        (activeTab === 'new-session' && selectedHostId === peer.hostId)
                      const routeLabel = peerTransportLabel(peer, isEn)
                      const canEditPeer = peer.online && peer.grant !== 'readonly'
                      const canDeletePeer = canEditPeer && Boolean(onDeletePeerSession)
                      const isPeerActiveTarget = acpSessions.some(
                        (s) =>
                          runningSessionIds.has(s.id) &&
                          s.activeCollab?.scope === 'device' &&
                          (s.activeCollab.targetHostId === peer.hostId ||
                            (peer.deviceId && s.activeCollab.targetHostId === peer.deviceId)),
                      )

                      return (
                        <div key={peer.hostId} className={showAll ? 'mt-1.5 border-t pt-1.5' : ''} style={{ borderColor: 'var(--border-subtle)' }}>
                          {showAll && <div className="group flex h-[31px] items-center justify-between rounded-[8px] px-2 transition hover:bg-[var(--bg-hover)]">
                            <button
                              type="button"
                              onClick={() => toggleHostExpanded(peer.hostId)}
                              className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              <OsGlyph
                                platform={peer.platform}
                                headless={peer.headless}
                                size={13.5}
                                style={{ color: peer.online ? 'var(--text-primary)' : 'var(--text-tertiary)' }}
                              />
                              <span
                                className="truncate text-[12.8px] font-semibold"
                                style={{ color: peer.online ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                              >
                                {peer.name}
                              </span>
                              {isPeerActiveTarget && (
                                <span
                                  className="inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.2 text-[9.5px] font-medium"
                                  style={{
                                    background: 'var(--bg-surface)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  <BrandOrbitLoader size={12} tone="remote" />
                                  <span>{t('协作中', 'Active')}</span>
                                </span>
                              )}
                              <ChevronRight
                                size={12.5}
                                className={`shrink-0 transition-transform duration-200 ease-out ${expanded ? 'rotate-90' : ''}`}
                                style={{ color: 'var(--text-tertiary)' }}
                              />
                            </button>

                            <div className="flex shrink-0 items-center gap-1.5 pr-0.5">
                              {peer.online && <DeviceMetricsBadge hostId={peer.hostId} active={peer.online} />}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onNewAcpSession(peer.hostId)
                                  autoHideIfOverlay()
                                }}
                                title={t(`在「${peer.name}」新建会话`, `New session on ${peer.name}`)}
                                className="hs-icon-btn !h-5.5 !w-5.5"
                              >
                                <Plus size={12.5} />
                              </button>

                              <div className="flex items-center gap-1.5">
                                {(isFocused || pRunningSet.size > 0) && (
                                  <span
                                    className="h-[6.5px] w-[6.5px] rounded-full"
                                    style={{ background: pRunningSet.size > 0 ? 'var(--loading-remote)' : '#2563EB' }}
                                  />
                                )}
                                <span
                                  className="h-[6.5px] w-[6.5px] rounded-full"
                                  style={{ background: peer.online ? 'var(--success)' : 'var(--text-disabled)' }}
                                />
                                <span className="text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                                  {routeLabel}
                                </span>
                              </div>
                            </div>
                          </div>}

                          <SmoothCollapse open={expanded} unmountOnExit>
                            <HostProjects
                              peer={peer}
                              sessions={pSessions}
                              running={pRunningSet}
                              selectedId={isFocused ? selectedProjectId : null}
                              filtering={isSearching}
                              onStart={(id) => startProject(peer.hostId, id)}
                              onArchiveProjectOlder={
                                canEditPeer && onArchiveSessions
                                  ? (pid) => onArchiveSessions(peer.hostId, { scope: 'normal', projectId: pid, keepRecent: DEFAULT_VISIBLE_PER_PROJECT })
                                  : undefined
                              }
                              renderSessions={(items, opts) =>
                                renderSessionRows(
                                  items,
                                  peer.hostId,
                                  pRunningSet,
                                  (sid) => onSelectPeerSession?.(peer.hostId, sid),
                                  canDeletePeer ? (sid) => onDeletePeerSession?.(peer.hostId, sid) : undefined,
                                  opts,
                                  canEditPeer,
                                )
                              }
                            />
                          </SmoothCollapse>
                        </div>
                      )
                    })}
                    {!isSearching && onPickProjectFolder && (showAll || scopeHost === 'local') && (
                      <button
                        type="button"
                        onClick={onPickProjectFolder}
                        className="mt-1 flex h-7 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[12px] transition hover:bg-[var(--bg-hover)]"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        <FolderPlus size={13} />
                        <span>{t('添加项目文件夹…', 'Add project folder…')}</span>
                      </button>
                    )}
                  </div>
                )
              })()}
            </div>
          </section>
          )}
        </div>
        </>
      )}

      {updateNotice}

      {!updateNotice && starStatus?.eligible && onStarAction && showSidebarStar && (
        <div
          role="region"
          aria-label={t('支持开源项目', 'Support open source')}
          className="mx-2 mb-1.5 rounded-[10px] border px-2.5 py-2"
          style={{
            background: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
          }}
        >
          <div className="flex items-start justify-between gap-1.5">
            <p className="text-[11.5px] leading-[1.45]" style={{ color: 'var(--text-secondary)' }}>
              <strong style={{ color: 'var(--text-primary)', fontWeight: 600 }}>hsocial</strong>{' '}
              {t('开源免费，用得顺手的话去 GitHub 点个 Star 支持一下？', 'is free & open source. Enjoying it? A GitHub Star helps.')}
            </p>
            <button
              type="button"
              onClick={handleSidebarStarDismiss}
              title={t('不再提示', 'Dismiss permanently')}
              aria-label={t('不再提示', 'Dismiss permanently')}
              className="hs-icon-btn -mt-0.5 -mr-1 !h-5 !w-5 shrink-0"
            >
              <X size={11} />
            </button>
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleSidebarStarOpen}
              className="hs-btn-primary flex h-[25px] items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium"
            >
              <Star size={11} />
              <span>{t('去点 Star', 'Star on GitHub')}</span>
              {starStatus.starCount != null && starStatus.starCount > 0 && (
                <span className="font-mono-code rounded px-1 text-[10px]" style={{ background: 'rgb(255 255 255 / 16%)' }}>
                  {starStatus.starCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                markLocalStarred()
                onStarAction('mark_starred')
              }}
              className="rounded-[6px] px-1.5 py-0.5 text-[11px] transition hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-tertiary)' }}
            >
              {t('已点过', 'Starred')}
            </button>
          </div>
        </div>
      )}

      {showSidebarStar && !(!updateNotice && starStatus?.eligible && onStarAction) && (
        <SidebarGitHubStarEntry
          compact={collapsed}
          starCount={starStatus?.starCount ?? null}
          onOpenStar={handleSidebarStarOpen}
          onDismiss={handleSidebarStarDismiss}
        />
      )}

      {/* Single footer row: destinations + settings. Theme, language, guide and version live in
          Settings / the command palette; the gear carries a dot for updates or health issues. */}
      <div className="flex shrink-0 items-center gap-1 border-t px-2 py-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
        {[
          { id: 'marketplace' as const, label: t('市场', 'Market'), icon: Store, badge: null as string | null, hint: '' },
          {
            id: 'usage' as const,
            label: t('用量', 'Usage'),
            icon: BarChart3,
            badge: null as string | null,
            hint: todayTokens > 0 ? t(`今日 ${formatCompactTokens(todayTokens)} tokens`, `Today ${formatCompactTokens(todayTokens)} tokens`) : '',
          },
          {
            id: 'mobile' as const,
            label: t('设备', 'Devices'),
            icon: Smartphone,
            badge: onlinePeerCount > 0 ? String(onlinePeerCount) : null,
            hint: '',
          },
        ].map(({ id, label, icon: Icon, badge, hint }) => {
          const active = activeTab === id
          return (
            <button
              key={id}
              type="button"
              title={hint || label}
              onClick={() => {
                onSelectTab(id)
                autoHideIfOverlay()
              }}
              className="relative flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[8px] px-1.5 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
              style={{
                background: active ? 'var(--bg-selected)' : undefined,
                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              <Icon size={13.5} className="shrink-0" style={{ color: active ? 'var(--fox)' : 'var(--icon-default)' }} />
              <span className="whitespace-nowrap">{label}</span>
              {badge && (
                <span
                  className="tabular shrink-0 rounded-full px-1 text-[9.5px] font-semibold"
                  style={{ background: 'var(--success-tint)', color: 'var(--success)' }}
                >
                  {badge}
                </span>
              )}
            </button>
          )
        })}
        {onOpenFeedback && (
          <button
            type="button"
            onClick={() => {
              onOpenFeedback()
              autoHideIfOverlay()
            }}
            title={t('反馈问题与崩溃日志', 'Report a bug or crash')}
            aria-label={t('反馈问题与崩溃日志', 'Report a bug or crash')}
            className="hs-icon-btn !h-8 !w-8 shrink-0"
          >
            <Bug size={14} />
          </button>
        )}
        <button
          type="button"
          aria-current={activeTab === 'settings' ? 'page' : undefined}
          onClick={() => {
            onOpenSettings()
            autoHideIfOverlay()
          }}
          title={[
            `${t('设置', 'Settings')} (${formatShortcut('mod+,')})`,
            `v${updaterStatus?.currentVersion || version}`,
            !doctorOk ? t('环境检查有异常', 'Health check needs attention') : '',
            agentUpdatesCount > 0 ? t(`${agentUpdatesCount} 个智能体可更新`, `${agentUpdatesCount} agent updates`) : '',
          ]
            .filter(Boolean)
            .join(' · ')}
          className="hs-icon-btn relative !h-8 !w-8 shrink-0"
          style={
            activeTab === 'settings'
              ? { background: 'var(--bg-selected)', color: 'var(--fox)' }
              : undefined
          }
        >
          <Settings size={14.5} />
          {(agentUpdatesCount > 0 || !doctorOk || updaterStatus?.updateAvailable) && (
            <span
              className="absolute top-1.5 right-1.5 h-[7px] w-[7px] rounded-full"
              style={{ background: !doctorOk ? 'var(--attention-dot)' : 'var(--fox)', outline: '1.5px solid var(--bg-sidebar)' }}
            />
          )}
        </button>
      </div>

      {rowMenu && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={rowMenu.title}
          className="fixed z-50 min-w-[184px] rounded-[10px] border p-1 text-[12.5px]"
          style={{
            left: Math.min(rowMenu.x, window.innerWidth - 200),
            top: Math.min(rowMenu.y, window.innerHeight - 210),
            background: 'var(--bg-card)',
            borderColor: 'var(--border-strong)',
          }}
        >
          {(() => {
            const key = `${rowMenu.hostId}:${rowMenu.sessionId}`
            const item = 'flex h-8 w-full items-center gap-2 rounded-[7px] px-2.5 text-left transition hover:bg-[var(--bg-hover)]'
            return (
              <>
                {rowMenu.canEdit && (
                  <button
                    type="button"
                    role="menuitem"
                    className={item}
                    onClick={() => {
                      togglePinSession(rowMenu.hostId, rowMenu.sessionId, rowMenu.pinned)
                      setRowMenu(null)
                    }}
                  >
                    {rowMenu.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                    {rowMenu.pinned ? t('取消置顶', 'Unpin') : t('置顶', 'Pin')}
                  </button>
                )}
                {rowMenu.canEdit && onToggleArchiveSession && (!rowMenu.running || rowMenu.archived) && (
                  <button
                    type="button"
                    role="menuitem"
                    className={item}
                    onClick={() => {
                      onToggleArchiveSession(rowMenu.hostId, rowMenu.sessionId, !rowMenu.archived)
                      setRowMenu(null)
                    }}
                  >
                    {rowMenu.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                    {rowMenu.archived ? t('移回活跃列表', 'Restore to active') : t('归档', 'Archive')}
                  </button>
                )}
                {rowMenu.canEdit && onRenameSession && (
                  <button
                    type="button"
                    role="menuitem"
                    className={item}
                    onClick={() => {
                      setRenaming({ key, value: rowMenu.title })
                      setRowMenu(null)
                    }}
                  >
                    <Pencil size={13} />
                    {t('重命名', 'Rename')}
                  </button>
                )}
                {rowMenu.canDelete && (
                  <>
                    <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />
                    <button
                      type="button"
                      role="menuitem"
                      className={`${item} text-[var(--danger)]`}
                      onClick={() => {
                        const { hostId, sessionId, title } = rowMenu
                        setRowMenu(null)
                        const run = () => (hostId === 'local' ? onDeleteAcpSession(sessionId) : onDeletePeerSession?.(hostId, sessionId))
                        if (!onRequestConfirm) return run()
                        onRequestConfirm({
                          title: t('删除这个会话？', 'Delete this session?'),
                          description: t(`「${title}」及其对话记录会被移除，无法恢复。`, `"${title}" and its transcript will be removed. This can't be undone.`),
                          confirmLabel: t('删除', 'Delete'),
                          danger: true,
                          onConfirm: run,
                        })
                      }}
                    >
                      <Trash2 size={13} />
                      {t('删除…', 'Delete…')}
                    </button>
                  </>
                )}
              </>
            )
          })()}
        </div>
      )}

      {/* Right Edge Resize Handle */}
      {!floating && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('调整侧栏宽度', 'Resize sidebar')}
          tabIndex={0}
          className="absolute inset-y-0 right-0 z-10 w-1.5 cursor-col-resize touch-none hover:bg-[var(--fox-border)]"
          onDoubleClick={() => setWidth(266)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              setWidth((w) => Math.max(236, Math.min(380, w + (e.key === 'ArrowLeft' ? -12 : 12))))
            }
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              setWidth(Math.max(236, Math.min(380, e.clientX)))
            }
          }}
        />
      )}
    </aside>
  )
})
