// Only the host's throttled snapshots are replaceable. The marker stays out of
// the wire format. In particular a completed turn can still have running=true
// if the next turn is already queued.
const streaming = new WeakSet()
export const isStreamSnapshot = (event) => streaming.has(event)
export function markStreamSnapshot(event) {
  if (event.channel === 'acp:session' && event.running === true && event.sessionId &&
      !event.session?.entries?.some((e) => (e.kind === 'permission' || e.kind === 'question') && e.status === 'pending')) {
    streaming.add(event)
  }
  return event
}

// Each destination has one in-flight write. Controls close the current set of
// replaceable frames. A replacement moves to the tail, keeping retained frames
// in production order, and shares the original completion promise.
export function createOutboundQueue(send, encode = (value) => value) {
  const pending = new Set()
  const replaceable = new Map()
  let draining = null
  let closed = false

  async function drain() {
    while (pending.size) {
      const item = pending.values().next().value
      pending.delete(item)
      if (item.id && replaceable.get(item.id) === item) replaceable.delete(item.id)
      try {
        await send(item.id ? encode(item.value) : item.value)
        item.resolve()
      } catch (err) {
        item.reject(err)
      }
    }
    draining = null
  }

  function enqueue(value) {
    if (closed) return Promise.resolve()
    const id = streaming.has(value) ? value.sessionId : null
    if (!id) replaceable.clear()
    const existing = id && replaceable.get(id)
    if (existing) {
      pending.delete(existing)
      existing.value = value
      pending.add(existing)
      return existing.promise
    }
    // Capture mutable RPC results synchronously, delay expensive serialization
    // only for self-contained stream snapshots which may never reach the wire.
    const item = { id, value: id ? value : encode(value) }
    item.promise = new Promise((resolve, reject) => { Object.assign(item, { resolve, reject }) })
    pending.add(item)
    if (id) replaceable.set(id, item)
    draining ??= Promise.resolve().then(drain)
    return item.promise
  }

  return {
    enqueue,
    flush: () => draining || Promise.resolve(),
    close() {
      closed = true
      for (const item of pending) item.resolve()
      pending.clear()
      replaceable.clear()
    },
  }
}
