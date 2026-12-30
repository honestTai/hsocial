/** @import { Snapshot, Context, Round, Peer, Check, MemoryStore, Grant } from './types.mjs' */
import { createHash } from 'node:crypto'
import { writable, requireSync, safeId, timestamp } from './values.mjs'
import { MAX_ITEMS } from './memory-merge.mjs'

/** @param {Snapshot} snapshot */
const digest = ({ items, tombstones, tombstoneFloorAt }) => createHash('sha256')
  .update(JSON.stringify({ items, tombstones, tombstoneFloorAt })).digest('hex')
/** @param {Snapshot} snapshot */
const inventory = snapshot => snapshot.items.map(row => row.id)

export class MemorySyncDomain {
  id = 'memory'
  setting = 'syncMemory'
  canRead = writable
  canImport = writable
  /** @param {Grant} grant */
  canWrite = grant => grant === 'full'

  /** @param {MemoryStore} store */
  constructor(store) { this.store = store }

  /** @param {import('./sync-engine.mjs').PeerSyncEngine} engine */
  attach(engine) {
    const previous = this.store.onChange
    this.state = engine.state
    this.identify(engine.localHostId)
    this.store.onChange = (memory, meta) => {
      previous(memory, meta)
      if (meta?.source !== 'sync') engine.changed(this.id)
    }
    return () => { this.store.onChange = previous }
  }

  /** @param {string|null} [hostId] */
  identify(hostId) { if (hostId) this.store.hostId = hostId }

  async manifest() {
    const snapshot = await this.store.syncSnapshot()
    return { hash: digest(snapshot), ...(snapshot.tombstoneFloorAt && { tombstoneFloorAt: snapshot.tombstoneFloorAt }) }
  }

  /** @param {{ids?:string[]}|true} request */
  pull(request) {
    const ids = request === true ? [] : request?.ids ?? []
    requireSync(Array.isArray(ids) && ids.length <= MAX_ITEMS && ids.every(safeId))
    return this.store.syncSnapshot(ids)
  }

  /** @param {Snapshot} payload @param {Context} context */
  async apply(payload, { peer, check }) {
    check()
    requireSync(payload && Array.isArray(payload.items) && Array.isArray(payload.tombstones))
    if (payload.retired !== undefined) requireSync(Array.isArray(payload.retired) && payload.retired.length <= MAX_ITEMS)
    const result = await this.store.applySyncSnapshot(payload.items, payload.tombstones, {
      remoteHostId: peer.hostId, check, history: payload,
    })
    return { count: result.count, overflow: result.overflow }
  }

  /** @param {Peer} peer @param {{tombstoneFloorAt?:string}} manifest @param {Check} check */
  async matched(peer, manifest, check) {
    requireSync(this.state)
    const floor = timestamp(manifest.tombstoneFloorAt)
    if (!floor || (this.state.data.memoryProgress?.[peer.hostId] ?? '') >= floor) return
    await this.state.update(data => {
      check()
      const cursors = data.memoryProgress ??= {}
      if (!(cursors[peer.hostId] >= floor)) cursors[peer.hostId] = floor
    }, check)
  }

  /** @param {{tombstoneFloorAt?:string}} remote @param {Round} ctx */
  async reconcile(remote, ctx) {
    requireSync(this.state)
    const cursor = this.state.data.memoryProgress?.[ctx.peer.hostId]
    const floor = timestamp(remote.tombstoneFloorAt)
    // Always send the current live IDs when our peer has retired deletions.
    // Even a restored backup with an old inventory may have a recent cursor.
    const request = floor ? { full: !cursor || cursor < floor, ids: inventory(await this.store.syncSnapshot()) } : true
    const incoming = /** @type {Snapshot} */ (await ctx.pull(request))
    ctx.checkImport()
    const result = await this.apply(incoming, { ...ctx, check: ctx.checkImport })
    ctx.stats.memoryPulled += result.count
    const outgoing = await this.store.syncSnapshot(inventory(incoming))
    ctx.checkImport()
    if (digest(outgoing) !== digest(incoming) && ctx.exportAllowed()) {
      if (this.canWrite(ctx.grant)) {
        const sent = await ctx.push(outgoing)
        ctx.stats.memoryPushed += sent.count
        requireSync(!sent.overflow)
      } else if (!ctx.hint) await ctx.notify()
    }
    requireSync(!result.overflow)
    await this.matched(ctx.peer, incoming, ctx.checkImport)
  }
}
