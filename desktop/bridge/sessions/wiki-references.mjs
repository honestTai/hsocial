/** @typedef {Record<string,any>} Fields Agent-specific tool or transcript payload.
 * @typedef {{vault_id:string,slug?:string,name?:string}} Ref */
import { cleanText, publicText } from '../secret-guard.mjs'
import { segment } from '../safe-local.mjs'
import { slugPath } from '../wiki/frontmatter.mjs'

const LIMIT = 12
const toolPattern = /^(?:(?:mcp__)?workbench_agents__)?(wiki_read_raw|wiki_read|wiki_upsert)\b/i

// Allow only identifiers, never tool arguments, raw content, labels or paths
// outside a vault. Treat saved session metadata as untrusted on reload too.
/** @param {Fields} input @returns {Ref|undefined} */
function reference(input, raw = false) {
  if (!input || typeof input !== 'object' || input.redacted) return
  try {
    const vault_id = publicText(input.vault_id ?? input.vaultId ?? 'global')
    if (!/^(?:global|(?:custom|project):[\p{L}\p{N}_.-]{1,128})$/u.test(vault_id)) return
    const value = publicText(raw ? input.name : input.slug)
    if (/[A-Za-z0-9]{36,}/.test(value) && /[0-9]/.test(value) && /[a-z]/i.test(value)) return
    if (value.length > 240 || !/^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_. /-]*$/u.test(value)) return
    return raw ? { vault_id, name: segment(value) } : { vault_id, slug: slugPath(value) }
  } catch { return undefined }
}

/** @param {Fields} entry */
export function storedWikiRefs(entry) {
  if (!Array.isArray(entry.wikiRefs)) return {}
  /** @type {Fields[]} */
  const saved = entry.wikiRefs
  const wikiRefs = saved.slice(-LIMIT).map(r => reference(r, !!r?.name)).filter(r => r !== undefined)
  return wikiRefs.length ? { wikiRefs } : {}
}

// Some agents discard MCP arguments entirely. Capture the actual returned
// slug (including auto-generated slugs) on the owning turn instead.
/** @param {Fields} turn @param {string} tool @param {Fields} result */
export function noteWikiResult(turn, tool, result) {
  if (!turn || !result || failed(result)) return
  const ref = tool === 'wiki_read_raw' ? reference(result, true) : result.page && reference(result.page)
  if (!ref) return
  const refs = storedWikiRefs(turn).wikiRefs ?? []
  turn.wikiRefs = [...refs.filter(r => r.vault_id !== ref.vault_id || r.slug !== ref.slug || r.name !== ref.name), ref].slice(-LIMIT)
}

/** @param {unknown} value */
function parseArgs(value) {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return null }
}

/** @param {unknown} text */
function* fromText(text, allowSlug = false) {
  if (typeof text !== 'string' || !/\[\[|pages\/|vault_id|vaultId|slug/.test(text)) return
  const safe = cleanText(text)
  // Accept JSON, approval labels and plain vault_id=... slug=... pairs.
  const keys = /\b(vault_id|vaultId|slug)["']?\s*[:=]\s*(?:"([^"\n]{1,240})"|'([^'\n]{1,240})'|([\p{L}\p{M}\p{N}_.:/-]{1,240})(?![\p{L}\p{M}\p{N}_.:/-]))/gu
  const links = /\[\[([^\]\n|#]{1,250})(?:[#|][^\]\n]*)?\]\]|\bpages\/([\p{L}\p{M}\p{N}_./-]{1,240})\.md\b/gu
  const matches = new RegExp(keys.source + '|' + links.source, 'gu')
  let pending
  for (const m of safe.matchAll(matches)) {
    if (!m[1]) {
      yield reference({ slug: m[6] ?? m[5].trim().replace(/^pages\//, '').replace(/\.md$/i, '') })
      pending = null
      continue
    }
    const key = m[1] === 'slug' ? 'slug' : 'vault_id'
    const value = m[2] ?? m[3] ?? m[4]
    if (pending && pending.key !== key && m.index - pending.end < 80 && /^[\s,"']*$/.test(safe.slice(pending.end, m.index))) {
      yield reference({ [pending.key]: pending.value, [key]: value })
      pending = null
    } else pending = { key, value, end: m.index + m[0].length }
  }
  if (allowSlug && pending?.key === 'slug') yield reference({ slug: pending.value })
}

/** @param {Fields} value */
function failed(value) {
  return value?.error || value?.isError || value?.ok === false || value?.success === false || value?.redacted ||
    /^(?:failed|failure|error|errored|cancelled|canceled|denied|rejected|running|pending)$/i.test(value?.status)
}

/** @param {Fields} entry */
function* fromTool(entry) {
  const label = [entry.name, entry.toolName, entry.tool, entry.command, entry.title]
    .find(v => typeof v === 'string' && toolPattern.test(v))
  if (!label || failed(entry)) return
  const raw = toolPattern.exec(label)?.[1].toLowerCase() === 'wiki_read_raw'
  const args = parseArgs(entry.rawInput ?? entry.input ?? entry.arguments ?? entry.args ?? entry.params)
  const response = parseArgs(entry.result ?? entry.output)
  if (failed(response)) return
  const result = response?.structuredContent ?? parseArgs(response?.content?.[0]?.text) ?? response
  if (failed(result) || failed(result?.page)) return
  if (result?.page || result?.slug || (raw && result?.name)) {
    const page = result.page ?? result
    const vault_id = page.vaultId ?? page.vault_id ?? result.vaultId ?? result.vault_id ?? args?.vault_id ?? args?.vaultId
    yield reference({ ...page, vault_id }, raw && !result.page && !result.slug)
    return
  }
  if (args || entry.slug) yield reference(args ?? entry, raw && !args?.slug && !entry.slug)
  for (const text of new Set([label, entry.command, entry.title])) {
    if (typeof text === 'string' && toolPattern.test(text)) yield* fromText(text, true)
  }
}

/** @param {Fields[]} entries */
export function wikiSection(entries) {
  const refs = new Set()
  /** @param {Ref|undefined} ref */
  const add = ref => {
    if (ref && refs.size < LIMIT) refs.add(`${ref.name ? 'wiki_read_raw' : 'wiki_read'} ${JSON.stringify(ref)}`)
  }
  for (let i = entries.length - 1; i >= 0 && refs.size < LIMIT; i--) {
    const entry = entries[i]
    if (entry?.kind === 'tool' && failed(entry)) continue
    if (entry?.wikiRefs) for (const ref of (storedWikiRefs(entry).wikiRefs ?? []).reverse()) add(ref)
    if (entry?.kind === 'tool') for (const ref of fromTool(entry)) add(ref)
    if (entry?.kind !== 'user' && entry?.kind !== 'assistant') continue
    const recent = new Map()
    for (const ref of fromText(entry.text)) {
      if (!ref) continue
      const key = JSON.stringify(ref)
      recent.delete(key)
      recent.set(key, ref)
      if (recent.size > LIMIT) recent.delete(recent.keys().next().value)
    }
    for (const ref of [...recent.values()].reverse()) add(ref)
  }
  return refs.size ? ['[本会话关联的知识库词条（换模型后可调用 wiki_read 按需恢复上下文）]', ...refs].join('\n') : ''
}
