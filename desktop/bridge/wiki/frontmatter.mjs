// @ts-check
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { segment } from '../safe-local.mjs'
import { cleanText, publicText } from '../secret-guard.mjs'

/** @param {string} text */
export function slugify(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 100).replace(/^-+|-+$/g, '') || 'note'
}

/** @param {string} value */
export function slugPath(value) {
  const parts = publicText(value).split('/')
  if (parts.length > 12 || parts.some(p => segment(p).startsWith('.'))) throw new Error('页面路径无效')
  return parts.join('/')
}

/** @param {unknown} value */
export function strings(value) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter(v => typeof v === 'string').map(v => v.trim()).filter(Boolean))]
}

// JSON-quoted scalars and arrays are YAML. Also accept ordinary unquoted
// scalars, flow lists and block lists in hand-written notes.
/** @param {string} value */
function scalar(value) {
  if (value.startsWith('"')) {
    try { return JSON.parse(value) } catch { /* plain value */ }
  }
  return value.replace(/^'(.*)'$/, '$1').replace(/''/g, "'")
}

/** @param {string} raw */
export function versionOf(raw) {
  return createHash('sha256').update(raw).digest('hex')
}

/** @param {string} line */
function commentOffset(line) {
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote === '"' && ch === '\\') { i++; continue }
    if (quote) { if (quote === ch) quote = ''; continue }
    if (ch === '#' && (!i || /\s/.test(line[i - 1]))) return i
    if ((ch === '"' || ch === "'") && (!i || /[\s[,]/.test(line[i - 1]))) quote = ch
  }
  return line.length
}

const known = /^(title|tags|updated|sources|sessionId|agentId)([ \t]*:[ \t]*)(.*)$/
/** @typedef {Record<string,string|string[]>} Fields */
/** @param {string} value */
function decode(value) {
  if (!value.startsWith('[') || !value.endsWith(']')) return String(scalar(value))
  try { return strings(JSON.parse(value)) }
  catch { return strings(value.slice(1, -1).split(',').map(v => scalar(v.trim()))) }
}

// Keep the original lines, including unrecognised properties and nested YAML.
// Only edit the value spans of top-level fields owned by hsocial.
/** @param {string} raw */
function parse(raw) {
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = raw.slice(bom.length)
  const match = /^(---[ \t]*\r?\n)([\s\S]*?)^(---[ \t]*|\.\.\.[ \t]*)(\r?\n|$)/m.exec(text)
  const has = match?.index === 0
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = has ? match[2].split(/\r?\n/).slice(0, -1) : []
  const body = has ? text.slice(match[0].length) : text
  /** @type {Fields} */
  const meta = Object.create(null)
  for (let i = 0; i < lines.length; i++) {
    const m = known.exec(lines[i])
    if (!m) continue
    const value = m[3].slice(0, commentOffset(m[3])).trim()
    if (value) {
      const decoded = decode(value)
      meta[m[1]] = m[1] === 'tags' && typeof decoded === 'string'
        ? (/^[|>]/.test(value) ? [] : strings([decoded])) : decoded
      continue
    }
    const items = []
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].slice(0, commentOffset(lines[j])).trim()
      if (!next) continue
      if (!/^-\s/.test(next)) break
      items.push(scalar(next.slice(1).trim()))
    }
    meta[m[1]] = strings(items)
  }
  return { bom, nl, lines, meta, body, start: has ? match[1] : '---' + nl, end: has ? match[3] : '---' }
}

