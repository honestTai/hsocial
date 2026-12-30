import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { PromptAttachment } from '../types'
import { BridgeError, isTauri } from './api'
import { workspaceRpc } from './execution'

export type TransferPurpose = 'inbox' | 'attachment'
export interface InboxFile extends PromptAttachment {
  sha256: string
  sender?: string
  createdAt?: string
  canRemove?: boolean
  incoming?: boolean
  purpose?: TransferPurpose
}
export const isAttachmentInboxFile = (file: InboxFile): boolean => file.purpose === 'attachment'
export const isIncomingInboxFile = (file: InboxFile): boolean =>
  !isAttachmentInboxFile(file) && (file.incoming ?? (file.canRemove === false))
export interface TransferReceipt {
  hostId: string
  fileId: string
  sha256: string
  size: number
  verifiedAt: string
}
export type TransferDeliveryStatus = 'pending' | 'downloading' | 'paused' | 'verified' | 'uploaded' | 'attachment'
export interface InboxFileStatus {
  status: TransferDeliveryStatus
  receipt?: TransferReceipt
  progress?: number
  downloadedBytes?: number
  totalBytes: number
  error?: string
  retry?: () => void
  cancel?: () => void
}
export interface Inbox {
  files: InboxFile[]
  recipients?: { deviceId: string; name: string }[]
}
export interface Transfer {
  id: string
  hostId: string
  name: string
  action: 'upload' | 'download'
  state: 'running' | 'done' | 'failed' | 'cancelled'
  progress: number
  error?: string
  cancel: () => void
  retry?: () => void
}
const CHUNK = 65536
const MAX = 64 * 1024 * 1024
const listeners = new Set<() => void>()
let tasks: Transfer[] = []
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const notify = () => { for (const listener of listeners) listener() }
export const useTransfers = () => useSyncExternalStore(subscribe, () => tasks)

const RECEIPTS = 'hsocial:transfer-receipts:v1'
const MAX_RECEIPTS = 500
const storage = () => typeof window !== 'undefined' ? window.localStorage ?? globalThis.localStorage : globalThis.localStorage
function validContent(file: PromptAttachment | TransferReceipt) {
  return Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= MAX &&
    typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256)
}
function loadReceipts(): TransferReceipt[] {
  try {
    const data = JSON.parse(storage()?.getItem(RECEIPTS) || '[]')
    if (Array.isArray(data)) return data.filter((r) => r && typeof r.hostId === 'string' &&
      typeof r.fileId === 'string' && validContent(r) && typeof r.verifiedAt === 'string' &&
      Number.isFinite(Date.parse(r.verifiedAt))).slice(0, MAX_RECEIPTS)
  } catch { /* Storage can be disabled or malformed. */ }
  return []
}
let receipts = loadReceipts()
const snapshots = new Map<string, readonly InboxFile[]>()
let pending = new Map<string, number>()
export const useTransferReceipts = (): readonly TransferReceipt[] => useSyncExternalStore(subscribe, () => receipts)
export const useInboxPending = (): ReadonlyMap<string, number> => useSyncExternalStore(subscribe, () => pending)
export const getPendingInboxCount = (hostId: string): number => pending.get(hostId) ?? 0
export const getTotalPendingInboxCount = (): number => [...pending.values()].reduce((a, b) => a + b, 0)

export function getTransferReceipt(hostId: string, file: InboxFile): TransferReceipt | undefined {
  return receipts.find((r) => r.hostId === hostId && r.fileId === file.id && r.sha256 === file.sha256 && r.size === file.size)
}
function refreshPending() {
  const next = new Map<string, number>()
  for (const [host, files] of snapshots) {
    const count = files.filter((file) => !getTransferReceipt(host, file)).length
    if (count) next.set(host, count)
  }
  if (next.size !== pending.size || [...next].some(([host, n]) => pending.get(host) !== n)) pending = next
  notify()
}
export function syncInboxSnapshot(hostId: string, files: readonly InboxFile[]): void {
  // A refreshed listing can revoke access to a paused file before the next read.
  for (const job of downloads.values()) {
    if (job.task.hostId === hostId && job.expiry && !job.exportPath &&
        !files.some((file) => downloadKey(hostId, file) === job.key)) job.task.cancel()
  }
  const incoming = files.filter(isIncomingInboxFile)
  if (incoming.length) snapshots.set(hostId, incoming)
  else snapshots.delete(hostId)
  refreshPending()
}
// Call only after the destination has committed the complete, verified content.
export function markTransferVerified(hostId: string, file: InboxFile): TransferReceipt {
  if (!validContent(file) || !file.id || (file.hostId && file.hostId !== hostId)) throw new Error('无效的文件信息')
  const receipt = { hostId, fileId: file.id, sha256: file.sha256, size: file.size, verifiedAt: new Date().toISOString() }
  receipts = [receipt, ...receipts.filter((r) => r.hostId !== hostId || r.fileId !== file.id)].slice(0, MAX_RECEIPTS)
  try { storage()?.setItem(RECEIPTS, JSON.stringify(receipts)) } catch { /* Keep the in-memory copy. */ }
  refreshPending()
  return receipt
}

