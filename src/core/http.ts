import { AsyncLocalStorage } from 'node:async_hooks'
import { TextDecoder } from 'node:util'
import {
  Agent,
  type BodyInit,
  type Dispatcher,
  EnvHttpProxyAgent,
  errors as undiciErrors,
  fetch as undiciFetch,
  FormData as UndiciFormData,
  ProxyAgent,
  Socks5ProxyAgent,
} from 'undici'
import type { CookieJar } from './cookies.js'
import { HsocialError } from './errors.js'
import { beforeHttpRequest, checkHttpStatus, runWithAccountHttpSlot } from './guard.js'
import type { Logger } from './log.js'
import { jsonDumps, jsonLoads, type PairsInit, parseQsl, pyStr, requoteUri, toPairs, urlencode } from './py.js'

// 代理遵循「显式配置优先，未配置时跟随环境代理（HTTP(S)_PROXY / NO_PROXY），否则直连」。

export type HeaderPairs = [string, string][]
export type HeaderInit = HeaderPairs | Record<string, string | null | undefined>

export interface MultipartPart {
  name: string
  /** 字符串或字节。 */
  data: string | Uint8Array
  filename?: string
  contentType?: string
}

export interface HttpRequest {
  method?: string
  url: string
  /** 追加到 URL 上的查询参数。 */
  query?: PairsInit
  /** 请求头。值为 null / undefined 的项跳过。 */
  headers?: HeaderInit
  /** application/x-www-form-urlencoded 表单。 */
  form?: PairsInit
  /** JSON 请求体（紧凑序列化）。 */
  json?: unknown
  body?: string | Uint8Array
  multipart?: MultipartPart[]
  /** 默认从 cookie 罐取；传对象则只发这些；false 不发 cookie。 */
  cookies?: Record<string, string> | false
  redirect?: 'follow' | 'manual'
  /** 秒，默认用客户端的超时。 */
  timeout?: number
}

/** 实际要发出的规范化请求对象。 */
export interface PreparedRequest {
  method: string
  url: string
  /** 显式请求头，不含 cookie。 */
  headers: HeaderPairs
  cookies: [string, string][]
  body: string | Uint8Array | null
  multipart: MultipartPart[] | null
}

export interface HttpResponse {
  readonly status: number
  readonly ok: boolean
  readonly url: string
  readonly headers: { get(name: string): string | null; getSetCookie(): string[] }
  text(): Promise<string>
  json<T = unknown>(): Promise<T>
  arrayBuffer(): Promise<ArrayBuffer>
  clone(): HttpResponse
  readonly body?: ReadableStream<Uint8Array> | null
}

export interface ClientOptions {
  proxy?: string | null
  /** 秒。 */
  timeout?: number
  jar?: CookieJar
  log?: Logger
}

type Sender = (prepared: PreparedRequest, options: SendOptions) => Promise<HttpResponse>

interface SendOptions {
  proxy: string | null
  timeout: number
  redirect: 'follow' | 'manual'
  signal?: AbortSignal
}

const requestSignal = new AsyncLocalStorage<AbortSignal>()

export function withHttpSignal<T>(signal: AbortSignal, operation: () => T): T {
  return requestSignal.run(signal, operation)
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308])

const dispatchers = new Map<string, Dispatcher>()

function createExplicitProxyDispatcher(proxy: string): Dispatcher {
  let parsed: URL
  try {
    parsed = new URL(proxy)
  } catch {
    throw new HsocialError('NETWORK', `代理地址无效：${proxy}`, {
      hint: '检查代理：hsocial config get proxy',
      detail: { kind: 'proxy' },
    })
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    return new ProxyAgent({ uri: proxy })
  }
  if (parsed.protocol === 'socks5:' || parsed.protocol === 'socks5h:' || parsed.protocol === 'socks:') {
    const normalized = new URL(proxy)
    if (normalized.protocol === 'socks5h:') normalized.protocol = 'socks5:'
    return new Socks5ProxyAgent(normalized)
  }
  throw new HsocialError('NETWORK', `标准 HTTP 客户端不支持该代理协议：${parsed.protocol}`, {
    hint: '请使用 http://、https:// 或 socks5:// 代理',
    detail: { kind: 'proxy' },
  })
}

