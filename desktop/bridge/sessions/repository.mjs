import { checked, info } from '../safe-local.mjs'
import { withFileTransaction, writeFileAtomic } from '../core-io.mjs'
import { finishRunningCollabs } from './collab.mjs'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { redact } from '../../../dist/core/log.js'
import { digestJson, readJsonSafe, SessionFiles, validSessionId, writeTextAtomic } from './file-store.mjs'
import { prioritize, projectSessionDigest } from './digest.mjs'
import { isScheduledSessionMeta } from './text.mjs'

const INDEX_VERSION = 3
const MAX_SESSIONS = 2000
const time = (s) => String(s?.updatedAt || s?.createdAt || '')
const transient = (e) => Boolean(e?.streaming || (e?.kind === 'tool' && (e.status === 'running' || e.collab?.status === 'running')) ||
  ((e?.kind === 'permission' || e?.kind === 'question') && e.status === 'pending'))
const held = (s) => Boolean(s.watch || s.resume || s.queuedPrompts?.length)
const busy = (s) => Boolean(s.running || s.streaming || s.collabs?.some((r) => r.status === 'running'))

// The index is disposable. The JSON files remain authoritative, including after
// a crash between a detail rename and the index rename. Never authorize from it.
export class SessionRepository {
  constructor(dir, { sanitize, summarize, recover, maxDetails = 24, maxBytes = 24 * 1024 * 1024 }) {
    this.files = new SessionFiles(dir)
    Object.assign(this, { sanitize, summarize, recover, maxDetails, maxBytes })
    this.ids = []
    this.summaries = new Map()
    this.metadata = new Map()
    this.indexRows = new Map()
    // Callers can still hold a detail after an eviction. A weak reference lets
    // markDirty promote that exact object without retaining history in the heap.
    this.borrowed = new Map()
    this.details = new Map()
    this.digests = new Map()
    this.dirty = new Set()
    this.deleted = new Set()
    this.importReservations = new Set()
    this.staleSummaries = new Set()
    this.indexDirty = false
    this.fromIndex = false
    this.recovered = 0
    this.isActive = () => false
    this.removed = new WeakSet()
  }

  get pending() { return this.indexDirty || this.dirty.size > 0 || this.deleted.size > 0 }

  load(legacy, migrate) {
    const index = readJsonSafe(this.files.indexPath)
    const names = readdirSync(this.files.dir)
    const json = new Set(names.filter((n) => n.endsWith('.json') && n !== 'index.json').map((n) => n.slice(0, -5)))
    const logs = names.filter((n) => n.endsWith('.ndjson')).map((n) => n.slice(0, -7)).filter(validSessionId)
    if (!migrate && index.ok && this.tryIndex(index.data, json, logs)) return
    this.indexDirty = index.exists || json.size > 0 || migrate
    for (const id of json) {
      if (!validSessionId(id)) continue
      try {
        const stamp = this.files.stamp(id)
        const raw = readJsonSafe(this.files.path(id)).data
        if (raw?.id !== id) continue
        const s = this.sanitize(raw)
        this.metadata.set(id, { stamp, bytes: Number(stamp.split(':')[0]), held: held(s), transient: false,
          ...(s.suggestedReplies?.length ? { hasSuggestions: true } : {}) })
        if (s.entries.some(transient)) this.dirty.add(id)
        this.details.set(id, s)
      } catch { /* isolate unreadable or unsafe files */ }
    }
    for (const s of legacy) {
      if (!validSessionId(s.id)) continue
      if (!this.details.has(s.id) || time(s) > time(this.details.get(s.id))) {
        this.details.set(s.id, s)
        this.dirty.add(s.id)
      }
    }
    for (const id of logs) {
      if (this.details.has(id)) continue
      const s = this.recover(id, join(this.files.dir, `${id}.ndjson`))
      if (!s) continue
      this.details.set(id, s)
      this.dirty.add(id)
      this.recovered++
    }
    for (const [id, s] of this.details) {
      if (finishRunningCollabs(s, '协作因应用退出而中断')) this.dirty.add(id)
      for (const e of s.entries) {
        if (!transient(e)) continue
        if (e.status === 'pending' || e.status === 'running') e.status = 'cancelled'
        if (e.streaming) e.streaming = false
      }
      this.summaries.set(id, this.summarize(s))
      this.ids.push(id)
    }
    this.sort()
    this.trim()
  }

