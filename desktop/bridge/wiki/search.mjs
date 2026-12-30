// @ts-check
/** @typedef {ReturnType<typeof import('./frontmatter.mjs').parsePage>} Page
 * @typedef {ReturnType<typeof analyze>} Document
 * @typedef {Map<string, Page>} Pages
 */
const weights = [10, 7, 5, 1]
const spans = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[[\p{L}\p{N}]--[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]]+/gv
const cjk = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const boundary = /(?<=\p{Ll})(?=\p{Lu})|(?<=[\p{Lu}\p{N}])(?=\p{Lu}\p{Ll})/u

/** @param {string} text @param {boolean} indexing */
function* terms(text, indexing) {
  // Keep adjacent alphabets separate even without whitespace (e.g. P2P同步).
  for (const [span] of text.matchAll(spans)) {
    if (!cjk.test(span)) {
      for (const word of span.split(boundary)) yield word.toLowerCase()
      continue
    }
    let prev = ''
    for (const char of span) {
      if (indexing) yield char
      if (prev) yield prev + char
      prev = char
    }
    if (!indexing && prev === span) yield span
  }
}

/** @param {string} text */
const compact = text => text.replace(/\s+/g, ' ').trim()

/** @param {Page} page */
function analyze(page) {
  const body = compact(page.body)
  const fields = [page.title, page.tags.join(' '), page.slug, body].map(text => {
    /** @type {Map<string,number>} */
    const freq = new Map()
    let length = 0
    for (const word of terms(text, true)) {
      freq.set(word, (freq.get(word) || 0) + 1)
      length++
    }
    const words = [...freq.keys()].filter(word => !cjk.test(word)).sort()
    return { text: text.toLowerCase(), length, freq, words }
  })
  return { fields, body }
}

// Parsed snapshots and their independently connected copies share just the
// immutable search data. Never index on a sync-only scan or serialize tokens.
/** @type {WeakMap<Page, {doc?:Document}>} */
const documents = new WeakMap()
/** @param {Page} page @param {Page} copy */
export function shareTokens(page, copy) {
  const slot = documents.get(page) ?? {}
  documents.set(page, slot)
  documents.set(copy, slot)
}

/** @param {Page} page */
function documentFor(page) {
  const slot = documents.get(page) ?? {}
  documents.set(page, slot)
  return slot.doc ??= analyze(page)
}

/** @param {Document['fields'][number]} field @param {string} word */
function frequency({ freq, words }, word) {
  const exact = freq.get(word)
  if (exact || cjk.test(word)) return exact || 0
  let lo = 0, hi = words.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (words[mid] < word) lo = mid + 1
    else hi = mid
  }
  let count = 0
  while (words[lo]?.startsWith(word)) count += freq.get(words[lo++]) || 0
  return count * 0.75
}

/** @type {WeakMap<Pages,Map<string,Map<Page,number>>>} */
const rankings = new WeakMap()

/** @param {Pages} pages @param {string} query */
export function rankPages(pages, query) {
  const phrase = compact(query)
  /** @type {Map<string,Map<Page,number>>} */
  const cache = rankings.get(pages) ?? new Map()
  const prior = cache.get(phrase)
  if (prior) return prior
  const docs = Array.from(pages.values(), page => ({ page, ...documentFor(page), score: 0 }))
  const averages = weights.map((_, i) => docs.reduce((n, d) => n + d.fields[i].length, 0) / docs.length || 1)
  for (const word of new Set(terms(phrase, false))) {
    const hits = []
    for (const doc of docs) {
      let tf = 0
      for (const [i, field] of doc.fields.entries()) {
        const count = frequency(field, word)
        if (count) tf += weights[i] * count / (0.4 + 0.6 * field.length / averages[i])
      }
      if (tf) hits.push({ doc, tf })
    }
    const idf = Math.log1p((docs.length - hits.length + 0.5) / (hits.length + 0.5))
    for (const { doc, tf } of hits) doc.score += idf * 2.2 * tf / (1.2 + tf)
  }
  const literal = phrase.toLowerCase()
  /** @type {Map<Page,number>} */
  const scores = new Map()
  /** @type {Map<Page,number>} */
  const boosts = new Map()
  for (const { page, fields, score } of docs) {
    const match = fields.findIndex(field => field.text.includes(literal))
    const direct = score + (match < 0 ? 0 : weights[match] * 0.65)
    if (!direct) continue
    // Reserve scores below one for neighbors, across all vaults. Only a
    // direct hit can contribute, and many backlinks cannot stack bonuses.
    scores.set(page, 1 + direct)
    const boost = 0.25 * direct / (1 + direct)
    for (const link of [...page.links, ...page.backlinks]) {
      const neighbor = pages.get(link.slug)
      if (neighbor && neighbor !== page) boosts.set(neighbor, Math.max(boost, boosts.get(neighbor) || 0))
    }
  }
  for (const [page, boost] of boosts) scores.set(page, (scores.get(page) || 0) + boost)
  if (cache.size >= 16) cache.delete(cache.keys().next().value ?? '')
  cache.set(phrase, scores)
  rankings.set(pages, cache)
  return scores
}

/** @param {string} body @param {string} [query] @param {Page} [page] */
export function excerpt(body, query = '', page) {
  const text = page ? documentFor(page).body : compact(body)
  if (!query || text.length <= 180) return text.slice(0, 180)
  const lower = page ? documentFor(page).fields[3].text : text.toLowerCase()
  let at = lower.indexOf(compact(query).toLowerCase())
  if (at < 0) {
    const matches = [...new Set(terms(query, false))].map(word => ({ word, pos: lower.indexOf(word) }))
      .filter(m => m.pos >= 0).sort((a, b) => a.pos - b.pos)
    // Prefer a cluster of distinct terms, then the most specific token.
    let best = 0, left = 0, right = 0
    for (const { word, pos } of matches) {
      while (matches[left].pos <= pos - 50) left++
      while (right < matches.length && matches[right].pos < pos + 50) right++
      const value = word.length + 8 * (right - left)
      if (value > best) { best = value; at = pos }
    }
  }
  const start = Math.max(0, at - 50)
  return text.slice(start, start + 180)
}