function envProxySignature(): string {
  const httpProxy = process.env.http_proxy ?? process.env.HTTP_PROXY ?? ''
  const httpsProxy = process.env.https_proxy ?? process.env.HTTPS_PROXY ?? ''
  const noProxy = process.env.no_proxy ?? process.env.NO_PROXY ?? ''
  return `${httpProxy}|${httpsProxy}|${noProxy}`
}

/** 按显式代理或环境代理创建/复用 undici Dispatcher。 */
export function dispatcherFor(proxy: string | null): Dispatcher {
  const envSig = proxy ? '' : envProxySignature()
  const key = `${proxy ?? ''}|${envSig}`
  let dispatcher = dispatchers.get(key)
  if (!dispatcher) {
    if (proxy) {
      dispatcher = createExplicitProxyDispatcher(proxy)
    } else {
      const envHttp = process.env.http_proxy ?? process.env.HTTP_PROXY ?? ''
      const envHttps = process.env.https_proxy ?? process.env.HTTPS_PROXY ?? ''
      const socksCandidate = [envHttps, envHttp].find((u) => /^socks5h?:\/\/|^socks:\/\//i.test(u))
      if (socksCandidate) {
        dispatcher = createExplicitProxyDispatcher(socksCandidate)
      } else if (envHttp || envHttps) {
        dispatcher = new EnvHttpProxyAgent()
      } else {
        dispatcher = new Agent()
      }
    }
    dispatchers.set(key, dispatcher)
  }
  return dispatcher
}

const standardSender: Sender = async (p, o) => {
  const headers: HeaderPairs = [...p.headers]
  if (p.cookies.length) headers.push(['cookie', p.cookies.map(([k, v]) => `${k}=${v}`).join('; ')])
  let body: BodyInit | undefined
  if (p.multipart) {
    const form = new UndiciFormData()
    for (const part of p.multipart) {
      if (part.filename != null || typeof part.data !== 'string') {
        const data = typeof part.data === 'string' ? Buffer.from(part.data) : new Uint8Array(part.data)
        form.append(part.name, new Blob([data], { type: part.contentType ?? 'application/octet-stream' }), part.filename ?? part.name)
      } else form.append(part.name, part.data)
    }
    body = form
  } else if (p.body != null) body = p.body as BodyInit
  const timeoutSignal = AbortSignal.timeout(Math.max(1, Math.round(o.timeout * 1000)))
  const signal = o.signal ? AbortSignal.any([o.signal, timeoutSignal]) : timeoutSignal
  return undiciFetch(p.url, {
    method: p.method,
    headers,
    body,
    dispatcher: dispatcherFor(o.proxy),
    signal,
    redirect: o.redirect,
  }) as unknown as HttpResponse
}

let sender: Sender = standardSender

export function isMockSenderActive(): boolean {
  return sender !== standardSender
}

/** 替换真正发请求的函数，返回恢复函数。只给测试用。 */
export function mockSender(fn: (prepared: PreparedRequest) => Promise<HttpResponse> | HttpResponse): () => void {
  const prev = sender
  sender = async (p) => fn(p)
  return () => {
    sender = prev
  }
}

/** 关闭所有连接池，让进程可以退出。 */
export async function closeTransports(): Promise<void> {
  const all = [...dispatchers.values()]
  dispatchers.clear()
  await Promise.allSettled(all.map((d) => d.close()))
}

function headerPairs(init: HeaderInit | undefined): HeaderPairs {
  if (!init) return []
  const pairs = Array.isArray(init) ? init : Object.entries(init)
  return pairs.filter((p): p is [string, string] => p[1] != null)
}

function hasHeader(headers: HeaderPairs, name: string): boolean {
  const n = name.toLowerCase()
  return headers.some(([k]) => k.toLowerCase() === n)
}

/**
 * 合并并规范化 URL 查询参数：已有同名参数且新旧都只出现一次时就地替换，否则追加；
 * 布尔值写成 true / false；整体经 `urlencode` 与 `requoteUri` 规范化。
 */
export function buildUrl(url: string, query?: PairsInit): string {
  const pairs = toPairs(query)
  if (!pairs.length) return requoteUri(url)
  const hashAt = url.indexOf('#')
  const fragment = hashAt < 0 ? '' : url.slice(hashAt)
  const base = hashAt < 0 ? url : url.slice(0, hashAt)
  const qAt = base.indexOf('?')
  const path = qAt < 0 ? base : base.slice(0, qAt)
  let args: [string, string][] = qAt < 0 ? [] : parseQsl(base.slice(qAt + 1))
  const count = (list: [string, unknown][], key: string) => list.filter(([k]) => k === key).length
  for (const [key, raw] of pairs) {
    const value = typeof raw === 'boolean' ? String(raw) : pyStr(raw)
    if (count(args, key) === 1 && count(pairs, key) === 1) args = args.map((a) => (a[0] === key ? [key, value] : a))
    else args.push([key, value])
  }
  const query2 = urlencode(args)
  return requoteUri(`${path}${query2 ? '?' + query2 : ''}${fragment}`)
}

export class HttpClient {
  readonly jar: CookieJar | null
  private readonly options: ClientOptions

  constructor(options: ClientOptions = {}) {
    this.options = options
    this.jar = options.jar ?? null
  }

  /** 组装请求（不发送）。 */
  prepare(req: HttpRequest): PreparedRequest {
    const method = (req.method ?? 'GET').toUpperCase()
    const url = buildUrl(req.url, req.query)
    const headers = headerPairs(req.headers)
    let body: string | Uint8Array | null = null
    if (req.json !== undefined) {
      body = jsonDumps(req.json, { separators: [',', ':'] })
      if (!hasHeader(headers, 'content-type')) headers.push(['Content-Type', 'application/json'])
    } else if (req.form !== undefined) {
      body = urlencode(req.form)
      if (method !== 'POST' && !hasHeader(headers, 'content-type')) headers.push(['Content-Type', 'application/x-www-form-urlencoded'])
    } else if (req.body !== undefined) {
      body = req.body
      if (body.length && !hasHeader(headers, 'content-type')) headers.push(['Content-Type', 'application/octet-stream'])
    }

    // 显式给出的 cookie 头原样保留；否则从 cookie 罐取
    let cookies: [string, string][] = []
    const explicit = headers.findIndex(([k]) => k.toLowerCase() === 'cookie')
    if (explicit >= 0) {
      cookies = headers
        .filter(([k]) => k.toLowerCase() === 'cookie')
        .flatMap(([, v]) => v.split(';'))
        .map((c) => c.trim())
        .filter(Boolean)
        .map((c) => {
          const i = c.indexOf('=')
          return (i < 0 ? [c, ''] : [c.slice(0, i), c.slice(i + 1)]) as [string, string]
        })
      for (let i = headers.length - 1; i >= 0; i--) if (headers[i]![0].toLowerCase() === 'cookie') headers.splice(i, 1)
    } else if (req.cookies !== false) {
      if (req.cookies) cookies = Object.entries(req.cookies)
      else if (this.jar) {
        const list = this.jar.forUrl(url)
        const seen = new Set<string>()
        for (const c of list) if (!seen.has(c.name)) (seen.add(c.name), cookies.push([c.name, c.value]))
      }
    }
    return { method, url, headers, cookies, body, multipart: req.multipart ?? null }
  }

  /**
   * 发送请求。Set-Cookie 自动写回 cookie 罐；网络错误映射成 NETWORK。
   * 跳转由这里逐跳跟随（最多 10 跳），这样中间跳转设置的 cookie 也会收进 cookie 罐，
   * 后续跳转按 cookie 罐重新取 cookie。
   */
  async request(req: HttpRequest): Promise<HttpResponse> {
    const follow = (req.redirect ?? 'follow') === 'follow'
    let current = req
    for (let hop = 0; ; hop++) {
      const { res, url } = await this.send(current)
      const location = res.headers.get('location')
      if (!follow || !location || !REDIRECT_STATUS.has(res.status) || hop >= 10) return res
      const nextUrl = new URL(location, url).toString()
      const crossOrigin = new URL(nextUrl).origin !== new URL(url).origin
      const method = (current.method ?? 'GET').toUpperCase()
      const toGet = res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')
      let nextHeaders = headerPairs(current.headers)
      if (crossOrigin) {
        const preservesBody = !toGet && (current.form !== undefined || current.json !== undefined || current.body !== undefined || current.multipart !== undefined)
        if (preservesBody) {
          throw new HsocialError('UPSTREAM', '已拒绝向其他来源重发请求正文')
        }
        const safeHeaders = new Set(['accept', 'accept-language', 'range', 'user-agent'])
        nextHeaders = nextHeaders.filter(([key]) => safeHeaders.has(key.toLowerCase()))
      }
      current = {
        ...current,
        url: nextUrl,
        query: undefined,
        headers: nextHeaders,
        ...(crossOrigin ? { cookies: false } : {}),
      }
      if (toGet) {
        const { form: _f, json: _j, body: _b, multipart: _m, ...rest } = current
        current = { ...rest, method: 'GET', headers: headerPairs(rest.headers).filter(([k]) => k.toLowerCase() !== 'content-type') }
      }
    }
  }

  private async send(req: HttpRequest): Promise<{ res: HttpResponse; url: string }> {
    const prepared = this.prepare(req)
    const o = this.options
    const sendOptions: SendOptions = {
      proxy: o.proxy ?? null,
      timeout: req.timeout ?? o.timeout ?? 30,
      redirect: 'manual',
      signal: requestSignal.getStore(),
    }
    if (req.form !== undefined && prepared.method === 'POST' && !hasHeader(prepared.headers, 'content-type')) {
      prepared.headers.push(['Content-Type', 'application/x-www-form-urlencoded'])
    }
    const isMock = isMockSenderActive()
    return runWithAccountHttpSlot(isMock, async () => {
      await beforeHttpRequest(isMock)
      o.log?.debug(`${prepared.method} 请求`)
      let res: HttpResponse
      try {
        sendOptions.signal?.throwIfAborted()
        res = decodeByCharset(await sender(prepared, sendOptions))
      } catch (err) {
        throw toNetworkError(err)
      }
      let retryAfterBodySec: number | null = null
      if (res.status === 429 && !res.headers.get('retry-after')) {
        try {
          const ct = res.headers.get('content-type') ?? ''
          if (/json/i.test(ct)) {
            const parsed = await res.clone().json<{ parameters?: { retry_after?: number }; retry_after?: number }>()
            const sec = Number(parsed?.parameters?.retry_after ?? parsed?.retry_after)
            if (Number.isFinite(sec) && sec > 0) retryAfterBodySec = Math.ceil(sec)
          }
        } catch {}
      }
      await checkHttpStatus(res.status, res.headers, retryAfterBodySec)
      this.jar?.applySetCookie(prepared.url, res.headers.getSetCookie())
      o.log?.debug(`HTTP ${res.status}`)
      return { res, url: prepared.url }
    })
  }

  async text(req: HttpRequest): Promise<string> {
    return (await this.request(req)).text()
  }

  /** 请求并解析 JSON；不是 JSON 时报 UPSTREAM（HTTP 状态码放在 detail 里）。 */
  async json<T = any>(req: HttpRequest): Promise<T> {
    const res = await this.request(req)
    return parseJson<T>(res)
  }

  async bytes(req: HttpRequest): Promise<Uint8Array> {
    const res = await this.request(req)
    return new Uint8Array(await res.arrayBuffer())
  }
}

const CHARSET = /charset\s*=\s*["']?([\w-]+)/i

/**
 * 响应头声明了 UTF-8 以外的 charset（例如 `text/json;charset=gbk`）时，text() / json() 按它解码。
 * 没有声明或声明 UTF-8 时不变。
 */
function decodeByCharset(res: HttpResponse): HttpResponse {
  const charset = CHARSET.exec(res.headers.get('content-type') ?? '')?.[1]?.toLowerCase()
  if (!charset || charset === 'utf-8' || charset === 'utf8') return res
  let decoder: TextDecoder
  try {
    decoder = new TextDecoder(charset)
  } catch {
    return res
  }
  const wrap = (r: HttpResponse): HttpResponse =>
    new Proxy(r, {
      get(target, key) {
        if (key === 'text') return async () => decoder.decode(await target.arrayBuffer())
        if (key === 'json') return async () => JSON.parse(decoder.decode(await target.arrayBuffer()))
        if (key === 'clone') return () => wrap(target.clone())
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  return wrap(res)
}

export async function parseJson<T>(res: HttpResponse): Promise<T> {
  const text = await res.text()
  try {
    return jsonLoads<T>(text)
  } catch {
    throw new HsocialError('UPSTREAM', `平台返回的不是 JSON（HTTP ${res.status}）`, {
      detail: { status: res.status, body: text.slice(0, 300) },
    })
  }
}

/** 解开 JSONP 包装：`cb({...})`、`cb({...});` → 对象；不带包装时按 JSON 解。都解不开时为 null。 */
export function parseJsonp(text: string | null | undefined): any {
  if (text == null) return null
  const t = text.trim()
  const m = /^[^({["]*\(([\s\S]*)\)[;\s]*$/.exec(t)
  try {
    return jsonLoads(m ? m[1]! : t)
  } catch {
    return null
  }
}

/** 响应体按 JSONP 解析（见 parseJsonp），解不开时报 UPSTREAM，带上状态码和响应开头。 */
export async function jsonpOf<T = any>(res: HttpResponse): Promise<T> {
  const text = await res.text()
  const data = parseJsonp(text)
  if (data == null) {
    throw new HsocialError('UPSTREAM', `平台返回的不是 JSON / JSONP（HTTP ${res.status}）`, {
      detail: { status: res.status, body: text.slice(0, 300) },
    })
  }
  return data as T
}

const NETWORK_ERROR_CODE_RE =
  /^(?:UND_ERR_|ECONN|ENOTFOUND|EAI_|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|ESOCKETTIMEDOUT|ERR_TLS_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE)/

function collectErrorChain(err: unknown): unknown[] {
  const chain: unknown[] = []
  let current: unknown = err
  for (let i = 0; i < 6 && current != null; i++) {
    chain.push(current)
    current = typeof current === 'object' && 'cause' in current ? (current as { cause?: unknown }).cause : undefined
  }
  return chain
}

/** 标准 HTTP / fetch / undici 网络错误映射成 NETWORK，`detail.kind` 区分超时、代理、连接、DNS、TLS、中止。 */
export function toNetworkError(err: unknown): HsocialError {
  if (err instanceof HsocialError) return err
  const chain = collectErrorChain(err)
  const codes = chain
    .map((e) => (e && typeof e === 'object' && 'code' in e && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : ''))
    .filter(Boolean)
  const names = chain
    .map((e) => (e instanceof Error ? e.name : ''))
    .filter(Boolean)
  const messages = chain
    .map((e) => (e instanceof Error ? e.message : String(e)))
    .filter(Boolean)
  const combined = [...codes, ...names, ...messages].join(' ')
  const topMessage = err instanceof Error ? err.message : String(err)
  const detailMessage = topMessage === 'fetch failed' && messages.length > 1 ? messages.slice(1).join(': ') : topMessage

  const isNetwork =
    chain.some((e) => e instanceof undiciErrors.UndiciError) ||
    names.some((n) => n === 'AbortError' || n === 'TimeoutError') ||
    codes.some((c) => NETWORK_ERROR_CODE_RE.test(c)) ||
    (err instanceof TypeError && /fetch failed|network/i.test(err.message)) ||
    (err instanceof Error && /^request or response body error/i.test(err.message))

  if (!isNetwork) {
    return new HsocialError('ERROR', topMessage, { cause: err })
  }

  const kind =
    names.includes('TimeoutError') ||
    codes.some((c) => /TIMEOUT|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(c)) ||
    /timed? ?out/i.test(combined)
      ? 'timeout'
      : /proxy|tunnel|socks/i.test(combined)
        ? 'proxy'
        : codes.some((c) => /^(?:ERR_TLS_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE)/.test(c)) ||
            /certificate|tls|ssl/i.test(combined)
          ? 'tls'
          : names.includes('AbortError') || codes.includes('UND_ERR_ABORTED') || /abort/i.test(combined)
            ? 'abort'
            : codes.some((c) => c === 'ENOTFOUND' || c.startsWith('EAI_')) || /dns|resolve|lookup|name or service|getaddrinfo/i.test(combined)
              ? 'dns'
              : 'connect'

  return new HsocialError('NETWORK', `网络错误：${detailMessage}`, {
    hint: kind === 'proxy' ? '检查代理：hsocial config get proxy' : null,
    detail: { kind },
    cause: err,
  })
}

/** 测试用：构造一个响应。 */
export function fakeResponse(body: string | Uint8Array | object, init: { status?: number; headers?: HeaderPairs; url?: string } = {}): HttpResponse {
  const text = typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body)
  const headers = new globalThis.Headers(init.headers ?? [])
  const status = init.status ?? 200
  const payload = [204, 205, 304].includes(status) ? null : text
  const res = new globalThis.Response(payload as ConstructorParameters<typeof globalThis.Response>[0], { status, headers })
  Object.defineProperty(res, 'url', { value: init.url ?? '' })
  return res as unknown as HttpResponse
}
