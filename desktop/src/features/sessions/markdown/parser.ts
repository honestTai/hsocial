import { tokenizeInlineMarkdown, type InlineMarkdownNode } from '../../../lib/markdown-inline.ts'

export type ParsedMarkdownBlock =
  | { kind: 'code'; lang: string; content: string; closed: boolean }
  | { kind: 'table'; headers: InlineMarkdownNode[][]; rows: InlineMarkdownNode[][][] }
  | { kind: 'blockquote'; alertType?: string; lines: Array<InlineMarkdownNode[] | null> }
  | { kind: 'spacer' }
  | { kind: 'hr' }
  | { kind: 'heading'; level: number; nodes: InlineMarkdownNode[] }
  | { kind: 'task'; checked: boolean; nestLevel: number; nodes: InlineMarkdownNode[] }
  | { kind: 'bullet'; nestLevel: number; nodes: InlineMarkdownNode[] }
  | { kind: 'ordered'; marker: string; nestLevel: number; nodes: InlineMarkdownNode[] }
  | { kind: 'paragraph'; nodes: InlineMarkdownNode[] }

export interface ParsedMarkdownDocument {
  blocks: ParsedMarkdownBlock[]
  sourceLength: number
}

function parseMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|') && !trimmed.includes('-')) return false
  const cells = parseMarkdownTableRow(trimmed)
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c))
}

function parseProseSegmentIntoBlocks(content: string, out: ParsedMarkdownBlock[]): void {
  const rawLines = content.split('\n')
  let i = 0
  while (i < rawLines.length) {
    const cur = rawLines[i]
    const next = rawLines[i + 1]

    if (cur && next && cur.includes('|') && isMarkdownTableSeparator(next)) {
      const rawHeaders = parseMarkdownTableRow(cur)
      const headers = rawHeaders.map((h) => tokenizeInlineMarkdown(h, { depth: 0 }))
      const rows: InlineMarkdownNode[][][] = []
      i += 2
      while (i < rawLines.length && rawLines[i].trim().includes('|')) {
        if (!isMarkdownTableSeparator(rawLines[i])) {
          const parsedRow = parseMarkdownTableRow(rawLines[i])
          rows.push(
            rawHeaders.map((_, cIdx) => tokenizeInlineMarkdown(parsedRow[cIdx] || '—', { depth: 0 })),
          )
        }
        i++
      }
      out.push({ kind: 'table', headers, rows })
      continue
    }

    if (/^\s*>\s?/.test(cur)) {
      const qLines: Array<InlineMarkdownNode[] | null> = []
      let alertType: string | undefined
      while (i < rawLines.length && /^\s*>\s?/.test(rawLines[i])) {
        const stripped = rawLines[i].replace(/^\s*>\s?/, '')
        const alertMatch =
          qLines.length === 0 ? stripped.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i) : null
        if (alertMatch) {
          alertType = alertMatch[1].toUpperCase()
          if (alertMatch[2].trim()) {
            qLines.push(tokenizeInlineMarkdown(alertMatch[2].trim(), { depth: 0 }))
          }
        } else {
          qLines.push(stripped.trim() ? tokenizeInlineMarkdown(stripped, { depth: 0 }) : null)
        }
        i++
      }
      out.push({ kind: 'blockquote', alertType, lines: qLines })
      continue
    }

    const trimmed = cur.trim()
    if (!trimmed) {
      out.push({ kind: 'spacer' })
      i++
      continue
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push({ kind: 'hr' })
      i++
      continue
    }

    const headingMatch = trimmed.match(/^(#{1,6})(?:\s+|(?=[^#\s]))(.+?)\s*#*$/)
    if (headingMatch) {
      out.push({
        kind: 'heading',
        level: headingMatch[1].length,
        nodes: tokenizeInlineMarkdown(headingMatch[2], { depth: 0 }),
      })
      i++
      continue
    }

    const indentSpaces = cur.replace(/\t/g, '  ').match(/^(\s*)/)?.[1].length ?? 0
    const nestLevel = Math.min(4, Math.floor(indentSpaces / 2))

    const taskMatch = trimmed.match(/^[-*•]\s+\[([ xX])\]\s+(.*)$/)
    if (taskMatch) {
      out.push({
        kind: 'task',
        checked: taskMatch[1].toLowerCase() === 'x',
        nestLevel,
        nodes: tokenizeInlineMarkdown(taskMatch[2], { depth: 0 }),
      })
      i++
      continue
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      out.push({
        kind: 'bullet',
        nestLevel,
        nodes: tokenizeInlineMarkdown(trimmed.replace(/^[-*•]\s+/, ''), { depth: 0 }),
      })
      i++
      continue
    }

    const numMatch = trimmed.match(/^(\d+)[.)]\s+(.*)$/)
    if (numMatch) {
      out.push({
        kind: 'ordered',
        marker: numMatch[1],
        nestLevel,
        nodes: tokenizeInlineMarkdown(numMatch[2], { depth: 0 }),
      })
      i++
      continue
    }

    out.push({
      kind: 'paragraph',
      nodes: tokenizeInlineMarkdown(trimmed, { depth: 0 }),
    })
    i++
  }
}

