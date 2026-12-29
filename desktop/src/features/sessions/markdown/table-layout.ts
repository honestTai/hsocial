import type { InlineMarkdownNode } from '../../../lib/markdown-inline.ts'

export interface TableColumnMetric {
  widthPct: number | null
  minWidthPx: number
  headerNoWrap: boolean
  cellNoWrap: boolean
}

export interface TableLayoutSpec {
  fixedLayout: boolean
  tableMinWidthPx: number
  columns: TableColumnMetric[]
}

const CJK_RE = /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/
const PATH_OR_IDENT_RE = /(?:\/[^\s/]{2,}|[a-z0-9_-]+\.[a-z0-9_.-]{2,})/i
const FILE_BASENAME_RE = /^[a-z0-9_.-]+\.(?:tsx?|jsx?|mjs|cjs|json|md|css|html|py|rs|go|sh|ya?ml|toml|sql|txt|csv|pdf|png|jpe?g|webp|svg|docx?|xlsx?|pptx?)$/i

function visualWidthUnits(text: string): number {
  let units = 0
  for (const ch of text) {
    units += CJK_RE.test(ch) ? 2 : 1
  }
  return units
}

interface CellStats {
  maxLineUnits: number
  maxUnbreakablePillUnits: number
  hasCjk: boolean
  hasLongCodeOrPath: boolean
  hasLineBreak: boolean
}

