import { BookOpen, Loader2, Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { workspaceRpc } from '../../lib/execution'
import { useDesktopI18n } from '../../lib/i18n'
import type { WikiPageDetail, WikiPageSummary, WikiSearchResult } from '../../types'

interface WikiQuickPickerProps {
  open: boolean
  hostId: string
  projectId?: string | null
  initialQuery?: string
  onClose: () => void
  onPick: (refText: string, title: string) => void
}

/**
 * Clean monochrome popover for referencing Wiki pages inside the composer (`@wiki`).
 * Empty queries list recent pages instead of calling `wiki.search("")`, and stale
 * async picks are ignored immediately when closed or superseded.
 */
export function WikiQuickPicker({
  open,
  hostId,
  projectId = null,
  initialQuery = '',
  onClose,
  onPick,
}: WikiQuickPickerProps) {
  const { t } = useDesktopI18n()
  const [query, setQuery] = useState(initialQuery)
  const [results, setResults] = useState<WikiSearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const [pickingSlug, setPickingSlug] = useState<string | null>(null)
  const openRef = useRef(open)
  const pickSeqRef = useRef(0)

  openRef.current = open

  useEffect(() => {
    setQuery(initialQuery)
    if (!open) {
      pickSeqRef.current++
      setPickingSlug(null)
    }
  }, [initialQuery, open])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const trimmed = query.trim()
    const timer = window.setTimeout(async () => {
      setLoading(true)
      try {
        if (!trimmed) {
          const targetVaultId = projectId ? `project:${projectId}` : 'global'
          const tryVault = async (vaultId: string, vaultLabel: string): Promise<WikiSearchResult[]> => {
            const res = await workspaceRpc<{ pages?: WikiPageSummary[] }>(hostId, 'wiki.listPages', { vaultId })
            const list = Array.isArray(res?.pages) ? res.pages : []
            return list.slice(0, 12).map((p) => ({
              vaultId,
              vaultName: vaultLabel,
              slug: p.slug,
              title: p.title,
              tags: p.tags,
              snippet: p.excerpt,
              score: 1,
              updatedAt: p.updatedAt,
            }))
          }
          let items = await tryVault(targetVaultId, projectId ? t('项目库', 'Project') : t('全局库', 'Global')).catch(() => [])
          if (items.length === 0 && targetVaultId !== 'global') {
            items = await tryVault('global', t('全局库', 'Global')).catch(() => [])
          }
          if (!cancelled) setResults(items)
          return
        }
        const res = await workspaceRpc<{ results: WikiSearchResult[] }>(hostId, 'wiki.search', {
          query: trimmed,
          limit: 12,
        })
        if (!cancelled) setResults(Array.isArray(res?.results) ? res.results : [])
      } catch {
        if (!cancelled) setResults([])
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 120)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, hostId, query, projectId, t])

  if (!open) return null

  const handleSelect = async (item: WikiSearchResult) => {
    const seq = ++pickSeqRef.current
    setPickingSlug(`${item.vaultId}:${item.slug}`)
    try {
      const res = await workspaceRpc<{ page: WikiPageDetail }>(hostId, 'wiki.readPage', {
        vaultId: item.vaultId,
        slug: item.slug,
      })
      if (!openRef.current || seq !== pickSeqRef.current) return
      const body = String(res?.page?.body || item.snippet || '').trim()
      const clipped = body.length > 2400 ? `${body.slice(0, 2400)}\n…` : body
      const block = `[Wiki · ${item.vaultName} (${item.vaultId}) / ${item.title} (${item.slug})]\n${clipped}`
      onPick(block, item.title)
      onClose()
    } catch {
      if (!openRef.current || seq !== pickSeqRef.current) return
      const block = `[Wiki · ${item.vaultName} (${item.vaultId}) / ${item.title} (${item.slug})]\n${item.snippet}`
      onPick(block, item.title)
      onClose()
    } finally {
      if (seq === pickSeqRef.current) setPickingSlug(null)
    }
  }

  return (
    <div
      className="mb-2 overflow-hidden rounded-[12px] border"
      style={{
        background: 'var(--bg-card)',
        borderColor: 'var(--border-default)',
        boxShadow: 'var(--picker-shadow)',
      }}
    >
      <div className="flex items-center gap-2 border-b px-3 py-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <BookOpen size={13} style={{ color: 'var(--text-secondary)' }} />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('搜索知识库词条插入上下文…', 'Search wiki pages to reference…')}
          className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none"
          style={{ color: 'var(--text-primary)' }}
          autoFocus
        />
        {loading && <Loader2 size={12.5} className="animate-spin" style={{ color: 'var(--text-tertiary)' }} />}
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 hover:bg-[var(--bg-hover)]"
          style={{ color: 'var(--text-tertiary)' }}
          aria-label={t('关闭', 'Close')}
        >
          <X size={13} />
        </button>
      </div>
      <div className="max-h-[220px] overflow-y-auto py-1">
        {results.length === 0 ? (
          <div className="flex items-center justify-center gap-1.5 px-4 py-5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
            <Search size={12} />
            <span>{loading ? t('检索中…', 'Searching…') : t('暂无匹配词条，可在左侧「知识库」新建', 'No matching wiki pages yet')}</span>
          </div>
        ) : (
          results.map((item) => {
            const key = `${item.vaultId}:${item.slug}`
            const busy = pickingSlug === key
            return (
              <button
                key={key}
                type="button"
                disabled={busy}
                onClick={() => void handleSelect(item)}
                className="flex w-full items-start gap-2.5 px-3 py-2 text-left transition hover:bg-[var(--bg-hover)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      {item.title}
                    </span>
                    <span
                      className="shrink-0 rounded-full border px-1.5 py-0.2 text-[10px]"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
                    >
                      {item.vaultName}
                    </span>
                  </div>
                  {item.snippet && (
                    <div className="mt-0.5 line-clamp-1 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                      {item.snippet}
                    </div>
                  )}
                </div>
                {busy && <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin" style={{ color: 'var(--text-tertiary)' }} />}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
