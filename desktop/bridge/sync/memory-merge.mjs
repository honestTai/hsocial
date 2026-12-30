/** @import { MemoryData, Memory, Tomb, Snapshot } from './types.mjs' */
/** @typedef {{id:string, originHostId:string, text?:string, agentId?:string|null, updatedAt?:string, deletedAt?:string, recordedAt?:string}} Row */
import { compact, deletionProofs, retire, retiredAt } from './memory-history.mjs'
import { cleanText } from '../secret-guard.mjs'
import { compare, cutoff, safeId, timestamp } from './values.mjs'

export const MAX_ITEMS = 200, MAX_TEXT = 400
/** @param {unknown} text */
export const clean = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim()
/** @param {string} text */
export const sensitive = (text, raw = text) => cleanText(text) !== text || (raw !== text && cleanText(raw) !== raw) ||
  /(?=[A-Za-z0-9+/_=-]*\d)(?=[A-Za-z0-9+/_=-]*[A-Za-z])[A-Za-z0-9+/_=-]{36,}/.test(text)

/** @param {Memory} row @param {string} hostId */
function item(row, hostId) {
  if (row?.projectId !== null || !safeId(row.id) || typeof row.text !== 'string' || row.text.length > 4096) return
  const text = clean(row.text), at = timestamp(row.updatedAt ?? row.at)
  const originHostId = row.originHostId === 'local' ? hostId : row.originHostId ?? hostId
  if (!text || text.length > MAX_TEXT || sensitive(text, row.text) || !at || !safeId(originHostId)) return
  return { id: row.id, text, projectId: null, agentId: safeId(row.agentId) ? row.agentId : null, at, updatedAt: at, originHostId }
}

/** @param {Row} a @param {Row} b */
const order = (a, b) => compare(a.updatedAt ?? a.deletedAt ?? '', b.updatedAt ?? b.deletedAt ?? '') ||
  compare(a.originHostId, b.originHostId) || compare(a.id, b.id) ||
  compare(!!a.deletedAt, !!b.deletedAt) || compare(a.text ?? '', b.text ?? '') || compare(a.agentId ?? '', b.agentId ?? '')
/** @param {Row} a @param {Row} b */
const newest = (a, b) => order(b, a)

/** @param {MemoryData} data @param {string} hostId @param {string[]} [ids] */
export function snapshot(data, hostId, ids = []) {
  const retired = deletionProofs(data, ids)
  return {
    items: data.items.map(x => item(x, hostId)).filter(row => row !== undefined).sort(newest),
    ...(data.tombstoneFloorAt && { tombstoneFloorAt: data.tombstoneFloorAt }),
    ...(retired.length && { retired }),
    tombstones: data.tombstones.map(({ id, deletedAt, recordedAt, originHostId }) =>
      ({ id, deletedAt, ...(recordedAt && { recordedAt }), originHostId: originHostId === 'local' ? hostId : originHostId })),
  }
}

// Keep project records and unrecognised legacy rows out of the remote key space.
// Suppress losing duplicate IDs too, so deleting the winner cannot revive a copy.
/** @param {MemoryData} data @param {Memory[]} items @param {Tomb[]} tombstones @param {string} hostId @param {string} remoteHostId @param {Partial<Snapshot>} [history] */
export function mergeMemory(data, items, tombstones, hostId, remoteHostId, history = {}) {
  const live = new Map(), blocked = new Set(), original = new Map()
  for (const row of data.items) {
    const local = item(row, hostId)
    if (!local) blocked.add(row.id)
    else { live.set(row.id, local); original.set(row.id, local) }
  }
  const before = new Map([...original, ...data.tombstones.map(t => /** @type {[string, Tomb]} */ ([t.id, t]))])
  const floor = timestamp(history.tombstoneFloorAt)
  if (floor) {
    for (const proof of history.retired ?? []) {
      const version = timestamp(proof?.deletedAt)
      if (safeId(proof?.id) && version && !blocked.has(proof.id)) {
        retire(data, proof.id, version, floor)
      }
    }
    if (!data.tombstoneFloorAt || data.tombstoneFloorAt < floor) data.tombstoneFloorAt = floor
  }
  for (const [id, row] of live) if ((retiredAt(data, id) ?? '') >= row.updatedAt) live.delete(id)
  /** @param {Row|undefined} row */
  const offer = row => {
    if (!row || blocked.has(row.id)) return
    if ((retiredAt(data, row.id) ?? '') >= (row.updatedAt ?? row.deletedAt ?? '')) return
    const prior = live.get(row.id)
    if (!prior || order(row, prior) > 0 || (order(row, prior) === 0 && (row.recordedAt ?? '') > (prior.recordedAt ?? ''))) live.set(row.id, row)
  }
  for (const row of items) offer(item(row, remoteHostId))
  for (const t of [...data.tombstones, ...tombstones]) {
    if (!safeId(t?.id) || t.projectId != null) continue
    const deletedAt = timestamp(t.deletedAt), originHostId = t.originHostId === 'local' ? hostId : t.originHostId ?? remoteHostId
    const recordedAt = timestamp(t.recordedAt)
    if (safeId(originHostId) && deletedAt && Date.parse(recordedAt ?? deletedAt) >= cutoff()) {
      offer({ id: t.id, deletedAt, originHostId, ...(recordedAt && { recordedAt }) })
    }
  }
  const seen = new Set(), winners = new Map(), removed = []
  for (const row of [...live.values()].sort(newest)) {
    if (row.deletedAt) removed.push(row)
    else if (seen.has(row.text)) removed.push({ id: row.id, deletedAt: row.updatedAt, recordedAt: new Date().toISOString(), originHostId: row.originHostId })
    else { winners.set(row.id, row); seen.add(row.text) }
  }
  const kept = [], replacements = new Set()
  for (const row of data.items) {
    if (blocked.has(row.id)) kept.push(row)
    else if (winners.has(row.id)) {
      const next = winners.get(row.id)
      kept.push(order(next, original.get(row.id)) === 0 ? row : next)
    } else if (live.get(row.id)?.text) replacements.add(live.get(row.id).text)
  }
  // At capacity, a duplicate with a newer ID must reserve the slot freed by
  // its predecessor before any unrelated new memory can take that slot.
  const additions = [...winners.values()].filter(x => !original.has(x.id))
    .sort((a, b) => Number(replacements.has(b.text)) - Number(replacements.has(a.text)))
  const available = Math.max(0, MAX_ITEMS - kept.length)
  data.items = [...additions.slice(0, available), ...kept]
  compact(data, removed)
  const after = new Map([...data.items.map(x => item(x, hostId)).filter(row => row !== undefined), ...data.tombstones].map(x => [x.id, x]))
  const changed = [...after].filter(([id, row]) => !blocked.has(id) &&
    (!before.has(id) || order(before.get(id), row) !== 0))
  return { count: changed.length + [...original.keys()].filter(id => !after.has(id)).length, overflow: additions.length > available }
}
