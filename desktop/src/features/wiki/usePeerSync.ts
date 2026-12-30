import { useCallback, useEffect, useRef, useState } from 'react'
import { rpc, subscribeEventChannels } from '../../lib/api'
import { useDesktopI18n } from '../../lib/i18n'
import type { PeerSyncMode, PeerSyncNowResp, PeerSyncStatusSnapshot } from '../../types'
import { buildPeerSyncToast, classifyPeerSyncResults } from './peer-sync-summary'

interface UsePeerSyncOptions {
  onRemoteWikiSynced?: () => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

/**
 * Manages Device ↔ Device P2P automatic sync state for Global Wiki & Global Agent Memory.
 * Subscribes to `sync:status` and `wiki:changed` push events so the workbench reflects
 * peer convergence in real time without polling.
 */
export function usePeerSync({ onRemoteWikiSynced, onToast }: UsePeerSyncOptions = {}) {
  const { t } = useDesktopI18n()
  const [syncStatus, setSyncStatus] = useState<PeerSyncStatusSnapshot | null>(null)
  const [loadingSync, setLoadingSync] = useState(false)
  const [configuring, setConfiguring] = useState(false)
  const [syncingHostId, setSyncingHostId] = useState<string | null>(null)
  const onRemoteWikiSyncedRef = useRef(onRemoteWikiSynced)
  onRemoteWikiSyncedRef.current = onRemoteWikiSynced
  const statusSeqRef = useRef(0)
  const loadSeqRef = useRef(0)

  const refreshSyncStatus = useCallback(async () => {
    const statusSeq = ++statusSeqRef.current
    const loadSeq = ++loadSeqRef.current
    setLoadingSync(true)
    try {
      const res = await rpc<PeerSyncStatusSnapshot>('sync.status', {})
      if (statusSeq === statusSeqRef.current && res) setSyncStatus(res)
    } catch {
      // Non-fatal: older daemons or offline bridge may not expose sync.status yet
    } finally {
      if (loadSeq === loadSeqRef.current) setLoadingSync(false)
    }
  }, [])

  useEffect(() => {
    void refreshSyncStatus()
    return subscribeEventChannels(['sync:status', 'wiki:changed'], (ev) => {
      if (ev.channel === 'sync:status' && ev.status) {
        statusSeqRef.current++
        setSyncStatus(ev.status)
      } else if (ev.channel === 'wiki:changed' && ev.source === 'sync') {
        onRemoteWikiSyncedRef.current?.()
      }
    })
  }, [refreshSyncStatus])

  const updateSyncSettings = useCallback(
    async (patch: {
      enabled?: boolean
      autoSync?: boolean
      syncWiki?: boolean
      syncMemory?: boolean
      peerModes?: Record<string, PeerSyncMode>
    }) => {
      const seq = ++statusSeqRef.current
      setConfiguring(true)
      try {
        const res = await rpc<PeerSyncStatusSnapshot>('sync.configure', patch)
        if (seq === statusSeqRef.current && res) setSyncStatus(res)
      } catch (err) {
        onToast?.('error', t('更新同步设置失败', 'Failed to update sync settings'), err instanceof Error ? err.message : String(err))
      } finally {
        setConfiguring(false)
      }
    },
    [onToast, t],
  )

  const triggerSyncNow = useCallback(
    async (targetHostId?: string) => {
      const key = targetHostId || '__all__'
      setSyncingHostId(key)
      try {
        const res = await rpc<PeerSyncNowResp>('sync.now', targetHostId ? { hostId: targetHostId } : {})
        if (res?.status) {
          statusSeqRef.current++
          setSyncStatus(res.status)
        }
        const results = Array.isArray(res?.results) ? res.results : []
        const summary = classifyPeerSyncResults(results, res?.status?.peers ?? syncStatus?.peers)

        if (summary.pulled > 0 || summary.conflicts > 0) {
          onRemoteWikiSyncedRef.current?.()
        }

        const toast = buildPeerSyncToast(summary, t)
        onToast?.(toast.kind, toast.title, toast.detail)
      } catch (err) {
        onToast?.('error', t('跨设备同步失败', 'Cross-device sync failed'), err instanceof Error ? err.message : String(err))
      } finally {
        setSyncingHostId((cur) => (cur === key ? null : cur))
      }
    },
    [onToast, t],
  )

  return {
    syncStatus,
    loadingSync,
    configuring,
    syncingHostId,
    refreshSyncStatus,
    updateSyncSettings,
    triggerSyncNow,
  }
}
