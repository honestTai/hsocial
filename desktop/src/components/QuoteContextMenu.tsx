import { Check, Copy, CornerDownRight, Maximize2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDesktopI18n } from '../lib/i18n'
import { pushSelectionQuote, type QuoteDeliveryStatus, type QuoteSourceKind } from '../lib/selection-quote'

interface ContextMenuTarget {
  x: number
  y: number
  quoteText: string
  quoteLabel: string
  quoteKind: QuoteSourceKind
  quotePath?: string
  copyText?: string
  openTarget?: string
  openEl?: HTMLElement | null
}

interface QuoteContextMenuProps {
  onQuoteAdded?: (sourceLabel: string, deliveryStatus?: QuoteDeliveryStatus) => void
  onOpenPreviewTarget?: (target: string) => void
}

function isEditableNode(node: Node | null): boolean {
  let cur: Node | null = node
  while (cur) {
    if (cur instanceof HTMLElement) {
      const tag = cur.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || cur.isContentEditable) return true
    }
    const root = cur.getRootNode?.()
    if (cur.parentNode) cur = cur.parentNode
    else if (root instanceof ShadowRoot) cur = root.host
    else break
  }
  return false
}

function findClosestAttr(node: Node | null, attr: string): HTMLElement | null {
  let cur: Node | null = node
  while (cur) {
    if (cur instanceof HTMLElement && cur.hasAttribute(attr)) return cur
    if (cur.parentNode) cur = cur.parentNode
    else {
      const root = cur.getRootNode?.()
      if (root instanceof ShadowRoot) cur = root.host
      else break
    }
  }
  return null
}

function getSelectedText(target: EventTarget | null): string {
  if (target instanceof Node) {
    const root = target.getRootNode?.()
    if (root instanceof ShadowRoot) {
      const shadowSel = (root as unknown as { getSelection?: () => Selection | null }).getSelection?.()
      if (shadowSel && !shadowSel.isCollapsed) {
        const txt = shadowSel.toString().trim()
        if (txt) return txt
      }
    }
  }
  const sel = window.getSelection()
  if (sel && !sel.isCollapsed) {
    const txt = sel.toString().trim()
    if (txt) return txt
  }
  return ''
}

function parseSourceKind(raw: string | null): QuoteSourceKind {
  switch (raw) {
    case 'assistant':
    case 'user':
    case 'artifact':
    case 'image':
    case 'file':
    case 'code':
    case 'diff':
    case 'tool':
      return raw
    default:
      return 'assistant'
  }
}

/**
 * Universal right-click context menu for quoting text, images, documents, artifacts,
 * and chat messages directly into the active session composer.
 * Uses pure studio monochrome styling and never hijacks editable inputs.
 */
