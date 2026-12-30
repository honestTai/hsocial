import { rm } from 'node:fs/promises'
import { once } from 'node:events'

const stacks = new WeakMap()

// Node runs separate after hooks in registration order. Close dependent
// resources first, even if an earlier cleanup failed.
export function defer(t, cleanup) {
  if (!stacks.has(t)) {
    const stack = []
    stacks.set(t, stack)
    t.after(async () => {
      const errors = []
      while (stack.length) {
        try { await stack.pop()() } catch (error) { errors.push(error) }
      }
      if (errors.length) throw new AggregateError(errors, '测试资源清理失败', { cause: errors[0] })
    })
  }
  stacks.get(t).push(cleanup)
}

export function removeTemp(dir) {
  return rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

export function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close(err => err ? reject(err) : resolve())
    server.closeAllConnections?.()
  })
}

export function waitForChild(child) {
  if (!child || child.exitCode != null || child.signalCode != null) return Promise.resolve()
  return once(child, 'close', { signal: AbortSignal.timeout(10_000) })
}

export async function disposeManager(manager) {
  const children = [...(manager.workers?.values() || []), ...(manager.liveAcpConnections?.values() || [])]
  const pending = children.map(handle => waitForChild(handle.child))
  const server = manager.ui?.server || manager.server
  if (server?.listening) pending.push(once(server, 'close', { signal: AbortSignal.timeout(10_000) }))
  await Promise.all([...pending, manager.dispose()])
}
