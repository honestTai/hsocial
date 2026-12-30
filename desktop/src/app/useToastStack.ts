import { useCallback, useState } from 'react'
import type { ToastItem } from '../components/Toast'

export function useToastStack() {
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const pushToast = useCallback(
    (kind: ToastItem['kind'], title: string, detail?: string, action?: ToastItem['action']) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      setToasts((prev) => [...prev.slice(-3), { id, kind, title, detail, action }])
      window.setTimeout(
        () => {
          setToasts((prev) => prev.filter((item) => item.id !== id))
        },
        kind === 'attention' ? 60_000 : 4500,
      )
    },
    [],
  )

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id))
  }, [])

  return { toasts, pushToast, dismissToast }
}