export function parseMarkdownUncached(text: string): ParsedMarkdownDocument {
  const normalized = (text || '').replace(/\r\n/g, '\n')
  const blocks: ParsedMarkdownBlock[] = []
  const regex = /^[ \t]*```([a-zA-Z0-9_+#.-]*)[ \t]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm
  let lastIdx = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(normalized)) !== null) {
    if (match.index > lastIdx) {
      let chunk = normalized.slice(lastIdx, match.index)
      if (chunk.endsWith('\n')) chunk = chunk.slice(0, -1)
      if (chunk.length > 0) parseProseSegmentIntoBlocks(chunk, blocks)
    }
    blocks.push({
      kind: 'code',
      lang: match[1] || 'text',
      content: match[2].replace(/\n$/, ''),
      closed: true,
    })
    lastIdx = match.index + match[0].length
    if (normalized[lastIdx] === '\n') lastIdx++
  }

  if (lastIdx < normalized.length) {
    const tail = normalized.slice(lastIdx)
    const unclosed = tail.match(/^([\s\S]*?)(?:^|\n)[ \t]*```([a-zA-Z0-9_+#.-]*)[ \t]*\n([\s\S]*)$/)
    if (unclosed) {
      if (unclosed[1]) {
        const before = unclosed[1].endsWith('\n') ? unclosed[1].slice(0, -1) : unclosed[1]
        if (before.length > 0) parseProseSegmentIntoBlocks(before, blocks)
      }
      blocks.push({
        kind: 'code',
        lang: unclosed[2] || 'text',
        content: unclosed[3].replace(/\n$/, ''),
        closed: false,
      })
    } else {
      parseProseSegmentIntoBlocks(tail, blocks)
    }
  }

  return {
    blocks,
    sourceLength: normalized.length,
  }
}

const MAX_CACHE_DOCS = 220
const MAX_CACHE_CHARS = 3_500_000
// Short table cells can allocate several arrays and inline nodes per
// character. Bound the retained tree as well as its source text.
const MAX_CACHE_NODES = 60_000

function inlineSize(nodes: InlineMarkdownNode[]): number {
  let size = 1 + nodes.length
  for (const node of nodes) {
    if ('children' in node) size += inlineSize(node.children)
  }
  return size
}

function treeSize(doc: ParsedMarkdownDocument): number {
  let size = doc.blocks.length
  for (const block of doc.blocks) {
    if ('nodes' in block) size += inlineSize(block.nodes)
    if (block.kind === 'blockquote') {
      for (const line of block.lines) if (line) size += inlineSize(line)
    }
    if (block.kind === 'table') {
      for (const header of block.headers) size += inlineSize(header)
      for (const row of block.rows) {
        size++
        for (const cell of row) size += inlineSize(cell)
        if (size > MAX_CACHE_NODES) return size
      }
    }
    if (size > MAX_CACHE_NODES) break
  }
  return size
}

const markdownDocCache = new Map<string, { doc: ParsedMarkdownDocument; nodes: number }>()
let cachedCharTotal = 0
let cachedNodeTotal = 0
let cacheHits = 0
let cacheMisses = 0

/**
 * Parses markdown into an immutable block+inline AST with bounded LRU caching.
 * Finalized historical messages parse once and hit cache with zero regex work on re-renders.
 */
export function parseMarkdownDocument(text: string, opts?: { cacheable?: boolean }): ParsedMarkdownDocument {
  const src = text || ''
  if (opts?.cacheable === false) {
    cacheMisses++
    return parseMarkdownUncached(src)
  }
  const hit = markdownDocCache.get(src)
  if (hit) {
    cacheHits++
    markdownDocCache.delete(src)
    markdownDocCache.set(src, hit)
    return hit.doc
  }
  cacheMisses++
  const doc = parseMarkdownUncached(src)
  // Avoid thrashing cache with single multi-megabyte blobs
  if (src.length <= 800_000) {
    const nodes = treeSize(doc)
    if (nodes > MAX_CACHE_NODES) return doc
    markdownDocCache.set(src, { doc, nodes })
    cachedCharTotal += src.length
    cachedNodeTotal += nodes
    while (markdownDocCache.size > MAX_CACHE_DOCS || cachedCharTotal > MAX_CACHE_CHARS || cachedNodeTotal > MAX_CACHE_NODES) {
      const oldest = markdownDocCache.entries().next().value
      if (!oldest) break
      const [oldestKey, item] = oldest
      markdownDocCache.delete(oldestKey)
      cachedCharTotal -= oldestKey.length
      cachedNodeTotal -= item.nodes
    }
  }
  return doc
}

export function getMarkdownCacheStats(): { docs: number; chars: number; hits: number; misses: number } {
  return { docs: markdownDocCache.size, chars: cachedCharTotal, hits: cacheHits, misses: cacheMisses }
}

export function clearMarkdownCache(): void {
  markdownDocCache.clear()
  cachedCharTotal = 0
  cachedNodeTotal = 0
  cacheHits = 0
  cacheMisses = 0
}
