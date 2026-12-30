// @ts-check
import { randomUUID } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'
import { checked, ensureLocal, info, inside, readLocal, segment } from './safe-local.mjs'
import { cleanText, publicText } from './secret-guard.mjs'
import { VaultCatalog } from './wiki/providers.mjs'
import { releaseReaders } from './wiki/warm-readers.mjs'
import { RevisionBatch } from './wiki/revision-batch.mjs'
import { scanPages, connect, graph, PageCache, IndexStamps } from './wiki/index.mjs'
import { excerpt, rankPages } from './wiki/search.mjs'
import { mergeFrontmatter, parsePage, strings, slugify, slugPath } from './wiki/frontmatter.mjs'
import { PAGE_MAX, RAW_MAX, pageLimit, validSize, publish, textFile, conflict, assertVersion } from './wiki/io.mjs'

/** @typedef {import('./wiki/providers.mjs').Vault} Vault
 * @typedef {{vaultId?:string,refresh?:boolean}} Selection
 * @typedef {Selection & {mode?:'create'|'update',expectedVersion?:string,slug?:string,title:string,body:string,tags?:string[],sources?:string[],sessionId?:string,agentId?:string}} Draft
 * @typedef {ReturnType<typeof parsePage>} Page
 * @typedef {{vaultId:string,slug:string,action:'save'|'delete',version:string,updatedAt:string,source:'sync'|'local',redacted:boolean}} WikiChange
 */

export class WikiStore {
  /** @param {NonNullable<ConstructorParameters<typeof VaultCatalog>[0]> & {onChange?:(change:WikiChange)=>void|Promise<void>}} [options] */
  constructor(options = {}) {
    this.catalog = new VaultCatalog(options)
    this.onChange = options.onChange ?? (() => {})
    this.dir = this.catalog.dir
    /** @type {Map<string,{expires:number, stamps:IndexStamps, index:Promise<Map<string,Page>>}>} */
    this.indexes = new Map()
    this.revision = 0
    this.pageCache = new PageCache()
  }

  invalidate(vaultId = 'global') {
    releaseReaders()
    for (const key of this.indexes.keys()) if (key.startsWith(vaultId + '\0')) this.indexes.delete(key)
    for (const [file, { page }] of this.pageCache.entries) if (page.vaultId === vaultId) this.pageCache.drop(file)
  }

  /** @param {Vault} v */
  pages(v) {
    const key = v.id + '\0' + v.path
    const now = Date.now()
    for (const [id, entry] of this.indexes) if (entry.expires <= now) this.indexes.delete(id)
    const cached = this.indexes.get(key)
    if (cached && (cached.expires === Infinity || cached.stamps.valid())) return cached.index
    const stamps = new IndexStamps()
    const index = scanPages(v, this.pageCache, stamps).then(connect)
    const entry = { expires: Infinity, index, stamps }
    this.indexes.set(key, entry)
    index.then(() => { entry.expires = Date.now() + 2000 }, () => {
      if (this.indexes.get(key) === entry) this.indexes.delete(key)
    })
    return index
  }

  // Always inspect disk inside the transaction. A conflict also invalidates the
  // snapshot so the next read sees the external edit immediately.
  /** @template T @param {string|undefined} id @param {(v:Vault)=>Promise<T>} change */
  mutate(id, change) {
    return this.catalog.transaction(async () => {
      const v = await this.catalog.vault(id)
      releaseReaders()
      try { return await change(v) }
      finally { this.revision++; this.indexes.delete(v.id + '\0' + v.path) }
    })
  }

  /** @param {{path:string,name?:string}} params */
  async mountVault(params) {
    const id = await this.catalog.mount(params)
    this.indexes.clear()
    const { vaults } = await this.listVaults()
    return { vault: vaults.find(v => v.id === id), vaults }
  }

  /** @param {{vaultId:string}} params */
  async unmountVault(params) {
    await this.catalog.unmount(params)
    this.indexes.clear()
    return { ok: true, ...await this.listVaults() }
  }

  async listVaults() {
    const vaults = []
    for (const v of await this.catalog.vaults()) {
      let exists = false, pageCount = 0, rawCount = 0
      try {
        exists = !!info(v.path)?.isDirectory()
        if (exists) {
          pageCount = (await this.pages(v)).size
          rawCount = (await this.raw(v)).length
        }
      } catch { exists = false }
      vaults.push({ ...v, exists, pageCount, rawCount })
    }
    return { vaults }
  }

