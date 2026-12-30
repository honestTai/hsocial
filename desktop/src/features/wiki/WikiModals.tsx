import { Loader2, X } from 'lucide-react'
import { useDesktopI18n } from '../../lib/i18n'

interface WikiModalsProps {
  mountModalOpen: boolean
  mountPath: string
  mountName: string
  mountBusy: boolean
  onChangeMountPath: (v: string) => void
  onChangeMountName: (v: string) => void
  onCloseMount: () => void
  onSubmitMount: () => void
  ingestModalOpen: boolean
  ingestName: string
  ingestContent: string
  ingestBusy: boolean
  onChangeIngestName: (v: string) => void
  onChangeIngestContent: (v: string) => void
  onCloseIngest: () => void
  onSubmitIngest: () => void
}

export function WikiModals({
  mountModalOpen,
  mountPath,
  mountName,
  mountBusy,
  onChangeMountPath,
  onChangeMountName,
  onCloseMount,
  onSubmitMount,
  ingestModalOpen,
  ingestName,
  ingestContent,
  ingestBusy,
  onChangeIngestName,
  onChangeIngestContent,
  onCloseIngest,
  onSubmitIngest,
}: WikiModalsProps) {
  const { t } = useDesktopI18n()

  return (
    <>
      {mountModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'var(--scrim)' }}>
          <div
            className="w-full max-w-[440px] rounded-[14px] border p-5"
            style={{ background: 'var(--bg-card)', borderColor: 'var(--border-default)', boxShadow: 'var(--picker-shadow)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('挂载本地 Markdown / Obsidian 目录', 'Mount Local Markdown / Obsidian Folder')}
              </h3>
              <button type="button" onClick={onCloseMount} className="rounded p-1 hover:bg-[var(--bg-hover)]" style={{ color: 'var(--text-tertiary)' }}>
                <X size={14} />
              </button>
            </div>
            <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              {t('直接读取本地已有笔记目录，Agent 可按权限检索和引用，不复制原文件。', 'Mount an existing local Markdown or Obsidian folder directly without copying files.')}
            </p>
            <div className="mt-3.5 space-y-2.5">
              <div>
                <label className="mb-1 block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('本地绝对路径', 'Absolute folder path')}
                </label>
                <input
                  value={mountPath}
                  onChange={(e) => onChangeMountPath(e.target.value)}
                  placeholder="/Users/you/Documents/ObsidianVault"
                  className="font-mono-code w-full rounded-[8px] border bg-transparent px-2.5 py-1.5 text-[12px] outline-none"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('显示名称（可选）', 'Display name (optional)')}
                </label>
                <input
                  value={mountName}
                  onChange={(e) => onChangeMountName(e.target.value)}
                  placeholder={t('例如：个人 Obsidian 库', 'e.g. Personal Obsidian')}
                  className="w-full rounded-[8px] border bg-transparent px-2.5 py-1.5 text-[12.5px] outline-none"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={onCloseMount}
                className="rounded-[8px] border px-3 py-1.5 text-[12px]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
              >
                {t('取消', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={mountBusy || !mountPath.trim()}
                onClick={onSubmitMount}
                className="inline-flex items-center gap-1 rounded-[8px] px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-45"
                style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
              >
                {mountBusy && <Loader2 size={12} className="animate-spin" />}
                <span>{t('确认挂载', 'Mount')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {ingestModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'var(--scrim)' }}>
          <div
            className="w-full max-w-[520px] rounded-[14px] border p-5"
            style={{ background: 'var(--bg-card)', borderColor: 'var(--border-default)', boxShadow: 'var(--picker-shadow)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('归档原始素材至 raw/', 'Archive Raw Material to raw/')}
              </h3>
              <button type="button" onClick={onCloseIngest} className="rounded p-1 hover:bg-[var(--bg-hover)]" style={{ color: 'var(--text-tertiary)' }}>
                <X size={14} />
              </button>
            </div>
            <p className="mt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              {t('原始素材作为只读底稿保留在 raw/，随后可让任意 Agent 帮你编译提炼成结构化 Wiki 词条。', 'Raw materials stay immutable under raw/; ask any agent to compile them into linked wiki pages.')}
            </p>
            <div className="mt-3.5 space-y-2.5">
              <div>
                <label className="mb-1 block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('文件名', 'Filename')}
                </label>
                <input
                  value={ingestName}
                  onChange={(e) => onChangeIngestName(e.target.value)}
                  placeholder="design-rfc-2026.md"
                  className="font-mono-code w-full rounded-[8px] border bg-transparent px-2.5 py-1.5 text-[12px] outline-none"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('素材正文', 'Content')}
                </label>
                <textarea
                  value={ingestContent}
                  onChange={(e) => onChangeIngestContent(e.target.value)}
                  rows={8}
                  placeholder={t('粘贴文章摘录、会议纪要、论文笔记或技术方案…', 'Paste article excerpt, meeting notes, spec, or research raw text…')}
                  className="font-mono-code w-full resize-y rounded-[8px] border bg-transparent p-2.5 text-[12px] leading-relaxed outline-none"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={onCloseIngest}
                className="rounded-[8px] border px-3 py-1.5 text-[12px]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
              >
                {t('取消', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={ingestBusy || !ingestName.trim() || !ingestContent.trim()}
                onClick={onSubmitIngest}
                className="inline-flex items-center gap-1 rounded-[8px] px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-45"
                style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
              >
                {ingestBusy && <Loader2 size={12} className="animate-spin" />}
                <span>{t('归档保存', 'Archive')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
