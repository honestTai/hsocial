import { useCallback, useEffect, useState } from 'react'
import type { StarPromptStatus } from '../types'

export const HSOCIAL_GITHUB_REPO_URL = 'https://github.com/honestTai/hsocial'
export const GITHUB_STAR_PROMPT_STORAGE_KEY = 'hsocial-github-star-prompt-v1'
const STAR_PROMPT_CHANGED_EVENT = 'hsocial:github-star-prompt-changed'

export interface GitHubStarPromptPrefs {
  starred: boolean
  dismissedSidebar: boolean
  dismissedUpdate: boolean
}

export type GitHubStarPromptAction = 'starred' | 'dismiss_sidebar' | 'dismiss_update'

const DEFAULT_PREFS: GitHubStarPromptPrefs = {
  starred: false,
  dismissedSidebar: false,
  dismissedUpdate: false,
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return null
}

export function readGitHubStarPromptPrefs(storage: StorageLike | null = getDefaultStorage()): GitHubStarPromptPrefs {
  if (!storage) return { ...DEFAULT_PREFS }
  try {
    const raw = storage.getItem(GITHUB_STAR_PROMPT_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_PREFS }
    const parsed = JSON.parse(raw) as Partial<GitHubStarPromptPrefs> | null
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PREFS }
    return {
      starred: Boolean(parsed.starred),
      dismissedSidebar: Boolean(parsed.dismissedSidebar),
      dismissedUpdate: Boolean(parsed.dismissedUpdate),
    }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function writeGitHubStarPromptAction(
  action: GitHubStarPromptAction,
  storage: StorageLike | null = getDefaultStorage(),
): GitHubStarPromptPrefs {
  const cur = readGitHubStarPromptPrefs(storage)
  const next: GitHubStarPromptPrefs =
    action === 'starred'
      ? { ...cur, starred: true }
      : action === 'dismiss_sidebar'
        ? { ...cur, dismissedSidebar: true }
        : { ...cur, dismissedUpdate: true }

  if (storage) {
    try {
      storage.setItem(GITHUB_STAR_PROMPT_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new Event(STAR_PROMPT_CHANGED_EVENT))
    } catch {
      // Ignore dispatch errors in non-DOM environments
    }
  }
  return next
}

export function shouldShowSidebarStarEntry(
  prefs: GitHubStarPromptPrefs,
  statusState?: StarPromptStatus['state'] | null,
): boolean {
  if (prefs.starred || prefs.dismissedSidebar) return false
  if (statusState === 'starred' || statusState === 'dismissed') return false
  return true
}

export function shouldShowUpdateModalStarFooter(
  prefs: GitHubStarPromptPrefs,
  statusState?: StarPromptStatus['state'] | null,
): boolean {
  if (prefs.starred || prefs.dismissedUpdate) return false
  if (statusState === 'starred') return false
  return true
}

export function useGitHubStarPromptPrefs() {
  const [prefs, setPrefs] = useState<GitHubStarPromptPrefs>(() => readGitHubStarPromptPrefs())

  useEffect(() => {
    if (typeof window === 'undefined') return
    const sync = () => setPrefs(readGitHubStarPromptPrefs())
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === GITHUB_STAR_PROMPT_STORAGE_KEY) sync()
    }
    window.addEventListener(STAR_PROMPT_CHANGED_EVENT, sync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(STAR_PROMPT_CHANGED_EVENT, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const markStarred = useCallback(() => {
    setPrefs(writeGitHubStarPromptAction('starred'))
  }, [])

  const dismissSidebar = useCallback(() => {
    setPrefs(writeGitHubStarPromptAction('dismiss_sidebar'))
  }, [])

  const dismissUpdate = useCallback(() => {
    setPrefs(writeGitHubStarPromptAction('dismiss_update'))
  }, [])

  return { prefs, markStarred, dismissSidebar, dismissUpdate }
}
