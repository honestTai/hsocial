import { WebSocket, type WebSocketInit } from 'undici'
import { HsocialError } from './errors.js'
import { dispatcherFor, toNetworkError } from './http.js'
import { sleep } from './rand.js'
import type { HandlerContext } from './registry.js'

/** 标准 WebSocket 长连接封装：包装成异步迭代，支持断线自动重连。 */

export interface Socket {
  send(data: string | Uint8Array): Promise<void>
  close(): void
  /** 仅在收到对端关闭帧后有值。 */
  readonly closeCode?: number
  messages: AsyncIterable<string | Buffer>
}

export interface SocketOptions extends WebSocketInit {
  proxy?: string | null
  signal?: AbortSignal
}

/** 打开一个 WebSocket。消息按到达顺序进入 messages；连接关闭或 signal 中止时迭代结束，出错时抛出。 */
export async function openSocket(url: string, options: SocketOptions = {}): Promise<Socket> {
  const { signal, proxy, dispatcher, ...wsOptions } = options
  const queue: (string | Buffer)[] = []
  let wake: (() => void) | null = null
  let done = false
  let failure: unknown = null
  let closeCode: number | undefined
  const notify = () => {
    const w = wake
    wake = null
    w?.()
  }
  signal?.throwIfAborted()
  let ws: WebSocket
  try {
    const init: WebSocketInit = {
      ...wsOptions,
      dispatcher: dispatcher ?? dispatcherFor(proxy ?? null),
    }
    ws = new WebSocket(url, init)
    ws.binaryType = 'arraybuffer'
  } catch (err) {
    throw toNetworkError(err)
  }
  const handshake = AbortSignal.timeout(15_000)
  const connecting = signal ? AbortSignal.any([signal, handshake]) : handshake
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      ws.onopen = null
      ws.onclose = null
      ws.onerror = null
      connecting.removeEventListener('abort', cancel)
    }
    const fail = (message: string) => {
      cleanup()
      reject(new HsocialError('NETWORK', message))
      ws.close()
    }
    const cancel = () => fail(signal?.aborted ? 'WebSocket 连接已取消' : 'WebSocket 握手超时')
    ws.onopen = () => { cleanup(); resolve() }
    ws.onerror = () => fail('WebSocket 握手失败')
    ws.onclose = () => fail('WebSocket 在握手阶段关闭')
    connecting.addEventListener('abort', cancel, { once: true })
    if (connecting.aborted) cancel()
  })
  ws.onmessage = (e) => {
    const payload = e.data
    if (typeof payload === 'string') {
      queue.push(payload)
    } else if (payload instanceof ArrayBuffer) {
      queue.push(Buffer.from(payload))
    } else if (ArrayBuffer.isView(payload)) {
      queue.push(Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength))
    } else {
      queue.push(String(payload))
    }
    notify()
  }
  ws.onclose = (event) => {
    closeCode = event.code
    done = true
    notify()
  }
  ws.onerror = (e) => {
    failure = new Error(String((e as { message?: string }).message ?? 'WebSocket 出错'))
    done = true
    notify()
  }
  const onAbort = () => {
    ws.close()
    done = true
    notify()
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) onAbort()
  return {
    send: async (data) => {
      ws.send(data)
    },
    close: () => {
      signal?.removeEventListener('abort', onAbort)
      onAbort()
    },
    get closeCode() { return closeCode },
    messages: {
      async *[Symbol.asyncIterator]() {
        try {
          for (;;) {
            while (queue.length) yield queue.shift()!
            if (done) break
            await new Promise<void>((r) => (wake = r))
          }
          if (failure) throw failure
        } finally {
          signal?.removeEventListener('abort', onAbort)
          if (!done) ws.close()
        }
      },
    },
  }
}

/** 连续多少次 UPSTREAM 错误后不再重连。 */
const MAX_UPSTREAM_FAILURES = 5

/**
 * 断线自动重连：connect 每次返回一段事件流，流结束或出错后按指数退避重连，直到 signal 中止。
 * 重连解决不了的错误直接抛出：登录态失效、风控、参数错误等（NETWORK、UPSTREAM 以外的 HsocialError）；
 * UPSTREAM 连续 5 次且中间一条事件都没收到时也抛出。其余断线错误按指数退避重连。
 */
export async function* reconnecting<T>(ctx: HandlerContext, connect: (attempt: number) => AsyncIterable<T>, options: { maxDelay?: number } = {}): AsyncIterable<T> {
  let attempt = 0
  let upstreamFailures = 0
  while (!ctx.signal.aborted) {
    try {
      for await (const value of connect(attempt)) {
        attempt = 0
        upstreamFailures = 0
        yield value
      }
    } catch (err) {
      if (ctx.signal.aborted) return
      if (err instanceof HsocialError && err.code !== 'NETWORK') {
        if (err.code !== 'UPSTREAM' || ++upstreamFailures >= MAX_UPSTREAM_FAILURES) throw err
      }
      ctx.log.warn(`连接断开：${err instanceof Error ? err.message : String(err)}`)
    }
    if (ctx.signal.aborted) return
    attempt++
    const delay = Math.min(1000 * 2 ** (attempt - 1), options.maxDelay ?? 30_000)
    ctx.log.info(`${Math.round(delay / 1000)} 秒后重连（第 ${attempt} 次）`)
    await sleep(delay, ctx.signal)
  }
}
