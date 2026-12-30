/** @import { MemoryData, Tomb } from './types.mjs' */
import { createHash } from 'node:crypto'
import { compare, cutoff, safeId, timestamp } from './values.mjs'

// A time watermark alone cannot distinguish a deleted ID from an unrelated
// offline creation. Retain only the ID fingerprint and highest deleted version
// past the history window. Never transfer the ledger or infer deletion by age.
/** @param {string} id */
const fingerprint = id => createHash('sha256').update(id).digest('base64url')
/** @param {Tomb} t */
const recorded = t => t.recordedAt ?? t.deletedAt

/** @param {MemoryData} data @param {string} id */
export function retiredAt(data, id) {
  return data.retired?.[fingerprint(id)]
}

/** @param {MemoryData} data @param {string} id @param {string} version @param {string} at */
export function retire(data, id, version, at) {
  const retired = data.retired ??= {}
  const key = fingerprint(id)
  if (!retired[key] || version > retired[key]) retired[key] = version
  if (!data.tombstoneFloorAt || data.tombstoneFloorAt < at) data.tombstoneFloorAt = at
}

/** @param {MemoryData} data @param {Tomb[]} rows */
export function compact(data, rows) {
  const min = cutoff()
  const keep = []
  rows = rows.filter(t => safeId(t?.id) && safeId(t.originHostId) && timestamp(t.deletedAt))
    .sort((a, b) => compare(recorded(b), recorded(a)) || compare(b.deletedAt, a.deletedAt) || compare(b.id, a.id))
  for (const t of rows) {
    if (keep.length < 400 && Date.parse(recorded(t)) >= min) keep.push(t)
    else retire(data, t.id, t.deletedAt, recorded(t))
  }
  data.tombstones = keep
  return data
}

// A full reconciliation carries exact negative answers only for the other
// side's live inventory, including replay by a previously up-to-date peer.
/** @param {MemoryData} data @param {string[]} ids */
export function deletionProofs(data, ids) {
  const proofs = []
  for (const id of new Set(ids)) {
    if (!safeId(id)) continue
    const deletedAt = retiredAt(data, id)
    if (deletedAt) proofs.push({ id, deletedAt })
  }
  return proofs.sort((a, b) => compare(a.id, b.id))
}
