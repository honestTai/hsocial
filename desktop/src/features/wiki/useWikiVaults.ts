import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConfirmRequest } from '../../components/ConfirmModal'
import { workspaceRpc } from '../../lib/execution'
import { useDesktopI18n } from '../../lib/i18n'
import type { RemotePeerSummary, WikiRawItem, WikiVaultSummary } from '../../types'

interface UseWikiVaultsOptions {
  hostId: string
  remotePeers: RemotePeerSummary[]
  /** Returns true when an active draft is open so mounting a vault won't silently switch away from the edited vault. */
  hasActiveDraft?: () => boolean
  onVaultUnmounted: () => void
  onRawIngested: () => void
  onRequestConfirm?: (req: ConfirmRequest) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

/**
 * Owns Wiki host capability derivation, vault catalog loading, local folder
 * mount/unmount, and raw material ingestion modals.
 */
export function useWikiVaults({
  hostId,
  remotePeers,
  hasActiveDraft,
  onVaultUnmounted,
  onRawIngested,
  onRequestConfirm,
  onToast,
}: UseWikiVaultsOptions) {
  const { t } = useDesktopI18n()

  const activePeer = useMemo(
    () => (hostId === 'local' ? null : remotePeers.find((p) => p.hostId === hostId) ?? null),
    [hostId, remotePeers],
  )
  const onlinePeers = useMemo(
    () => remotePeers.filter((p) => p.online && !p.revoked),
    [remotePeers],
  )
  const hostOffline = hostId !== 'local' && (!activePeer || !activePeer.online || Boolean(activePeer.revoked))
  const canRead = hostId === 'local' || !hostOffline
  const canWrite =
    hostId === 'local' ||
    (!hostOffline && (activePeer?.grant === 'confirm_writes' || activePeer?.grant === 'full'))
  const canMount = hostId === 'local'

  const [vaults, setVaults] = useState<WikiVaultSummary[]>([])
  const [activeVaultId, setActiveVaultId] = useState('global')
  const [loadingVaults, setLoadingVaults] = useState(true)

  const [mountModalOpen, setMountModalOpen] = useState(false)
  const [mountPath, setMountPath] = useState('')
  const [mountName, setMountName] = useState('')
  const [mountBusy, setMountBusy] = useState(false)

  const [ingestModalOpen, setIngestModalOpen] = useState(false)
  const [ingestName, setIngestName] = useState('')
  const [ingestContent, setIngestContent] = useState('')
  const [ingestBusy, setIngestBusy] = useState(false)

  const vaultsSeqRef = useRef(0)
  const hostIdRef = useRef(hostId)
  hostIdRef.current = hostId

  const activeVault = useMemo(
    () => vaults.find((v) => v.id === activeVaultId) ?? vaults[0] ?? null,
    [vaults, activeVaultId],
  )

  const loadVaults = useCallback(async () => {
    const seq = ++vaultsSeqRef.current
    const reqHostId = hostId
    if (!canRead) {
      setLoadingVaults(false)
      return
    }
    setLoadingVaults(true)
    try {
      const res = await workspaceRpc<{ vaults: WikiVaultSummary[] }>(reqHostId, 'wiki.listVaults', {})
      if (seq !== vaultsSeqRef.current || reqHostId !== hostIdRef.current) return
      const list = Array.isArray(res?.vaults) ? res.vaults : []
      setVaults(list)
      setActiveVaultId((prev) => (list.some((v) => v.id === prev) ? prev : list[0]?.id || 'global'))
    } catch (err) {
      if (seq !== vaultsSeqRef.current || reqHostId !== hostIdRef.current) return
      onToast?.('error', t('加载知识库失败', 'Failed to load wiki vaults'), err instanceof Error ? err.message : String(err))
    } finally {
      if (seq === vaultsSeqRef.current && reqHostId === hostIdRef.current) setLoadingVaults(false)
    }
  }, [canRead, hostId, onToast, t])

  useEffect(() => {
    void loadVaults()
  }, [canRead, hostId, loadVaults])

  const handleMountVault = useCallback(async () => {
    if (!canMount || !mountPath.trim()) return
    const reqHostId = hostId
    const seq = ++vaultsSeqRef.current
    setMountBusy(true)
    try {
      const res = await workspaceRpc<{ vault: WikiVaultSummary; vaults: WikiVaultSummary[] }>(reqHostId, 'wiki.mountVault', {
        path: mountPath.trim(),
        name: mountName.trim() || undefined,
      })
      const keepActiveForDraft = Boolean(hasActiveDraft?.())
      if (reqHostId === hostIdRef.current && seq === vaultsSeqRef.current) {
        setVaults(res.vaults)
        if (!keepActiveForDraft) setActiveVaultId(res.vault.id)
      }
      setMountModalOpen(false)
      setMountPath('')
      setMountName('')
      onToast?.(
        'success',
        keepActiveForDraft
          ? t('已挂载本地知识库（已保留当前编辑中的草稿）', 'Local vault mounted (kept current draft open)')
          : t('已挂载本地知识库', 'Local vault mounted'),
        res.vault.name,
      )
    } catch (err) {
      onToast?.('error', t('挂载知识库失败', 'Failed to mount vault'), err instanceof Error ? err.message : String(err))
    } finally {
      if (reqHostId === hostIdRef.current && seq === vaultsSeqRef.current) setLoadingVaults(false)
      setMountBusy(false)
    }
  }, [canMount, hasActiveDraft, hostId, mountName, mountPath, onToast, t])

  const handleUnmountActiveVault = useCallback(() => {
    if (!canMount || !activeVault || activeVault.kind !== 'custom') return
    const target = activeVault
    const reqHostId = hostId
    const run = async () => {
      const seq = ++vaultsSeqRef.current
      try {
        const res = await workspaceRpc<{ ok: boolean; vaults: WikiVaultSummary[] }>(reqHostId, 'wiki.unmountVault', {
          vaultId: target.id,
        })
        if (reqHostId === hostIdRef.current && seq === vaultsSeqRef.current) {
          setVaults(res.vaults)
          setActiveVaultId('global')
          onVaultUnmounted()
        }
        onToast?.('info', t('已解除外部知识库挂载（原文件保留）', 'External vault unmounted (files untouched)'), target.name)
      } catch (err) {
        onToast?.('error', t('解除挂载失败', 'Failed to unmount vault'), err instanceof Error ? err.message : String(err))
      } finally {
        if (reqHostId === hostIdRef.current && seq === vaultsSeqRef.current) setLoadingVaults(false)
      }
    }
    if (onRequestConfirm) {
      onRequestConfirm({
        title: t('解除外部知识库挂载', 'Unmount external vault'),
        description: t(`确定从列表移除「${target.name}」吗？磁盘上的原 Markdown 文件不会被删除。`, `Unlink "${target.name}" from Wiki? Files on disk will not be modified.`),
        confirmLabel: t('解除挂载', 'Unmount'),
        onConfirm: run,
      })
    } else {
      void run()
    }
  }, [activeVault, canMount, hostId, onRequestConfirm, onToast, onVaultUnmounted, t])

  const handleIngestRaw = useCallback(async () => {
    if (!canWrite || !ingestName.trim() || !ingestContent.trim()) return
    setIngestBusy(true)
    try {
      const res = await workspaceRpc<{ item: WikiRawItem }>(hostId, 'wiki.ingestRaw', {
        vaultId: activeVaultId,
        name: ingestName.trim(),
        content: ingestContent,
      })
      setIngestModalOpen(false)
      setIngestName('')
      setIngestContent('')
      onRawIngested()
      void loadVaults()
      onToast?.('success', t('已归档原始素材', 'Raw material archived'), res.item?.name)
    } catch (err) {
      onToast?.('error', t('归档素材失败', 'Failed to archive raw file'), err instanceof Error ? err.message : String(err))
    } finally {
      setIngestBusy(false)
    }
  }, [activeVaultId, canWrite, hostId, ingestContent, ingestName, loadVaults, onRawIngested, onToast, t])

  return {
    activePeer,
    onlinePeers,
    hostOffline,
    canRead,
    canWrite,
    canMount,
    vaults,
    activeVault,
    activeVaultId,
    setActiveVaultId,
    loadingVaults,
    loadVaults,
    mountModalOpen,
    setMountModalOpen,
    mountPath,
    setMountPath,
    mountName,
    setMountName,
    mountBusy,
    handleMountVault,
    handleUnmountActiveVault,
    ingestModalOpen,
    setIngestModalOpen,
    ingestName,
    setIngestName,
    ingestContent,
    setIngestContent,
    ingestBusy,
    handleIngestRaw,
  }
}
