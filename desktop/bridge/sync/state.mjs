/** @import { Settings, State } from './types.mjs' */
import { join } from 'node:path'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { hsocialHome, withFileTransaction, writeFileAtomic } from '../core-io.mjs'
import { checked, ensureLocal, info, readLocal } from '../safe-local.mjs'
import { cutoff, requireSync, safeId } from './values.mjs'

/** @type {Settings} */
const defaults = { enabled: true, autoSync: true, syncWiki: true, syncMemory: true, peerModes: {} }
/** @param {unknown} x */
const object = x => x && typeof x === 'object' && !Array.isArray(x)
/** @param {Partial<Settings>} patch */
export function settingsPatch(patch) {
  requireSync(object(patch))
  for (const [key, value] of Object.entries(patch)) {
    if (key !== 'peerModes') requireSync(Object.hasOwn(defaults, key) && typeof value === 'boolean')
    else {
      requireSync(object(value))
      for (const [id, mode] of Object.entries(value)) requireSync(safeId(id) && ['auto', 'manual', 'off'].includes(mode))
    }
  }
  return structuredClone(patch)
}

/** @returns {State} */
const empty = () => ({
  v: 1, settings: structuredClone(defaults), lastSyncAt: null, peers: {},
  lastSynced: {}, origins: {}, tombstones: {}, recentConflicts: [],
})

export class SyncState {
  /** @type {Set<string>} Failed removals are retried inside the next successful transaction. */
  pendingPurge = new Set()

  constructor(dir = join(hsocialHome(), 'sync')) {
    this.dir = dir
    this.file = join(dir, 'state.json')
    this.data = empty()
  }

  async init() {
    await ensureLocal(this.dir)
    if (process.platform !== 'win32') {
      const dir = await open(checked(this.dir), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
      try { await dir.chmod(0o700) } finally { await dir.close() }
    }
    await this.update(() => {})
  }

  // Read-modify-publish under a process-wide SQLite file transaction. Never
  // hold this lock across network calls or while acquiring a store lock.
  /** @template T @param {(data:State)=>T|Promise<T>} change @param {()=>void} [guard] */
  update(change, guard = () => {}) {
    return withFileTransaction(checked(join(this.dir, '.lock')), async () => {
      const st = info(this.file)
      /** @type {State} */
      const data = st ? JSON.parse((await readLocal(this.file, 64 * 1024 * 1024)).toString('utf8')) : empty()
      requireSync(data?.v === 1 && object(data.peers) && object(data.tombstones) && object(data.lastSynced) &&
        object(data.origins) && Array.isArray(data.recentConflicts))
      const before = st && JSON.stringify(data)
      const purge = [...this.pendingPurge]
      for (const id of purge) delete data.peers[id]
      data.settings = { ...defaults, ...settingsPatch(data.settings) }
      const min = cutoff()
      for (const [slug, t] of Object.entries(data.tombstones)) if (!(Date.parse(t.deletedAt) >= min)) delete data.tombstones[slug]
      const result = await change(data)
      const json = JSON.stringify(data)
      if (!st || before !== json || (process.platform !== 'win32' && (st.mode & 0o777) !== 0o600)) {
        requireSync(Buffer.byteLength(json) < 64 * 1024 * 1024)
        await writeFileAtomic(checked(this.file), json + '\n', { shouldPublish: () => { guard(); return !!checked(this.file) } })
      }
      this.data = data
      for (const id of purge) this.pendingPurge.delete(id)
      return result
    })
  }
}
