import { useCallback, useMemo, useRef, useState } from 'react'
import type { ConfirmRequest } from '../../components/ConfirmModal'
import { workspaceRpc } from '../../lib/execution'
import { useDesktopI18n } from '../../lib/i18n'
import type { WikiPageDetail } from '../../types'

export interface WikiDraft {
  /** Immutable identity generated per edit session; prevents stale save responses from hijacking a newer draft. */
  draftId: string
  hostId: string
  vaultId: string
  slug: string | null
  mode: 'create' | 'update'
  expectedVersion?: string
  title: string
  body: string
  tagsInput: string
  tagsDirty: boolean
  initialSnapshot: string
}

export function draftSnapshot(title: string, body: string, tagsInput: string): string {
  return `${title}\u0000${tagsInput}\u0000${body}`
}

function nextDraftId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

interface UseWikiDraftOptions {
  hostId: string
  activeVaultId: string
  selectedSlug?: string | null
  loadingPage?: boolean
  canWrite: boolean
  hostOffline: boolean
  pageDetail: WikiPageDetail | null
  onSaved: (page: WikiPageDetail, created: boolean, isCurrentDraft: boolean, savedHostId: string) => void
  onRequestConfirm?: (req: ConfirmRequest) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

/**
 * Single-responsibility Wiki draft state machine:
 * - Binds every draft to an immutable `draftId` + (hostId, vaultId, slug, mode, expectedVersion)
 * - Stale save responses from an earlier draft NEVER mutate, rebase, or clear a newly started draft (P0-01)
 * - Preserves in-flight user keystrokes across async save completion (snapshot-compared)
 * - Preserves draft when host goes offline or downgrades to read-only (P1-12)
 * - Sends `tags` only when explicitly edited, splitting strictly on commas to preserve spaces (P0-02)
 */
export function useWikiDraft({
  hostId,
  activeVaultId,
  selectedSlug = null,
  loadingPage = false,
  canWrite,
  hostOffline,
  pageDetail,
  onSaved,
  onRequestConfirm,
  onToast,
}: UseWikiDraftOptions) {
  const { t } = useDesktopI18n()
  const [draft, setDraft] = useState<WikiDraft | null>(null)
  const draftRef = useRef<WikiDraft | null>(null)
  draftRef.current = draft
  const [saving, setSaving] = useState(false)

  const isEditing = draft !== null
  const isDraftDirty = useMemo(() => {
    if (!draft) return false
    return draftSnapshot(draft.title, draft.body, draft.tagsInput) !== draft.initialSnapshot
  }, [draft])

  const canSaveDraft = Boolean(
    draft &&
      !saving &&
      canWrite &&
      !hostOffline &&
      draft.hostId === hostId &&
      draft.vaultId === activeVaultId,
  )

  const guardUnsaved = useCallback(
    (proceed: () => void) => {
      const cur = draftRef.current
      if (!cur) {
        proceed()
        return
      }
      const dirty = draftSnapshot(cur.title, cur.body, cur.tagsInput) !== cur.initialSnapshot
      if (!dirty) {
        setDraft(null)
        proceed()
        return
      }
      if (!onRequestConfirm) {
        setDraft(null)
        proceed()
        return
      }
      onRequestConfirm({
        title: t('放弃未保存的知识库修改？', 'Discard unsaved wiki edits?'),
        description: t(
          `词条「${cur.title || cur.slug || '未命名'}」有未保存的改动，切换将丢失这些编辑。`,
          `Unsaved changes in "${cur.title || cur.slug || 'Untitled'}" will be lost.`,
        ),
        confirmLabel: t('放弃并切换', 'Discard & switch'),
        danger: true,
        onConfirm: () => {
          setDraft(null)
          proceed()
        },
      })
    },
    [onRequestConfirm, t],
  )

  const startNewPage = useCallback(
    (presetTitle = '', presetSlug?: string) => {
      if (!canWrite) return
      guardUnsaved(() => {
        const cleanTitle = presetTitle.trim()
        const body = cleanTitle ? `# ${cleanTitle}\n\n` : ''
        setDraft({
          draftId: nextDraftId(),
          hostId,
          vaultId: activeVaultId,
          slug: presetSlug?.trim() || null,
          mode: 'create',
          title: cleanTitle,
          body,
          tagsInput: '',
          tagsDirty: false,
          initialSnapshot: draftSnapshot(cleanTitle, body, ''),
        })
      })
    },
    [activeVaultId, canWrite, guardUnsaved, hostId],
  )

  const startEditCurrent = useCallback(() => {
    if (!canWrite || loadingPage || !pageDetail || pageDetail.vaultId !== activeVaultId) return
    if (selectedSlug && pageDetail.slug !== selectedSlug) return
    if (pageDetail.redacted) {
      onToast?.(
        'info',
        t('该词条包含脱敏内容，已开启只读保护', 'Page contains redacted secrets (read-only)'),
        t('为防止误将脱敏掩码覆盖原文件，请在外部编辑器清理敏感凭据后再编辑', 'Clean sensitive patterns in the original file externally before editing here'),
      )
      return
    }
    const tagsInput = pageDetail.tags.join(', ')
    setDraft({
      draftId: nextDraftId(),
      hostId,
      vaultId: pageDetail.vaultId,
      slug: pageDetail.slug,
      mode: 'update',
      expectedVersion: pageDetail.version,
      title: pageDetail.title,
      body: pageDetail.body,
      tagsInput,
      tagsDirty: false,
      initialSnapshot: draftSnapshot(pageDetail.title, pageDetail.body, tagsInput),
    })
  }, [activeVaultId, canWrite, hostId, loadingPage, onToast, pageDetail, selectedSlug, t])

  const updateDraft = useCallback((patch: Partial<Pick<WikiDraft, 'title' | 'body' | 'tagsInput'>>) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            ...patch,
            ...(patch.tagsInput !== undefined ? { tagsDirty: true } : {}),
          }
        : prev,
    )
  }, [])

  const cancelEdit = useCallback(() => {
    guardUnsaved(() => setDraft(null))
  }, [guardUnsaved])

  const clearDraftDirect = useCallback(() => setDraft(null), [])

  const handleSavePage = useCallback(async () => {
    const submitted = draftRef.current
    if (!submitted || saving) return
    if (hostOffline || !canWrite) {
      onToast?.(
        'info',
        hostOffline ? t('设备当前离线，已保留草稿', 'Device offline — draft preserved') : t('当前设备为只读权限，已保留草稿', 'Host is read-only — draft preserved'),
      )
      return
    }
    if (submitted.hostId !== hostId || submitted.vaultId !== activeVaultId) {
      onToast?.(
        'error',
        t('目标知识库已切换，已取消保存以防覆盖错误文件', 'Vault changed — save blocked to prevent overwrite'),
      )
      return
    }
    const title = submitted.title.trim()
    if (!title) {
      onToast?.('info', t('请输入页面标题', 'Please enter a page title'))
      return
    }
    const submittedDraftId = submitted.draftId
    const submittedSnap = draftSnapshot(submitted.title, submitted.body, submitted.tagsInput)
    setSaving(true)
    try {
      const payload: Record<string, unknown> = {
        vaultId: submitted.vaultId,
        mode: submitted.mode,
        title,
        body: submitted.body,
      }
      if (submitted.slug) payload.slug = submitted.slug
      if (submitted.expectedVersion) payload.expectedVersion = submitted.expectedVersion
      if (submitted.tagsDirty) {
        payload.tags = submitted.tagsInput
          .split(/[,，]+/)
          .map((s) => s.replace(/^#/, '').trim())
          .filter(Boolean)
      }
      const res = await workspaceRpc<{ page: WikiPageDetail; created: boolean }>(
        submitted.hostId,
        'wiki.savePage',
        payload,
      )
      if (res?.page) {
        const isCurrentDraft = draftRef.current?.draftId === submittedDraftId
        setDraft((cur) => {
          // Strict draftId check: if the user switched to a different draft (e.g. page B) while A was saving,
          // NEVER touch or rebase the newer draft!
          if (!cur || cur.draftId !== submittedDraftId) return cur
          const curSnap = draftSnapshot(cur.title, cur.body, cur.tagsInput)
          if (curSnap === submittedSnap) return null
          return {
            ...cur,
            slug: res.page.slug,
            mode: 'update',
            expectedVersion: res.page.version,
            initialSnapshot: submittedSnap,
          }
        })
        onSaved(res.page, Boolean(res.created), isCurrentDraft, submitted.hostId)
        onToast?.(
          'success',
          res.created ? t('已创建知识库词条', 'Wiki page created') : t('已保存词条', 'Wiki page saved'),
          res.page.title,
        )
      }
    } catch (err) {
      onToast?.('error', t('保存词条失败', 'Failed to save wiki page'), err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }, [activeVaultId, canWrite, hostId, hostOffline, onSaved, onToast, saving, t])

  return {
    draft,
    isEditing,
    isDraftDirty,
    saving,
    canSaveDraft,
    guardUnsaved,
    startNewPage,
    startEditCurrent,
    updateDraft,
    cancelEdit,
    clearDraftDirect,
    handleSavePage,
  }
}
