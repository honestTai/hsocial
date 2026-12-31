import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  FilePlus2,
  FileText,
  FolderOpen,
  Hash,
  Link2,
  Maximize2,
  MessageSquare,
  Network,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import { HsocialMarkdownProse } from '../sessions/markdown/MarkdownDocument'
import { useDesktopI18n } from '../../lib/i18n'
import type { WikiGraphData, WikiPageDetail, WikiVaultSummary } from '../../types'
import { formatWikiVaultName } from './WikiControls'
import { formatUpdatedShort, type WikiDraft } from './useWikiWorkspace'
import { WikiGraphCanvas } from './WikiGraphCanvas'
import { BrandOrbitLoader } from '../../components/BrandOrbitLoader'

interface WikiDocumentPaneProps {
  activeVault: WikiVaultSummary | null
  canWrite: boolean
  canSaveDraft: boolean
  hostOffline: boolean
  canMount: boolean
  pageDetail: WikiPageDetail | null
  selectedSlug: string | null
  loadingPage: boolean
  draft: WikiDraft | null
  isDraftDirty: boolean
  saving: boolean
  graph: WikiGraphData | null
  rightTab: 'context' | 'graph'
  rightOpen: boolean
  onChangeRightTab: (tab: 'context' | 'graph') => void
  onToggleRightOpen: () => void
  onOpenFullGraph: () => void
  onUpdateDraft: (patch: Partial<Pick<WikiDraft, 'title' | 'body' | 'tagsInput'>>) => void
  onStartNewPage: () => void
  onStartEdit: () => void
  onCancelEdit: () => void
  onSavePage: () => void
  onDeletePage: () => void
  onOpenMountModal: () => void
  onClickWikilink: (slug: string, exists: boolean, label?: string) => void
  onSelectPage: (slug: string) => void
  onOpenSession?: (sessionId: string) => void
  onAskAgentAboutPage?: () => void
}

const INSPECTOR_WIDTH_KEY = 'hsocial:wiki-inspector-width'
const INSPECTOR_DEFAULT_WIDTH = 284
const INSPECTOR_WIDE_WIDTH = 440
const INSPECTOR_MIN_WIDTH = 240
const INSPECTOR_MAX_WIDTH = 560

function readStoredInspectorWidth(): number {
  try {
    const raw = Number(localStorage.getItem(INSPECTOR_WIDTH_KEY))
    if (Number.isFinite(raw) && raw >= INSPECTOR_MIN_WIDTH && raw <= INSPECTOR_MAX_WIDTH) return raw
  } catch {}
  return INSPECTOR_DEFAULT_WIDTH
}

