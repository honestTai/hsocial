/** @import { Adapter, Boundary, Check, EngineOptions, Grant, Options, Pairing, Payload, Peer, Settings, Transport } from './types.mjs' */
import { cleanText } from '../secret-guard.mjs'
import { SyncState, settingsPatch } from './state.mjs'
import { requireSync, safeId, timestamp } from './values.mjs'
import { counts, exchange, participation, receive } from './exchange.mjs'
import { concurrentEdit, failure, PeerProgress } from './peer-progress.mjs'

/** @param {Peer} p */
const peerName = p => cleanText(String(p.name || p.hostId)).slice(0, 120)

// Live guards require exact equality. Legacy compatibility is limited to disk reads.
/** @param {Pairing} a @param {Pairing} b */
const samePairing = (a, b) => a.deviceId === b.deviceId && a.epoch === b.epoch && a.pairedAt === b.pairedAt

export class PeerSyncEngine {
  previous = ''
  /** @type {Map<string, Adapter>} */
  domains = new Map()
  running = new Map()
  pending = new Map()
  hints = new Map()
  /** @type {Map<string,Pairing & { revoked:boolean }>} */
  paired = new Map()
  purging = false
  skipped = new Set()
  /** @type {Set<string>} */
  online = new Set()
  /** @type {Check[]} */
  detach = []
  operations = new Set()

  /** @param {EngineOptions & {peerMesh:Transport,grantFor?:(p:Peer)=>Grant|null}} options */
  constructor({ peerMesh, dir, emitEvent = () => {}, grantFor = () => null, debounceMs = 500, intervalMs = 60_000 }) {
    this.peerMesh = peerMesh
    this.emitEvent = emitEvent
    this.grantFor = grantFor
    this.debounceMs = debounceMs
    this.intervalMs = intervalMs
    this.state = new SyncState(dir)
    this.progress = new PeerProgress(this.state, settings => this.select(undefined, settings), peerMesh.volatileGrantEpoch)
  }

  /** @param {Adapter} adapter */
  registerDomain(adapter) {
    requireSync(safeId(adapter.id) && !['grant', 'domainErrors'].includes(adapter.id) && !this.domains.has(adapter.id) &&
      ['manifest', 'pull', 'apply', 'reconcile', 'canRead', 'canWrite'].every(k => typeof Reflect.get(adapter, k) === 'function'))
    this.domains.set(adapter.id, adapter)
    if (this.ready) this.attach(adapter)
    return this
  }

  /** @param {Adapter} adapter */
  attach(adapter) {
    const cleanup = adapter.attach?.(this)
    if (cleanup) this.detach.push(cleanup)
  }

  get localHostId() { return this.peerMesh.status().localHost?.hostId ?? null }
  get settings() { return this.state.data.settings }
  peers() { return this.peerMesh.status().peers.map(p => ({ ...p, name: peerName(p) })) }

  // Persist only identifiers supplied by the authenticated transport. A grant
  // epoch can restart at one, so use the pairing time as well when available.
  /** @param {Peer} peer @returns {Pairing} */
  identity(peer) {
    const epoch = this.peerMesh.epochFor?.(peer)
    const pairedAt = timestamp(peer.pairedAt)
    return { deviceId: peer.deviceId, ...(epoch !== undefined && { epoch }), ...(pairedAt && { pairedAt }) }
  }

  // Capture at enqueue time. A remove/re-pair can reuse both the device id
  // and the grant epoch, so the local generation must match as well.
  /** @param {Peer} peer */
  pairingGuard(peer) {
    const { hostId, deviceId } = peer
    const generation = this.progress.generation(hostId)
    const identity = this.identity(peer)
    return () => {
      const current = this.peerMesh.status().peers.find(p => p.hostId === hostId)
      requireSync(!this.disposed && generation === this.progress.generation(hostId) && current && !current.revoked &&
        samePairing(identity, this.identity(current)) &&
        this.peerMesh.matchesSavedPeerIdentity(hostId, deviceId))
      return current
    }
  }

  async init() {
    await this.state.init()
    try {
      for (const adapter of this.domains.values()) {
        this.attach(adapter)
        await adapter.recover?.()
      }
    } catch (err) {
      await this.dispose()
      throw err
    }
    this.ready = true
    this.onStatus(this.peerMesh.status())
    await Promise.all(this.progress.resets.values())
    this.interval = setInterval(() => {
      if (this.online.size) this.scheduleAll()
    }, this.intervalMs)
    this.interval.unref?.()
    return this
  }

  onStatus(status = this.peerMesh.status()) {
    if (!this.ready || this.disposed) return
    for (const domain of this.domains.values()) domain.identify?.(status.localHost?.hostId)
    if (this.state.pendingPurge.size && !this.purging) {
      this.purging = true
      const retry = this.state.update(() => {}).catch(() => { /* Retry on the next status or state write. */ }).finally(() => {
        this.purging = false
        this.operations.delete(retry)
      })
      this.operations.add(retry)
    }
    const removed = this.observePairings(status.peers, true)
    const live = new Set(status.peers.filter(p => p.online && !p.revoked).map(p => p.hostId))
    for (const id of live) if (!this.online.has(id) || removed.has(id)) this.schedule(id)
    this.online = live
    this.publish()
  }

