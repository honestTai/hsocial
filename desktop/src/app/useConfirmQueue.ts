import { useCallback, useState } from 'react'
import type { ConfirmRequest } from '../components/ConfirmModal'

export function useConfirmQueue(
  onError: (title: string, detail?: string) => void,
  fallbackErrorTitle: string,
) {
  const [confirmQueue, setConfirmQueue] = useState<ConfirmRequest[]>([])
  const [confirmBusy, setConfirmBusy] = useState(false)
  const confirmReq = confirmQueue[0] ?? null

  const enqueueConfirm = useCallback((req: ConfirmRequest | null) => {
    if (!req) {
      setConfirmQueue((prev) => prev.slice(1))
      return
    }
    setConfirmQueue((prev) => (prev.length >= 8 ? (req.onCancel?.(), prev) : [...prev, req]))
  }, [])

  const closeCurrentConfirm = useCallback(() => {
    const current = confirmReq
    setConfirmQueue((prev) =>
      prev[0] === current ? prev.slice(1) : prev.filter((item) => item !== current),
    )
    current?.onCancel?.()
  }, [confirmReq])

  const acceptCurrentConfirm = useCallback(async () => {
    if (!confirmReq || confirmBusy) return
    const acceptedRequest = confirmReq
    setConfirmBusy(true)
    try {
      await acceptedRequest.onConfirm()
      setConfirmQueue((prev) =>
        prev[0] === acceptedRequest ? prev.slice(1) : prev.filter((item) => item !== acceptedRequest),
      )
    } catch (err) {
      onError(fallbackErrorTitle, err instanceof Error ? err.message : String(err))
    } finally {
      setConfirmBusy(false)
    }
  }, [confirmBusy, confirmReq, fallbackErrorTitle, onError])

  return {
    confirmReq,
    confirmBusy,
    enqueueConfirm,
    closeCurrentConfirm,
    acceptCurrentConfirm,
  }
}
