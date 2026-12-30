// @ts-check
import { lstatSync } from 'node:fs'
import { basename, join, relative, sep } from 'node:path'
import { excerpt, shareTokens } from './search.mjs'
import { info, walkLocal } from '../safe-local.mjs'
import { cleanText } from '../secret-guard.mjs'
import { parsePage, slugify, versionOf } from './frontmatter.mjs'
import { warmVersion, releaseReaders } from './warm-readers.mjs'
import { PAGE_MAX, pageLimit, validSize, textFile } from './io.mjs'
export { excerpt }

/** @typedef {ReturnType<typeof parsePage>} Page
 * @typedef {import('./providers.mjs').Vault} Vault
 */

// Only read-only scans opt in. Mutations and outgoing page payloads still
// read the current bytes under the vault lock, including version checks.
export class PageCache {
  /** @type {Map<string, {stamp:string, page:Page, size:number}>} */
  entries = new Map()
  bytes = 0

  /** @param {string} file */
  drop(file) {
    this.bytes -= this.entries.get(file)?.size || 0
    this.entries.delete(file)
  }

  /** @param {string} file @param {string} stamp */
  get(file, stamp) {
    const entry = this.entries.get(file)
    if (!entry || entry.stamp !== stamp) return
    this.entries.delete(file)
    this.entries.set(file, entry)
    return entry.page
  }

  /** @param {string} file @param {string} stamp @param {Page} page @param {number} size */
  put(file, stamp, page, size) {
    this.drop(file)
    this.entries.set(file, { stamp, page, size })
    this.bytes += size
    while (this.entries.size > 2048 || this.bytes > 32 * PAGE_MAX) {
      const oldest = this.entries.keys().next().value
      if (!oldest) break
      this.drop(oldest)
    }
  }
}

/** @param {Page} page */
function clonePage(page) {
  const copy = { ...page, tags: [...page.tags], sources: [...page.sources],
    headings: page.headings.map(h => ({ ...h })), links: page.links.map(l => ({ ...l })), backlinks: [] }
  shareTokens(page, copy)
  return copy
}

// The directory stamps catch additions, renames and junction swaps. Validate
// every ancestor before descending to children, even on a hot index hit.
export class IndexStamps {
  /** @type {Map<string,string>} */
  files = new Map()
  /** @type {Map<string,Page>} */
  versions = new Map()
  /** @param {string} path */
  stamp(path) {
    const s = lstatSync(path, { throwIfNoEntry: false })
    return s ? `${s.dev}/${s.ino}/${s.mode}/${s.nlink}/${s.mtimeMs}/${s.ctimeMs}/${s.size}` : ''
  }
  /** @param {string} path */
  track = path => { this.files.set(path, this.stamp(path)) }
  valid() {
    for (const [path, stamp] of this.files) if (this.stamp(path) !== stamp) {
      releaseReaders()
      return false
    }
    for (const [path, page] of this.versions) {
      if (!warmVersion(path, page.version, pageLimit(page.slug), this.files.get(path) ?? '')) {
        releaseReaders()
        return false
      }
    }
    return true
  }
}

/** @param {Vault} v @param {PageCache} [cache] @param {IndexStamps} [stamps] */
export async function scanPages(v, cache, stamps) {
  const custom = v.kind === 'custom'
  const root = custom ? v.path : join(v.path, 'pages')
  /** @type {Map<string, Page>} */
  const pages = new Map()
  for await (const file of walkLocal(root, /\.md$/i, custom ? ['raw', 'node_modules'] : [], 0, stamps?.track)) {
    const path = relative(v.path, file).split(sep).join('/')
    if (cleanText(path) !== path) continue
    const slug = path.replace(/^pages\//, '').slice(0, -3)
    if (pages.has(slug)) throw new Error('知识库中有重名页面')
    const st = info(file)
    stamps?.track(file)
    const max = pageLimit(slug)
    if (!st?.isFile() || st.size > max) continue
    // Also detect atomic replacement and same-length writes with restored mtime.
    const stamp = [v.id, path, st.mtimeMs, st.size, st.ctimeMs, st.dev, st.ino].join('\0')
    const prior = cache?.get(file, stamp)
    // Fractional timestamps can collide too. Cache parsing and tokenization,
    // never assume a matching stat is proof of identical bytes.
    const raw = await textFile(file, max).catch(() => null)
    if (raw === null) continue
    if (prior && versionOf(raw) === prior.version) {
      stamps?.versions.set(file, prior)
      pages.set(slug, clonePage(prior))
      continue
    }
    const page = parsePage(v.id, path, slug, raw, st.mtime)
    if (!validSize(page)) continue
    stamps?.versions.set(file, page)
    cache?.put(file, stamp, page, st.size)
    pages.set(slug, cache ? clonePage(page) : page)
  }
  if (cache) for (const [file, { page }] of cache.entries) {
    if (page.vaultId === v.id && !pages.has(page.slug)) cache.drop(file)
  }
  return pages
}

/** @param {Map<string,Page>} pages */
export function connect(pages) {
  const aliases = new Map()
  for (const [slug, page] of pages) {
    for (const alias of [slug, page.title, basename(slug)]) aliases.set(alias.toLowerCase(), page)
  }
  for (const page of pages.values()) {
    const seen = new Set()
    let snippet
    for (const link of page.links) {
      const dest = pages.get(link.slug) || aliases.get(link.slug.toLowerCase()) || pages.get(slugify(link.slug))
      if (!dest) continue
      link.exists = true
      link.slug = dest.slug
      if (!seen.has(dest)) dest.backlinks.push({ slug: page.slug, title: page.title, excerpt: snippet ??= excerpt(page.body) })
      seen.add(dest)
    }
  }
  return pages
}

/** @param {string} vaultId @param {Map<string,Page>} pages */
export function graph(vaultId, pages) {
  /** @type {Map<string,{id:string,title:string,tags:string[],degree:number,missing?:boolean}>} */
  const nodes = new Map()
  const edges = []
  for (const { slug: id, title, tags } of pages.values()) nodes.set(id, { id, title, tags: [...tags], degree: 0 })
  for (const { slug: source, links } of pages.values()) {
    for (const target of new Set(links.map(l => l.slug))) {
      if (!nodes.has(target)) nodes.set(target, { id: target, title: target, tags: [], degree: 0, missing: true })
      for (const key of [source, target]) {
        const node = nodes.get(key)
        if (node) node.degree++
      }
      edges.push({ source, target })
    }
  }
  return { vaultId, nodes: [...nodes.values()], edges }
}
