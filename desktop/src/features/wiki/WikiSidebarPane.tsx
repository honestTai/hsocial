import {
  ArrowLeftRight,
  BookOpen,
  FilePlus2,
  FolderMinus,
  FolderPlus,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
  X,
} from 'lucide-react'
import { useDesktopI18n } from '../../lib/i18n'
import type {
  PeerSyncStatusSnapshot,
  RemotePeerSummary,
  WikiPageSummary,
  WikiRawItem,
  WikiSearchResult,
  WikiVaultSummary,
} from '../../types'
import { formatBytes, formatUpdatedShort } from './useWikiWorkspace'

interface WikiSidebarPaneProps {
  hostId: string
  activePeer: RemotePeerSummary | null
  onlinePeers: RemotePeerSummary[]
  hostOffline: boolean
  canWrite: boolean
  canMount: boolean
  vaults: WikiVaultSummary[]
  activeVault: WikiVaultSummary | null
  activeVaultId: string
  loadingVaults: boolean
  loadingList: boolean
  listMode: 'pages' | 'raw'
  pages: WikiPageSummary[]
  tags: Array<{ tag: string; count: number }>
  selectedTag: string | null
  rawItems: WikiRawItem[]
  searchQuery: string
  searchResults: WikiSearchResult[] | null
  searching: boolean
  selectedSlug: string | null
  syncStatus: PeerSyncStatusSnapshot | null
  syncingNow: boolean
  onOpenSyncModal: () => void
  onSwitchHost?: (hostId: string) => void
  onSwitchVault: (vaultId: string) => void
  onRefresh: () => void
  onOpenMountModal: () => void
  onUnmountActiveVault: () => void
  onChangeSearch: (q: string) => void
  onChangeListMode: (mode: 'pages' | 'raw') => void
  onSelectTag: (tag: string | null) => void
  onNewPage: () => void
  onOpenIngestModal: () => void
  onSelectPage: (slug: string, vaultId?: string) => void
  onCompileRaw: (item: WikiRawItem) => void
}

