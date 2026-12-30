/** @import { Check, JournalRow, Page, Peer, State, WikiRow } from './types.mjs' */
import { randomUUID } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '../core-io.mjs'
import { checked, info, readLocal } from '../safe-local.mjs'
import { scanPages } from '../wiki/index.mjs'
import { requireSync, safeId } from './values.mjs'
import { hash, key } from './wiki-merge.mjs'

// Always called under the vault transaction. One journal per batch, so an
// incomplete rollback cannot be overwritten by the next successful batch.
const pattern = /^wiki-[a-f\d-]{36}\.json$/
export class WikiJournal {
  /** @type {JournalRow[]} */
  rows = []
  /** @param {string} dir @param {Peer} peer */
  constructor(dir, peer) {
    this.file = join(dir, `wiki-${randomUUID()}.json`)
    this.peerHostId = peer.hostId
  }

  /** @param {{slug:string, version:string}} copy @param {WikiRow} winner @param {string|null} expectedBase @param {boolean} matched @param {Check} check */
  async prepare(copy, winner, expectedBase, matched, check) {
    const { slug, version, updatedAt, deletedAt, baseVersion, originHostId } = winner
    this.rows.push({ slug, conflictSlug: copy.slug, copyVersion: copy.version, expectedBase, matched,
      version, updatedAt, deletedAt, baseVersion, originHostId })
    const json = JSON.stringify({ v: 1, peerHostId: this.peerHostId, rows: this.rows })
    await writeFileAtomic(checked(this.file), json + '\n', {
      shouldPublish: () => { check(); return !!checked(this.file) },
    })
  }

  async settled() {
    if (this.rows.length && info(this.file)) unlinkSync(checked(this.file))
  }
}

// No page bytes in the journal. Never rewrite an externally edited primary
// or replay a pending delete. Rebuild derived files from actual disk contents.
/** @param {import('./wiki-domain.mjs').WikiSyncDomain} domain @param {(data:State, peer:Pick<Peer,'hostId'|'name'>, row:JournalRow, disk:Map<string,Page>)=>void} restore */
export async function recoverWiki(domain, restore) {
  const { store, state } = domain
  const files = (await readdir(checked(state.dir))).filter(name => pattern.test(name))
  if (!files.length) return
  await store.mutate('global', async vault => {
    const disk = await scanPages(vault)
    for (const name of files) {
      const path = join(state.dir, name)
      if (!info(path)) continue
      /** @type {{v:number,peerHostId:string,rows:JournalRow[]}} */
      const { v, peerHostId, rows } = JSON.parse((await readLocal(path, 1024 * 1024)).toString('utf8'))
      requireSync(v === 1 && safeId(peerHostId) && Array.isArray(rows))
      const peer = domain.engine.peers().find(p => p.hostId === peerHostId) ?? { hostId: peerHostId, name: peerHostId }
      const present = rows.filter(row => {
        const copy = disk.get(key(row.conflictSlug))
        return copy && !copy.redacted && copy.tags.includes('sync-conflict') && key(row.slug) && hash(row.version)
      })
      if (present.length) {
        await store.prepare(vault)
        await store.record(vault, 'sync recovery ' + name, disk)
        await state.update(data => {
          for (const row of present) restore(data, peer, row, disk)
        })
      }
      unlinkSync(checked(path))
    }
  })
}