  /** @param {Selection & {tag?:string,query?:string}} [params] */
  async listPages({ vaultId = 'global', tag, query, refresh } = {}) {
    if (refresh === true) this.invalidate(vaultId)
    const all = await this.pages(await this.catalog.vault(vaultId))
    /** @type {Map<string,number>} */
    const counts = new Map()
    for (const page of all.values()) for (const t of page.tags) counts.set(t, (counts.get(t) || 0) + 1)
    const q = query ? publicText(query).trim() : ''
    if (q.length > 500) throw new Error('请输入搜索词')
    const scores = q ? rankPages(all, q) : null
    const pages = [...all.values()].filter(p => (!tag || p.tags.includes(tag)) && (!scores || scores.has(p)))
      .sort((a, b) => (scores?.get(b) || 0) - (scores?.get(a) || 0) || b.updatedAt.localeCompare(a.updatedAt))
      .map(page => {
        const { content, body, headings, sources, backlinks, vaultId, links, ...rest } = page
        return { ...rest, tags: [...rest.tags], links: links.map(l => l.slug), backlinkCount: backlinks.length, excerpt: excerpt(body, q, q ? page : undefined) }
      })
    return { vaultId, pages, tags: [...counts].map(([tag, count]) => ({ tag, count })) }
  }

  /** @param {Selection & {slug:string}} params */
  async readPage({ vaultId, slug }) {
    const v = await this.catalog.vault(vaultId)
    const key = slugPath(slug)
    for (let attempt = 0; attempt < 2; attempt++) {
      const page = (await this.pages(v)).get(key)
      if (!page) break
      try {
        assertVersion(checked(join(v.path, page.path)), page.version, pageLimit(key))
        return { page: structuredClone(page) }
      } catch { this.invalidate(v.id) }
    }
    throw new Error('页面不存在')
  }

  /** @param {Vault} v */
  async prepare(v) {
    if (v.kind !== 'custom') {
      await ensureLocal(join(v.path, 'pages'))
      await ensureLocal(join(v.path, 'raw'))
      checked(join(v.path, 'index.md'))
      checked(join(v.path, 'log.md'))
    }
  }

  /** @param {Vault} v @param {string} event @param {Map<string, Page>} [pages] @param {RevisionBatch} [batch] */
  async record(v, event, pages, batch) {
    if (v.kind === 'custom') return
    const rows = [...(pages || await scanPages(v)).values()].sort((a, b) => a.title.localeCompare(b.title))
      .map(p => '- [[' + p.slug + '|' + p.title + ']] ' + p.tags.map(t => '#' + t).join(' '))
    const log = join(v.path, 'log.md')
    const previous = info(log) ? await textFile(log, 32 * PAGE_MAX) : null
    const write = batch ? batch.record.bind(batch) : publish
    await write(join(v.path, 'index.md'), '# Index\n\n' + rows.join('\n') + '\n')
    const next = (previous ?? '# Log\n') + '- ' + new Date().toISOString() + ' ' + event + '\n'
    if (batch) await batch.record(log, next, previous)
    else await publish(log, next)
  }

  /** @param {Draft} params */
  async savePage({ vaultId, mode, expectedVersion, slug, title, body, tags, sources, sessionId, agentId }) {
    if (mode !== undefined && mode !== 'create' && mode !== 'update') throw new Error('页面保存模式无效')
    if (mode === 'create' && expectedVersion !== undefined) throw new Error('新建页面不能指定旧版本')
    const updating = mode === 'update' || expectedVersion !== undefined
    if (updating && (!slug || !expectedVersion)) throw new Error('更新页面需要指定页面和当前版本，请先读取原文')
    const label = publicText(title).trim()
    if (!label || /[\r\n]/.test(label) || label.length > 500 || publicText(body).includes('\0')) throw new Error('页面标题或正文无效')
    const requested = slugPath(slug ?? slugify(label))
    for (const list of [tags, sources]) {
      if (list !== undefined && (!Array.isArray(list) || list.some(item => typeof item !== 'string'))) throw new Error('标签或来源格式无效')
    }
    const meta = { title: label, tags: strings(tags), updated: new Date().toISOString(), sources: strings(sources), sessionId, agentId }
    for (const value of [...meta.tags, ...meta.sources, sessionId, agentId]) if (value != null) publicText(value)
    if (Buffer.byteLength(body) > pageLimit(requested)) throw new Error('页面过大')
    return this.mutate(vaultId, async v => {
      await this.prepare(v)
      const pages = await scanPages(v)
      let key = requested
      if (!slug && !mode && pages.has(key)) key += '-' + randomUUID().slice(0, 8)
      const prior = pages.get(key)
      if (prior && !updating) throw new Error('页面已存在，请先读取最新版本再更新')
      if (updating && (!prior || expectedVersion !== prior.version)) throw conflict()
      if (prior?.redacted) throw new Error('原文件包含敏感信息，显示内容已脱敏，无法直接覆盖。请先在本地检查原文件。')
      const content = mergeFrontmatter(prior?.content || '', {
        ...meta, tags: prior && tags === undefined ? undefined : meta.tags,
        sources: prior && sources === undefined ? undefined : meta.sources,
      }, body)
      if (Buffer.byteLength(content) > pageLimit(key)) throw new Error('页面过大')
      const path = publicText(prior?.path || 'pages/' + key + '.md')
      const page = parsePage(v.id, path, key, content, new Date())
      if (!validSize(page)) throw new Error('页面过大')
      if (page.redacted) throw new Error('内容可能包含密钥或密码')
      pages.set(key, page)
      connect(pages)
      await this.localChange(v, pages, page, 'save', prior)
      return { page, created: !prior }
    })
  }

