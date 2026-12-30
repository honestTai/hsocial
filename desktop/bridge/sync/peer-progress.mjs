/** @import { Counts, DomainIssues, Pairing, Settings, State } from './types.mjs' */
/** @typedef {ReturnType<typeof import('./exchange.mjs').participation>} Participation */
/** @typedef {State['peers'][string]} RecordForPeer */

export const failure = '设备同步未完成，请检查设备授权、存储空间和连接'
export const concurrentEdit = '检测到并发修改，需要重新同步'

/** @param {DomainIssues} issues */
function message(issues) {
  const remaining = Object.values(issues)
  return remaining.some(issue => issue.error) ? failure : remaining.length ? concurrentEdit : null
}

/** @param {DomainIssues} issues @param {string[]} enabled */
function enabledOnly(issues, enabled) {
  return Object.fromEntries(Object.entries(issues).filter(([id]) => enabled.includes(id)))
}

/** @param {RecordForPeer} record @param {DomainIssues} issues */
function setIssues(record, issues) {
  record.lastError = message(issues)
  if (record.lastError) record.issues = issues
  else delete record.issues
}

// Per-round results describe only the requested exchange. A peer's last
// successful timestamp also depends on unresolved work from previous rounds.
export class PeerProgress {
  /** @type {Map<string,string>} */
  verified = new Map()
  /** @type {Map<string,DomainIssues>} Failed writes take precedence over older disk state. */
  unsaved = new Map()
  /** @type {Map<string,number>} */
  generations = new Map()
  /** @type {Map<string,Promise<void>>} Hide old records until their deletion is durable. */
  resets = new Map()

  /** @param {import('./state.mjs').SyncState} state @param {(settings:Settings)=>string[]} enabled */
  constructor(state, enabled, volatileGrantEpoch = false) {
    this.state = state
    this.enabled = enabled
    this.volatileGrantEpoch = volatileGrantEpoch
  }

  // Disk ownership only. A process-local grant counter is not a pairing ID.
  // Keep strict epoch matching for durable counters and the legacy fallback
  // when the two records lack a verifiable device + pairing timestamp.
  /** @param {Partial<Pairing>} saved @param {Pairing} live */
  matchesPairing(saved, live) {
    if (saved.deviceId !== undefined && saved.deviceId !== live.deviceId) return false
    if (live.pairedAt && saved.pairedAt !== undefined) {
      if (saved.pairedAt !== live.pairedAt) return false
      if (this.volatileGrantEpoch && saved.deviceId === live.deviceId) return true
    }
    return live.epoch === undefined || saved.epoch === live.epoch ||
      (saved.deviceId === undefined && saved.epoch === undefined)
  }

  /** @param {string} id */
  generation(id) { return this.generations.get(id) ?? 0 }

  get lastSyncAt() {
    let last = this.state.data.lastSyncAt
    for (const at of this.verified.values()) if (!last || at > last) last = at
    return last
  }

  /** @param {string} hostId */
  resetting(hostId) { return this.resets.has(hostId) || this.state.pendingPurge.has(hostId) }

  /** @param {string} hostId @param {Pairing} identity */
  conflicts(hostId, identity) {
    const record = this.state.data.peers[hostId]
    return record && !this.resetting(hostId) && !this.matchesPairing(record, identity)
  }

  /** @param {string} hostId @param {Pairing} identity @returns {Partial<RecordForPeer>} */
  record(hostId, identity) {
    if (this.conflicts(hostId, identity)) return {}
    const record = this.resetting(hostId) ? undefined : this.state.data.peers[hostId]
    const verified = this.verified.get(hostId)
    const issues = this.unsaved.get(hostId) ?? record?.issues
    const lastError = issues ? message(issues) : record?.lastError
    return verified ? { lastSyncAt: verified, lastError } : { ...record, lastError }
  }

  /** @param {State} data */
  configure(data) {
    const enabled = this.enabled(data.settings)
    for (const record of Object.values(data.peers)) {
      if (record.issues) setIssues(record, enabledOnly(record.issues, enabled))
    }
  }

