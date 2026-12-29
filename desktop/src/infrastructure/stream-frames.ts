import type { AcpSessionPushEvent, BridgePushEvent } from '../types'

type Base = { id: string; entries: AcpSessionPushEvent['session']['entries'] }
type WireEvent = BridgePushEvent & { streamBase?: string; streamPrefix?: number }

// Recover the regular session snapshot before any subscriber sees it. The
// immutable prefix shares entry references with React's current session.
export function createStreamDecoder(resync: (sessionId: string) => void) {
  const bases = new Map<string, Base>()
  return (event: WireEvent): BridgePushEvent | null => {
    if (event.channel === 'acp:session:deleted') bases.delete(event.sessionId)
    if (event.channel !== 'acp:session') return event
    const { streamBase, streamPrefix, ...snapshot } = event
    const { sessionId, session } = snapshot
    if (!streamBase) {
      bases.delete(sessionId)
      return event
    }
    if (streamPrefix === 0) {
      bases.delete(sessionId)
      if (bases.size >= 4) bases.delete(bases.keys().next().value!)
      bases.set(sessionId, { id: streamBase, entries: session.entries })
      return snapshot
    }
    const base = bases.get(sessionId)
    if (base?.id !== streamBase || !streamPrefix || streamPrefix > base.entries.length) {
      resync(sessionId)
      return null
    }
    const entries = base.entries.slice(0, streamPrefix).concat(session.entries)
    return { ...snapshot, session: { ...session, entries } }
  }
}
