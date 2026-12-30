/** @import { Page } from './types.mjs' */
/** @typedef {import('../wiki/providers.mjs').Vault} Vault */
import { join } from 'node:path'
import { checked, info } from '../safe-local.mjs'
import { parsePage, versionOf } from '../wiki/frontmatter.mjs'
import { scanPages } from '../wiki/index.mjs'
import { assertVersion, pageLimit, textFile, validSize } from '../wiki/io.mjs'
import { requireSync } from './values.mjs'
import { key, localRow } from './wiki-merge.mjs'

// One parsed inventory per round. Keep only a weak reference between RPCs.
// Payloads, acknowledgements and merge targets always check the actual bytes.
export class WikiRound {
  /** @type {Map<string, Page>} */
  disk = new Map()
  /** @param {import('./wiki-domain.mjs').WikiSyncDomain} domain */
  constructor(domain) { this.domain = domain }

  /** @param {Vault} vault */
  async scan(vault) {
    const { store } = this.domain
    this.disk = await scanPages(vault, store.pageCache)
    this.revision = store.revision
    return this.disk
  }

  /** @param {Vault} vault @param {string} slug */
  async target(vault, slug) {
    const path = 'pages/' + key(slug) + '.md'
    const file = join(vault.path, path)
    const st = info(file)
    if (!st) return
    const content = await textFile(file, pageLimit(slug))
    const prior = this.disk?.get(slug)
    requireSync(!prior || prior.path === path)
    if (prior && prior.version === versionOf(content)) return prior
    const page = parsePage('global', path, slug, content, st.mtime)
    requireSync(validSize(page))
    return page
  }

  /** @param {string} slug */
  verifyAbsent(slug) {
    requireSync(!info(join(this.domain.store.dir, 'pages', key(slug) + '.md')))
  }

  // Also run synchronously immediately before publishing a new baseline.
  /** @param {string} slug @param {{version:string,deletedAt?:string}} row */
  verify(slug, row) {
    const file = checked(join(this.domain.store.dir, 'pages', key(slug) + '.md'))
    if (row.deletedAt) requireSync(!info(file))
    else assertVersion(file, row.version, pageLimit(slug))
  }

  /** @param {Iterable<string>} slugs */
  async targets(slugs) {
    const { store, engine, state } = this.domain
    return store.catalog.inspect(async () => {
      const vault = await store.catalog.vault('global')
      const rows = []
      for (const slug of slugs) {
        const page = await this.target(vault, slug)
        const row = localRow(page, slug, state.data, engine.localHostId)
        if (row) rows.push(row)
      }
      return rows
    })
  }

  // Called only from WikiStore.mutate. A different intervening writer
  // invalidates the inventory. External editors can also change any target.
  /** @param {Vault} vault @param {string[]} slugs */
  async forWrite(vault, slugs) {
    if (this.revision !== this.domain.store.revision) await this.scan(vault)
    for (const slug of slugs) {
      const fresh = await this.target(vault, slug)
      if (fresh) this.disk.set(slug, fresh)
      else this.disk.delete(slug)
    }
    return this.disk
  }
}