/** @param {string} raw @param {Record<string,string|string[]|undefined>} patch @param {string} body */
export function mergeFrontmatter(raw, patch, body) {
  const { bom, nl, lines, meta, start, end } = parse(raw)
  const pending = new Map(Object.entries(patch).filter(([k, v]) =>
    v != null && JSON.stringify(meta[k]) !== JSON.stringify(v)))
  const output = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const m = known.exec(line)
    if (!m || !pending.has(m[1])) { output.push(line); continue }
    const cut = commentOffset(m[3])
    const value = m[3].slice(0, cut).trimEnd()
    if (m[1] === 'tags') {
      const next = lines.slice(i + 1).find(line => line.trim() && !line.trimStart().startsWith('#'))
      if (/^[|>]/.test(value) || (next && /^\s/.test(next) && (value || !/^\s*-\s/.test(next)))) {
        throw new Error('标签使用了复杂或多行 YAML 格式，请在原编辑器中修改')
      }
    }
    // Do not flatten an anchor or leave dangling lines from a compound value.
    if (/^[&*!{]/.test(value) || (value.startsWith('[') && !value.endsWith(']')) ||
        (/^["']/.test(value) && (value.length < 2 || value.at(-1) !== value[0]))) {
      throw new Error('该字段使用了复杂的 YAML 格式，请在原编辑器中修改')
    }
    const tail = m[3].slice(value.length)
    const separator = m[2].endsWith(':') ? m[2] + ' ' : m[2]
    output.push(m[1] + separator + JSON.stringify(pending.get(m[1])) + (tail.startsWith('#') ? ' ' : '') + tail)
    pending.delete(m[1])
    // Replace a block list/scalar without consuming comments or the next key.
    if (!value || /^[|>]/.test(value)) {
      while (i + 1 < lines.length && /^(?:[ \t]|-\s|#|$)/.test(lines[i + 1])) {
        const extra = lines[++i]
        const comment = commentOffset(extra)
        if (!extra.trim() || extra.trimStart().startsWith('#')) output.push(extra)
        else if (comment < extra.length) output.push(extra.slice(comment))
      }
    }
  }
  for (const [key, value] of pending) output.push(key + ': ' + JSON.stringify(value))
  return bom + start + output.join(nl) + nl + end + nl + body.replace(/\r?\n/g, nl)
}

/** @param {string} vaultId @param {string} path @param {string} slug @param {string} content @param {Date} mtime */
export function parsePage(vaultId, path, slug, content, mtime) {
  const raw = content
  const parsed = parse(raw)
  content = cleanText(raw)
  const { meta, body } = content === raw ? parsed : parse(content)
  let redacted = raw !== content
  for (const [key, value] of Object.entries(meta)) {
    const safe = Array.isArray(value) ? value.map(cleanText) : cleanText(value)
    if (JSON.stringify(safe) !== JSON.stringify(value)) redacted = true
    meta[key] = safe
  }
  const prose = body.replace(/^(?:~~~|\x60\x60\x60)[\s\S]*?^(?:~~~|\x60\x60\x60).*$/gm, '')
  const ids = new Set()
  const headings = [...prose.matchAll(/^(#{1,6})[ \t]+(.+)$/gm)].map(m => {
    const text = m[2].trim().replace(/\s+#+$/, '')
    const base = slugify(text)
    let id = base
    for (let n = 1; ids.has(id); n++) id = base + '-' + n
    ids.add(id)
    return { level: m[1].length, text, id }
  })
  const links = []
  for (const m of prose.matchAll(/\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/g)) {
    const target = m[1].split('#')[0].trim().replace(/\.md$/i, '')
    if (target) links.push({ slug: target, label: m[2]?.trim() || target, exists: false })
  }
  /** @type {Array<{slug:string,title:string,excerpt:string}>} */
  const backlinks = []
  return {
    vaultId, slug, path, content, body, version: versionOf(raw), redacted, title: String(meta.title || headings[0]?.text || basename(slug)),
    tags: strings(meta.tags), sources: strings(meta.sources), updatedAt: String(meta.updated || mtime.toISOString()),
    ...(meta.sessionId && { sessionId: String(meta.sessionId) }), ...(meta.agentId && { agentId: String(meta.agentId) }),
    headings, links, backlinks,
  }
}
