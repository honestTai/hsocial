// Bounded in-memory per-session + global Ring Buffer for seamless mobile/peer catch-up (`mobile.resume`).
// Records already-redacted events regardless of whether any remote client is currently connected,
// coalescing rapid streaming deltas within a short window while preserving every approval, question,
// status transition, completion, and deletion event immediately.

const DEFAULT_MAX_SESSION_EVENTS = 2048
const DEFAULT_MAX_GLOBAL_EVENTS = 512
const DEFAULT_MAX_SESSIONS = 32
const DEFAULT_MAX_SESSION_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_TOTAL_BYTES = 16 * 1024 * 1024
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_COALESCE_MS = 80
const MAX_RESUME_LIMIT = 500

export function extractPendingApprovals(session) {
  const pendingPermissions = []
  const pendingQuestions = []
  const entries = Array.isArray(session?.entries) ? session.entries : []
  for (const entry of entries) {
    if (!entry || entry.status !== 'pending') continue
    if (entry.kind === 'permission') {
      pendingPermissions.push({
        id: entry.id,
        status: entry.status,
        at: entry.at,
        command: entry.localOnly ? '请在执行设备上查看此操作' : entry.command,
        localOnly: Boolean(entry.localOnly),
      })
    } else if (entry.kind === 'question') {
      pendingQuestions.push({
        id: entry.id,
        status: entry.status,
        at: entry.at,
        title: entry.title,
        questions: Array.isArray(entry.questions) ? entry.questions : [],
      })
    }
  }
  return { pendingPermissions, pendingQuestions }
}

export class SessionEventBuffer {
  constructor({
    epoch,
    maxSessionEvents = DEFAULT_MAX_SESSION_EVENTS,
    maxGlobalEvents = DEFAULT_MAX_GLOBAL_EVENTS,
    maxSessions = DEFAULT_MAX_SESSIONS,
    maxSessionBytes = DEFAULT_MAX_SESSION_BYTES,
    maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
    ttlMs = DEFAULT_TTL_MS,
    coalesceMs = DEFAULT_COALESCE_MS,
  } = {}) {
    this.epoch = String(epoch || '')
    this.maxSessionEvents = maxSessionEvents
    this.maxGlobalEvents = maxGlobalEvents
    this.maxSessions = maxSessions
    this.maxSessionBytes = maxSessionBytes
    this.maxTotalBytes = maxTotalBytes
    this.ttlMs = ttlMs
    this.coalesceMs = coalesceMs

    this.latestSeq = 0
    this.totalBytes = 0

    this.globalEntries = []
    this.globalEvictedBeforeSeq = 0
    this.sessions = new Map()
    this.evictedSessionWatermarks = new Map()
    this.deletedSessions = new Map()
    this.markerLimit = Math.max(64, maxSessions * 4)
    this.unknownBefore = 0
    this.nextPrune = 0
  }

  _remember(map, sid, seq) {
    map.delete(sid)
    map.set(sid, seq)
    if (map.size > this.markerLimit) {
      const oldest = map.keys().next().value
      // Once the individual marker is gone, older cursors cannot prove continuity.
      this.unknownBefore = Math.max(this.unknownBefore, map.get(oldest))
      map.delete(oldest)
    }
  }

  _evict(sid, ring) {
    this._remember(this.evictedSessionWatermarks, sid, ring.lastSeq)
    this.totalBytes -= ring.bytes
    this.sessions.delete(sid)
  }

  _dropDigest() {
    const entry = this.globalEntries.shift()
    this.globalEvictedBeforeSeq = Math.max(this.globalEvictedBeforeSeq, entry.seq)
    this.totalBytes -= entry.bytes
  }

  _dropDetail(ring) {
    const entry = ring.entries.shift()
    ring.evictedBeforeSeq = Math.max(ring.evictedBeforeSeq, entry.seq)
    ring.bytes -= entry.bytes
    this.totalBytes -= entry.bytes
  }

  _prune(now) {
    const cutoff = now - this.ttlMs
    while (this.globalEntries[0]?.at < cutoff) this._dropDigest()
    if (now < this.nextPrune) return
    this.nextPrune = now + Math.min(10_000, this.ttlMs / 2)
    for (const [sid, ring] of this.sessions) {
      if (ring.lastAt < cutoff) this._evict(sid, ring)
      else while (ring.entries[0]?.at < cutoff) this._dropDetail(ring)
    }
  }

  _enforceGlobalMemoryCap() {
    // Map insertion order is least-recently-written first.
    while (this.sessions.size > this.maxSessions || this.totalBytes > this.maxTotalBytes) {
      const [sid, ring] = this.sessions.entries().next().value ?? []
      if (!ring && !this.globalEntries.length) break
      if (this.sessions.size > this.maxSessions) this._evict(sid, ring)
      else if (this.globalEntries.length && (!ring || this.globalEntries[0].seq <= ring.entries[0]?.seq)) this._dropDigest()
      else if (ring.entries.length <= 1) this._evict(sid, ring)
      else this._dropDetail(ring)
    }
  }