  tryIndex(data, json, logs) {
    if (data?.version !== INDEX_VERSION || !Array.isArray(data.sessions) || !Array.isArray(data.files) ||
        data.sessions.length !== json.size || data.files.length !== json.size || logs.some((id) => !json.has(id)) ||
        data.checksum !== digestJson(JSON.stringify([data.sessions, data.files]))) return false
    const rows = new Map(), meta = new Map(), active = new Map()
    try {
      for (const [i, s] of data.sessions.entries()) {
        const id = s?.id, file = data.files[i]
        if (!validSessionId(id) || !json.has(id) || rows.has(id) || !Number.isSafeInteger(s.entryCount) ||
            s.entryCount < 0 || s.pendingCount !== 0 || s.questionCount !== 0 || s.streaming || s.running ||
            file?.transient !== false || typeof file.held !== 'boolean' || file.stamp !== this.files.stamp(id) ||
            file.bytes !== Number(file.stamp.split(':')[0])) return false
        if (file.held) {
          const detail = this.sanitize(this.files.read(id, file.stamp))
          if (!held(detail) || busy(detail) || detail.entries.some(transient)) return false
          active.set(id, detail)
        }
        // Never let arbitrary index fields enter the public session list.
        const summary = this.summarize({ ...s, entries: [] })
        summary.entryCount = s.entryCount
        summary.failed = s.failed === true
        rows.set(id, summary)
        meta.set(id, file)
      }
      for (const session of active.values()) {
        for (const { id } of session.watch?.sessions || []) {
          if (rows.has(id) && !active.has(id)) active.set(id, this.sanitize(this.files.read(id, meta.get(id).stamp)))
        }
      }
    } catch { return false }
    this.summaries = rows
    this.metadata = meta
    this.details = active
    this.ids = [...rows.keys()]
    this.fromIndex = true
    return true
  }

  sort() {
    this.ids.sort((a, b) => time(this.summaries.get(b)).localeCompare(time(this.summaries.get(a))))
  }

  refresh() {
    for (const id of this.staleSummaries) this.summaries.set(id, this.summarize(this.details.get(id)))
    this.staleSummaries.clear()
  }

  list() {
    this.refresh()
    return this.ids.map((id) => {
      const row = this.summaries.get(id)
      return row.plan || row.remoteOrigin || row.activeCollab ? structuredClone(row) : { ...row }
    })
  }

  // Array compatibility for callers reading .length, [i], iteration or filter.
  // Accessing just the length must not open a single detail file.
  view() {
    const ids = this.ids.slice()
    const rows = new Array(ids.length)
    for (let i = 0; i < ids.length; i++) {
      Object.defineProperty(rows, i, { enumerable: true, configurable: true, get: () => this.get(ids[i]) })
    }
    return rows
  }

  get(id) {
    if (!this.summaries.has(id)) return null
    let s = this.details.get(id)
    const cold = !s
    if (!s) {
      // An async caller may still be editing an evicted object. Reuse it only
      // while its backing file is unchanged, just as for a fresh disk read.
      try {
        const { stamp } = this.metadata.get(id)
        s = this.borrowed.get(id)?.deref()
        if (s) {
          if (this.files.stamp(id) !== stamp) return null
        } else {
          s = this.sanitize(this.files.read(id, stamp))
        }
      } catch { return null }
    }
    this.borrowed.delete(id)
    this.details.delete(id)
    this.details.set(id, s)
    if (cold) this.trim()
    return s
  }

  forFileAccess(id) {
    const meta = this.metadata.get(id)
    if (meta && this.details.has(id)) {
      try { if (this.files.stamp(id) !== meta.stamp) return null } catch { return null }
    }
    return this.get(id)
  }

  // Only count ordinary history against the LRU budget. A run, watch or pending
  // prompt owns the exact object and must keep it even under memory pressure.
  pins() {
    const ids = new Set(this.dirty)
    for (const [id, s] of this.details) {
      if (this.isActive(id) || held(s) || busy(s) || this.metadata.get(id)?.transient) ids.add(id)
      for (const target of s.watch?.sessions || []) ids.add(target.id)
    }
    return ids
  }

  trim() {
    const pinned = this.pins()
    let bytes = 0, count = 0
    for (const id of [...this.details.keys()].reverse()) {
      if (pinned.has(id)) continue
      const size = this.metadata.get(id)?.bytes || 0
      if (count >= this.maxDetails || bytes + size > this.maxBytes) {
        this.borrowed.set(id, new WeakRef(this.details.get(id)))
        this.details.delete(id)
      } else {
        bytes += size
        count++
      }
    }
  }

  stats() {
    this.trim()
    let detailBytes = 0
    for (const id of this.details.keys()) detailBytes += this.metadata.get(id)?.bytes || 0
    return { residentDetails: this.details.size, detailBytes, dirtySessions: this.dirty.size }
  }