export async function listInbox(hostId: string): Promise<Inbox> {
  const data = await workspaceRpc<Inbox & { version: number; hash: string; chunkBytes: number }>(hostId, 'transfers.list').catch((err) => {
    if (err instanceof BridgeError && (['REVOKED', 'RESTRICTED', 'UNPAIRED'].includes(err.code.toUpperCase()) ||
        (err.code.toUpperCase() === 'TRANSFER' && err.message.includes('权限已变化')))) {
      for (const job of downloads.values()) if (job.task.hostId === hostId) job.task.cancel()
      syncInboxSnapshot(hostId, [])
    }
    throw err
  })
  if (data.version !== 1 || data.hash !== 'sha256' || data.chunkBytes !== CHUNK || !Array.isArray(data.files)) {
    throw new Error('设备的传输协议不兼容，请更新客户端')
  }
  syncInboxSnapshot(hostId, data.files)
  return data
}
export const inboxEvent = 'workbench:transfers'
export const inboxChanged = 'workbench:inbox-changed'
export const showTransfers = (hostId: string) => window.dispatchEvent(new CustomEvent(inboxEvent, { detail: hostId }))
export const transferSize = (bytes: number) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MiB` : `${Math.ceil(bytes / 1024)} KiB`

async function sha256(data: ArrayBuffer) {
  const hash = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}
function encode(buffer: Uint8Array) {
  let str = ''
  for (let i = 0; i < buffer.length; i += 8192) str += String.fromCharCode(...buffer.subarray(i, i + 8192))
  return btoa(str)
}
function isNetworkError(err: unknown) {
  if (!(err instanceof BridgeError)) return false
  const code = err.code.toUpperCase()
  return ['OFFLINE', 'TIMEOUT', 'DISCONNECTED', 'NETWORK', 'TRANSPORT_LOST'].includes(code)
    || (code === 'ERROR' && /连接中断|断开|离线|超时|timeout|network|fetch|load failed/i.test(err.message))
}
// Only retry an idempotent operation. For uploads that means re-opening the
// request and consulting the receiver's offset, never replaying a blind write.
async function withReconnect<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try {
      return await operation()
    } catch (err) {
      const retryable = isNetworkError(err)
        || (err instanceof BridgeError && err.code.toUpperCase() === 'TRANSFER' && err.message.includes('传输偏移不一致'))
      if (attempt >= 2 || signal.aborted || !retryable) throw err
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
        const timer = setTimeout(done, 800 * (attempt + 1))
        signal.addEventListener('abort', done, { once: true })
      })
    }
  }
}
function update(task: Transfer, changes: Partial<Transfer>) {
  Object.assign(task, changes)
  const rest = tasks.filter((t) => t.id !== task.id)
  let finished = 0
  tasks = [{ ...task }, ...rest].filter((t) => t.state === 'running' || ++finished <= 20)
  notify()
}
async function track<T>(task: Transfer, signal: AbortSignal,
  work: (signal: AbortSignal, progress: (ratio: number) => void) => Promise<T>, retry?: () => void) {
  update(task, { state: 'running', error: undefined, retry: undefined })
  try {
    const result = await work(signal, (progress) => {
      if (Math.floor(progress * 100) !== Math.floor(task.progress * 100)) update(task, { progress })
    })
    update(task, { state: 'done', progress: 1 })
    return result
  } catch (err) {
    const cancelled = signal.aborted || (err instanceof Error && err.name === 'AbortError')
    const error = cancelled ? '已取消' : err instanceof Error ? err.message : String(err)
    update(task, { state: cancelled ? 'cancelled' : 'failed', error, retry: cancelled ? undefined : retry })
    throw new Error(error)
  }
}

export function uploadFile(
  hostId: string,
  file: File,
  recipientDeviceId?: string,
  requestId = crypto.randomUUID(),
  purpose: TransferPurpose = 'inbox',
): Promise<InboxFile> {
  const abort = new AbortController()
  const task: Transfer = { id: requestId, action: 'upload', hostId, name: file.name, progress: 0, state: 'running', cancel: () => abort.abort() }
  return track(task, abort.signal, async (signal, progress) => {
    if (file.size > MAX) throw new Error('单文件上限为 64 MiB')
    const digest = await sha256(await file.arrayBuffer())
    const meta = { name: file.name, size: file.size, mime: file.type, sha256: digest, recipientDeviceId, requestId, purpose }
    const api = <T>(op: string, args: Record<string, unknown>) => workspaceRpc<T>(hostId, 'transfers.' + op, args)
    let id = ''
    try {
      return await withReconnect(signal, async () => {
        const start = await api<{ id: string; offset: number; chunkBytes: number }>('begin', meta)
        id = start.id
        let offset = start.offset
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.size || start.chunkBytes !== CHUNK) throw new Error('传输参数无效')
        while (offset < file.size) {
          signal.throwIfAborted()
          const data = new Uint8Array(await file.slice(offset, offset + CHUNK).arrayBuffer())
          signal.throwIfAborted()
          const ack = await api<{ offset: number }>('write', { id, offset, data: encode(data) })
          if (!data.length || ack.offset !== offset + data.length) throw new Error('传输进度不一致')
          offset = ack.offset
          progress(offset / file.size)
        }
        signal.throwIfAborted()
        const done = await api<InboxFile>('finish', { id })
        if (done.id !== id || done.sha256 !== digest || done.size !== file.size) throw new Error('文件校验失败')
        return { ...done, hostId }
      })
    } finally {
      if (id && signal.aborted) void api('cancel', { id }).catch(() => {})
    }
  }, () => { void uploadFile(hostId, file, recipientDeviceId, requestId, purpose).catch(() => {}) })
}

const RESUME_TTL = 30 * 60_000
const downloadKey = (host: string, file: PromptAttachment, path?: string) =>
  JSON.stringify([host, path, file.id, file.size, file.sha256])
const downloads = new Map<string, Download>()

export function getInboxFileStatus(hostId: string, file: InboxFile): InboxFileStatus {
  const totalBytes = file.size
  const job = downloads.get(downloadKey(hostId, file))
  if (job) {
    const { offset, task } = job
    return {
      status: job.expiry ? 'paused' : 'downloading', downloadedBytes: offset, totalBytes,
      progress: totalBytes ? offset / totalBytes : 0, error: task.error, retry: task.retry, cancel: task.cancel,
    }
  }
  const receipt = getTransferReceipt(hostId, file)
  if (receipt) return { status: 'verified', receipt, totalBytes, downloadedBytes: totalBytes, progress: 1 }
  if (isAttachmentInboxFile(file)) return { status: 'attachment', totalBytes }
  return { status: isIncomingInboxFile(file) ? 'pending' : 'uploaded', totalBytes }
}

export function useInboxFileStatus(hostId: string, file: InboxFile): InboxFileStatus {
  useTransfers()
  useTransferReceipts()
  return getInboxFileStatus(hostId, file)
}

export interface ExportTransferContext {
  sessionId?: string | null
  worktreePath?: string | null
  projectId?: string | null
}

// A paused job retains only the browser chunks or the opaque native handle.
// Rust keeps the running digest, enforces the next offset and commits atomically.
class Download {
  readonly abort = new AbortController()
  readonly task: Transfer
  readonly chunks: BlobPart[] = []
  offset = 0
  expiry?: ReturnType<typeof setTimeout>
  expiresAt = 0
  running?: Promise<void>
  private source?: InboxFile
  private nativeOpen = false
  private destination?: FileSystemFileHandle
  private committing = false

  constructor(
    readonly key: string,
    hostId: string,
    name: string,
    readonly exportPath?: string,
    readonly exportContext?: ExportTransferContext,
  ) {
    this.task = { id: crypto.randomUUID(), hostId, name, action: 'download', state: 'running', progress: 0,
      cancel: () => {
        if (this.committing || downloads.get(key) !== this) return
        this.abort.abort()
        const paused = !!this.expiry
        void this.discard()
        if (paused) update(this.task, { state: 'cancelled', retry: undefined, error: '已取消' })
      },
    }
  }

  private async discard() {
    clearTimeout(this.expiry)
    if (downloads.get(this.key) === this) downloads.delete(this.key)
    this.chunks.length = 0
    this.destination = undefined
    if (this.nativeOpen) {
      this.nativeOpen = false
      await invoke('end_download', { id: this.task.id, commit: false }).catch(() => {})
    }
  }

  start(file: PromptAttachment): Promise<void> {
    if (this.running) return this.running
    clearTimeout(this.expiry)
    this.expiry = undefined
    const { hostId } = this.task
    const path = this.exportPath
    const ctx = this.exportContext
    const retry = () => { void downloadFile(hostId, file, path, ctx).catch(() => {}) }
    this.running = track(this.task, this.abort.signal, async (signal, progress) => {
      try {
        if (!this.source) {
          const source = path
            ? await workspaceRpc<InboxFile>(
                hostId,
                'transfers.openExport',
                {
                  target: path,
                  ...(ctx?.sessionId ? { sessionId: ctx.sessionId } : {}),
                  ...(ctx?.worktreePath ? { worktreePath: ctx.worktreePath } : {}),
                  ...(ctx?.projectId ? { projectId: ctx.projectId } : {}),
                },
                signal,
              )
            : file
          if (!source.id || !validContent(source) || !source.sha256) throw new Error('无效的文件信息')
          this.source = { ...source, sha256: source.sha256 }
          signal.throwIfAborted()
          if (isTauri()) {
            this.nativeOpen = await invoke<boolean>('begin_download', {
              id: this.task.id, name: source.name, size: source.size, sha256: source.sha256,
            })
            if (!this.nativeOpen) throw new DOMException('已取消', 'AbortError')
          } else if (!path) {
            const browser = window as Window & { showSaveFilePicker?: (opts: { suggestedName: string }) => Promise<FileSystemFileHandle> }
            this.destination = await browser.showSaveFilePicker?.({ suggestedName: source.name })
          }
        }
        await this.read(this.source, signal, progress)
        signal.throwIfAborted()
        const committed = await this.commit(this.source, signal)
        await this.discard()
        if (committed && !path) markTransferVerified(hostId, this.source)
      } catch (err) {
        if (!signal.aborted && !this.committing && this.source && isNetworkError(err)) {
          this.expiresAt = Date.now() + RESUME_TTL
          this.expiry = setTimeout(this.task.cancel, RESUME_TTL)
          this.expiry.unref?.()
        } else await this.discard()
        throw err
      }
    }, retry).finally(() => { this.running = undefined })
    return this.running
  }

  private async read(source: InboxFile, signal: AbortSignal, progress: (ratio: number) => void) {
    const { id, hostId } = this.task
    while (this.offset < source.size) {
      const offset = this.offset
      const part = await withReconnect(signal, () =>
        workspaceRpc<{ data: string; offset: number }>(hostId, 'transfers.read', { id: source.id, offset }, signal))
      signal.throwIfAborted()
      const expected = Math.min(CHUNK, source.size - offset)
      if (typeof part.data !== 'string' || part.data.length !== 4 * Math.ceil(expected / 3)) throw new Error('文件分块无效')
      if (part.offset !== offset + expected) throw new Error('下载偏移不一致')
      if (this.nativeOpen) await invoke('write_download', { id, offset, data: part.data })
      else {
        const chunk = Uint8Array.from(atob(part.data), (c) => c.charCodeAt(0))
        if (chunk.length !== expected) throw new Error('文件分块无效')
        this.chunks.push(chunk)
      }
      signal.throwIfAborted()
      this.offset = part.offset
      progress(this.offset / source.size)
    }
  }

  private async commit(source: InboxFile, signal: AbortSignal): Promise<boolean> {
    if (this.nativeOpen) {
      this.committing = true
      await invoke('end_download', { id: this.task.id, commit: true })
      this.nativeOpen = false
      return true
    }
    const blob = new Blob(this.chunks, { type: 'application/octet-stream' })
    if (await sha256(await blob.arrayBuffer()) !== source.sha256) throw new Error('文件校验失败，未保存')
    signal.throwIfAborted()
    if (this.destination) {
      const writer = await this.destination.createWritable()
      try {
        signal.throwIfAborted()
        await writer.write(blob)
        signal.throwIfAborted()
        this.committing = true
        await writer.close()
        return true
      } catch (err) {
        await writer.abort().catch(() => {})
        throw err
      }
    }
    // Legacy browser downloads provide no save confirmation. Never issue a receipt for a click.
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.download = source.name.replace(/[\\/\x00-\x1f]/g, '_')
    anchor.href = url
    document.body.appendChild(anchor)
    try { anchor.click() } finally {
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    }
    return false
  }
}

export function downloadFile(
  hostId: string,
  file: PromptAttachment,
  exportPath?: string,
  exportContext?: ExportTransferContext,
): Promise<void> {
  if (file.hostId && file.hostId !== hostId) return Promise.reject(new Error('文件所属设备与下载目标不一致'))
  const ctxKey = exportContext?.worktreePath || exportContext?.sessionId || ''
  const key = ctxKey ? `${downloadKey(hostId, file, exportPath)}:${ctxKey}` : downloadKey(hostId, file, exportPath)
  const prior = downloads.get(key)
  if (prior?.expiry && Date.now() >= prior.expiresAt) prior.task.cancel()
  const job = downloads.get(key) ?? new Download(key, hostId, file.name, exportPath, exportContext)
  downloads.set(key, job)
  return job.start(file)
}