  /** @param {Selection & {slug:string,confirmed:boolean,expectedVersion?:string}} params */
  async deletePage({ vaultId, slug, confirmed, expectedVersion }) {
    if (confirmed !== true) throw new Error('请确认删除页面')
    return this.mutate(vaultId, async v => {
      await this.prepare(v)
      const pages = await scanPages(v)
      const page = pages.get(slugPath(slug))
      if (!page) throw new Error('页面不存在')
      if (expectedVersion !== undefined && expectedVersion !== page.version) throw conflict()
      pages.delete(slug)
      await this.localChange(v, pages, page, 'delete', page)
      return { ok: true, slug }
    })
  }

  /** @param {Vault} v @param {Map<string,Page>} pages @param {Page} page
   * @param {WikiChange['action']} action @param {Page} [prior] */
  async localChange(v, pages, page, action, prior) {
    const path = checked(join(v.path, page.path))
    const batch = v.kind === 'global' && !page.redacted ? new RevisionBatch(() => {}) : undefined
    try {
      if (batch) await batch.change(path, prior?.content ?? null, action === 'save' ? page.content : null, pageLimit(page.slug))
      else if (action === 'save') await publish(path, page.content, !!prior, prior?.version, undefined, pageLimit(page.slug))
      else {
        assertVersion(path, page.version, pageLimit(page.slug))
        unlinkSync(path)
      }
      await this.record(v, action + ' ' + page.slug, pages, batch)
      await this.changed(page, action, 'local')
    } catch (err) {
      await batch?.rollback()
      throw err
    }
  }

  /** @param {Page} page @param {WikiChange['action']} action @param {WikiChange['source']} source */
  changed({ vaultId, slug, version, updatedAt, redacted }, action, source) {
    return this.onChange({ vaultId, slug, action, version, updatedAt, redacted, source })
  }

  // The merge decision and every write (including conflict copies) share the
  // same vault lock. Never take a filename or a vault from the peer.
  /** @template T @param {(pages:Map<string,Page>, apply:(slug:string, content:string|null)=>Promise<void>, record:()=>Promise<void>, protect:(slug:string)=>void)=>Promise<T>} merge
   * @param {()=>void} guard
   * @param {{snapshot?:(v:Vault)=>Promise<Map<string,Page>>, settled?:()=>Promise<void>}} [options] */
  applySync(merge, guard, options = {}) {
    return this.mutate('global', async v => {
      const pages = await (options.snapshot?.(v) ?? scanPages(v))
      /** @type {Array<{page:Page, action:WikiChange['action']}>} */
      const events = []
      const batch = new RevisionBatch(guard)
      let result
      try {
        result = await merge(pages, async (slug, content) => {
          const prior = pages.get(slugPath(slug))
          if (prior?.redacted) throw conflict()
          const path = prior?.path ?? 'pages/' + slug + '.md'
          const file = checked(join(v.path, path))
          if (!events.length) await this.prepare(v)
          if (content === null) {
            if (!prior) return
            await batch.change(file, prior.content, null, pageLimit(slug))
            pages.delete(slug)
            events.push({ page: prior, action: 'delete' })
          } else {
            if (Buffer.byteLength(content) > pageLimit(slug) || publicText(content).includes('\0')) throw new Error('同步页面无效')
            const page = parsePage(v.id, path, slug, content, new Date())
            if (!validSize(page) || page.redacted) throw new Error('同步页面包含敏感信息')
            await ensureLocal(dirname(file))
            await batch.change(file, prior?.content ?? null, content, pageLimit(slug))
            pages.set(slug, page)
            events.push({ page, action: 'save' })
          }
        }, async () => {
          if (events.length) await this.record(v, 'sync ' + events.map(e => e.action + ' ' + e.page.slug).join(', '), pages, batch)
        }, slug => {
          const page = pages.get(slug)
          batch.protect(join(v.path, page?.path ?? 'pages/' + slug + '.md'), page?.version, pageLimit(slug))
        })
      } catch (err) {
        await batch.rollback()
        await options.settled?.()
        throw err
      }
      await options.settled?.()
      this.indexes.delete(v.id + '\0' + v.path)
      for (const e of events) await this.changed(e.page, e.action, 'sync')
      return result
    })
  }