  // The mesh may still be loading at engine startup. Only explicit status
  // notifications retire missing peers, and only after we have observed them.
  /** @param {Peer[]} peers @param {boolean} [snapshot] */
  observePairings(peers, snapshot = false) {
    const paired = new Map(peers.map(p => [p.hostId, { ...this.identity(p), revoked: !!p.revoked }]))
    /** @type {Set<string>} */
    const removed = new Set()
    if (snapshot) for (const [id, old] of this.paired) {
      if (!old.revoked && !paired.has(id)) removed.add(id)
    }
    for (const [id, current] of paired) {
      const old = this.paired.get(id)
      if (current.revoked) {
        if (!old?.revoked) removed.add(id)
      } else if ((old && !old.revoked && !samePairing(old, current)) || this.progress.conflicts(id, current)) {
        removed.add(id)
      }
    }
    if (snapshot) this.paired = paired
    else for (const [id, identity] of paired) this.paired.set(id, identity)
    if (removed.size) {
      for (const id of removed) {
        clearTimeout(this.pending.get(id)?.timer)
        this.pending.delete(id)
        this.hints.delete(id)
        this.skipped.delete(id)
        // A new pairing must not share a promise with the previous pairing.
        const old = this.running.get(id)
        if (old) {
          this.running.delete(id)
          const retired = old.task.finally(() => this.operations.delete(retired))
          this.operations.add(retired)
        }
      }
      const cleanup = this.progress.forget([...removed]).finally(() => this.operations.delete(cleanup))
      this.operations.add(cleanup)
    }
    return removed
  }

  /** @param {string} id */
  allowed(id, auto = false) {
    const { enabled, autoSync, peerModes } = this.settings
    const mode = peerModes[id] ?? 'auto'
    return !this.disposed && enabled && mode !== 'off' && (!auto || (autoSync && mode === 'auto'))
  }

  /** @param {string[]} [names] */
  select(names = [...this.domains.keys()], settings = this.settings) {
    requireSync(Array.isArray(names) && names.length <= this.domains.size && names.every(id => this.domains.has(id)))
    return [...new Set(names)].filter(id => Reflect.get(settings, this.domains.get(id)?.setting ?? id) !== false)
  }

  status() {
    const { recentConflicts } = this.state.data
    const peers = this.peers()
    if (this.ready && !this.disposed) this.observePairings(peers)
    const { lastSyncAt } = this.progress
    return {
      localHostId: this.localHostId, settings: structuredClone(this.settings), syncing: !!this.running.size, lastSyncAt,
      peers: peers.map(peer => {
        const { hostId, name, online, revoked, grant } = peer
        const record = revoked ? {} : this.progress.record(hostId, this.identity(peer))
        const state = revoked || !this.allowed(hostId) || !this.select().length ? 'disabled'
          : !online ? 'offline' : this.running.has(hostId) ? 'syncing'
            : record.lastError ? 'error' : this.skipped.has(hostId) ? 'idle' : record.lastSyncAt ? 'synced' : 'idle'
        return { hostId, name, online: !!online, revoked: !!revoked, grant, mode: this.settings.peerModes[hostId] ?? 'auto', state,
          lastSyncAt: record.lastSyncAt ?? null, lastError: record.lastError ?? null,
          wikiPulled: record.wikiPulled || 0, wikiPushed: record.wikiPushed || 0,
          memoryPulled: record.memoryPulled || 0, memoryPushed: record.memoryPushed || 0,
          conflictCount: recentConflicts.filter(c => c.peerHostId === hostId).length }
      }),
      recentConflicts: structuredClone(recentConflicts),
    }
  }

  publish() {
    if (this.disposed) return
    const status = this.status()
    const json = JSON.stringify(status)
    if (json === this.previous) return
    this.previous = json
    this.emitEvent({ channel: 'sync:status', status })
  }

  /** @param {Partial<Settings>} params */
  async configure(params) {
    const patch = settingsPatch(params)
    await this.state.update(data => {
      const modes = { ...data.settings.peerModes, ...patch.peerModes }
      data.settings = { ...data.settings, ...patch, peerModes: modes }
      this.progress.configure(data)
    })
    this.progress.prune()
    for (const [id, entry] of this.pending) if (!this.allowed(id, true)) {
      clearTimeout(entry.timer)
      this.pending.delete(id)
    }
    this.publish()
    this.scheduleAll()
    return this.status()
  }

  /** @param {string[]} [domains] */
  scheduleAll(domains) {
    for (const peer of this.peers()) if (peer.online && !peer.revoked) this.schedule(peer.hostId, domains)
  }

  /** @param {string} id */
  changed(id) { this.scheduleAll([id]) }

