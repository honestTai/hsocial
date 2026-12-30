import { ArrowUpRight, FileText, ImageOff, LayoutGrid, Loader2, Maximize2, X } from 'lucide-react'
import { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LazyFilePreviewPane } from '../app/workbench-registry'
import { rpc } from '../lib/api'
import { useDesktopI18n } from '../lib/i18n'
import { readPreview, type PreviewReadContext } from '../lib/preview-read'
import type { ChatArtifact } from '../lib/session-artifacts'

interface ImagePayload {
  file: { kind: string; mime: string }
  text?: string
  base64?: string
  encoding: string
}

async function imageSource(
  target: string,
  hostId: string,
  signal: AbortSignal,
  context?: PreviewReadContext,
) {
  const data = await readPreview<ImagePayload>(target, hostId, signal, false, context)
  if (data.file.kind === 'svg' && data.text) return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.text)}`
  if (data.file.kind === 'image') {
    if (data.base64 && /^image\/[a-z0-9.+-]+$/i.test(data.file.mime)) return `data:${data.file.mime};base64,${data.base64}`
    // A stream can be hundreds of MB. Only request a thumbnail automatically.
    if (hostId === 'local' && data.encoding === 'stream') {
      const thumb = await rpc<{ image?: string }>('artifacts.thumb', { target }, signal)
      if (thumb.image?.startsWith('data:image/')) return thumb.image
    }
  }
  return null
}

/** Keep the same frame when loading, displaying or releasing a preview. Changing even
 * just its width can re-wrap all the following images and move the reader's position. */
export function ChatImage({
  name,
  target,
  hostId,
  sessionId,
  worktreePath,
  projectId,
  onOpen,
  small = false,
}: {
  name: string
  target: string
  hostId: string
  sessionId?: string | null
  worktreePath?: string | null
  projectId?: string | null
  onOpen: (target: string) => void
  small?: boolean
}) {
  const { t } = useDesktopI18n()
  const ref = useRef<HTMLButtonElement>(null)
  const [src, setSrc] = useState<string | null>()
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let controller: AbortController | undefined
    const observer = new IntersectionObserver(([entry]) => {
      controller?.abort()
      if (!entry.isIntersecting) {
        setSrc(undefined)
        return
      }
      controller = new AbortController()
      const { signal } = controller
      void imageSource(target, hostId, signal, { sessionId, worktreePath, projectId }).catch(() => null).then((url) => {
        if (!signal.aborted) setSrc(url)
      })
    }, { root: el.closest('[data-select-scope="thread"]'), rootMargin: '320px 0px' })
    observer.observe(el)
    return () => { observer.disconnect(); controller?.abort() }
  }, [hostId, target, sessionId, worktreePath, projectId])

  const unavailable = src === null
  return (
    <button ref={ref} type="button" onClick={() => onOpen(target)} aria-label={t(`在右侧画布查看 ${name}`, `Preview ${name} in right canvas`)}
      title={name}
      data-small={small || undefined}
      data-quotable-file={target}
      data-quotable-label={name}
      data-quotable-kind="image"
      data-quotable-open-target={target}
      className="hs-chat-image group/image relative flex max-w-full cursor-zoom-in items-center justify-center overflow-hidden rounded-xl border transition hover:brightness-95"
      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
      {src ? (
        <>
          <img alt={name} src={src} decoding="async" onError={() => setSrc(null)}
            className="absolute inset-0 h-full w-full object-contain" />
          <span className="absolute right-2 bottom-2 rounded-lg bg-black/60 p-1.5 text-white opacity-0 transition-opacity group-hover/image:opacity-100 group-focus-visible/image:opacity-100"><Maximize2 size={14} /></span>
        </>
      ) : (
        <span className="flex min-w-0 items-center gap-2 px-4 py-3 text-[12px]">
          {unavailable ? <ImageOff size={15} /> : <Loader2 className="motion-safe:animate-spin" size={15} />}
          <span className="max-w-[200px] truncate">{name}</span>
          {unavailable && <span>{t('打开查看', 'Open')}</span>}
        </span>
      )}
    </button>
  )
}

export function ArtifactCard({ file, onOpen }: { file?: ChatArtifact; onOpen: () => void }) {
  const { t } = useDesktopI18n()
  const Icon = file?.kind === 'html' ? LayoutGrid : FileText
  return (
    <button type="button" onClick={onOpen}
      data-quotable-file={file?.target || undefined}
      data-quotable-label={file?.title || undefined}
      data-quotable-kind={file?.kind === 'image' || file?.kind === 'svg' ? 'image' : file ? 'artifact' : undefined}
      data-quotable-open-target={file?.target || undefined}
      className="flex w-full max-w-[460px] cursor-pointer items-center gap-3 rounded-xl border p-3 text-left transition hover:shadow-sm"
      style={{ background: 'var(--bg-card)', borderColor: 'var(--border-default)' }}>
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px]" style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}>
        {file ? <Icon size={19} /> : <Loader2 size={19} className="motion-safe:animate-spin" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }} role={file ? undefined : 'status'}>
          {file?.title ?? t('正在生成 Artifact…', 'Generating artifact…')}
        </span>
        <span className="truncate text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
          {file ? `${file.kind.toUpperCase()} · ${t('在右侧画布打开 · 右键可引用', 'Open in right canvas · right-click to quote')}` : t('完成后会自动在右侧显示', 'Opens in right pane when ready')}
        </span>
      </span>
      <ArrowUpRight size={15} className="mr-1 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
    </button>
  )
}

export function ChatPreviewDialog({ target, pending, artifacts, projectId, hostId, hostName, onSelect, onClose }: {
  target?: string; pending: boolean; artifacts: ChatArtifact[]; projectId?: string | null
  hostId: string; hostName: string; onSelect: (target: string) => void; onClose: () => void
}) {
  const { t } = useDesktopI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return createPortal(
    <dialog ref={dialog} aria-label={t('全屏预览', 'Full screen preview')}
      onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation() }}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-hidden border-0 p-0"
      style={{ background: 'var(--bg-app)', color: 'var(--text-primary)' }}>
      {target ? (
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center gap-2 text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
              <Loader2 size={15} className="animate-spin" style={{ color: 'var(--fox)' }} />
              <span>{t('正在打开预览…', 'Loading preview…')}</span>
            </div>
          }
        >
          <LazyFilePreviewPane previewTarget={target} artifacts={artifacts} projectId={projectId}
            remoteHostId={hostId === 'local' ? null : hostId} remoteHostLabel={hostName}
            onSelectPreviewTarget={onSelect} onClosePreview={onClose} />
        </Suspense>
      ) : (
        <div className="flex h-full flex-col">
          <button type="button" onClick={onClose} className="hs-btn-surface m-2 flex h-7 items-center gap-1 self-end px-2 text-[12px]">
            <X size={14} />{t('返回对话', 'Back to chat')}
          </button>
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[14px]" role="status">
            {pending && <Loader2 className="motion-safe:animate-spin" style={{ color: 'var(--fox)' }} />}
            {pending ? t('正在生成 Artifact…', 'Generating artifact…') : t('本轮未发布可预览的文件', 'No preview was published this turn')}
          </div>
        </div>
      )}
    </dialog>, document.body,
  )
}
