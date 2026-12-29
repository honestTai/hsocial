import { ChevronDown, Copy, ExternalLink, FileText, Play } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { openExternalUrl } from '../../../lib/api'
import { isPreviewableFileReference } from '../../../lib/file-preview-utils'
import { useDesktopI18n } from '../../../lib/i18n'
import type { InlineMarkdownNode } from '../../../lib/markdown-inline'
import { runnableCommand } from '../../../lib/runnable-command'
import { parseMarkdownDocument, type ParsedMarkdownBlock } from './parser'
import { computeTableLayout } from './table-layout'

const IS_WINDOWS = typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent)

/**
 * Progressive block cap for unusually long single messages (e.g. 6,000-line reports).
 * Typical replies (<180 blocks) render completely untouched; mega-replies stay interactive
 * on first paint and expand in one click.
 */
const INITIAL_BLOCKS_CAP = 180
const BLOCKS_EXPAND_STEP = 220

function handleExternalLinkClick(e: ReactMouseEvent<HTMLAnchorElement>, href: string) {
  e.preventDefault()
  const sel = window.getSelection()
  if (e.detail && sel?.rangeCount && !sel.isCollapsed && sel.getRangeAt(0).intersectsNode(e.currentTarget)) return
  void openExternalUrl(href)
}

function isCompactFilePill(label: string): boolean {
  return !/[\\/]/.test(label) && label.length <= 32
}

function tableCodeClass(value: string, inTable: boolean): string {
  if (!inTable) return 'hs-code-inline'
  if (!/\s/.test(value) && value.length <= 16) return 'hs-code-inline hs-code-inline-nowrap'
  if (value.length >= 20 || /[\\/]/.test(value)) return 'hs-code-inline hs-code-inline-breakable'
  return 'hs-code-inline'
}

