import { useCallback, useEffect, useState } from 'react'
import { syncWindowTheme } from '../lib/api'
import type { ThemeMode } from '../types'

const THEME_STORAGE_KEY = 'hsocial-desktop-theme'

export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function useWorkbenchTheme() {
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'light'
  })

  useEffect(() => {
    localStorage.setItem(THEME_STORAGE_KEY, themeMode)
    const apply = () => {
      const resolved = resolveTheme(themeMode)
      document.documentElement.dataset.theme = resolved
      syncWindowTheme(resolved)
    }
    apply()
    if (themeMode !== 'system' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [themeMode])

  const cycleTheme = useCallback(() => {
    setThemeMode((c) => (c === 'light' ? 'dark' : c === 'dark' ? 'system' : 'light'))
  }, [])

  return { themeMode, setThemeMode, cycleTheme }
}