  markDirty(id) {
    if (!this.details.has(id)) {
      const borrowed = this.borrowed.get(id)?.deref()
      if (!borrowed || !this.summaries.has(id)) return false
      this.details.set(id, borrowed)
      this.borrowed.delete(id)
    }
    this.dirty.add(id)
    this.staleSummaries.add(id)
    this.digests.delete(id)
    return true
  }

  upsert(session, touch) {
    const { id } = session
    if (!validSessionId(id) || this.removed.has(session)) throw new Error('非法或已删除的会话')
    const existing = this.summaries.has(id)
    // A partial update to an evicted row must preserve the transcript.
    let target = this.details.get(id)
    if (!target) target = !existing || session === this.borrowed.get(id)?.deref() ? session : this.get(id)
    if (!target) throw new Error('无法读取待更新的会话')
    const previousTime = target.updatedAt
    this.borrowed.delete(id)
    if (target !== session) Object.assign(target, session)
    if (!Array.isArray(target.entries)) target.entries = []
    if (target.entries.length > 1000) target.entries.splice(0, target.entries.length - 1000)
    if (existing && touch) target.updatedAt = session.updatedAt || new Date().toISOString()
    else target.updatedAt ||= previousTime || target.createdAt || new Date().toISOString()
    if (!existing) this.ids.unshift(id)
    this.details.set(id, target)
    this.deleted.delete(id)
    this.markDirty(id)
    this.summaries.set(id, this.summarize(target))
    this.staleSummaries.delete(id)
    if (!existing || touch) this.sort()
    if (this.ids.length > MAX_SESSIONS) {
      const pins = this.pins()
      const eligible = (key) => !pins.has(key) && !this.summaries.get(key).pinned
      while (this.ids.length > MAX_SESSIONS) {
        const drop =
          this.ids.findLast((key) => eligible(key) && this.summaries.get(key).archived) ||
          this.ids.findLast((key) => eligible(key) && isScheduledSessionMeta(this.summaries.get(key))) ||
          this.ids.findLast(eligible)
        if (!drop) break
        this.stageDelete(drop)
      }
    }
    return target
  }

  stageDelete(id) {
    const position = this.ids.indexOf(id)
    if (position < 0) return null
    const summary = this.summaries.get(id)
    const detail = this.details.get(id) || this.borrowed.get(id)?.deref()
    this.borrowed.delete(id)
    const wasDirty = this.dirty.delete(id)
    this.staleSummaries.delete(id)
    this.ids.splice(position, 1)
    this.summaries.delete(id)
    this.details.delete(id)
    this.digests.delete(id)
    this.deleted.add(id)
    if (detail) this.removed.add(detail)
    return () => {
      this.deleted.delete(id)
      this.ids.splice(position, 0, id)
      this.summaries.set(id, summary)
      if (detail) {
        this.removed.delete(detail)
        this.details.set(id, detail)
      }
      if (wasDirty) this.markDirty(id)
      this.indexDirty = true
    }
  }

  // Reserve synchronously across concurrent imports. A normal session can
  // take the last slot while the file is prepared, so check again immediately
  // before the synchronous atomic rename. Imports never call evicting upsert.
  async importSessions(sessions, skips = { capacity: 0, duplicate: 0 }) {
    const reserved = []
    for (const input of sessions) {
      const { id } = input
      if (!validSessionId(id) || this.summaries.has(id) || this.importReservations.has(id)) skips.duplicate++
      else if (this.ids.length + this.importReservations.size >= MAX_SESSIONS) skips.capacity++
      else {
        this.importReservations.add(id)
        reserved.push(input)
      }
    }
    if (!reserved.length) return []
    try {
      return await withFileTransaction(checked(join(this.files.dir, '.import.lock')), async () => {
        // Keep new rows out of the live eviction pool until the last await.
        // Only summaries and stamps are needed here. Details load on demand.
        const pending = new Map()
        let indexed = false
        try {
          for (const input of reserved) {
            const { id } = input
            const path = checked(this.files.path(id))
            const session = redact(this.sanitize(input))
            const text = JSON.stringify(session)
            try {
              await writeFileAtomic(path, text, {
                shouldPublish: () => {
                  if (this.summaries.has(id) || info(path)) { skips.duplicate++; return false }
                  if (this.ids.length + pending.size >= MAX_SESSIONS) { skips.capacity++; return false }
                  return true
                },
              })
            } catch (err) {
              if (err.code === 'PUBLISH_ABORTED') continue
              throw err
            }
            pending.set(id, { summary: this.summarize(session), meta: {
              digest: digestJson(text), stamp: this.files.stamp(id),
              bytes: Buffer.byteLength(text), transient: false, held: false,
            } })
          }
          if (pending.size && !this.dirty.size && !this.deleted.size) {
            const path = checked(this.files.indexPath)
            const text = this.indexText(pending)
            try {
              await writeFileAtomic(path, text, { shouldPublish: () => !!checked(path) &&
                !this.dirty.size && !this.deleted.size && text === this.indexText(pending) })
              indexed = true
            } catch (err) {
              if (err.code !== 'PUBLISH_ABORTED') throw err
            }
          }
        } catch (error) {
          for (const [id, { meta }] of pending) this.discardImport(id, meta)
          throw error
        }
        const ids = []
        for (const [id, { summary, meta }] of pending) {
          if (this.summaries.has(id)) { skips.duplicate++; continue }
          if (this.ids.length >= MAX_SESSIONS) {
            this.discardImport(id, meta)
            skips.capacity++
            continue
          }
          this.ids.push(id)
          this.summaries.set(id, summary)
          this.metadata.set(id, meta)
          ids.push(id)
        }
        if (ids.length) {
          this.sort()
          this.indexDirty = !indexed
        }
        return ids
      })
    } finally {
      for (const { id } of reserved) this.importReservations.delete(id)
    }
  }