export function WikiSidebarPane({
  hostId,
  activePeer,
  onlinePeers,
  hostOffline,
  canWrite,
  canMount,
  vaults,
  activeVault,
  activeVaultId,
  loadingVaults,
  loadingList,
  listMode,
  pages,
  tags,
  selectedTag,
  rawItems,
  searchQuery,
  searchResults,
  searching,
  selectedSlug,
  syncStatus,
  syncingNow,
  onOpenSyncModal,
  onSwitchHost,
  onSwitchVault,
  onRefresh,
  onOpenMountModal,
  onUnmountActiveVault,
  onChangeSearch,
  onChangeListMode,
  onSelectTag,
  onNewPage,
  onOpenIngestModal,
  onSelectPage,
  onCompileRaw,
}: WikiSidebarPaneProps) {
  const { isEn, t } = useDesktopI18n()
  const showHostSelect = Boolean(onSwitchHost && (onlinePeers.length > 0 || hostId !== 'local'))

  return (
    <aside
      className="flex w-[264px] shrink-0 flex-col border-r"
      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
    >
      {/* Top Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-1.5 border-b px-3" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex min-w-0 items-center gap-1.5">
          <BookOpen size={14.5} style={{ color: 'var(--text-primary)' }} />
          <span className="truncate text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t('共享知识库', 'Shared Wiki')}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {showHostSelect && onSwitchHost && (
            <select
              value={hostId}
              onChange={(e) => onSwitchHost(e.target.value)}
              aria-label={t('切换设备知识库', 'Switch host wiki')}
              className="max-w-[96px] truncate rounded-[6px] border bg-transparent px-1.5 py-0.5 text-[11px] outline-none"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
            >
              <option value="local">{t('本机', 'Local')}</option>
              {hostOffline && hostId !== 'local' && (
                <option value={hostId}>
                  {activePeer?.name || hostId} ({t('离线', 'Offline')})
                </option>
              )}
              {onlinePeers.map((p) => (
                <option key={p.hostId} value={p.hostId}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={onOpenSyncModal}
            className="relative inline-flex items-center gap-1 rounded-[6px] border px-1.5 py-0.5 text-[11px] transition hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
            title={t('设备间 P2P 自动同步（知识库与记忆）', 'Device-to-device P2P sync (Wiki & Memory)')}
          >
            <ArrowLeftRight size={11.5} className={syncingNow || syncStatus?.syncing ? 'animate-pulse' : ''} />
            <span>{t('同步', 'Sync')}</span>
            {(syncStatus?.recentConflicts?.length ?? 0) > 0 && (
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ background: 'var(--danger)' }}
              />
            )}
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="rounded-[6px] p-1 transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-tertiary)' }}
            title={t('刷新知识库', 'Refresh wiki')}
          >
            <RefreshCw size={12.5} className={loadingVaults || loadingList ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Offline or Readonly Notice */}
      {hostOffline ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
          <span>{t('当前远端设备已离线或权限已撤销', 'Selected remote device is offline or revoked')}</span>
          {onSwitchHost && (
            <button
              type="button"
              onClick={() => onSwitchHost('local')}
              className="rounded-[7px] border px-2.5 py-1 text-[11.5px] font-medium hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)', background: 'var(--bg-card)' }}
            >
              {t('切回本机知识库', 'Back to Local Wiki')}
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Vault Selector */}
          <div className="shrink-0 border-b px-3 py-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center gap-1.5">
              <select
                value={activeVaultId}
                onChange={(e) => onSwitchVault(e.target.value)}
                className="min-w-0 flex-1 rounded-[7px] border px-2 py-1 text-[12px] font-medium outline-none"
                style={{
                  background: 'var(--bg-card)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                {vaults.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.kind === 'global'
                      ? `${t('全局', 'Global')} · ${v.name} (${v.pageCount})`
                      : v.kind === 'project'
                        ? `${t('项目', 'Project')} · ${v.name} (${v.pageCount})`
                        : `${t('外部', 'Vault')} · ${v.name} (${v.pageCount})`}
                  </option>
                ))}
              </select>
              {canMount && (
                <button
                  type="button"
                  onClick={onOpenMountModal}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border transition hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
                  title={t('挂载本地 Markdown / Obsidian 目录', 'Mount local Markdown / Obsidian folder')}
                >
                  <FolderPlus size={13} />
                </button>
              )}
              {canMount && activeVault?.kind === 'custom' && (
                <button
                  type="button"
                  onClick={onUnmountActiveVault}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border transition hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
                  title={t('解除挂载外部知识库', 'Unmount external vault')}
                >
                  <FolderMinus size={13} />
                </button>
              )}
            </div>

            {!canWrite && (
              <div className="mt-1.5 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                {t('当前远端设备为只读权限（仅可浏览与检索）', 'Remote host is read-only (browse & search only)')}
              </div>
            )}

            {/* Search box */}
            <div
              className="mt-2 flex h-7 items-center gap-1.5 rounded-[7px] border px-2"
              style={{ background: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}
            >
              <Search size={12} style={{ color: 'var(--text-tertiary)' }} />
              <input
                value={searchQuery}
                onChange={(e) => onChangeSearch(e.target.value)}
                placeholder={t('全库全文检索…', 'Search across all vaults…')}
                className="min-w-0 flex-1 bg-transparent text-[12px] outline-none"
                style={{ color: 'var(--text-primary)' }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onChangeSearch('')}
                  className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  <X size={11} />
                </button>
              )}
            </div>

            {/* Pages / Raw Tabs & Primary Action */}
            {!searchQuery.trim() && (
              <div className="mt-2 flex items-center justify-between gap-1.5">
                <div className="hs-seg inline-flex">
                  <button
                    type="button"
                    onClick={() => onChangeListMode('pages')}
                    className={`hs-seg-btn !px-2 !py-0.5 !text-[11px] ${listMode === 'pages' ? 'hs-seg-btn-active' : ''}`}
                  >
                    {t('词条', 'Pages')} ({pages.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeListMode('raw')}
                    className={`hs-seg-btn !px-2 !py-0.5 !text-[11px] ${listMode === 'raw' ? 'hs-seg-btn-active' : ''}`}
                  >
                    {t('原始素材', 'Raw')} ({rawItems.length})
                  </button>
                </div>
                {canWrite &&
                  (listMode === 'pages' ? (
                    <button
                      type="button"
                      onClick={onNewPage}
                      className="inline-flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition hover:opacity-90"
                      style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
                    >
                      <FilePlus2 size={11.5} />
                      <span>{t('新建', 'New')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onOpenIngestModal}
                      className="inline-flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition hover:opacity-90"
                      style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
                    >
                      <Upload size={11.5} />
                      <span>{t('归档', 'Archive')}</span>
                    </button>
                  ))}
              </div>
            )}

            {/* Tag filter pills */}
            {!searchQuery.trim() && listMode === 'pages' && tags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {selectedTag && (
                  <button
                    type="button"
                    onClick={() => onSelectTag(null)}
                    className="rounded-full border px-1.5 py-0.2 text-[10px] font-medium"
                    style={{ borderColor: 'var(--text-primary)', background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
                  >
                    #{selectedTag} ×
                  </button>
                )}
                {tags
                  .filter((item) => item.tag !== selectedTag)
                  .slice(0, 8)
                  .map((item) => (
                    <button
                      key={item.tag}
                      type="button"
                      onClick={() => onSelectTag(item.tag)}
                      className="rounded-full border px-1.5 py-0.2 text-[10px] transition hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
                    >
                      #{item.tag}
                    </button>
                  ))}
              </div>
            )}
          </div>

          {/* Scrollable List */}
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {searchQuery.trim() ? (
              searching ? (
                <div className="flex items-center justify-center gap-1.5 py-8 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                  <Loader2 size={13} className="animate-spin" />
                  <span>{t('搜索中…', 'Searching…')}</span>
                </div>
              ) : !searchResults || searchResults.length === 0 ? (
                <div className="py-10 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t('没有匹配的词条', 'No matching pages')}
                </div>
              ) : (
                <div className="space-y-1">
                  {searchResults.map((res) => (
                    <button
                      key={`${res.vaultId}:${res.slug}`}
                      type="button"
                      onClick={() => onSelectPage(res.slug, res.vaultId)}
                      className="w-full rounded-[8px] border px-2.5 py-2 text-left transition hover:bg-[var(--bg-hover)]"
                      style={{
                        borderColor:
                          res.vaultId === activeVaultId && res.slug === selectedSlug
                            ? 'var(--border-strong)'
                            : 'transparent',
                        background:
                          res.vaultId === activeVaultId && res.slug === selectedSlug
                            ? 'var(--bg-selected)'
                            : 'transparent',
                      }}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                          {res.title}
                        </span>
                        <span className="shrink-0 text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                          {res.vaultName}
                        </span>
                      </div>
                      {res.snippet && (
                        <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug" style={{ color: 'var(--text-secondary)' }}>
                          {res.snippet}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              )
            ) : listMode === 'raw' ? (
              rawItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-3 py-10 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                  <span>{t('尚无归档素材', 'No raw materials yet')}</span>
                  <span className="mt-1 text-[11px] opacity-80">
                    {t('放入 raw/ 的原始文档可一键交给 Agent 编译为结构化 Wiki 词条', 'Archive raw docs here and let any agent compile them into wiki pages')}
                  </span>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {rawItems.map((item) => (
                    <div
                      key={item.relPath}
                      className="rounded-[8px] border px-2.5 py-2"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
                    >
                      <div className="truncate text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                        {item.name}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        <span>{formatBytes(item.size)}</span>
                        <span>{formatUpdatedShort(item.updatedAt, isEn)}</span>
                      </div>
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => onCompileRaw(item)}
                          className="mt-1.5 inline-flex items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[11px] font-medium transition hover:bg-[var(--bg-hover)]"
                          style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                        >
                          <Sparkles size={11} />
                          <span>{t('让 Agent 编译入库', 'Compile with Agent')}</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )
            ) : loadingList && pages.length === 0 ? (
              <div className="flex items-center justify-center gap-1.5 py-10 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                <Loader2 size={13} className="animate-spin" />
                <span>{t('读取目录…', 'Loading pages…')}</span>
              </div>
            ) : pages.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-3 py-10 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                <span>{t('这个知识库还没有词条', 'No pages in this vault yet')}</span>
                {canWrite && (
                  <button
                    type="button"
                    onClick={onNewPage}
                    className="mt-2.5 inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium"
                    style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
                  >
                    <FilePlus2 size={12} />
                    <span>{t('创建第一篇词条', 'Create first page')}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-1">
                {pages.map((p) => {
                  const active = p.slug === selectedSlug
                  return (
                    <button
                      key={p.slug}
                      type="button"
                      onClick={() => onSelectPage(p.slug)}
                      className="w-full rounded-[8px] border px-2.5 py-2 text-left transition hover:bg-[var(--bg-hover)]"
                      style={{
                        borderColor: active ? 'var(--border-default)' : 'transparent',
                        background: active ? 'var(--bg-selected)' : 'transparent',
                      }}
                    >
                      <div className="truncate text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                        {p.title}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        <span className="truncate">{p.tags.slice(0, 2).map((tg) => `#${tg}`).join(' ') || p.slug}</span>
                        <span className="shrink-0">{formatUpdatedShort(p.updatedAt, isEn)}</span>
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  )
}