  prune() {
    const enabled = this.enabled(this.state.data.settings)
    for (const [id, issues] of this.unsaved) {
      const remaining = enabledOnly(issues, enabled)
      if (Object.keys(remaining).length) this.unsaved.set(id, remaining)
      else this.unsaved.delete(id)
    }
  }

  /** @param {string} hostId @param {Counts} stats @param {Participation} progress
   * @param {string[]} failed @param {boolean} unchanged @param {()=>Pairing} check */
  async finish(hostId, stats, progress, failed, unchanged, check) {
    const cleanup = this.resets.get(hostId)
    if (cleanup) await cleanup
    const identity = check()
    const reset = this.resetting(hostId) || this.conflicts(hostId, identity)
    // A different process may have updated the file since our last read.
    /** @param {State} data */
    const prior = data => {
      const record = data.peers[hostId]
      return !reset && record && this.matchesPairing(record, identity) ? record : undefined
    }
    const previous = prior(this.state.data)
    const dirty = this.unsaved.get(hostId)
    const verified = this.verified.get(hostId)
    const { succeededDomains, staleDomains } = progress
    if (unchanged && !reset && !dirty && !previous?.lastError) {
      this.verified.set(hostId, new Date().toISOString())
      return
    }
    // An unchanged unrelated category cannot resolve a persisted issue.
    if (unchanged && !dirty && previous?.issues && !succeededDomains.some(id => previous.issues?.[id])) return
    /** @param {State} data */
    const updateIssues = data => {
      const issues = { ...(dirty ?? prior(data)?.issues) }
      for (const id of succeededDomains) delete issues[id]
      for (const id of staleDomains) issues[id] = { ...issues[id], stale: true }
      for (const id of failed) issues[id] = { ...issues[id], error: true }
      return enabledOnly(issues, this.enabled(data.settings))
    }
    try {
      await this.state.update(data => {
        check()
        const issues = updateIssues(data)
        const previousAt = verified ?? prior(data)?.lastSyncAt ?? null
        const complete = succeededDomains.length && !failed.length && !staleDomains.length && !Object.keys(issues).length
        const lastSyncAt = complete ? new Date().toISOString() : previousAt
        if (lastSyncAt && (!data.lastSyncAt || lastSyncAt > data.lastSyncAt)) data.lastSyncAt = lastSyncAt
        const record = { ...stats, ...identity, lastSyncAt, lastError: null }
        setIssues(record, issues)
        data.peers[hostId] = record
      }, check)
      check()
      this.resets.delete(hostId)
      this.verified.delete(hostId)
      this.unsaved.delete(hostId)
    } catch (err) {
      check()
      const issues = updateIssues(this.state.data)
      if (!Object.keys(issues).length) {
        const enabled = this.enabled(this.state.data.settings)
        for (const id of succeededDomains) if (enabled.includes(id)) issues[id] = { error: true }
      }
      this.unsaved.set(hostId, issues)
      throw err
    }
  }

  /** @param {string[]} ids */
  forget(ids) {
    for (const id of ids) {
      this.generations.set(id, this.generation(id) + 1)
      this.verified.delete(id)
      this.unsaved.delete(id)
    }
    // A first write may hold the lock without having published its record yet.
    // Serialize successive resets for the same host even before the file lock
    // is acquired. An older cleanup must never delete a new pairing's record.
    const prior = Promise.all(ids.map(id => this.resets.get(id)))
    const cleanup = prior.then(() => this.state.update(data => {
      for (const id of ids) delete data.peers[id]
    })).catch(() => {
      for (const id of ids) this.state.pendingPurge.add(id)
    }).finally(() => {
      for (const id of ids) if (this.resets.get(id) === cleanup) this.resets.delete(id)
    })
    for (const id of ids) this.resets.set(id, cleanup)
    return cleanup
  }

  clear() {
    this.verified.clear()
    this.unsaved.clear()
    this.resets.clear()
    this.generations.clear()
  }
}