  /** @param {Selection & {query:string,limit?:number}} params */
  async search({ query, vaultId, limit = 20, refresh }) {
    if (!Number.isInteger(limit)) throw new Error('搜索数量无效')
    const q = publicText(query).trim()
    if (!q || q.length > 500) throw new Error('请输入搜索词')
    const hits = []
    for (const v of vaultId === undefined ? await this.catalog.vaults() : [await this.catalog.vault(vaultId)]) {
      if (refresh === true) this.invalidate(v.id)
      const pages = await this.pages(v).catch(err => { if (vaultId) throw err; return null })
      if (!pages) continue
      for (const [page, score] of rankPages(pages, q)) hits.push({ page, vaultName: v.name, score })
    }
    const results = hits.sort((a, b) => b.score - a.score).slice(0, Math.min(100, Math.max(1, limit)))
      .map(({ page, vaultName, score }) => {
        const { vaultId, slug, title, tags, updatedAt } = page
        return { vaultId, vaultName, slug, title, tags: [...tags], updatedAt, snippet: excerpt(page.body, q, page), score }
      })
    return { query, results }
  }

  /** @param {Selection} [params] */
  async graph({ vaultId = 'global', refresh } = {}) {
    if (refresh === true) this.invalidate(vaultId)
    return graph(vaultId, await this.pages(await this.catalog.vault(vaultId)))
  }

  /** @param {Selection & {name:string}} params */
  async readRaw({ vaultId = 'global', name }) {
    if (segment(publicText(name)).startsWith('.')) throw new Error('素材名称无效')
    const v = await this.catalog.vault(vaultId)
    const raw = await textFile(join(v.path, 'raw', name), RAW_MAX)
    const content = cleanText(raw)
    return { vaultId, name, content, redacted: raw !== content }
  }

  /** @param {Vault} v */
  async raw(v) {
    const dir = join(v.path, 'raw')
    const items = []
    if (info(dir)?.isDirectory()) for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = entry.name
      if (!entry.isFile() || cleanText(name) !== name) continue
      const st = info(join(dir, name))
      if (st) items.push({ name, relPath: 'raw/' + name, size: st.size, updatedAt: st.mtime.toISOString(), ext: extname(name) })
    }
    return items
  }

  /** @param {Selection} [params] */
  async listRaw({ vaultId = 'global' } = {}) {
    return { vaultId, items: await this.raw(await this.catalog.vault(vaultId)) }
  }

  /** @param {Selection & {name:string,content?:string,sourcePath?:string,projectId?:string}} params */
  async ingestRaw({ vaultId, name, content, sourcePath, projectId }) {
    if (segment(publicText(name)).startsWith('.') || (content === undefined) === (sourcePath === undefined)) throw new Error('请选择一种素材来源')
    let data
    if (sourcePath !== undefined) {
      let file = sourcePath
      if (projectId !== undefined) {
        const project = (await this.catalog.projects()).find(p => p.id === projectId)
        if (!project || file.split(/[\\/]/).includes('..')) throw new Error('项目素材路径无效')
        file = resolve(project.path, file)
        if (!inside(project.path, file)) throw new Error('素材必须位于项目内')
      }
      data = await readLocal(checked(file), RAW_MAX)
      publicText(data.toString('utf8'))
    } else {
      if (typeof content !== 'string') throw new Error('请输入文本素材')
      data = Buffer.from(publicText(content))
    }
    if (data.length > RAW_MAX) throw new Error('素材过大')
    return this.mutate(vaultId, async v => {
      await this.prepare(v)
      await publish(join(v.path, 'raw', name), data, false)
      await this.record(v, 'ingest ' + name)
      return { item: (await this.raw(v)).find(x => x.name === name) }
    })
  }
}
