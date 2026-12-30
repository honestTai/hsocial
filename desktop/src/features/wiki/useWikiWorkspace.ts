import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConfirmRequest } from '../../components/ConfirmModal'
import { workspaceRpc } from '../../lib/execution'
import { useDesktopI18n } from '../../lib/i18n'
import type {
  PeerSyncConflictItem,
  RemotePeerSummary,
  WikiGraphData,
  WikiPageDetail,
  WikiPageSummary,
  WikiRawItem,
  WikiSearchResult,
} from '../../types'
import { usePeerSync } from './usePeerSync'
import { useWikiDraft, type WikiDraft } from './useWikiDraft'
import { useWikiVaults } from './useWikiVaults'

export type { WikiDraft }

export function formatUpdatedShort(iso: string, isEn: boolean): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diff < 60) return isEn ? 'Just now' : '刚刚'
  if (diff < 3600) return isEn ? `${Math.floor(diff / 60)}m ago` : `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return isEn ? `${Math.floor(diff / 3600)}h ago` : `${Math.floor(diff / 3600)} 小时前`
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export interface UseWikiWorkspaceOptions {
  hostId: string
  visible?: boolean
  remotePeers: RemotePeerSummary[]
  onSelectHostId?: (hostId: string) => void
  onAskAgentWithPrompt?: (prompt: string, projectId?: string | null, hostId?: string) => void
  onRequestConfirm?: (req: ConfirmRequest) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

/**
 * Thin coordinator composing `useWikiVaults` + `useWikiDraft` + sequence-fenced
 * page/raw/graph/search readers.
 */
export function useWikiWorkspace({
  hostId,
  visible = true,
  remotePeers,
  onSelectHostId,
  onAskAgentWithPrompt,
  onRequestConfirm,
  onToast,
}: UseWikiWorkspaceOptions) {
  const { isEn, t } = useDesktopI18n()

  const [listMode, setListMode] = useState<'pages' | 'raw'>('pages')
  const [pages, setPages] = useState<WikiPageSummary[]>([])
  const [tags, setTags] = useState<Array<{ tag: string; count: number }>>([])
  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const [rawItems, setRawItems] = useState<WikiRawItem[]>([])
  const [loadingList, setLoadingList] = useState(false)

  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<WikiSearchResult[] | null>(null)
  const [searching, setSearching] = useState(false)

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null)
  const [pageDetail, setPageDetail] = useState<WikiPageDetail | null>(null)
  const [loadingPage, setLoadingPage] = useState(false)
  const selectedSlugRef = useRef(selectedSlug)
  selectedSlugRef.current = selectedSlug
  const pageDetailRef = useRef(pageDetail)
  pageDetailRef.current = pageDetail

  const [graph, setGraph] = useState<WikiGraphData | null>(null)
  const [rightTab, setRightTab] = useState<'context' | 'graph'>('context')
  const [rightOpen, setRightOpen] = useState(true)
  const [graphModalOpen, setGraphModalOpen] = useState(false)
  const [syncModalOpen, setSyncModalOpen] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)

  const listSeqRef = useRef(0)
  const pageSeqRef = useRef(0)
  const graphSeqRef = useRef(0)
  const searchSeqRef = useRef(0)
  const prevHostIdRef = useRef(hostId)
  const hostIdRef = useRef(hostId)
  hostIdRef.current = hostId
  const pendingLocalSlugRef = useRef<string | null>(null)
  const pinnedTargetSlugRef = useRef<string | null>(null)
  const loadVaultsRef = useRef<() => Promise<void>>(async () => {})

  const peerSync = usePeerSync({
    onRemoteWikiSynced: () => {
      if (hostIdRef.current !== 'local') return
      setReloadTick((n) => n + 1)
      void loadVaultsRef.current()
    },
    onToast,
  })

  const clearSelectionRef = useRef<() => void>(() => {})
  const hasActiveDraftRef = useRef(false)
  const hasActiveDraft = useCallback(() => hasActiveDraftRef.current, [])

  const vaultState = useWikiVaults({
    hostId,
    remotePeers,
    hasActiveDraft,
    onVaultUnmounted: () => clearSelectionRef.current(),
    onRawIngested: () => {
      setListMode('raw')
      setReloadTick((n) => n + 1)
    },
    onRequestConfirm,
    onToast,
  })

  const {
    canRead,
    canWrite,
    hostOffline,
    activeVault,
    activeVaultId,
    setActiveVaultId,
    loadVaults,
  } = vaultState
  loadVaultsRef.current = loadVaults
  const activeVaultIdRef = useRef(activeVaultId)
  activeVaultIdRef.current = activeVaultId

  const draftState = useWikiDraft({
    hostId,
    activeVaultId,
    selectedSlug,
    loadingPage,
    canWrite,
    hostOffline,
    pageDetail,
    onSaved: (page, _created, isCurrentDraft, savedHostId) => {
      // Stale cross-host save response MUST NOT refresh vaults or mutate active selection on the new host!
      if (savedHostId !== hostIdRef.current) return
      if (isCurrentDraft) {
        setPageDetail(page)
        setSelectedSlug(page.slug)
      }
      setReloadTick((n) => n + 1)
      void loadVaults()
    },
    onRequestConfirm,
    onToast,
  })

  const { guardUnsaved, clearDraftDirect, startNewPage } = draftState
  hasActiveDraftRef.current = draftState.draft !== null

  clearSelectionRef.current = () => {
    clearDraftDirect()
    setSelectedSlug(null)
    setPageDetail(null)
  }

  // Only reset selection/draft when the user genuinely switches hostId — NEVER on transient offline/canRead transitions!
  useEffect(() => {
    if (prevHostIdRef.current === hostId) return
    prevHostIdRef.current = hostId
    clearDraftDirect()
    const targetSlug = hostId === 'local' ? pendingLocalSlugRef.current : null
    pendingLocalSlugRef.current = null
    setSelectedTag(null)
    setSearchQuery('')
    setGraph(null)
    if (targetSlug) {
      pinnedTargetSlugRef.current = targetSlug
      setActiveVaultId('global')
      setListMode('pages')
      setSelectedSlug(targetSlug)
    } else {
      pinnedTargetSlugRef.current = null
      setSelectedSlug(null)
      setPageDetail(null)
    }
  }, [clearDraftDirect, hostId, setActiveVaultId])

  const loadVaultContents = useCallback(
    async (vaultId: string) => {
      const seq = ++listSeqRef.current
      if (!vaultId || !canRead) {
        setLoadingList(false)
        return
      }
      setLoadingList(true)
      try {
        const [pagesRes, rawRes] = await Promise.all([
          workspaceRpc<{ pages: WikiPageSummary[]; tags: Array<{ tag: string; count: number }> }>(
            hostId,
            'wiki.listPages',
            { vaultId, ...(selectedTag ? { tag: selectedTag } : {}) },
          ),
          workspaceRpc<{ items: WikiRawItem[] }>(hostId, 'wiki.listRaw', { vaultId }).catch(() => ({ items: [] })),
        ])
        if (seq !== listSeqRef.current) return
        const nextPages = Array.isArray(pagesRes?.pages) ? pagesRes.pages : []
        setPages(nextPages)
        setTags(Array.isArray(pagesRes?.tags) ? pagesRes.tags : [])
        setRawItems(Array.isArray(rawRes?.items) ? rawRes.items : [])
        setSelectedSlug((prev) => {
          if (prev && nextPages.some((p) => p.slug === prev)) {
            if (pinnedTargetSlugRef.current === prev) pinnedTargetSlugRef.current = null
            return prev
          }
          if (prev && pinnedTargetSlugRef.current === prev) return prev
          return nextPages[0]?.slug ?? null
        })
      } catch (err) {
        if (seq !== listSeqRef.current) return
        setPages([])
        setRawItems([])
        onToast?.('error', t('加载知识库内容失败', 'Failed to load vault pages'), err instanceof Error ? err.message : String(err))
      } finally {
        if (seq === listSeqRef.current) setLoadingList(false)
      }
    },
    [canRead, hostId, onToast, selectedTag, t],
  )

  useEffect(() => {
    if (!activeVaultId || !canRead) return
    void loadVaultContents(activeVaultId)
  }, [activeVaultId, canRead, loadVaultContents, reloadTick])

  // Lazy-fetch knowledge graph only when Wiki tab is visible AND the graph panel or full-screen modal is open.
  const graphVisible = visible && ((rightOpen && rightTab === 'graph') || graphModalOpen)
  useEffect(() => {
    const seq = ++graphSeqRef.current
    if (!activeVaultId || !canRead || !graphVisible) return
    void workspaceRpc<WikiGraphData>(hostId, 'wiki.graph', { vaultId: activeVaultId })
      .then((res) => {
        if (seq === graphSeqRef.current) setGraph(res ?? null)
      })
      .catch(() => {
        if (seq === graphSeqRef.current) setGraph(null)
      })
  }, [activeVaultId, canRead, graphVisible, hostId, reloadTick])

  useEffect(() => {
    const seq = ++pageSeqRef.current
    if (!selectedSlug || !activeVaultId || !canRead) {
      if (!selectedSlug) setPageDetail(null)
      setLoadingPage(false)
      return
    }
    setLoadingPage(true)
    void workspaceRpc<{ page: WikiPageDetail }>(hostId, 'wiki.readPage', {
      vaultId: activeVaultId,
      slug: selectedSlug,
    })
      .then((res) => {
        if (seq !== pageSeqRef.current) return
        setPageDetail(res?.page ?? null)
      })
      .catch((err) => {
        if (seq !== pageSeqRef.current) return
        setPageDetail(null)
        onToast?.('error', t('读取词条失败', 'Failed to open page'), err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (seq === pageSeqRef.current) setLoadingPage(false)
      })
  }, [activeVaultId, canRead, hostId, onToast, reloadTick, selectedSlug, t])

  useEffect(() => {
    const q = searchQuery.trim()
    if (!q || !canRead) {
      searchSeqRef.current++
      setSearchResults(null)
      setSearching(false)
      return
    }
    const seq = ++searchSeqRef.current
    const timer = window.setTimeout(async () => {
      setSearching(true)
      try {
        const res = await workspaceRpc<{ results: WikiSearchResult[] }>(hostId, 'wiki.search', {
          query: q,
          limit: 30,
        })
        if (seq === searchSeqRef.current) {
          setSearchResults(Array.isArray(res?.results) ? res.results : [])
        }
      } catch {
        if (seq === searchSeqRef.current) setSearchResults([])
      } finally {
        if (seq === searchSeqRef.current) setSearching(false)
      }
    }, 180)
    return () => window.clearTimeout(timer)
  }, [canRead, hostId, reloadTick, searchQuery])

  const requestSwitchHost = useCallback(
    (nextHostId: string) => {
      if (!onSelectHostId || nextHostId === hostId) return
      guardUnsaved(() => onSelectHostId(nextHostId))
    },
    [guardUnsaved, hostId, onSelectHostId],
  )

  const requestSwitchVault = useCallback(
    (nextVaultId: string) => {
      if (nextVaultId === activeVaultId) return
      guardUnsaved(() => {
        pinnedTargetSlugRef.current = null
        setSelectedTag(null)
        setSearchQuery('')
        setSelectedSlug(null)
        setPageDetail(null)
        setGraph(null)
        setActiveVaultId(nextVaultId)
      })
    },
    [activeVaultId, guardUnsaved, setActiveVaultId],
  )

  const openLocalPage = useCallback(
    (slug: string, vaultId: string, forceReload = false) => {
      const curVaultId = activeVaultIdRef.current
      const curSlug = selectedSlugRef.current
      const curDetail = pageDetailRef.current
      const sameTarget = vaultId === curVaultId && slug === curSlug
      pinnedTargetSlugRef.current = slug
      setListMode('pages')
      setSelectedTag(null)
      setSearchQuery('')
      if (sameTarget) {
        if (forceReload || !curDetail || curDetail.slug !== slug || curDetail.vaultId !== vaultId) {
          setReloadTick((n) => n + 1)
        }
        return
      }
      setPageDetail(null)
      if (vaultId !== curVaultId) {
        setGraph(null)
        setActiveVaultId(vaultId)
      }
      setSelectedSlug(slug)
    },
    [setActiveVaultId],
  )

  const requestSelectPage = useCallback(
    (slug: string, vaultId = activeVaultId) => {
      guardUnsaved(() => openLocalPage(slug, vaultId, false))
    },
    [activeVaultId, guardUnsaved, openLocalPage],
  )

  const handleDeleteCurrent = useCallback(() => {
    if (!canWrite || !pageDetail || !selectedSlug) return
    if (pageDetail.vaultId !== activeVaultId || pageDetail.slug !== selectedSlug) return
    const targetHostId = hostId
    const targetVaultId = pageDetail.vaultId
    const targetSlug = pageDetail.slug
    const targetTitle = pageDetail.title
    const targetVersion = pageDetail.version
    const runDelete = async () => {
      try {
        await workspaceRpc(targetHostId, 'wiki.deletePage', {
          vaultId: targetVaultId,
          slug: targetSlug,
          ...(targetVersion ? { expectedVersion: targetVersion } : {}),
          confirmed: true,
        })
        clearDraftDirect()
        setPageDetail(null)
        setSelectedSlug(null)
        setReloadTick((n) => n + 1)
        void loadVaults()
        onToast?.('info', t('已删除词条', 'Wiki page deleted'), targetTitle)
      } catch (err) {
        onToast?.('error', t('删除词条失败', 'Failed to delete page'), err instanceof Error ? err.message : String(err))
      }
    }
    if (onRequestConfirm) {
      onRequestConfirm({
        title: t('删除知识库词条', 'Delete wiki page'),
        description: t(`确定永久删除「${targetTitle}」（${targetSlug}.md）吗？`, `Permanently delete "${targetTitle}" (${targetSlug}.md)?`),
        confirmLabel: t('确认删除', 'Delete'),
        danger: true,
        onConfirm: runDelete,
      })
    } else {
      void runDelete()
    }
  }, [activeVaultId, canWrite, clearDraftDirect, hostId, loadVaults, onRequestConfirm, onToast, pageDetail, selectedSlug, t])

  const handleAskAgentAboutPage = useCallback(() => {
    if (!pageDetail || !onAskAgentWithPrompt) return
    const verHint = pageDetail.version ? `, expected_version="${pageDetail.version}"` : ''
    const prompt = isEn
      ? `Read Wiki page "${pageDetail.title}" (vault_id="${pageDetail.vaultId}", slug="${pageDetail.slug}") via wiki_read, review its backlinks and context, and help me refine or expand it. If updating the page, pass the version returned by wiki_read as expected_version to wiki_upsert(vault_id="${pageDetail.vaultId}", slug="${pageDetail.slug}"${verHint}, confirm=true).`
      : `请调用 wiki_read(vault_id="${pageDetail.vaultId}", slug="${pageDetail.slug}") 阅读知识库词条「${pageDetail.title}」，结合上下文帮我梳理改进或补充细节。如需写回知识库，请带上 wiki_read 返回的版本号调用 wiki_upsert(vault_id="${pageDetail.vaultId}", slug="${pageDetail.slug}"${verHint}, confirm=true)。`
    onAskAgentWithPrompt(prompt, activeVault?.projectId ?? null, hostId)
  }, [activeVault?.projectId, hostId, isEn, onAskAgentWithPrompt, pageDetail])

  const handleCompileRawWithAgent = useCallback(
    (item: WikiRawItem) => {
      if (!onAskAgentWithPrompt) return
      const prompt = isEn
        ? `Read the archived raw source "${item.name}" from Wiki vault_id="${activeVaultId}" using wiki_read_raw(vault_id="${activeVaultId}", name="${item.name}"), then synthesize structured Markdown notes with [[wikilinks]] and save them via wiki_upsert(vault_id="${activeVaultId}", sources=["${item.relPath}"], confirm=true).`
        : `请调用 wiki_read_raw(vault_id="${activeVaultId}", name="${item.name}") 读取归档素材「${item.name}」，提炼结构化知识要点并使用 [[双链]] 关联已有词条，再调用 wiki_upsert(vault_id="${activeVaultId}", sources=["${item.relPath}"], confirm=true) 沉淀到知识库。`
      onAskAgentWithPrompt(prompt, activeVault?.projectId ?? null, hostId)
    },
    [activeVault?.projectId, activeVaultId, hostId, isEn, onAskAgentWithPrompt],
  )

  const handleClickWikilink = useCallback(
    (slug: string, exists: boolean, label?: string) => {
      if (exists) {
        requestSelectPage(slug)
        return
      }
      if (!canWrite) {
        onToast?.('info', t('该链接词条尚不存在（当前设备仅只读）', 'Target page does not exist (read-only host)'))
        return
      }
      startNewPage(label || slug, slug)
    },
    [canWrite, onToast, requestSelectPage, startNewPage, t],
  )

  const requestUnmountActiveVault = useCallback(() => {
    guardUnsaved(() => vaultState.handleUnmountActiveVault())
  }, [guardUnsaved, vaultState])

  const requestOpenConflictPage = useCallback(
    (conflictSlug: string) => {
      if (hostId === 'local') {
        guardUnsaved(() => openLocalPage(conflictSlug, 'global', true))
        return
      }
      if (!onSelectHostId) return
      guardUnsaved(() => {
        pendingLocalSlugRef.current = conflictSlug
        onSelectHostId('local')
      })
    },
    [guardUnsaved, hostId, onSelectHostId, openLocalPage],
  )

  const handleAskAgentMergeConflict = useCallback(
    (item: PeerSyncConflictItem) => {
      if (!onAskAgentWithPrompt) return
      const prompt = isEn
        ? `Two devices edited Wiki page "${item.slug}" concurrently, creating conflict copy "${item.conflictSlug}" (from ${item.peerName}). Read both pages via wiki_read(vault_id="global", slug="${item.slug}") and wiki_read(vault_id="global", slug="${item.conflictSlug}"), carefully merge all unique knowledge without losing any details, save the unified page via wiki_upsert(vault_id="global", slug="${item.slug}", expected_version=..., confirm=true), and tell me once merged so I can remove the conflict copy.`
        : `多台设备并发修改了全局知识库词条「${item.slug}」，系统保留了来自 ${item.peerName} 的冲突副本「${item.conflictSlug}」。请调用 wiki_read(vault_id="global", slug="${item.slug}") 和 wiki_read(vault_id="global", slug="${item.conflictSlug}") 对比两份内容，完整融合所有有效信息避免丢失记忆，再用 wiki_read 返回的最新版本号调用 wiki_upsert(vault_id="global", slug="${item.slug}", expected_version=..., confirm=true) 写回主词条。`
      onAskAgentWithPrompt(prompt, null, 'local')
    },
    [isEn, onAskAgentWithPrompt],
  )

  const refreshAll = useCallback(() => {
    void loadVaults()
    void peerSync.refreshSyncStatus()
    setReloadTick((n) => n + 1)
  }, [loadVaults, peerSync])

  return {
    isEn,
    t,
    hostId,
    ...vaultState,
    handleUnmountActiveVault: requestUnmountActiveVault,
    ...draftState,
    peerSync,
    listMode,
    setListMode,
    pages,
    tags,
    selectedTag,
    setSelectedTag,
    rawItems,
    loadingList,
    searchQuery,
    setSearchQuery,
    searchResults,
    searching,
    selectedSlug,
    pageDetail,
    loadingPage,
    graph,
    rightTab,
    setRightTab,
    rightOpen,
    setRightOpen,
    graphModalOpen,
    setGraphModalOpen,
    syncModalOpen,
    setSyncModalOpen,
    requestSwitchHost,
    requestSwitchVault,
    requestSelectPage,
    requestOpenConflictPage,
    handleDeleteCurrent,
    handleAskAgentAboutPage,
    handleAskAgentMergeConflict,
    handleCompileRawWithAgent,
    handleClickWikilink,
    refreshAll,
  }
}
