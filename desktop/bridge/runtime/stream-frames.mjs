import { randomUUID } from 'node:crypto'
import { projectionVersions } from '../sessions/projection.mjs'
import { isStreamSnapshot, markStreamSnapshot } from './outbound-queue.mjs'

// Only the local desktop opts in. Keep version numbers, never a second copy
// of history. Every tail applies to the same non-replaceable full frame, so
// dropping or coalescing intermediate tails is safe.
export function createStreamEncoder() {
  const bases = new Map()
  function encode(event) {
    const { channel, sessionId } = event
    if (channel !== 'acp:session' && channel !== 'acp:session:deleted') return event
    const entries = event.session?.entries
    const versions = isStreamSnapshot(event) && projectionVersions(entries)
    if (!versions || versions.length < 8) {
      bases.delete(sessionId)
      return event
    }

    const base = bases.get(sessionId)
    // After one over-budget frame, use ordinary coalescing for the rest
    // of this stream instead of trying to establish a base on every chunk.
    if (base === null) return event
    if (base) {
      let prefix = 0
      while (prefix < versions.length && versions[prefix] === base.versions[prefix]) prefix++
      if (prefix >= 8 && versions.length - prefix < 64) {
        return markStreamSnapshot({
          ...event, streamBase: base.id, streamPrefix: prefix,
          session: { ...event.session, entries: entries.slice(prefix) },
        })
      }
    } else if (bases.size >= 4) return event

    const id = randomUUID()
    bases.set(sessionId, { id, versions })
    // A new object without the stream marker is a barrier in the outbound queue.
    return { ...event, streamBase: id, streamPrefix: 0 }
  }
  encode.skip = (sessionId) => bases.set(sessionId, null)
  return encode
}