export function QuoteContextMenu({ onQuoteAdded, onOpenPreviewTarget }: QuoteContextMenuProps) {
  const { t } = useDesktopI18n()
  const [menu, setMenu] = useState<ContextMenuTarget | null>(null)
  const [copied, setCopied] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const close = useCallback(() => {
    setMenu(null)
    setCopied(false)
  }, [])

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const targetNode = e.target instanceof Node ? e.target : null
      if (!targetNode || isEditableNode(targetNode)) return

      const selectedText = getSelectedText(e.target)
      const fileEl = findClosestAttr(targetNode, 'data-quotable-file')
      const sourceEl = findClosestAttr(targetNode, 'data-quotable-source')
      const imgEl =
        targetNode instanceof HTMLImageElement
          ? targetNode
          : targetNode instanceof HTMLElement
            ? targetNode.closest('img')
            : null

      let payload: Omit<ContextMenuTarget, 'x' | 'y'> | null = null

      if (selectedText && (sourceEl || fileEl)) {
        const label =
          sourceEl?.getAttribute('data-quotable-source') ||
          fileEl?.getAttribute('data-quotable-label') ||
          t('选中内容', 'Selected text')
        const kind = parseSourceKind(
          sourceEl?.getAttribute('data-quotable-kind') || fileEl?.getAttribute('data-quotable-kind') || 'assistant',
        )
        const path =
          sourceEl?.getAttribute('data-quotable-path') ||
          fileEl?.getAttribute('data-quotable-file') ||
          undefined
        payload = {
          quoteText: selectedText.slice(0, 4000),
          quoteLabel: label,
          quoteKind: kind,
          quotePath: path,
          copyText: selectedText,
        }
      } else if (fileEl) {
        const filePath = fileEl.getAttribute('data-quotable-file') || ''
        const label = fileEl.getAttribute('data-quotable-label') || filePath.split('/').pop() || t('文件', 'File')
        const kind = parseSourceKind(fileEl.getAttribute('data-quotable-kind') || 'file')
        const excerpt = fileEl.getAttribute('data-quotable-excerpt') || ''
        const isImg = kind === 'image'
        const quoteText = excerpt
          ? `${isImg ? t('图片', 'Image') : t('文件', 'File')}: ${label}\n${excerpt}`
          : `${isImg ? t('参考图片', 'Reference image') : t('参考文档', 'Reference file')}: ${label}${filePath && filePath !== label ? ` (${filePath})` : ''}`
        payload = {
          quoteText,
          quoteLabel: isImg ? `${t('图片', 'Image')} · ${label}` : `${t('文档', 'Document')} · ${label}`,
          quoteKind: kind,
          quotePath: filePath || undefined,
          copyText: filePath || label,
          openTarget: fileEl.getAttribute('data-quotable-open-target') || undefined,
          openEl: fileEl.getAttribute('data-quotable-open-target') ? fileEl : null,
        }
      } else if (imgEl) {
        const alt = (imgEl.getAttribute('alt') || t('图片', 'Image')).trim()
        const path = sourceEl?.getAttribute('data-quotable-path') || undefined
        payload = {
          quoteText: `${t('参考图片', 'Reference image')}: ${alt}${path && path !== alt ? ` (${path})` : ''}`,
          quoteLabel: `${t('图片', 'Image')} · ${alt}`,
          quoteKind: 'image',
          quotePath: path,
          copyText: path || alt,
        }
      } else if (sourceEl) {
        const label = sourceEl.getAttribute('data-quotable-source') || t('对话内容', 'Message')
        const kind = parseSourceKind(sourceEl.getAttribute('data-quotable-kind') || 'assistant')
        const path = sourceEl.getAttribute('data-quotable-path') || undefined
        const explicitText = sourceEl.getAttribute('data-quotable-text')
        const rawText = (explicitText ?? sourceEl.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim()
        if (rawText) {
          const snippet = rawText.length > 1600 ? `${rawText.slice(0, 1600)}…` : rawText
          payload = {
            quoteText: snippet,
            quoteLabel: label,
            quoteKind: kind,
            quotePath: path,
            copyText: rawText,
          }
        }
      }

      if (!payload) return

      e.preventDefault()
      const menuWidth = 196
      const menuHeight = payload.openTarget && (onOpenPreviewTarget || payload.openEl) ? 124 : 88
      const x = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, e.clientX))
      const y = Math.max(8, Math.min(window.innerHeight - menuHeight - 8, e.clientY))
      setCopied(false)
      setMenu({ ...payload, x, y })
    }

    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return
      setMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null)
    }
    const onScrollOrResize = () => setMenu(null)

    document.addEventListener('contextmenu', onContextMenu)
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      document.removeEventListener('contextmenu', onContextMenu)
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [onOpenPreviewTarget, t])

  if (!menu) return null

  const handleQuote = () => {
    const quote = pushSelectionQuote({
      text: menu.quoteText,
      sourceLabel: menu.quoteLabel,
      sourceKind: menu.quoteKind,
      sourcePath: menu.quotePath,
    })
    onQuoteAdded?.(menu.quoteLabel, quote.deliveryStatus)
    try {
      window.getSelection()?.removeAllRanges()
    } catch {}
    close()
  }

  const handleCopy = async () => {
    const txt = menu.copyText ?? menu.quoteText
    try {
      await navigator.clipboard.writeText(txt)
      setCopied(true)
      window.setTimeout(close, 320)
    } catch {
      close()
    }
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('引用与操作菜单', 'Quote & actions menu')}
      style={{
        position: 'fixed',
        left: `${menu.x}px`,
        top: `${menu.y}px`,
        zIndex: 9999,
        minWidth: '184px',
        background: 'var(--bg-card)',
        borderColor: 'var(--border-default)',
      }}
      className="rounded-[10px] border p-1 shadow-lg"
    >
      <button
        type="button"
        role="menuitem"
        onClick={handleQuote}
        className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] font-medium transition hover:bg-[var(--bg-hover)]"
        style={{ color: 'var(--text-primary)' }}
      >
        <CornerDownRight size={13} style={{ color: 'var(--text-secondary)' }} />
        <span>{t('引用到回复', 'Quote to reply')}</span>
      </button>

      {menu.openTarget && (onOpenPreviewTarget || menu.openEl) && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            if (menu.openEl) menu.openEl.click()
            else onOpenPreviewTarget?.(menu.openTarget!)
            close()
          }}
          className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] transition hover:bg-[var(--bg-hover)]"
          style={{ color: 'var(--text-secondary)' }}
        >
          <Maximize2 size={13} />
          <span>{t('在右侧画布打开', 'Open in right canvas')}</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        onClick={() => void handleCopy()}
        className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] transition hover:bg-[var(--bg-hover)]"
        style={{ color: 'var(--text-secondary)' }}
      >
        {copied ? <Check size={13} /> : <Copy size={13} />}
        <span>{copied ? t('已复制', 'Copied') : t('复制内容', 'Copy')}</span>
      </button>
    </div>,
    document.body,
  )
}
