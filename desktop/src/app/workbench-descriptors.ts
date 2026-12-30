import type { NavTab } from '../types'
import type { RailToolId } from '../lib/panel-tools'
import type { SidePanelTab } from '../components/SidePanel'

export type FeatureRetentionMode = 'unmount' | 'preserve-state' | 'keep-alive'

export interface WorkbenchViewDescriptor {
  id: NavTab
  title: string
  enTitle: string
  subtitle?: string
  enSubtitle?: string
  /** Whether the tab uses inner fixed-scroll container vs page-level vertical scrolling. */
  fixedViewport?: boolean
  /** Whether the right workspace tool rail is displayed while on this tab. */
  supportsRightRail?: boolean
  /** Preview-only right rail mode (e.g. Assistants / Schedules). */
  previewOnlyRail?: boolean
  retention: FeatureRetentionMode
}

export interface SidePanelPluginDescriptor {
  id: RailToolId
  tabs: readonly SidePanelTab[]
  localOnly?: boolean
  retention: FeatureRetentionMode
  order: number
}

/**
 * Pluggable registry describing all top-level workbench tabs.
 * Adding a new top-level view only requires adding a descriptor here and mounting its renderer.
 */
export const WORKBENCH_VIEW_REGISTRY: Readonly<Record<NavTab, WorkbenchViewDescriptor>> = Object.freeze({
  'new-session': {
    id: 'new-session',
    title: '新建会话',
    enTitle: 'New Session',
    supportsRightRail: true,
    retention: 'preserve-state',
  },
  session: {
    id: 'session',
    title: '会话',
    enTitle: 'Session',
    fixedViewport: true,
    supportsRightRail: true,
    retention: 'preserve-state',
  },
  bots: {
    id: 'bots',
    title: '个人助理',
    enTitle: 'Assistants',
    fixedViewport: true,
    supportsRightRail: true,
    previewOnlyRail: true,
    retention: 'unmount',
  },
  schedules: {
    id: 'schedules',
    title: '定时任务',
    enTitle: 'Schedules',
    subtitle: '本机与 7×24 服务器统一调度引擎',
    enSubtitle: 'Unified scheduler across this device and 24/7 servers',
    supportsRightRail: true,
    previewOnlyRail: true,
    retention: 'unmount',
  },
  wiki: {
    id: 'wiki',
    title: '知识库',
    enTitle: 'Wiki',
    subtitle: '29 款引擎与多设备共享的纯本地 Markdown 活知识库',
    enSubtitle: 'Local-first Markdown knowledge base shared across 29 engines and devices',
    fixedViewport: true,
    retention: 'preserve-state',
  },
  artifacts: {
    id: 'artifacts',
    title: 'Artifact',
    enTitle: 'Artifacts',
    retention: 'unmount',
  },
  mcp: {
    id: 'mcp',
    title: 'MCP',
    enTitle: 'MCP',
    subtitle: '自动发现本机各 Agent 已有 MCP · 装过直接管理与共享',
    enSubtitle: 'Discover, manage & share existing agent MCPs without reinstalling',
    retention: 'unmount',
  },
  'workspace-app': {
    id: 'workspace-app',
    title: '工作台插件',
    enTitle: 'Workspace Plugin',
    fixedViewport: true,
    retention: 'preserve-state',
  },
  projects: {
    id: 'projects',
    title: '项目',
    enTitle: 'Projects',
    subtitle: '管理本地代码仓库与工作文件夹',
    enSubtitle: 'Manage local Git repositories & workspace folders',
    retention: 'unmount',
  },
  marketplace: {
    id: 'marketplace',
    title: '市场',
    enTitle: 'Marketplace',
    subtitle: '添加一次，所有助理和智能体都能用',
    enSubtitle: 'Add once, use with every assistant and agent',
    retention: 'unmount',
  },
  usage: {
    id: 'usage',
    title: '用量',
    enTitle: 'Usage',
    subtitle: '只在你的设备上统计，不上传',
    enSubtitle: 'Direct local token usage analytics',
    retention: 'unmount',
  },
  mobile: {
    id: 'mobile',
    title: '设备互联',
    enTitle: 'Devices & Nodes',
    retention: 'unmount',
  },
  settings: {
    id: 'settings',
    title: '设置',
    enTitle: 'Settings',
    subtitle: '外观、通知、AI 智能体、市场源、网络代理与诊断',
    enSubtitle: 'Appearance, notifications, AI agents, marketplace, proxy & diagnostics',
    fixedViewport: true,
    retention: 'unmount',
  },
})

/**
 * Pluggable registry for right-hand workspace tool panels.
 */
export const SIDE_PANEL_REGISTRY: readonly SidePanelPluginDescriptor[] = Object.freeze([
  { id: 'code', tabs: ['files', 'changes'], retention: 'keep-alive', order: 10 },
  { id: 'preview', tabs: ['preview'], retention: 'keep-alive', order: 20 },
  { id: 'browser', tabs: ['browser'], localOnly: true, retention: 'keep-alive', order: 30 },
  { id: 'computer', tabs: ['computer'], localOnly: true, retention: 'keep-alive', order: 40 },
  { id: 'simulator', tabs: ['simulator'], localOnly: true, retention: 'keep-alive', order: 50 },
  { id: 'terminal', tabs: ['terminal'], retention: 'keep-alive', order: 60 },
])

export function getWorkbenchViewDescriptor(tab: NavTab): WorkbenchViewDescriptor {
  return WORKBENCH_VIEW_REGISTRY[tab] ?? WORKBENCH_VIEW_REGISTRY['new-session']
}

export function getSidePanelDescriptor(toolId: RailToolId): SidePanelPluginDescriptor | undefined {
  return SIDE_PANEL_REGISTRY.find((d) => d.id === toolId)
}
