import { Check, Download, Folder, Loader2, RefreshCw, Search, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { rpc } from '../lib/api'
import { useDesktopI18n } from '../lib/i18n'
import type {
  ExternalSessionPreview,
  ExternalSessionSource,
  ImportExternalSessionsResp,
  ScanExternalSessionsResp,
} from '../types'

interface ImportSessionsModalProps {
  open: boolean
  onClose: () => void
  onImported: (resp: ImportExternalSessionsResp) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const SOURCE_LABELS: Record<ExternalSessionSource, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  t3code: 'T3 Code',
}

function formatWhen(iso: string, isEn: boolean): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diff < 3600) return isEn ? `${Math.max(1, Math.floor(diff / 60))}m ago` : `${Math.max(1, Math.floor(diff / 60))} 分钟前`
  if (diff < 86400) return isEn ? `${Math.floor(diff / 3600)}h ago` : `${Math.floor(diff / 3600)} 小时前`
  return isEn ? `${Math.floor(diff / 86400)}d ago` : `${Math.floor(diff / 86400)} 天前`
}

export function ImportSessionsModal({ open, onClose, onImported, onToast }: ImportSessionsModalProps) {
  const { isEn, t } = useDesktopI18n()
  const [loading, setLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [scanResult, setScanResult] = useState<ScanExternalSessionsResp | null>(null)
  const [sourceFilter, setSourceFilter] = useState<'all' | ExternalSessionSource>('all')
  const [hideImported, setHideImported] = useState(true)
  const [query, setQuery] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState<string | null>(null)

  const scan = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await rpc<ScanExternalSessionsResp>('sessions.scanExternal', {})
      setScanResult(res)
      const fresh = (res.sessions || []).filter((s) => !s.alreadyImported).slice(0, 15)
      setSelectedIds(new Set(fresh.map((s) => s.externalId)))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void scan()
  }, [open, scan])

  const filtered = useMemo<ExternalSessionPreview[]>(() => {
    const list = scanResult?.sessions || []
    const q = query.trim().toLowerCase()
    return list.filter((item) => {
      if (sourceFilter !== 'all' && item.source !== sourceFilter) return false
      if (hideImported && item.alreadyImported) return false
      if (q) {
        const hay = `${item.title} ${item.projectName || ''} ${item.projectPath || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [hideImported, query, scanResult, sourceFilter])

  const selectableFiltered = useMemo(
    () => filtered.filter((item) => !item.alreadyImported),
    [filtered],
  )

  const visibleIdSet = useMemo(() => new Set(selectableFiltered.map((item) => item.externalId)), [selectableFiltered])
  const hiddenSelectedCount = useMemo(
    () => [...selectedIds].filter((id) => !visibleIdSet.has(id)).length,
    [selectedIds, visibleIdSet],
  )

  const keepOnlyVisibleSelected = () => {
    setSelectedIds((prev) => new Set([...prev].filter((id) => visibleIdSet.has(id))))
  }

  const toggleItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllVisible = () => {
    const allSelected = selectableFiltered.length > 0 && selectableFiltered.every((item) => selectedIds.has(item.externalId))
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const item of selectableFiltered) {
        if (allSelected) next.delete(item.externalId)
        else next.add(item.externalId)
      }
      return next
    })
  }

  const handleImport = async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setImporting(true)
    try {
      const resp = await rpc<ImportExternalSessionsResp>('sessions.importExternal', { externalIds: ids })
      onImported(resp)
      const reasons = resp.skippedReasons
      const detailParts: string[] = []
      if (reasons) {
        if (reasons.duplicate > 0) detailParts.push(t(`重复 ${reasons.duplicate} 条`, `${reasons.duplicate} duplicates`))
        if (reasons.capacity > 0) detailParts.push(t(`达到 2,000 条容量上限跳过 ${reasons.capacity} 条`, `${reasons.capacity} skipped (2,000 cap)`))
        if (reasons.missing > 0) detailParts.push(t(`源文件缺失 ${reasons.missing} 条`, `${reasons.missing} missing`))
      } else if (resp.skippedCount > 0) {
        detailParts.push(t(`已跳过 ${resp.skippedCount} 条`, `${resp.skippedCount} skipped`))
      }
      onToast?.(
        resp.importedCount > 0 ? 'success' : 'info',
        t(`已导入 ${resp.importedCount} 条历史会话`, `Imported ${resp.importedCount} sessions`),
        detailParts.length > 0 ? detailParts.join(' · ') : undefined,
      )
      onClose()
    } catch (err) {
      onToast?.('error', t('导入会话失败', 'Import failed'), err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  if (!open) return null

  const counts = scanResult?.counts ?? { claudeCode: 0, codex: 0, t3code: 0 }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'var(--scrim)' }}>
      <div
        className="flex max-h-[82vh] w-full max-w-[660px] flex-col overflow-hidden rounded-[16px] border"
        style={{ background: 'var(--bg-card)', borderColor: 'var(--border-default)', boxShadow: 'var(--picker-shadow)' }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b px-5 py-3.5" style={{ borderColor: 'var(--border-subtle)' }}>
          <div>
            <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('一键导入本机历史会话', 'Import Local CLI Sessions')}
            </h2>
            <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              {t('只读扫描 Claude Code、Codex 与 T3 Code 本地记录，自动脱敏并去重导入，不修改源文件。', 'Read-only scan of Claude Code, Codex & T3 Code history with automatic redaction and deduplication.')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[7px] p-1.5 transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-tertiary)' }}
          >
            <X size={15} />
          </button>
        </div>

        {/* Filter Bar */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-5 py-2.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}>
          <div className="hs-seg inline-flex">
            {([
              ['all', t(`全部 (${(scanResult?.sessions || []).length})`, `All (${(scanResult?.sessions || []).length})`)],
              ['claude-code', `Claude Code (${counts.claudeCode})`],
              ['codex', `Codex (${counts.codex})`],
              ['t3code', `T3 Code (${counts.t3code})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSourceFilter(key)}
                className={`hs-seg-btn !px-2 !py-0.5 !text-[11px] ${sourceFilter === key ? 'hs-seg-btn-active' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>

          <div
            className="flex h-7 min-w-[160px] flex-1 items-center gap-1.5 rounded-[7px] border px-2"
            style={{ background: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}
          >
            <Search size={12} style={{ color: 'var(--text-tertiary)' }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('按标题或项目筛选…', 'Filter by title or project…')}
              className="min-w-0 flex-1 bg-transparent text-[12px] outline-none"
              style={{ color: 'var(--text-primary)' }}
            />
          </div>

          <button
            type="button"
            onClick={() => void scan()}
            disabled={loading}
            className="inline-flex h-7 items-center gap-1 rounded-[7px] border px-2 text-[11.5px] transition hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
          >
            <RefreshCw size={11.5} className={loading ? 'animate-spin' : ''} />
            <span>{t('重新扫描', 'Rescan')}</span>
          </button>
        </div>

        {/* Sub-bar */}
        <div className="flex shrink-0 items-center justify-between border-b px-5 py-2 text-[11.5px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
          <button type="button" onClick={toggleAllVisible} className="hover:underline">
            {selectableFiltered.length > 0 && selectableFiltered.every((item) => selectedIds.has(item.externalId))
              ? t('取消全选当前列表', 'Deselect visible')
              : t(`全选未导入 (${selectableFiltered.length})`, `Select unimported (${selectableFiltered.length})`)}
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
            <input
              type="checkbox"
              checked={hideImported}
              onChange={(e) => setHideImported(e.target.checked)}
              className="accent-[var(--fill-ink)]"
            />
            <span>{t('隐藏已导入', 'Hide already imported')}</span>
          </label>
        </div>

        {/* List */}
        <div className="min-h-[240px] flex-1 overflow-y-auto px-5 py-2">
          {loading ? (
            <div className="flex h-[220px] items-center justify-center gap-2 text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
              <Loader2 size={15} className="animate-spin" />
              <span>{t('正在扫描本机 CLI 会话目录…', 'Scanning local CLI session stores…')}</span>
            </div>
          ) : error ? (
            <div className="rounded-[10px] border p-4 text-[12.5px]" style={{ borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>
              {error}
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex h-[220px] flex-col items-center justify-center text-center text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
              <span>{t('未发现可导入的外部历史会话', 'No importable external sessions found')}</span>
            </div>
          ) : (
            <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {filtered.map((item) => {
                const checked = selectedIds.has(item.externalId)
                return (
                  <button
                    key={item.externalId}
                    type="button"
                    disabled={item.alreadyImported}
                    onClick={() => toggleItem(item.externalId)}
                    className="flex w-full items-center gap-3 py-2.5 text-left transition hover:bg-[var(--bg-hover)] disabled:opacity-55"
                  >
                    <span
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border"
                      style={{
                        borderColor: checked || item.alreadyImported ? 'var(--fill-ink)' : 'var(--border-strong)',
                        background: checked || item.alreadyImported ? 'var(--fill-ink)' : 'var(--bg-card)',
                        color: 'var(--on-fill)',
                      }}
                    >
                      {(checked || item.alreadyImported) && <Check size={11} />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                          {item.title}
                        </span>
                        <span
                          className="shrink-0 rounded-full border px-1.5 py-0.2 text-[10px]"
                          style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                        >
                          {SOURCE_LABELS[item.source]}
                        </span>
                        {item.alreadyImported && (
                          <span className="shrink-0 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                            {t('已导入', 'Imported')}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                        {item.projectName && (
                          <span className="inline-flex items-center gap-1 truncate">
                            <Folder size={10.5} />
                            {item.projectName}
                          </span>
                        )}
                        <span>
                          {item.truncated
                            ? t(
                                `${item.messageCount} 条消息（将保留最近 ${item.retainedCount ?? 1000} 条）`,
                                `${item.messageCount} msgs (keeps latest ${item.retainedCount ?? 1000})`,
                              )
                            : t(`${item.messageCount} 条消息`, `${item.messageCount} msgs`)}
                        </span>
                        <span>·</span>
                        <span>{formatWhen(item.updatedAt, isEn)}</span>
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between border-t px-5 py-3" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}>
          <div className="flex flex-wrap items-center gap-2 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
            <span>{t(`已选 ${selectedIds.size} 条会话`, `${selectedIds.size} selected`)}</span>
            {hiddenSelectedCount > 0 && (
              <span className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                <span>{t(`（含筛选外 ${hiddenSelectedCount} 条）`, `(${hiddenSelectedCount} outside filter)`)}</span>
                <button
                  type="button"
                  onClick={keepOnlyVisibleSelected}
                  className="underline hover:opacity-80"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {t('仅保留当前可见', 'Visible only')}
                </button>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-[8px] border px-3 py-1.5 text-[12px]"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
            >
              {t('关闭', 'Close')}
            </button>
            <button
              type="button"
              disabled={importing || selectedIds.size === 0}
              onClick={() => void handleImport()}
              className="inline-flex items-center gap-1.5 rounded-[8px] px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-45"
              style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
            >
              {importing ? <Loader2 size={12.5} className="animate-spin" /> : <Download size={12.5} />}
              <span>{t(`导入已选 (${selectedIds.size})`, `Import (${selectedIds.size})`)}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