function measureInlineNodes(nodes: readonly InlineMarkdownNode[]): CellStats {
  let currentLineUnits = 0
  let maxLineUnits = 0
  let maxUnbreakablePillUnits = 0
  let hasCjk = false
  let hasLongCodeOrPath = false
  let hasLineBreak = false

  const visit = (list: readonly InlineMarkdownNode[]) => {
    for (const node of list) {
      switch (node.kind) {
        case 'br':
          hasLineBreak = true
          if (currentLineUnits > maxLineUnits) maxLineUnits = currentLineUnits
          currentLineUnits = 0
          break
        case 'text':
          if (CJK_RE.test(node.value)) hasCjk = true
          if (PATH_OR_IDENT_RE.test(node.value) && node.value.length >= 18) hasLongCodeOrPath = true
          currentLineUnits += visualWidthUnits(node.value)
          break
        case 'code': {
          const val = node.value
          if (CJK_RE.test(val)) hasCjk = true
          if (val.length >= 18 || PATH_OR_IDENT_RE.test(val)) hasLongCodeOrPath = true
          const units = visualWidthUnits(val)
          if (FILE_BASENAME_RE.test(val) && val.length <= 32) {
            // File preview pill renders icon + monospace basename on one line
            if (units + 5 > maxUnbreakablePillUnits) maxUnbreakablePillUnits = units + 5
          } else if (!/\s/.test(val) && val.length <= 16) {
            if (units + 2 > maxUnbreakablePillUnits) maxUnbreakablePillUnits = units + 2
          }
          currentLineUnits += units + 2
          break
        }
        case 'autolink':
          if (node.display.length >= 18) hasLongCodeOrPath = true
          currentLineUnits += visualWidthUnits(node.display)
          break
        case 'link': {
          const lbl = node.label
          if (CJK_RE.test(lbl)) hasCjk = true
          if (lbl.length >= 18 || PATH_OR_IDENT_RE.test(lbl)) hasLongCodeOrPath = true
          const units = visualWidthUnits(lbl)
          if (node.isFile && !/[\\/]/.test(lbl) && lbl.length <= 32) {
            if (units + 5 > maxUnbreakablePillUnits) maxUnbreakablePillUnits = units + 5
          }
          currentLineUnits += units
          break
        }
        case 'strong':
        case 'em':
        case 'del':
          visit(node.children)
          break
      }
    }
  }

  visit(nodes)
  if (currentLineUnits > maxLineUnits) maxLineUnits = currentLineUnits
  return { maxLineUnits, maxUnbreakablePillUnits, hasCjk, hasLongCodeOrPath, hasLineBreak }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/**
 * Computes balanced column widths and minimum readable widths for Markdown tables so
 * short CJK label columns (e.g. "级别: 用户态（可操作）") are never crushed into vertical
 * 1-character ribbons by adjacent long file paths or inline code strings.
 */
export function computeTableLayout(
  headers: readonly InlineMarkdownNode[][],
  rows: readonly InlineMarkdownNode[][][],
): TableLayoutSpec {
  const colCount = headers.length
  if (colCount === 0) {
    return { fixedLayout: false, tableMinWidthPx: 0, columns: [] }
  }

  const sampledRows = rows.slice(0, 60)
  const rawCols = headers.map((hNodes, cIdx) => {
    const hStats = measureInlineNodes(hNodes)
    let maxUnits = hStats.maxLineUnits
    let maxPillUnits = hStats.maxUnbreakablePillUnits
    let sumUnits = 0
    let count = 0
    let hasCjk = hStats.hasCjk
    let hasLongCodeOrPath = hStats.hasLongCodeOrPath
    let hasLineBreak = hStats.hasLineBreak

    for (const row of sampledRows) {
      const cell = row[cIdx]
      if (!cell) continue
      const st = measureInlineNodes(cell)
      if (st.maxLineUnits > maxUnits) maxUnits = st.maxLineUnits
      if (st.maxUnbreakablePillUnits > maxPillUnits) maxPillUnits = st.maxUnbreakablePillUnits
      sumUnits += st.maxLineUnits
      count++
      if (st.hasCjk) hasCjk = true
      if (st.hasLongCodeOrPath) hasLongCodeOrPath = true
      if (st.hasLineBreak) hasLineBreak = true
    }

    const avgUnits = count > 0 ? sumUnits / count : hStats.maxLineUnits
    const headerUnits = hStats.maxLineUnits

    // Protect CJK label columns from ever being squeezed to 1–2 characters per line,
    // and keep compact tag columns (e.g. "权限模式: full / readonly") trim so rich summary columns breathe.
    const isShortNumericOrTag = !hasLongCodeOrPath && !hasLineBreak && maxUnits <= 11
    const isCompactLabel = !hasLongCodeOrPath && maxUnits <= 30

    const headerMinPx = Math.ceil(Math.min(headerUnits, 14) * 7.2) + 30
    const pillMinPx = maxPillUnits > 0 ? Math.ceil(Math.min(maxPillUnits, 30) * 7.1) + 32 : 0
    let minWidthPx: number
    if (isShortNumericOrTag) {
      minWidthPx = clamp(Math.max(headerMinPx, Math.ceil(maxUnits * 7.0) + 26, pillMinPx), 72, 108)
    } else if (isCompactLabel) {
      // Give CJK labels enough room for 5–8 full-width characters per line (~108–156px).
      const comfortableUnits = hasCjk ? clamp(Math.max(avgUnits, Math.min(maxUnits, 18)), 10, 18) : clamp(avgUnits, 10, 20)
      minWidthPx = clamp(Math.max(headerMinPx, Math.ceil(comfortableUnits * 7.2) + 28, pillMinPx), 100, 158)
    } else if (hasLongCodeOrPath) {
      const richTarget = Math.ceil(Math.min(Math.max(avgUnits, maxUnits * 0.65), 34) * 7.1) + 34
      minWidthPx = clamp(Math.max(headerMinPx, pillMinPx, richTarget, 175), 168, 285)
    } else {
      minWidthPx = clamp(Math.max(headerMinPx, pillMinPx, Math.ceil(Math.min(avgUnits, 24) * 7.1) + 28), 124, 210)
    }

    // Weight determines proportional share in 2..6 column tables.
    // Cap long unbreakable paths so they wrap gracefully instead of starving label columns,
    // while giving rich summary columns ample width over short tag columns.
    let weight: number
    if (isShortNumericOrTag) {
      weight = clamp(Math.max(headerUnits, maxUnits) * 0.9, 8, 12)
    } else if (isCompactLabel) {
      weight = clamp(Math.max(headerUnits, avgUnits * 1.15, 13), 13, 22)
    } else if (hasLongCodeOrPath) {
      weight = clamp(Math.max(avgUnits * 0.95, Math.min(maxUnits, 56) * 0.82), 26, 48)
    } else {
      weight = clamp(Math.max(headerUnits, avgUnits), 16, 38)
    }

    return {
      minWidthPx,
      weight,
      headerNoWrap: headerUnits <= 16,
      cellNoWrap: isShortNumericOrTag && maxUnits <= 10,
    }
  })

  const totalMin = rawCols.reduce((sum, c) => sum + c.minWidthPx, 0)
  const fixedLayout = colCount <= 4
  const assignProportionalWidth = colCount <= 6
  const totalWeight = rawCols.reduce((sum, c) => sum + c.weight, 0) || 1

  const columns: TableColumnMetric[] = rawCols.map((c) => ({
    widthPct: assignProportionalWidth ? Math.round((c.weight / totalWeight) * 1000) / 10 : null,
    minWidthPx: c.minWidthPx,
    headerNoWrap: c.headerNoWrap,
    cellNoWrap: c.cellNoWrap,
  }))

  return {
    fixedLayout,
    tableMinWidthPx: totalMin,
    columns,
  }
}