function renderInlineNodes(
  nodes: InlineMarkdownNode[],
  onPreviewFile?: (target: string) => void,
  openExternalTitle?: (href: string) => string,
  keyPrefix = 'n',
  inTable = false,
): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`
    switch (node.kind) {
      case 'text':
        return <span key={key}>{node.value}</span>
      case 'br':
        return <br key={key} />
      case 'code':
        if (onPreviewFile && isPreviewableFileReference(node.value)) {
          const compact = isCompactFilePill(node.value)
          return (
            <button
              key={key}
              type="button"
              onClick={() => onPreviewFile(node.value)}
              title="点击预览文件"
              className={`mx-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-0.5 align-[-2px] text-left font-mono-code text-[11.5px] leading-[1.35] font-medium transition hover:opacity-85 ${
                compact ? 'whitespace-nowrap' : '[overflow-wrap:break-word]'
              }`}
              style={
                inTable
                  ? {
                      background: 'var(--bg-card-soft)',
                      color: 'var(--text-primary)',
                      boxShadow: '0 0 0 1px var(--border-default)',
                    }
                  : {
                      background: 'var(--fox-soft)',
                      color: 'var(--fox-ink)',
                      boxShadow: '0 0 0 0.5px var(--border-default)',
                    }
              }
            >
              <FileText size={11.5} className="shrink-0" style={inTable ? { color: 'var(--text-tertiary)' } : undefined} />
              <span className={compact ? '' : 'min-w-0 [overflow-wrap:anywhere]'}>{node.value}</span>
            </button>
          )
        }
        if (node.externalUrl) {
          const href = node.externalUrl
          return (
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              title={openExternalTitle ? openExternalTitle(href) : href}
              onClick={(e) => handleExternalLinkClick(e, href)}
              className="hs-code-inline cursor-pointer underline decoration-current/45 underline-offset-2 transition hover:opacity-80 [overflow-wrap:anywhere]"
            >
              {node.value}
              <ExternalLink size={11} aria-hidden="true" className="ml-1 inline-block align-[-1.5px] opacity-75" />
            </a>
          )
        }
        return (
          <code key={key} className={tableCodeClass(node.value, inTable)}>
            {node.value}
          </code>
        )
      case 'link':
        if (node.isFile) {
          if (onPreviewFile && isPreviewableFileReference(node.href)) {
            const compact = isCompactFilePill(node.label)
            return (
              <button
                key={key}
                type="button"
                onClick={() => onPreviewFile(node.href)}
                title="点击预览文件"
                className={`mx-0.5 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-0.5 align-[-2px] text-left font-mono-code text-[11.5px] leading-[1.35] font-medium transition hover:opacity-85 ${
                  compact ? 'whitespace-nowrap' : '[overflow-wrap:break-word]'
                }`}
                style={
                  inTable
                    ? {
                        background: 'var(--bg-card-soft)',
                        color: 'var(--text-primary)',
                        boxShadow: '0 0 0 1px var(--border-default)',
                      }
                    : {
                        background: 'var(--fox-soft)',
                        color: 'var(--fox-ink)',
                        boxShadow: '0 0 0 0.5px var(--border-default)',
                      }
                }
              >
                <FileText size={11.5} className="shrink-0" style={inTable ? { color: 'var(--text-tertiary)' } : undefined} />
                <span className={compact ? '' : 'min-w-0 [overflow-wrap:anywhere]'}>{node.label}</span>
              </button>
            )
          }
          return (
            <code key={key} className={tableCodeClass(node.label, inTable)}>
              {node.label}
            </code>
          )
        }
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            title={openExternalTitle ? openExternalTitle(node.href) : node.href}
            onClick={(e) => handleExternalLinkClick(e, node.href)}
            className="cursor-pointer underline decoration-1 underline-offset-2 transition hover:opacity-80 [overflow-wrap:anywhere]"
            style={{ color: 'var(--send)' }}
          >
            {renderInlineNodes(node.children, undefined, openExternalTitle, `${key}-c`, inTable)}
            <ExternalLink size={11} aria-hidden="true" className="ml-0.5 inline-block align-[-1.5px] opacity-70" />
          </a>
        )
      case 'autolink':
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            title={openExternalTitle ? openExternalTitle(node.href) : node.href}
            onClick={(e) => handleExternalLinkClick(e, node.href)}
            className="cursor-pointer underline decoration-1 underline-offset-2 transition hover:opacity-80 [overflow-wrap:anywhere]"
            style={{ color: 'var(--send)' }}
          >
            {node.display}
            <ExternalLink size={11} aria-hidden="true" className="ml-0.5 inline-block align-[-1.5px] opacity-70" />
          </a>
        )
      case 'strong':
        return (
          <strong key={key} className="font-semibold" style={{ color: 'var(--text-primary)' }}>
            {renderInlineNodes(node.children, onPreviewFile, openExternalTitle, `${key}-b`, inTable)}
          </strong>
        )
      case 'del':
        return (
          <del key={key} className="opacity-65">
            {renderInlineNodes(node.children, onPreviewFile, openExternalTitle, `${key}-s`, inTable)}
          </del>
        )
      case 'em':
        return (
          <em key={key} className="italic">
            {renderInlineNodes(node.children, onPreviewFile, openExternalTitle, `${key}-i`, inTable)}
          </em>
        )
    }
  })
}

/**
 * Memoized Markdown table with zero-re-render DOM scroll-edge fade cues (updates data-fade-left/right
 * directly via passive scroll listener + ResizeObserver so scrolling never triggers React renders).
 */
const MarkdownTableBlock = memo(function MarkdownTableBlock({
  headers,
  rows,
  blockIdx,
  onPreviewFile,
  openExternalTitle,
}: {
  headers: InlineMarkdownNode[][]
  rows: InlineMarkdownNode[][][]
  blockIdx: number
  onPreviewFile?: (target: string) => void
  openExternalTitle: (href: string) => string
}) {
  const shellRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const layout = useMemo(() => computeTableLayout(headers, rows), [headers, rows])

  useEffect(() => {
    const shell = shellRef.current
    const scroller = scrollRef.current
    if (!shell || !scroller) return

    const syncFades = () => {
      const maxScroll = scroller.scrollWidth - scroller.clientWidth
      shell.dataset.fadeLeft = scroller.scrollLeft > 4 ? 'true' : 'false'
      shell.dataset.fadeRight = maxScroll > 4 && scroller.scrollLeft < maxScroll - 4 ? 'true' : 'false'
    }

    syncFades()
    scroller.addEventListener('scroll', syncFades, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncFades) : null
    ro?.observe(scroller)
    return () => {
      scroller.removeEventListener('scroll', syncFades)
      ro?.disconnect()
    }
  }, [layout.tableMinWidthPx, headers.length])

  return (
    <div ref={shellRef} className="ks-md-table-shell my-2.5">
      <div className="ks-md-table-fade-left" aria-hidden="true" />
      <div className="ks-md-table-fade-right" aria-hidden="true" />
      <div ref={scrollRef} className="overflow-x-auto">
        <table
          className="ks-md-table w-full border-collapse text-left text-[12.5px]"
          style={{
            tableLayout: layout.fixedLayout ? 'fixed' : 'auto',
            minWidth: layout.tableMinWidthPx > 0 ? `${layout.tableMinWidthPx}px` : undefined,
          }}
        >
          <colgroup>
            {layout.columns.map((col, cIdx) => (
              <col
                key={cIdx}
                style={{
                  width: col.widthPct != null ? `${col.widthPct}%` : undefined,
                  minWidth: `${col.minWidthPx}px`,
                }}
              />
            ))}
          </colgroup>
          <thead>
            <tr
              className="border-b text-[11.5px]"
              style={{
                borderColor: 'var(--border-subtle)',
                background: 'var(--bg-card-soft)',
                color: 'var(--text-tertiary)',
              }}
            >
              {headers.map((hNodes, hIdx) => {
                const col = layout.columns[hIdx]
                return (
                  <th
                    key={hIdx}
                    className={`px-3.5 py-2.5 font-semibold ${col?.headerNoWrap ? 'whitespace-nowrap' : ''}`}
                    style={col ? { minWidth: `${col.minWidthPx}px` } : undefined}
                  >
                    {renderInlineNodes(hNodes, onPreviewFile, openExternalTitle, `th-${blockIdx}-${hIdx}`, true)}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {rows.map((row, rIdx) => (
              <tr key={rIdx} className="transition hover:bg-[var(--bg-hover)]">
                {row.map((cellNodes, cIdx) => {
                  const col = layout.columns[cIdx]
                  return (
                    <td
                      key={cIdx}
                      className={`px-3.5 py-2.5 align-top leading-[1.6] ${
                        col?.cellNoWrap ? 'whitespace-nowrap' : '[overflow-wrap:anywhere]'
                      }`}
                      style={{
                        color: cIdx === 0 ? 'var(--text-primary)' : 'var(--text-secondary)',
                        fontWeight: cIdx === 0 ? 500 : undefined,
                        minWidth: col ? `${col.minWidthPx}px` : undefined,
                      }}
                    >
                      {renderInlineNodes(cellNodes, onPreviewFile, openExternalTitle, `td-${blockIdx}-${rIdx}-${cIdx}`, true)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
})

function RunCommandButton({ command, onRun }: { command: string; onRun: (command: string) => Promise<boolean> }) {
  const { t } = useDesktopI18n()
  const [busy, setBusy] = useState(false)
  return (
    <button
      data-select-none
      type="button"
      disabled={busy}
      title={t(`在终端运行：\n${command}`, `Run in terminal:\n${command}`)}
      onClick={() => {
        setBusy(true)
        void onRun(command).finally(() => setBusy(false))
      }}
      className="flex items-center gap-1 rounded px-1.5 py-0.5 font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50"
      style={{ color: 'var(--fox-ink)' }}
    >
      <Play size={11} />
      <span>{t('运行', 'Run')}</span>
    </button>
  )
}

function renderMarkdownBlock(
  block: ParsedMarkdownBlock,
  idx: number,
  opts: {
    onCopy?: (t: string) => void
    onPreviewFile?: (target: string) => void
    onRunCommand?: (command: string) => Promise<boolean>
    openExternalTitle: (href: string) => string
    copyLabel: string
  },
): ReactNode {
  switch (block.kind) {
    case 'code': {
      const command = opts.onRunCommand && block.closed ? runnableCommand(block.lang, block.content, IS_WINDOWS) : null
      return (
        <div
          key={idx}
          className="my-2 overflow-hidden rounded-[10px]"
          style={{ background: 'var(--bg-code-block)', border: '0.5px solid var(--border-subtle)' }}
        >
          <div
            data-select-none
            className="flex items-center justify-between border-b px-3 py-1.5 text-[11px]"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
          >
            <span className="mr-auto font-mono-code">{block.lang}</span>
            {command && opts.onRunCommand && <RunCommandButton command={command} onRun={opts.onRunCommand} />}
            {opts.onCopy && (
              <button
                data-select-none
                type="button"
                onClick={() => opts.onCopy!(block.content)}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)]"
              >
                <Copy size={11} />
                <span>{opts.copyLabel}</span>
              </button>
            )}
          </div>
          <pre className="font-mono-code overflow-x-auto p-3 text-[12px] leading-[1.55]">
            <code>{block.content}</code>
          </pre>
        </div>
      )
    }

    case 'table':
      return (
        <MarkdownTableBlock
          key={idx}
          headers={block.headers}
          rows={block.rows}
          blockIdx={idx}
          onPreviewFile={opts.onPreviewFile}
          openExternalTitle={opts.openExternalTitle}
        />
      )

    case 'blockquote': {
      const accentColor =
        block.alertType === 'WARNING' || block.alertType === 'CAUTION'
          ? '#d97706'
          : block.alertType === 'TIP'
            ? '#059669'
            : 'var(--send)'
      return (
        <blockquote
          key={idx}
          className="my-2 space-y-1 rounded-r-[8px] border-l-2 py-1.5 pr-3 pl-3 text-[13px]"
          style={{
            borderColor: accentColor,
            background: 'var(--bg-card-soft)',
            color: 'var(--text-secondary)',
          }}
        >
          {block.alertType && (
            <div className="text-[11px] font-semibold tracking-wide uppercase" style={{ color: accentColor }}>
              {block.alertType}
            </div>
          )}
          {block.lines.map((ql, qIdx) =>
            ql ? (
              <div key={qIdx}>{renderInlineNodes(ql, opts.onPreviewFile, opts.openExternalTitle, `q-${idx}-${qIdx}`)}</div>
            ) : (
              <div key={qIdx} className="h-1" />
            ),
          )}
        </blockquote>
      )
    }

    case 'spacer':
      return <div key={idx} className="h-1" />

    case 'hr':
      return <hr key={idx} className="my-2 border-0 border-t" style={{ borderColor: 'var(--border-subtle)' }} />

    case 'heading': {
      const content = renderInlineNodes(block.nodes, opts.onPreviewFile, opts.openExternalTitle, `h-${idx}`)
      if (block.level <= 2) {
        return (
          <h3 key={idx} className="pt-2.5 pb-0.5 text-[15.5px] font-semibold tracking-[-0.01em]" style={{ color: 'var(--text-primary)' }}>
            {content}
          </h3>
        )
      }
      if (block.level === 3) {
        return (
          <h4 key={idx} className="pt-2 pb-0.5 text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {content}
          </h4>
        )
      }
      if (block.level === 4) {
        return (
          <h5 key={idx} className="pt-1.5 text-[13.8px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {content}
          </h5>
        )
      }
      return (
        <h6 key={idx} className="pt-1 text-[13.2px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
          {content}
        </h6>
      )
    }

    case 'task':
      return (
        <div key={idx} className="flex items-start gap-2" style={{ paddingLeft: `${block.nestLevel * 18 + 4}px` }}>
          <span
            className="mt-[4px] inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] text-[10px] font-bold"
            style={{
              background: block.checked ? 'var(--send)' : 'transparent',
              border: block.checked ? 'none' : '1px solid var(--border-default)',
              color: block.checked ? '#fff' : 'transparent',
            }}
          >
            ✓
          </span>
          <div className="min-w-0 flex-1">{renderInlineNodes(block.nodes, opts.onPreviewFile, opts.openExternalTitle, `tk-${idx}`)}</div>
        </div>
      )

    case 'bullet':
      return (
        <div key={idx} className="flex items-start gap-2" style={{ paddingLeft: `${block.nestLevel * 18 + 4}px` }}>
          <span
            className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full"
            style={
              block.nestLevel === 0
                ? { background: 'var(--text-tertiary)' }
                : { border: '1px solid var(--text-tertiary)', background: 'transparent' }
            }
          />
          <div className="min-w-0 flex-1">{renderInlineNodes(block.nodes, opts.onPreviewFile, opts.openExternalTitle, `bl-${idx}`)}</div>
        </div>
      )

    case 'ordered':
      return (
        <div key={idx} className="flex items-start gap-2" style={{ paddingLeft: `${block.nestLevel * 18 + 2}px` }}>
          <span className="tabular shrink-0 font-medium" style={{ color: 'var(--text-tertiary)' }}>
            {block.marker}.
          </span>
          <div className="min-w-0 flex-1">{renderInlineNodes(block.nodes, opts.onPreviewFile, opts.openExternalTitle, `ol-${idx}`)}</div>
        </div>
      )

    case 'paragraph':
      return <p key={idx}>{renderInlineNodes(block.nodes, opts.onPreviewFile, opts.openExternalTitle, `p-${idx}`)}</p>
  }
}

export interface HsocialMarkdownProseProps {
  text: string
  streaming?: boolean
  onCopy?: (t: string) => void
  onPreviewFile?: (target: string) => void
  onRunCommand?: (command: string) => Promise<boolean>
}

export const HsocialMarkdownProse = memo(function HsocialMarkdownProse({
  text,
  streaming = false,
  onCopy,
  onPreviewFile,
  onRunCommand,
}: HsocialMarkdownProseProps) {
  const { t } = useDesktopI18n()
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_BLOCKS_CAP)
  const doc = useMemo(
    () => parseMarkdownDocument(text, { cacheable: !streaming }),
    [text, streaming],
  )
  const openExternalTitle = (href: string) => t(`在外部浏览器打开 ${href}`, `Open ${href} in external browser`)
  const copyLabel = t('复制', 'Copy')

  const totalBlocks = doc.blocks.length
  const shouldClamp = !streaming && totalBlocks > visibleLimit
  const visibleBlocks = shouldClamp ? doc.blocks.slice(0, visibleLimit) : doc.blocks
  const hiddenCount = totalBlocks - visibleBlocks.length

  return (
    <div data-select-text className="space-y-1.5 text-[13.8px] leading-[1.68]" style={{ color: 'var(--thread-ink)' }}>
      {visibleBlocks.map((block, idx) =>
        renderMarkdownBlock(block, idx, {
          onCopy,
          onPreviewFile,
          onRunCommand,
          openExternalTitle,
          copyLabel,
        }),
      )}
      {hiddenCount > 0 && (
        <div data-select-none className="flex flex-wrap items-center gap-2 pt-2">
          <button
            type="button"
            onClick={() => setVisibleLimit((n) => n + BLOCKS_EXPAND_STEP)}
            className="hs-btn-surface inline-flex h-7 items-center gap-1.5 px-3 text-[12px] font-medium"
          >
            <ChevronDown size={13} />
            <span>
              {t(`展开更多内容（还有 ${hiddenCount} 段）`, `Show more (${hiddenCount} more blocks)`)}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setVisibleLimit(totalBlocks)}
            className="text-[11.5px] font-medium hover:underline"
            style={{ color: 'var(--text-tertiary)' }}
          >
            {t('展开全文', 'Expand all')}
          </button>
        </div>
      )}
    </div>
  )
})
