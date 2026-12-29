import type { ThemeMode, WorkspaceAppDescriptor } from '../types'

/**
 * Sandboxed iframe attribute for workspace app plugins.
 * Intentionally omits `allow-same-origin` and `allow-top-navigation` so plugin UI
 * runs in an opaque origin with zero access to Tauri internals or host DOM/storage.
 */
export const WORKSPACE_APP_IFRAME_SANDBOX = 'allow-scripts allow-forms allow-downloads'

export type WorkspaceAppSidebarMode = 'empty' | 'flat' | 'collapsible'

/** Host SDK methods fulfilled directly by the desktop UI shell rather than Bridge RPC. */
export const WORKSPACE_APP_HOST_UI_METHODS: ReadonlySet<string> = new Set([
  'ui.setBadge',
  'ui.toast',
  'platforms.capture',
  'schedules.openInHost',
  'agents.launchSession',
])

/** Required manifest permission for each UI-handled Host SDK method (null = always allowed). */
export const WORKSPACE_APP_UI_METHOD_PERMISSION: Readonly<Record<string, string | null>> = Object.freeze({
  'ui.setBadge': null,
  'ui.toast': null,
  'platforms.capture': 'browser.capture',
  'schedules.openInHost': 'schedules.manage',
  'agents.launchSession': 'agents.launch',
})

export interface ParsedPluginRpcRequest {
  id: string | number | null
  method: string
  params: Record<string, unknown>
}

export function filterEnabledSidebarWorkspaceApps(
  apps: readonly WorkspaceAppDescriptor[] | null | undefined,
): WorkspaceAppDescriptor[] {
  if (!Array.isArray(apps) || apps.length === 0) return []
  return apps
    .filter((app) => Boolean(app && app.enabled && app.sidebar && app.ui?.entry))
    .slice()
    .sort((a, b) => {
      const oa = typeof a.sidebar?.order === 'number' && Number.isFinite(a.sidebar.order) ? a.sidebar.order : 100
      const ob = typeof b.sidebar?.order === 'number' && Number.isFinite(b.sidebar.order) ? b.sidebar.order : 100
      if (oa !== ob) return oa - ob
      return a.id.localeCompare(b.id)
    })
}

export function resolveWorkspaceAppSidebarMode(enabledCount: number): WorkspaceAppSidebarMode {
  if (!Number.isFinite(enabledCount) || enabledCount <= 0) return 'empty'
  if (enabledCount <= 3) return 'flat'
  return 'collapsible'
}

export function hasWorkspaceAppPermission(
  app: Pick<WorkspaceAppDescriptor, 'permissions'> | null | undefined,
  permission: string,
): boolean {
  if (!app || !Array.isArray(app.permissions)) return false
  return app.permissions.includes(permission)
}

export function parsePluginRpcMessage(data: unknown): ParsedPluginRpcRequest | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const obj = data as Record<string, unknown>
  if (obj.jsonrpc !== '2.0') return null
  if (typeof obj.method !== 'string') return null
  const method = obj.method.trim()
  if (!method || method.length > 120 || !/^[a-zA-Z][a-zA-Z0-9_.:-]*$/.test(method)) return null
  if (method === '__proto__' || method === 'constructor' || method === 'prototype') return null

  let id: string | number | null = null
  if (obj.id !== undefined && obj.id !== null) {
    if (typeof obj.id !== 'string' && typeof obj.id !== 'number') return null
    id = obj.id
  }

  let params: Record<string, unknown> = {}
  if (obj.params !== undefined && obj.params !== null) {
    if (typeof obj.params !== 'object' || Array.isArray(obj.params)) return null
    params = obj.params as Record<string, unknown>
  }

  return { id, method, params }
}

const PERMISSION_LABELS: Readonly<Record<string, { zh: string; en: string }>> = Object.freeze({
  'platforms.read': { zh: '读取平台数据', en: 'Read platforms' },
  'platforms.write_confirm': { zh: '写操作（需审批）', en: 'Write (confirm)' },
  'browser.capture': { zh: '浏览器登录态', en: 'Browser auth' },
  'schedules.manage': { zh: '管理定时任务', en: 'Manage schedules' },
  'datasets.read': { zh: '读取数据集', en: 'Read datasets' },
  'datasets.write': { zh: '写入数据集', en: 'Write datasets' },
  'agents.launch': { zh: '唤起智能体会话', en: 'Launch agents' },
  'media.stream': { zh: '本地媒体流', en: 'Local media stream' },
  'storage.private': { zh: '插件私有存储', en: 'Private storage' },
  'service.spawn': { zh: '本地常驻服务', en: 'Local service' },
})

export function formatWorkspaceAppPermissionLabel(perm: string, isEn: boolean): string {
  const hit = PERMISSION_LABELS[perm]
  if (!hit) return perm
  return isEn ? hit.en : hit.zh
}

const HOST_THEME_TOKEN_KEYS = [
  '--bg-canvas',
  '--bg-sheet',
  '--bg-surface',
  '--bg-sidebar',
  '--bg-subtle',
  '--bg-hover',
  '--bg-selected',
  '--bg-card-soft',
  '--text-primary',
  '--text-secondary',
  '--text-tertiary',
  '--border-subtle',
  '--border-default',
  '--border-strong',
  '--fox',
  '--fox-soft',
  '--fox-ink',
  '--fox-border',
  '--accent',
  '--accent-soft',
  '--success',
  '--success-tint',
  '--warning',
  '--warning-tint',
  '--danger',
  '--danger-tint',
  '--font-sans',
  '--font-mono',
] as const

export function resolveEffectiveTheme(themeMode: ThemeMode): 'light' | 'dark' {
  if (themeMode === 'dark') return 'dark'
  if (themeMode === 'light') return 'light'
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-theme')
    if (attr === 'dark') return 'dark'
    if (attr === 'light') return 'light'
    if (document.documentElement.classList.contains('dark')) return 'dark'
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

export function collectHostThemeTokens(themeMode: ThemeMode): {
  theme: 'light' | 'dark'
  tokens: Record<string, string>
} {
  const theme = resolveEffectiveTheme(themeMode)
  const tokens: Record<string, string> = {}
  if (typeof document === 'undefined' || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return { theme, tokens }
  }
  const styles = window.getComputedStyle(document.documentElement)
  for (const key of HOST_THEME_TOKEN_KEYS) {
    const val = styles.getPropertyValue(key).trim()
    if (val) tokens[key] = val
  }
  return { theme, tokens }
}