  // Only remove an unadmitted file created by this transaction.
  discardImport(id, meta) {
    if (this.summaries.has(id)) return
    checked(this.files.path(id))
    if (meta.stamp === this.files.stamp(id)) this.files.remove(id)
  }

  flush() {
    if (!this.pending) return
    for (const id of this.dirty) {
      const session = this.details.get(id)
      this.summaries.set(id, this.summarize(session))
      this.staleSummaries.delete(id)
      const clean = redact(this.sanitize(session))
      const text = JSON.stringify(clean)
      const file = this.files.write(id, text, this.metadata.get(id))
      this.metadata.set(id, { ...file, transient: busy(session) || clean.entries.some(transient), held: held(clean),
        ...(clean.suggestedReplies?.length ? { hasSuggestions: true } : {}) })
      this.indexRows.set(id, JSON.stringify(this.summarize(clean)))
    }
    writeTextAtomic(this.files.indexPath, this.indexText())
    // The event-log transaction can still roll back until this point.
    for (const id of this.deleted) {
      this.files.remove(id)
      this.metadata.delete(id)
      this.indexRows.delete(id)
    }
    this.dirty.clear()
    this.deleted.clear()
    this.indexDirty = false
    this.trim()
  }

  indexText(pending) {
    // Reuse untouched serialized rows. The atomic index replacement is still
    // proportional to the size of the index, independent of transcript sizes.
    const summary = id => pending?.get(id)?.summary ?? this.summaries.get(id)
    const ids = pending ? [...this.ids, ...pending.keys()].sort((a, b) => time(summary(b)).localeCompare(time(summary(a)))) : this.ids
    const rows = ids.map((id) => {
      if (pending?.has(id)) return JSON.stringify(redact(summary(id)))
      if (!this.indexRows.has(id)) this.indexRows.set(id, JSON.stringify(redact(this.summaries.get(id))))
      return this.indexRows.get(id)
    })
    const sessions = `[${rows.join(',')}]`
    const files = JSON.stringify(ids.map((id) => pending?.get(id)?.meta ?? this.metadata.get(id)))
    const checksum = digestJson(`[${sessions},${files}]`)
    return `{"version":${INDEX_VERSION},"sessions":${sessions},"files":${files},"checksum":"${checksum}"}`
  }

  readDigests(active = new Set()) {
    this.refresh()
    const result = []
    const page = prioritize(this.ids.map((id) => this.summaries.get(id)))
    const visible = new Set(page.map((s) => s.id))
    for (const id of this.digests.keys()) if (!visible.has(id)) this.digests.delete(id)
    for (const { id } of page) {
      const running = active.has(id)
      const resident = this.details.get(id)
      if (resident) result.push(projectSessionDigest(resident, running))
      else if (!running && this.digests.has(id)) result.push({ ...this.digests.get(id), pending: [] })
      else {
        try {
          const meta = this.metadata.get(id)
          const raw = this.files.read(id, meta.stamp)
          const digest = projectSessionDigest(raw, running, this.sanitize)
          if (!running && !digest.pending.length) {
            this.digests.set(id, { ...digest })
          }
          result.push(digest)
        } catch { /* never substitute index data for an unreadable detail */ }
      }
    }
    return result
  }
}