export function WikiDocumentPane({
  activeVault,
  canWrite,
  canSaveDraft,
  hostOffline,
  canMount,
  pageDetail,
  selectedSlug,
  loadingPage,
  draft,
  isDraftDirty,
  saving,
  graph,
  rightTab,
  rightOpen,
  onChangeRightTab,
  onToggleRightOpen,
  onOpenFullGraph,
  onUpdateDraft,
  onStartNewPage,
  onStartEdit,
  onCancelEdit,
  onSavePage,
  onDeletePage,
  onOpenMountModal,
  onClickWikilink,
  onSelectPage,
  onOpenSession,
  onAskAgentAboutPage,
}: WikiDocumentPaneProps) {
  const { isEn, t } = useDesktopI18n()
  const isEditing = draft !== null
  const [inspectorWidth, setInspectorWidth] = useState<number>(readStoredInspectorWidth)
  const [draggingSplit, setDraggingSplit] = useState(false)

  useEffect(() => {
    try {
      localStorage.setItem(INSPECTOR_WIDTH_KEY, String(Math.round(inspectorWidth)))
    } catch {}
  }, [inspectorWidth])

  const toggleInspectorWidth = () => {
    setInspectorWidth((w) => (w >= 380 ? INSPECTOR_DEFAULT_WIDTH : INSPECTOR_WIDE_WIDTH))
  }

  return (
    <>
      {/* CENTER: Reader / Editor */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Document Header */}
        <div
          className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b px-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex min-w-0 items-center gap-2 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
            <span className="truncate font-medium" style={{ color: 'var(--text-secondary)' }}>
              {formatWikiVaultName(activeVault, t)}
            </span>
            {(isEditing ? draft?.slug : pageDetail?.slug) && (
              <>
                <span className="shrink-0">/</span>
                <span className="font-mono-code truncate text-[11.5px]">
                  {isEditing ? `${draft?.slug || 'new'}.md` : pageDetail?.path}
                </span>
              </>
            )}
            {isEditing && isDraftDirty && (
              <span
                className="shrink-0 whitespace-nowrap rounded-full border px-1.5 py-0.2 text-[10px]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
              >
                {t('未保存', 'Unsaved')}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isEditing ? (
              <>
                <button
                  type="button"
                  onClick={onCancelEdit}
                  className="inline-flex h-[28px] shrink-0 items-center whitespace-nowrap rounded-[7px] border px-2.5 text-[11.5px] font-medium transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
                >
                  {t('取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  disabled={saving || !canSaveDraft}
                  title={
                    !canSaveDraft
                      ? hostOffline
                        ? t('设备已离线，草稿已保留，恢复连接后可保存', 'Device offline — draft preserved until reconnect')
                        : t('当前设备仅只读，无法保存（草稿已保留）', 'Host is read-only — draft preserved')
                      : undefined
                  }
                  onClick={onSavePage}
                  className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] px-2.5 text-[11.5px] font-medium transition hover:opacity-90 disabled:opacity-45"
                  style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
                >
                  {saving ? <BrandOrbitLoader size={14} /> : <Save size={12} className="shrink-0" />}
                  <span>{t('保存', 'Save')}</span>
                </button>
              </>
            ) : pageDetail ? (
              <>
                {onAskAgentAboutPage && (
                  <button
                    type="button"
                    onClick={onAskAgentAboutPage}
                    className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border px-2.5 text-[11.5px] font-medium transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)', background: 'var(--bg-card)' }}
                  >
                    <MessageSquare size={12} className="shrink-0" />
                    <span>{t('让 Agent 协作', 'Ask Agent')}</span>
                  </button>
                )}
                {canWrite && (
                  <>
                    <button
                      type="button"
                      onClick={onStartEdit}
                      disabled={
                        loadingPage ||
                        Boolean(pageDetail.redacted) ||
                        Boolean(selectedSlug && pageDetail.slug !== selectedSlug) ||
                        Boolean(activeVault && pageDetail.vaultId !== activeVault.id)
                      }
                      title={
                        pageDetail.redacted
                          ? t('该词条包含脱敏内容，已开启只读保护', 'Read-only: file contains redacted secrets')
                          : undefined
                      }
                      className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border px-2.5 text-[11.5px] font-medium transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
                      style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
                    >
                      <Pencil size={12} className="shrink-0" />
                      <span>{t('编辑', 'Edit')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={onDeletePage}
                      className="inline-flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px] border transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-default)', color: 'var(--text-tertiary)', background: 'var(--bg-card)' }}
                      title={t('删除词条', 'Delete page')}
                      aria-label={t('删除词条', 'Delete page')}
                    >
                      <Trash2 size={12.5} />
                    </button>
                  </>
                )}
              </>
            ) : null}

            <button
              type="button"
              onClick={onOpenFullGraph}
              className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border px-2.5 text-[11.5px] font-medium transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
              title={t('全屏交互式知识拓扑图谱', 'Open full-screen interactive knowledge graph')}
            >
              <Network size={12} className="shrink-0" />
              <span>{t('拓扑图', 'Graph')}</span>
            </button>

            <button
              type="button"
              onClick={onToggleRightOpen}
              className="hidden h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px] transition hover:bg-[var(--bg-hover)] @[920px]/wiki:inline-flex"
              style={{ color: 'var(--text-tertiary)' }}
              title={rightOpen ? t('收起右侧信息栏', 'Hide inspector') : t('展开右侧信息栏', 'Show inspector')}
              aria-label={rightOpen ? t('收起右侧信息栏', 'Hide inspector') : t('展开右侧信息栏', 'Show inspector')}
            >
              {rightOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
            </button>
          </div>
        </div>

        {/* Document Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {isEditing && draft ? (
            <div className="mx-auto max-w-[740px] space-y-3">
              {(hostOffline || !canWrite) && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-[10px] border px-3 py-2 text-[12px]"
                  style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card-soft)', color: 'var(--text-secondary)' }}
                >
                  <ShieldAlert size={14} className="shrink-0" style={{ color: 'var(--fox)' }} />
                  <span>
                    {hostOffline
                      ? t('远端设备当前已离线，你的草稿已安全保留，可复制备份或待重连后再保存。', 'Remote device is offline — your draft is preserved until it reconnects.')
                      : t('当前远端设备权限已降为只读，无法保存（草稿内容已保留）。', 'Remote host is now read-only — save is disabled while preserving your draft.')}
                  </span>
                </div>
              )}
              <input
                value={draft.title}
                onChange={(e) => onUpdateDraft({ title: e.target.value })}
                placeholder={t('词条标题…', 'Page title…')}
                className="w-full border-b bg-transparent pb-2 text-[22px] font-semibold outline-none"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              />
              <div className="flex items-center gap-2">
                <Hash size={13} style={{ color: 'var(--text-tertiary)' }} />
                <input
                  value={draft.tagsInput}
                  onChange={(e) => onUpdateDraft({ tagsInput: e.target.value })}
                  placeholder={t('标签（用逗号分隔，例如：架构, 复盘, ADR）', 'Tags (comma-separated, e.g. architecture, adr)')}
                  className="min-w-0 flex-1 bg-transparent text-[12px] outline-none"
                  style={{ color: 'var(--text-secondary)' }}
                />
                {draft.slug && (
                  <span className="font-mono-code shrink-0 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    {draft.slug}.md
                  </span>
                )}
              </div>
              <textarea
                value={draft.body}
                onChange={(e) => onUpdateDraft({ body: e.target.value })}
                placeholder={t(
                  '使用标准 Markdown 撰写；支持 [[词条名]] 或 [[路径/词条|显示名]] 建立双向链接…',
                  'Write standard Markdown; use [[page-name]] or [[path/slug|Label]] for bidirectional wikilinks…',
                )}
                rows={22}
                className="font-mono-code w-full resize-y rounded-[10px] border bg-transparent p-3.5 text-[12.5px] leading-relaxed outline-none"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
              />
            </div>
          ) : loadingPage ? (
            <div className="flex h-full items-center justify-center gap-2 text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
              <BrandOrbitLoader size="xs" />
              <span>{t('读取词条…', 'Loading page…')}</span>
            </div>
          ) : !pageDetail ? (
            <div className="mx-auto flex min-h-full max-w-[460px] flex-col items-center justify-center py-8 text-center">
              <div
                className="mb-3 flex h-11 w-11 items-center justify-center rounded-[12px] border"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card-soft)', color: 'var(--text-secondary)' }}
              >
                <BookOpen size={20} />
              </div>
              <h2 className="text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('所有 Agent 与设备共享的本地 Markdown 知识库', 'Local Markdown Wiki Shared Across Agents & Devices')}
              </h2>
              <p className="mt-1.5 text-[12.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                {t(
                  '纯文本本地存储、兼容 Obsidian 双链，Claude Code / Codex / Gemini / OpenCode 均可通过 MCP 共同读写检索。',
                  'Plain local Markdown compatible with Obsidian wikilinks. Every connected agent and paired device can read, search, and compile into it.',
                )}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {canWrite && (
                  <button
                    type="button"
                    onClick={onStartNewPage}
                    className="inline-flex h-[32px] items-center gap-1.5 whitespace-nowrap rounded-[8px] px-3.5 text-[12.5px] font-medium transition hover:opacity-90"
                    style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
                  >
                    <FilePlus2 size={13.5} className="shrink-0" />
                    <span>{t('新建词条', 'New Page')}</span>
                  </button>
                )}
                {canMount && (
                  <button
                    type="button"
                    onClick={onOpenMountModal}
                    className="inline-flex h-[32px] items-center gap-1.5 whitespace-nowrap rounded-[8px] border px-3 text-[12.5px] font-medium transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)', background: 'var(--bg-card)' }}
                  >
                    <FolderOpen size={13.5} className="shrink-0" />
                    <span>{t('挂载 Obsidian 目录', 'Mount Obsidian Vault')}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <article className="mx-auto max-w-[740px]">
              {pageDetail.redacted && (
                <div
                  role="status"
                  className="mb-4 flex items-center gap-2 rounded-[10px] border px-3 py-2 text-[12px]"
                  style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card-soft)', color: 'var(--text-secondary)' }}
                >
                  <ShieldAlert size={14} className="shrink-0" style={{ color: 'var(--fox)' }} />
                  <span>
                    {t(
                      '此词条包含已脱敏的疑似凭据文本，为避免覆盖原文件已锁定为只读。如需编辑请先在外部文件清理敏感信息。',
                      'This page contains redacted secret-like patterns and is locked read-only to avoid overwriting the original file.',
                    )}
                  </span>
                </div>
              )}

              <header className="border-b pb-3.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
                  {pageDetail.title}
                </h1>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                  <span>{t('更新于', 'Updated')} {formatUpdatedShort(pageDetail.updatedAt, isEn)}</span>
                  {pageDetail.agentId && (
                    <>
                      <span>·</span>
                      <span>Agent: {pageDetail.agentId}</span>
                    </>
                  )}
                  {pageDetail.sessionId && onOpenSession && (
                    <>
                      <span>·</span>
                      <button
                        type="button"
                        onClick={() => onOpenSession(pageDetail.sessionId!)}
                        className="inline-flex items-center gap-0.5 hover:underline"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <span>{t('来源会话', 'Source session')}</span>
                        <ArrowUpRight size={11} />
                      </button>
                    </>
                  )}
                  {pageDetail.tags.map((tg) => (
                    <span
                      key={tg}
                      className="rounded-full border px-2 py-0.2 text-[10.5px]"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      #{tg}
                    </span>
                  ))}
                </div>
              </header>

              <div className="pt-4">
                <HsocialMarkdownProse text={pageDetail.body || ''} />
              </div>

              {pageDetail.links.length > 0 && (
                <section className="mt-6 border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                    <Link2 size={12} />
                    <span>{t('本文引用词条', 'Outgoing Wikilinks')}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {pageDetail.links.map((lk) => (
                      <button
                        key={`${lk.slug}:${lk.label}`}
                        type="button"
                        onClick={() => onClickWikilink(lk.slug, lk.exists, lk.label)}
                        className="inline-flex items-center gap-1 rounded-[7px] border px-2 py-1 text-[11.5px] transition hover:bg-[var(--bg-hover)]"
                        style={{
                          borderColor: lk.exists ? 'var(--border-default)' : 'var(--border-subtle)',
                          borderStyle: lk.exists ? 'solid' : 'dashed',
                          color: lk.exists ? 'var(--text-primary)' : 'var(--text-tertiary)',
                        }}
                      >
                        <FileText size={11} />
                        <span>{lk.label}</span>
                        {!lk.exists && <span className="text-[10px]">({t('新建', 'create')})</span>}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </article>
          )}
        </div>
      </main>

      {/* RIGHT INSPECTOR (drag-resizable studio splitter) */}
      {rightOpen && (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('拖动调整右侧知识栏宽度', 'Resize wiki inspector')}
            tabIndex={0}
            data-dragging={draggingSplit ? 'true' : undefined}
            title={t('拖动调节宽度，双击在标准和宽之间切换', 'Drag to resize; double-click to toggle standard / wide')}
            className="ks-split-handle z-10 -mx-[5px] hidden @[920px]/wiki:block"
            onDoubleClick={toggleInspectorWidth}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault()
                setInspectorWidth((w) =>
                  Math.max(INSPECTOR_MIN_WIDTH, Math.min(INSPECTOR_MAX_WIDTH, w + (e.key === 'ArrowLeft' ? 20 : -20))),
                )
              } else if (e.key === 'Enter') {
                toggleInspectorWidth()
              }
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              setDraggingSplit(true)
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
              const parent = e.currentTarget.parentElement
              if (!parent) return
              const rect = parent.getBoundingClientRect()
              // Keep at least 320px for center reader + 276px left sidebar
              const maxAllowed = Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, rect.width - 596))
              const next = Math.round(rect.right - e.clientX)
              setInspectorWidth(Math.max(INSPECTOR_MIN_WIDTH, Math.min(maxAllowed, next)))
            }}
            onPointerUp={() => setDraggingSplit(false)}
            onPointerCancel={() => setDraggingSplit(false)}
          />
          <aside
            className="hidden shrink-0 flex-col border-l @[920px]/wiki:flex"
            style={{
              width: `${inspectorWidth}px`,
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-card-soft)',
            }}
          >
            <div className="flex h-[42px] shrink-0 items-center justify-between border-b px-3" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="hs-seg inline-flex">
                <button
                  type="button"
                  onClick={() => onChangeRightTab('context')}
                  className={`hs-seg-btn !h-[24px] !px-2 !text-[11px] ${rightTab === 'context' ? 'hs-seg-btn-active' : ''}`}
                >
                  {t('反链与目录', 'Context')}
                </button>
                <button
                  type="button"
                  onClick={() => onChangeRightTab('graph')}
                  className={`hs-seg-btn !inline-flex !h-[24px] !items-center !gap-1 !px-2 !text-[11px] ${rightTab === 'graph' ? 'hs-seg-btn-active' : ''}`}
                >
                  <Network size={11} />
                  <span>{t('关系图谱', 'Graph')}</span>
                </button>
              </div>
            </div>

            <div className={`min-h-0 flex-1 overflow-y-auto p-3 ${rightTab === 'graph' ? 'flex flex-col' : 'space-y-4'}`}>
              {rightTab === 'graph' ? (
                <div className="flex min-h-0 flex-1 flex-col gap-2">
                  <div className="flex shrink-0 items-center justify-between">
                    <span className="truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                      {t('实时图谱', 'Live Graph')}
                    </span>
                    <button
                      type="button"
                      onClick={onOpenFullGraph}
                      className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border px-2 text-[11px] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)', background: 'var(--bg-card)' }}
                    >
                      <Maximize2 size={10.5} />
                      <span>{t('全屏展开', 'Expand')}</span>
                    </button>
                  </div>
                  <WikiGraphCanvas
                    graph={graph}
                    activeSlug={selectedSlug}
                    onSelectNode={(slug, missing) => onClickWikilink(slug, !missing, slug)}
                  />
                </div>
              ) : (
              <>
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold" style={{ color: 'var(--text-tertiary)' }}>
                    {t('反向链接', 'Backlinks')} ({pageDetail?.backlinks.length ?? 0})
                  </div>
                  {!pageDetail || pageDetail.backlinks.length === 0 ? (
                    <div className="rounded-[8px] border border-dashed px-2.5 py-3 text-[11.5px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}>
                      {t('尚无其他词条链接到此页', 'No other pages link here yet')}
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {pageDetail.backlinks.map((bl) => (
                        <button
                          key={bl.slug}
                          type="button"
                          onClick={() => onSelectPage(bl.slug)}
                          className="w-full rounded-[8px] border px-2.5 py-2 text-left transition hover:bg-[var(--bg-hover)]"
                          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
                        >
                          <div className="truncate text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                            {bl.title}
                          </div>
                          {bl.excerpt && (
                            <div className="mt-0.5 line-clamp-2 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                              {bl.excerpt}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {pageDetail && pageDetail.headings.length > 0 && (
                  <div>
                    <div className="mb-1.5 text-[11px] font-semibold" style={{ color: 'var(--text-tertiary)' }}>
                      {t('页面大纲', 'Outline')}
                    </div>
                    <div className="space-y-1">
                      {pageDetail.headings.map((h) => (
                        <div
                          key={h.id}
                          className="truncate text-[11.5px]"
                          style={{
                            paddingLeft: `${Math.max(0, h.level - 1) * 10}px`,
                            color: h.level <= 2 ? 'var(--text-primary)' : 'var(--text-secondary)',
                          }}
                        >
                          {h.text}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {pageDetail && pageDetail.sources.length > 0 && (
                  <div>
                    <div className="mb-1.5 text-[11px] font-semibold" style={{ color: 'var(--text-tertiary)' }}>
                      {t('原始来源', 'Sources')}
                    </div>
                    <div className="space-y-1">
                      {pageDetail.sources.map((src) => (
                        <div
                          key={src}
                          className="font-mono-code truncate rounded-[6px] border px-2 py-1 text-[10.5px]"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)', background: 'var(--bg-card)' }}
                        >
                          {src}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
          </aside>
        </>
      )}
    </>
  )
}
