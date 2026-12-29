import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { createStreamDecoder } from './stream-frames.ts'
import type { BridgePushEvent } from '../types'

export type BridgeEventHandler = (event: BridgePushEvent) => void
export type BridgeEventErrorHandler = () => void

export interface BridgeTransportHandle {
  close: () => void
}

export type BridgeTransportFactory = (callbacks: {
  onEvent: (event: BridgePushEvent) => void
  onError: () => void
}) => BridgeTransportHandle

interface Subscriber {
  channels: ReadonlySet<string> | null
  handler: BridgeEventHandler
  onError?: BridgeEventErrorHandler
}

export interface BridgeEventHub {
  subscribe: (handler: BridgeEventHandler, onError?: BridgeEventErrorHandler) => () => void
  subscribeChannels: (
    channels: readonly string[],
    handler: BridgeEventHandler,
    onError?: BridgeEventErrorHandler,
  ) => () => void
  getSubscriberCount: () => number
  isConnected: () => boolean
  dispose: () => void
}

/**
 * Shared single-connection Bridge event hub.
 * Keeps at most one underlying Tauri event listener or SSE EventSource per WebView,
 * parses each incoming Web message once, isolates per-handler errors, and supports
 * channel-filtered subscriptions with safe reference counting (including React StrictMode).
 */
export function createBridgeEventHub(createTransport: BridgeTransportFactory): BridgeEventHub {
  const subscribers = new Set<Subscriber>()
  let transport: BridgeTransportHandle | null = null

  const dispatchEvent = (event: BridgePushEvent) => {
    const channel = typeof event?.channel === 'string' ? event.channel : ''
    for (const sub of [...subscribers]) {
      if (sub.channels && !sub.channels.has(channel)) continue
      try {
        sub.handler(event)
      } catch (err) {
        console.error('[bridge-events] subscriber handler failed:', err)
      }
    }
  }

  const dispatchError = () => {
    for (const sub of [...subscribers]) {
      if (!sub.onError) continue
      try {
        sub.onError()
      } catch (err) {
        console.error('[bridge-events] subscriber error handler failed:', err)
      }
    }
  }

  const ensureConnected = () => {
    if (transport || subscribers.size === 0) return
    transport = createTransport({
      onEvent: dispatchEvent,
      onError: dispatchError,
    })
  }

  const maybeDisconnect = () => {
    if (subscribers.size > 0 || !transport) return
    const handle = transport
    transport = null
    try {
      handle.close()
    } catch {}
  }

  const addSubscriber = (
    channels: ReadonlySet<string> | null,
    handler: BridgeEventHandler,
    onError?: BridgeEventErrorHandler,
  ): (() => void) => {
    const sub: Subscriber = { channels, handler, onError }
    subscribers.add(sub)
    ensureConnected()
    let active = true
    return () => {
      if (!active) return
      active = false
      subscribers.delete(sub)
      maybeDisconnect()
    }
  }

  return {
    subscribe: (handler, onError) => addSubscriber(null, handler, onError),
    subscribeChannels: (channels, handler, onError) =>
      addSubscriber(new Set(channels), handler, onError),
    getSubscriberCount: () => subscribers.size,
    isConnected: () => transport !== null,
    dispose: () => {
      subscribers.clear()
      maybeDisconnect()
    },
  }
}

export function createDefaultBridgeTransport(isTauriRuntime: () => boolean): BridgeTransportFactory {
  return ({ onEvent, onError }) => {
    if (isTauriRuntime()) {
      let active = true
      let unlisten: (() => void) | null = null
      const subscribeFrames = (sessionId?: string) => invoke('bridge_rpc', {
        method: 'bridge.streamFramesV1', params: { sessionId },
        requestId: crypto.getRandomValues(new Uint32Array(4)).join('-'),
      })
      const pending = new Set<string>()
      const decode = createStreamDecoder((sessionId) => {
        if (pending.has(sessionId)) return
        pending.add(sessionId)
        void subscribeFrames(sessionId).catch(() => { if (active) onError() })
          .finally(() => pending.delete(sessionId))
      })
      void listen<BridgePushEvent | { channel: 'bridge:exit' }>('hsocial:event', (ev) => {
        if (!active) return
        if (ev.payload?.channel === 'bridge:exit') onError()
        else if (ev.payload) {
          const event = decode(ev.payload)
          if (event) onEvent(event)
        }
      })
        .then((fn) => {
          if (!active) return fn()
          unlisten = fn
          // Old bridges do not support the optional compact wire format.
          void subscribeFrames().catch(() => {})
        })
        .catch(() => {
          if (active) onError()
        })
      return {
        close: () => {
          active = false
          const fn = unlisten
          unlisten = null
          void Promise.resolve(fn?.()).catch(() => console.warn('取消事件订阅失败'))
        },
      }
    }

    const es = new EventSource('/api/events')
    es.onerror = () => {
      // Allow EventSource native auto-reconnect without permanently closing
      onError()
    }
    es.onmessage = (e) => {
      try {
        const parsed = JSON.parse(e.data) as BridgePushEvent
        onEvent(parsed)
      } catch {}
    }
    return {
      close: () => es.close(),
    }
  }
}
