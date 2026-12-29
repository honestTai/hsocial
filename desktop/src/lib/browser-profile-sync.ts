import { rpc } from './api'

export const BROWSER_MODE_KEY = 'hsocial-browser-mode'
export const BROWSER_PROFILE_KEY = 'hsocial-browser-profile'
export const BROWSER_CHANNEL_KEY = 'hsocial-browser-channel'

export type BrowserModePref = 'auto' | 'desktop' | 'managed'

export function savedBrowserMode(): BrowserModePref {
  try {
    const raw = localStorage.getItem(BROWSER_MODE_KEY)
    if (raw === 'auto' || raw === 'desktop' || raw === 'managed') return raw
  } catch {}
  return 'auto'
}

export function savedBrowserProfile(): string {
  try {
    return localStorage.getItem(BROWSER_PROFILE_KEY) || 'default'
  } catch {
    return 'default'
  }
}

export function savedBrowserChannel(): string {
  try {
    const raw = localStorage.getItem(BROWSER_CHANNEL_KEY)
    if (raw && ['stable', 'edge', 'canary', 'beta', 'dev', 'chromium'].includes(raw)) return raw
  } catch {}
  return 'stable'
}

/** The bridge forgets the choice when it restarts; an agent may open the browser before this panel does. */
export function syncBrowserProfile(): void {
  void rpc('workspace.browser', {
    action: 'setProfile',
    mode: savedBrowserMode(),
    profile: savedBrowserProfile(),
    channel: savedBrowserChannel(),
  }).catch(() => {})
}