  _append(entries, sid, seq, now, event, coalescable) {
    const tail = entries.at(-1)
    const replace = coalescable && tail?.coalescable && tail.sid === sid && now - tail.at <= this.coalesceMs
    // Serialize once for isolation and byte accounting. Superseded offline frames are never deep-cloned or decoded.
    const json = JSON.stringify({ ...event, epoch: this.epoch, seq })
    const bytes = Buffer.byteLength(json)
    const delta = bytes - (replace ? entries.pop().bytes : 0)
    entries.push({ sid, seq, at: now, bytes, json, coalescable })
    this.totalBytes += delta
    return delta
  }

  recordSession({ sessionId, seq, digest, fullEvent, stateChanged = false, now = Date.now() }) {
    if (!sessionId || !Number.isSafeInteger(seq) || seq < 1) return
    this._prune(now)
    this.latestSeq = Math.max(this.latestSeq, seq)
    if (digest) {
      this._append(this.globalEntries, sessionId, seq, now, { channel: 'acp:session:digest', session: digest }, !stateChanged)
      while (this.globalEntries.length > this.maxGlobalEvents) this._dropDigest()
    }
    if (fullEvent) {
      const ring = this.sessions.get(sessionId) ?? {
        entries: [], bytes: 0,
        evictedBeforeSeq: this.evictedSessionWatermarks.get(sessionId) ?? this.deletedSessions.get(sessionId) ?? this.unknownBefore,
      }
      this.deletedSessions.delete(sessionId)
      this.evictedSessionWatermarks.delete(sessionId)
      this.sessions.delete(sessionId)
      this.sessions.set(sessionId, ring)
      ring.lastAt = now
      ring.lastSeq = seq
      ring.bytes += this._append(ring.entries, sessionId, seq, now, fullEvent, !stateChanged)
      while (ring.entries.length > this.maxSessionEvents || ring.bytes > this.maxSessionBytes) this._dropDetail(ring)
    }
    this._enforceGlobalMemoryCap()
  }

  recordDeleted({ sessionId, seq, now = Date.now() }) {
    if (!sessionId || !Number.isSafeInteger(seq) || seq < 1) return
    this._prune(now)
    this.latestSeq = Math.max(this.latestSeq, seq)
    this.totalBytes -= this.sessions.get(sessionId)?.bytes ?? 0
    this.sessions.delete(sessionId)
    this.evictedSessionWatermarks.delete(sessionId)
    // The deletion supersedes all previews of the removed body, including pending commands.
    this.globalEntries = this.globalEntries.filter(entry => {
      if (entry.sid !== sessionId) return true
      this.totalBytes -= entry.bytes
      return false
    })
    this._remember(this.deletedSessions, sessionId, seq)
    this._append(this.globalEntries, sessionId, seq, now, { channel: 'acp:session:deleted', sessionId }, false)
    while (this.globalEntries.length > this.maxGlobalEvents) this._dropDigest()
    this._enforceGlobalMemoryCap()
  }

  isCurrent(sid, page) {
    const lastChange = this.sessions.get(sid)?.lastSeq ?? this.deletedSessions.get(sid) ??
      this.evictedSessionWatermarks.get(sid) ?? this.unknownBefore
    return page.epoch === this.epoch && lastChange <= page.latestSeq
  }

  resume({ sessionId = null, epoch = '', afterSeq = 0, limit = 200, now = Date.now() } = {}) {
    const safeLimit = Math.max(1, Math.min(MAX_RESUME_LIMIT, Number.isSafeInteger(limit) ? limit : 200))
    const cursor = Number.isSafeInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0
    this._prune(now)
    const latestSeq = this.latestSeq
    const base = { epoch: this.epoch, fromSeq: 0, latestSeq, hasMore: false, deleted: false, events: [] }
    const gap = { ...base, throughSeq: 0, nextCursor: null, requiresSnapshot: true }
    if (!epoch || String(epoch) !== this.epoch || cursor > latestSeq) return gap
    const deleted = this.deletedSessions.get(sessionId)
    if (deleted) {
      return { ...base, fromSeq: deleted, throughSeq: latestSeq, nextCursor: latestSeq, requiresSnapshot: false,
        deleted: true, events: [{ channel: 'acp:session:deleted', epoch: this.epoch, seq: deleted, sessionId }] }
    }
    const ring = this.sessions.get(sessionId)
    if (ring) while (ring.entries[0]?.at < now - this.ttlMs) this._dropDetail(ring)
    const floor = sessionId
      ? ring?.evictedBeforeSeq ?? this.evictedSessionWatermarks.get(sessionId) ?? this.unknownBefore
      : this.globalEvictedBeforeSeq
    if (cursor < floor) return gap
    const entries = sessionId ? ring?.entries ?? [] : this.globalEntries
    const matched = entries.filter(e => e.seq > cursor)
    const page = matched.slice(0, safeLimit)
    const hasMore = matched.length > page.length
    const throughSeq = hasMore ? page.at(-1).seq : latestSeq
    return { ...base, fromSeq: page[0]?.seq ?? cursor, hasMore, throughSeq, nextCursor: throughSeq,
      requiresSnapshot: false, events: page.map(e => JSON.parse(e.json)) }
  }

  clear() {
    this.globalEntries = []
    this.sessions.clear()
    this.evictedSessionWatermarks.clear()
    this.deletedSessions.clear()
    this.unknownBefore = this.globalEvictedBeforeSeq = this.latestSeq
    this.totalBytes = 0
  }
}