  /** @param {string} id @param {string[]} names */
  hint(id, names) {
    if (!names.length || !this.allowed(id, true)) return
    const now = Date.now()
    if (now < (this.hints.get(id) || 0)) return
    this.hints.set(id, now + 1000)
    this.schedule(id, names, true)
  }

  /** @param {string} hostId @param {string[]} [names] */
  schedule(hostId, names, hint = false) {
    if (!this.allowed(hostId, true)) return
    const selected = this.select(names)
    if (!selected.length) return
    const prev = this.pending.get(hostId)
    clearTimeout(prev?.timer)
    const domains = [...new Set([...(prev?.domains || []), ...selected])]
    const notifyOnly = hint && (prev?.hint ?? true)
    const timer = setTimeout(() => {
      this.pending.delete(hostId)
      void this.run({ hostId, domains }, { auto: true, hint: notifyOnly }).catch(() => {})
    }, this.debounceMs)
    timer.unref?.()
    this.pending.set(hostId, { domains, hint: notifyOnly, timer })
  }

  /** @param {{hostId?:string,domains?:string[]}} [params] @param {Options} [options] */
  async run(params = {}, options = {}) {
    requireSync(params && typeof params === 'object' && !Array.isArray(params) &&
      Object.keys(params).every(k => k === 'hostId' || k === 'domains'))
    const { hostId, domains } = params
    requireSync(hostId === undefined || safeId(hostId))
    if (domains !== undefined) requireSync(Array.isArray(domains) && domains.length > 0 && new Set(domains).size === domains.length)
    const names = this.select(domains)
    const targets = this.peers().filter(p => p.online && !p.revoked &&
      (!hostId || hostId === p.hostId) && this.allowed(p.hostId, options.auto))
    this.observePairings(targets)
    const results = await Promise.all(targets.map(peer => this.enqueue(peer, names, options)))
    return { status: this.status(), results }
  }

  /** @param {Peer} peer @param {string[]} names @param {Options} options */
  enqueue(peer, names, options) {
    const id = peer.hostId
    const previous = this.running.get(id)
    // A timer firing during an exchange must see edits made after its manifest.
    // Manual callers requesting the same domains can share the current round.
    const key = [...names].sort().join(',')
    if (!options.auto && previous?.key === key && !previous.auto) return previous.task
    const check = this.pairingGuard(peer)
    const task = Promise.resolve(previous?.task).then(() => this.round(peer, names, options, check)).finally(() => {
      if (this.running.get(id)?.task === task) this.running.delete(id)
      this.publish()
    })
    this.running.set(id, { task, key, auto: options.auto })
    this.publish()
    return task
  }

  /** @param {Peer} peer @param {string[]} names @param {Options} options */
  async round(peer, names, options, check = this.pairingGuard(peer)) {
    const hostId = peer.hostId
    const stats = counts()
    let ok = false, domainErrors, needsResync = false, unchanged = false, progress = participation()
    try {
      check()
      this.skipped.delete(hostId)
      const report = await exchange(this, peer, names, stats, options)
      check()
      const { attemptedDomains, succeededDomains, staleDomains, errors } = report
      progress = { attemptedDomains, succeededDomains, staleDomains, errors }
      needsResync = 'needsResync' in report && report.needsResync
      domainErrors = 'domainErrors' in report ? report.domainErrors : undefined
      if ('skipped' in report) {
        this.skipped.add(hostId)
        return { hostId, ok: false, ...stats, ...progress, skipped: report.skipped }
      }
      unchanged = 'unchanged' in report && report.unchanged
      ok = !domainErrors && !needsResync
    } catch { /* Never expose a transport error or a remote payload. */ }
    const error = needsResync && !domainErrors ? concurrentEdit : failure
    // Before a manifest is available, a transport failure affects the entire request.
    const failed = !ok && !domainErrors && !needsResync ? names : Object.keys(domainErrors ?? {})
    try {
      await this.progress.finish(hostId, stats, progress, failed, unchanged, () => {
        const identity = this.identity(check())
        requireSync(safeId(identity.deviceId) && (identity.epoch === undefined ||
          (Number.isSafeInteger(identity.epoch) && identity.epoch >= 0)))
        return identity
      })
    } catch { ok = false }
    return { hostId, ok, ...stats, ...progress, ...(domainErrors && { domainErrors }),
      ...(needsResync && { needsResync }), ...(!ok && { error }) }
  }

  /** @param {string} method @param {Payload} params @param {Boundary} [boundary] */
  receive(method, params, boundary) {
    const task = receive(this, method, params, boundary).finally(() => this.operations.delete(task))
    this.operations.add(task)
    return task
  }

  async dispose() {
    this.disposed = true
    clearInterval(this.interval)
    for (const { timer } of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
    for (const cleanup of this.detach.splice(0)) cleanup()
    await Promise.allSettled([...this.operations, ...[...this.running.values()].map(x => x.task)])
    this.progress.clear()
    this.paired.clear()
    this.skipped.clear()
    this.hints.clear()
    this.online.clear()
  }
}
