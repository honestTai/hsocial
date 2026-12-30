import { useCallback, useSyncExternalStore } from 'react'
import { canonicalFileKey } from '../../lib/file-preview-utils.ts'
import type { CanvasAnnotationPin } from './canvas-engine.ts'

const STORAGE_PREFIX = 'hsocial:canvas-pins:v1:'
const LOCK_PREFIX = 'hsocial:canvas-pins-lock:v1:'
const MAX_HOT_CACHE = 400
const EMPTY_PINS: readonly CanvasAnnotationPin[] = []

export interface CanvasAnnotationPersistError {
  kind: 'read_failed' | 'write_failed' | 'storage_unavailable' | 'lock_unavailable'
  message: string
}

export interface CanvasAnnotationStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export type CanvasAnnotationLockFn = <T>(name: string, fn: () => Promise<T> | T) => Promise<T>

type StorageLookupResult =
  | { ok: true; storage: CanvasAnnotationStorage }
  | { ok: false; error: string }

type ReadBucketResult =
  | { ok: true; raw: string | null; bucket: Record<string, CanvasAnnotationPin[]> }
  | { ok: false; kind: 'read_failed' | 'storage_unavailable'; error: string }

type PendingPinOp =
  | { op: 'add'; pin: CanvasAnnotationPin; epoch: number }
  | { op: 'update'; pinId: string; note: string; epoch: number }
  | { op: 'remove'; pinId: string; epoch: number }

let storageOverride: CanvasAnnotationStorage | null | undefined = undefined
let lockOverride: CanvasAnnotationLockFn | null | undefined = undefined

/** Bounded hot RAM cache for cleanly persisted entries; evicting from RAM NEVER deletes disk data. */
const hotCache = new Map<string, CanvasAnnotationPin[]>()
/**
 * Ordered delta operations for ALL unpersisted mutations (whether storage was unavailable,
 * unreadable/corrupt, lock unavailable, write failed due to quota, or waiting for lock flush).
 * Each op carries its `bucketEpoch` so operations queued before/after `clearSessionCanvasAnnotations`
 * are strictly isolated and NEVER cross-consumed. Never LRU-evicted.
 */
const pendingOps = new Map<string, PendingPinOp[]>()
/** Referentially stable materialized view for pendingOps scopes (required by useSyncExternalStore). */
const pendingViews = new Map<string, CanvasAnnotationPin[]>()
/** Last known confirmed disk baseline for display while offline/flushing (never written directly to disk). */
const lastKnownDiskBase = new Map<string, CanvasAnnotationPin[]>()
/** Stable per-scope persistence error objects (for useSyncExternalStore). */
const persistErrors = new Map<string, CanvasAnnotationPersistError>()
/** Monotonic per-bucket epoch bumped on every `clearSessionCanvasAnnotations` to fence pre/post ops. */
const bucketEpochs = new Map<string, number>()
/** Hide the old disk snapshot until the latest clear settles. New edits still have their own pending views. */
const clearingBuckets = new Map<string, number>()
const clearErrors = new Map<string, CanvasAnnotationPersistError>()
/** Per-bucket FIFO task chains ensuring strict ordering of flushes and clears. */
const bucketChains = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

let storageListenerAttached = false

function attachCrossWindowStorageListener(): void {
  if (storageListenerAttached) return
  if (typeof globalThis === 'undefined' || typeof globalThis.addEventListener !== 'function') return
  storageListenerAttached = true
  try {
    globalThis.addEventListener('storage', (ev: Event) => {
      const key = (ev as { key?: string | null }).key
      if (key !== null && key !== undefined && !key.startsWith(STORAGE_PREFIX)) return
      for (const scopeKey of [...hotCache.keys()]) {
        if (!key || splitScopeKey(scopeKey).bucketKey === key) {
          hotCache.delete(scopeKey)
        }
      }
      // Always notify subscribers on matching storage changes — even when an image previously
      // had 0 pins (not in hotCache) so blank canvases immediately show another window's first pin.
      notify()
    })
  } catch {}
}

function currentBucketEpoch(bucketKey: string): number {
  return bucketEpochs.get(bucketKey) ?? 0
}

function activeStorage(): StorageLookupResult {
  if (storageOverride !== undefined) {
    if (!storageOverride) {
      return { ok: false, error: 'Local annotation storage unavailable' }
    }
    return { ok: true, storage: storageOverride }
  }
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return { ok: true, storage: globalThis.localStorage }
    }
    return { ok: false, error: 'Local annotation storage unavailable' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function activeLock(): CanvasAnnotationLockFn | null {
  if (lockOverride !== undefined) return lockOverride
  try {
    const nav =
      typeof globalThis !== 'undefined'
        ? (globalThis as { navigator?: { locks?: { request?: unknown } } }).navigator
        : undefined
    const locks = nav?.locks
    if (locks && typeof locks.request === 'function') {
      const req = locks.request.bind(locks) as <T>(
        name: string,
        options: { mode: 'exclusive' },
        cb: () => Promise<T> | T,
      ) => Promise<T>
      return <T>(name: string, fn: () => Promise<T> | T) => req(name, { mode: 'exclusive' }, fn)
    }
  } catch {}
  return null
}

function notify(): void {
  for (const fn of listeners) {
    try {
      fn()
    } catch {}
  }
}

function splitScopeKey(scopeKey: string): { bucketKey: string; fileKey: string } {
  const parts = scopeKey.split('\0')
  const hostId = parts[0] || 'local'
  const sessionId = parts[1] || 'global'
  const fileKey = parts.slice(2).join('\0')
  return {
    bucketKey: `${STORAGE_PREFIX}${encodeURIComponent(hostId)}:${encodeURIComponent(sessionId)}`,
    fileKey,
  }
}

function isValidPin(p: unknown): p is CanvasAnnotationPin {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false
  const rec = p as Record<string, unknown>
  return (
    typeof rec.id === 'string' &&
    rec.id.length > 0 &&
    typeof rec.nx === 'number' &&
    Number.isFinite(rec.nx) &&
    typeof rec.ny === 'number' &&
    Number.isFinite(rec.ny) &&
    typeof rec.note === 'string' &&
    typeof rec.createdAt === 'string'
  )
}

function readBucket(bucketKey: string): ReadBucketResult {
  const lookup = activeStorage()
  if (!lookup.ok) {
    return { ok: false, kind: 'storage_unavailable', error: lookup.error }
  }
  try {
    const raw = lookup.storage.getItem(bucketKey)
    if (raw === null) return { ok: true, raw: null, bucket: {} }
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, kind: 'read_failed', error: 'Invalid annotation storage payload' }
    }
    const out: Record<string, CanvasAnnotationPin[]> = {}
    for (const [k, v] of Object.entries(parsed)) {
      // Strictly reject partial corruption so saving another image never overwrites corrupt disk data.
      if (!Array.isArray(v)) {
        return { ok: false, kind: 'read_failed', error: `Corrupt annotation list for "${k}"` }
      }
      const valid: CanvasAnnotationPin[] = []
      for (const item of v) {
        if (!isValidPin(item)) {
          return { ok: false, kind: 'read_failed', error: `Corrupt annotation entry for "${k}"` }
        }
        valid.push(item)
      }
      if (valid.length > 0) out[k] = valid
    }
    return { ok: true, raw, bucket: out }
  } catch (err) {
    return { ok: false, kind: 'read_failed', error: err instanceof Error ? err.message : String(err) }
  }
}

function writeBucket(
  bucketKey: string,
  bucket: Record<string, CanvasAnnotationPin[]>,
): { ok: true } | { ok: false; kind: 'write_failed' | 'storage_unavailable'; error: string } {
  const lookup = activeStorage()
  if (!lookup.ok) {
    return { ok: false, kind: 'storage_unavailable', error: lookup.error }
  }
  try {
    const keys = Object.keys(bucket)
    if (keys.length === 0) {
      lookup.storage.removeItem(bucketKey)
    } else {
      lookup.storage.setItem(bucketKey, JSON.stringify(bucket))
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, kind: 'write_failed', error: err instanceof Error ? err.message : String(err) }
  }
}

function setHotCache(scopeKey: string, pins: CanvasAnnotationPin[]): void {
  if (hotCache.has(scopeKey)) hotCache.delete(scopeKey)
  hotCache.set(scopeKey, pins)
  while (hotCache.size > MAX_HOT_CACHE) {
    const oldest = hotCache.keys().next().value
    if (oldest === undefined) break
    hotCache.delete(oldest)
  }
}

function applyPinOps(base: readonly CanvasAnnotationPin[], ops: readonly PendingPinOp[]): CanvasAnnotationPin[] {
  let list = base.map((p) => ({ ...p }))
  for (const item of ops) {
    if (item.op === 'add') {
      if (!list.some((p) => p.id === item.pin.id)) {
        list.push({ ...item.pin })
      }
    } else if (item.op === 'update') {
      list = list.map((p) => (p.id === item.pinId ? { ...p, note: item.note } : p))
    } else if (item.op === 'remove') {
      list = list.filter((p) => p.id !== item.pinId)
    }
  }
  return list
}

function collectPendingForBucketEpoch(bucketKey: string, targetEpoch: number): Map<string, PendingPinOp[]> {
  const opsByScope = new Map<string, PendingPinOp[]>()
  for (const [scopeKey, ops] of pendingOps.entries()) {
    if (splitScopeKey(scopeKey).bucketKey !== bucketKey) continue
    // Only consume contiguous leading ops belonging to `targetEpoch` (never cross a clear boundary).
    let takeCount = 0
    while (takeCount < ops.length && ops[takeCount].epoch === targetEpoch) {
      takeCount++
    }
    if (takeCount > 0) {
      opsByScope.set(scopeKey, ops.slice(0, takeCount))
    }
  }
  return opsByScope
}

function markLockUnavailableForEpoch(bucketKey: string, targetEpoch: number, message: string): void {
  const opsByScope = collectPendingForBucketEpoch(bucketKey, targetEpoch)
  if (opsByScope.size === 0) return
  for (const [mScope] of opsByScope.entries()) {
    persistErrors.set(mScope, { kind: 'lock_unavailable', message })
  }
  notify()
}

/**
 * Executes a single atomic read -> replay -> write pass for `bucketKey` restricted to `targetEpoch`.
 * MUST ONLY run while holding the exclusive cross-window Web Lock (`navigator.locks.request`),
 * guaranteeing full mutual exclusion across tabs/windows without unlocked whole-bucket overwrites.
 */
function commitBucketEpochUnderLock(bucketKey: string, targetEpoch: number): void {
  const opsByScope = collectPendingForBucketEpoch(bucketKey, targetEpoch)
  if (opsByScope.size === 0) return

  const loaded = readBucket(bucketKey)
  if (!loaded.ok) {
    for (const [mScope, mOps] of opsByScope.entries()) {
      const displayBase = lastKnownDiskBase.get(mScope) ?? []
      const latestOps = pendingOps.get(mScope) ?? mOps
      pendingViews.set(mScope, applyPinOps(displayBase, latestOps))
      hotCache.delete(mScope)
      persistErrors.set(mScope, { kind: loaded.kind, message: loaded.error })
    }
    notify()
    return
  }

  const nextBucket: Record<string, CanvasAnnotationPin[]> = { ...loaded.bucket }
  const mergedByScope = new Map<string, CanvasAnnotationPin[]>()
  for (const [mScope, mOps] of opsByScope.entries()) {
    const mFileKey = splitScopeKey(mScope).fileKey
    const freshBase = loaded.bucket[mFileKey] ?? []
    const merged = applyPinOps(freshBase, mOps)
    mergedByScope.set(mScope, merged)
    if (merged.length === 0) delete nextBucket[mFileKey]
    else nextBucket[mFileKey] = merged
  }

  const writeRes = writeBucket(bucketKey, nextBucket)
  if (!writeRes.ok) {
    // CRITICAL: keep delta operations in `pendingOps` (never freeze into a stale snapshot)
    // so concurrent writes from another window merge cleanly on recovery.
    for (const [mScope] of opsByScope.entries()) {
      const mFileKey = splitScopeKey(mScope).fileKey
      const curOps = pendingOps.get(mScope) ?? []
      lastKnownDiskBase.set(mScope, loaded.bucket[mFileKey] ?? [])
      pendingViews.set(mScope, applyPinOps(loaded.bucket[mFileKey] ?? [], curOps))
      hotCache.delete(mScope)
      persistErrors.set(mScope, { kind: writeRes.kind, message: writeRes.error })
    }
    notify()
    return
  }

  // Write succeeded: consume ONLY the exact flushed epoch-scoped prefix so later ops
  // (including post-clear ops of a newer epoch) stay strictly isolated.
  for (const [mScope, flushedOps] of opsByScope.entries()) {
    const curOps = pendingOps.get(mScope) ?? []
    const remaining = curOps.slice(flushedOps.length)
    const flushedPins = mergedByScope.get(mScope) ?? []
    if (remaining.length > 0) {
      pendingOps.set(mScope, remaining)
      lastKnownDiskBase.set(mScope, flushedPins)
      pendingViews.set(mScope, applyPinOps(flushedPins, remaining))
      persistErrors.delete(mScope)
    } else {
      pendingOps.delete(mScope)
      pendingViews.delete(mScope)
      lastKnownDiskBase.delete(mScope)
      persistErrors.delete(mScope)
      if (flushedPins.length === 0) hotCache.delete(mScope)
      else setHotCache(mScope, flushedPins)
    }
  }
  notify()
}

function enqueueLockedBucketTask(
  bucketKey: string,
  taskUnderLock: () => void,
  onLockUnavailable: (message: string) => void,
): Promise<void> {
  const prev = bucketChains.get(bucketKey) ?? Promise.resolve()
  const next = prev
    .catch(() => {})
    .then(async () => {
      const lockFn = activeLock()
      if (!lockFn) {
        onLockUnavailable('Cross-window Web Locks unavailable; edits kept in memory to prevent overwrites')
        return
      }
      try {
        await lockFn(`${LOCK_PREFIX}${bucketKey}`, () => {
          taskUnderLock()
        })
      } catch (err) {
        // FAIL CLOSED: NEVER fall back to an unlocked whole-bucket overwrite that could
        // silently clobber another window's pins. Keep ops safely in pendingOps and warn user.
        const msg = err instanceof Error ? err.message : String(err)
        onLockUnavailable(msg || 'Failed to acquire cross-window storage lock')
      }
    })
  const tracked = next.finally(() => {
    if (bucketChains.get(bucketKey) === tracked) {
      bucketChains.delete(bucketKey)
    }
  })
  bucketChains.set(bucketKey, tracked)
  return tracked
}

/**
 * Applies an atomic pin mutation (`add` / `update` / `remove`) as an operation-log CRDT:
 * - Immediately appends the epoch-tagged op to `pendingOps[scopeKey]` and updates `pendingViews`
 *   synchronously for zero-latency React rendering.
 * - Serializes the full read -> replay -> write critical section across windows using Web Locks
 *   (`navigator.locks.request`). If Web Locks is unavailable or fails, fails closed without
 *   overwriting storage and surfaces `lock_unavailable` to the user.
 */
function mutateScope(
  scopeKey: string,
  opWithoutEpoch:
    | { op: 'add'; pin: CanvasAnnotationPin }
    | { op: 'update'; pinId: string; note: string }
    | { op: 'remove'; pinId: string },
): Promise<void> {
  attachCrossWindowStorageListener()
  const { bucketKey } = splitScopeKey(scopeKey)
  const epoch = currentBucketEpoch(bucketKey)
  const op: PendingPinOp = { ...opWithoutEpoch, epoch }
  const prevHot = hotCache.get(scopeKey)
  if (prevHot && !lastKnownDiskBase.has(scopeKey)) {
    lastKnownDiskBase.set(scopeKey, prevHot)
  }

  const nextOps = [...(pendingOps.get(scopeKey) ?? []), op]
  pendingOps.set(scopeKey, nextOps)
  const displayBase = lastKnownDiskBase.get(scopeKey) ?? []
  pendingViews.set(scopeKey, applyPinOps(displayBase, nextOps))
  hotCache.delete(scopeKey)
  notify()

  return enqueueLockedBucketTask(
    bucketKey,
    () => commitBucketEpochUnderLock(bucketKey, epoch),
    (msg) => markLockUnavailableForEpoch(bucketKey, epoch, msg),
  )
}

/**
 * Builds a deterministic session-scoped annotation key using host, session, and
 * canonicalized file identity so switching carousel images, toggling Topology,
 * reloading previews, or reloading the entire app preserves every user annotation.
 */
export function canvasAnnotationScopeKey(
  hostId: string,
  sessionId: string | null | undefined,
  target: string,
  project?: { id: string; path?: string | null; worktreePath?: string | null; caseInsensitive?: boolean } | null,
): string {
  const canonical = canonicalFileKey(target, project) || target
  return `${hostId || 'local'}\0${sessionId || 'global'}\0${canonical}`
}

export function getCanvasAnnotations(scopeKey: string): readonly CanvasAnnotationPin[] {
  attachCrossWindowStorageListener()
  const pendingView = pendingViews.get(scopeKey)
  if (pendingView) return pendingView
  const { bucketKey, fileKey } = splitScopeKey(scopeKey)
  if (clearingBuckets.has(bucketKey)) return EMPTY_PINS
  const cached = hotCache.get(scopeKey)
  if (cached) return cached
  const loaded = readBucket(bucketKey)
  if (!loaded.ok) return EMPTY_PINS
  const pins = loaded.bucket[fileKey]
  if (pins && pins.length > 0) {
    setHotCache(scopeKey, pins)
    return pins
  }
  return EMPTY_PINS
}

export function getCanvasAnnotationError(scopeKey: string): CanvasAnnotationPersistError | null {
  return persistErrors.get(scopeKey) ?? clearErrors.get(splitScopeKey(scopeKey).bucketKey) ?? null
}

export function addCanvasAnnotation(scopeKey: string, pin: CanvasAnnotationPin): Promise<void> {
  return mutateScope(scopeKey, { op: 'add', pin })
}

export function updateCanvasAnnotation(scopeKey: string, pinId: string, note: string): Promise<void> {
  return mutateScope(scopeKey, { op: 'update', pinId, note })
}

export function removeCanvasAnnotation(scopeKey: string, pinId: string): Promise<void> {
  return mutateScope(scopeKey, { op: 'remove', pinId })
}

export function clearSessionCanvasAnnotations(hostId: string, sessionId: string): Promise<void> {
  const prefix = `${hostId || 'local'}\0${sessionId || 'global'}\0`
  const { bucketKey } = splitScopeKey(`${prefix}_`)
  // Fence pre-clear and post-clear operations with a bumped bucket epoch so an earlier queued
  // flush can NEVER consume ops appended after clear(), and clear() runs strictly before post-clear ops.
  const nextEpoch = currentBucketEpoch(bucketKey) + 1
  bucketEpochs.set(bucketKey, nextEpoch)
  clearingBuckets.set(bucketKey, nextEpoch)
  clearErrors.delete(bucketKey)

  for (const map of [hotCache, pendingOps, pendingViews, lastKnownDiskBase, persistErrors] as const) {
    for (const key of [...map.keys()]) {
      if (key.startsWith(prefix)) map.delete(key)
    }
  }

  const settle = (error?: CanvasAnnotationPersistError) => {
    if (clearingBuckets.get(bucketKey) !== nextEpoch) return
    clearingBuckets.delete(bucketKey)
    if (error) clearErrors.set(bucketKey, error)
    for (const key of hotCache.keys()) {
      if (key.startsWith(prefix)) hotCache.delete(key)
    }
    notify()
  }
  // Queue before notifying: a synchronous subscriber can add a pin or clear again.
  const task = enqueueLockedBucketTask(
    bucketKey,
    () => {
      const result = writeBucket(bucketKey, {})
      settle(result.ok ? undefined : { kind: result.kind, message: result.error })
    },
    (message) => settle({ kind: 'lock_unavailable', message }),
  )
  notify()
  return task
}

export async function flushCanvasAnnotations(): Promise<void> {
  while (bucketChains.size > 0) {
    await Promise.all([...bucketChains.values()])
  }
}

export function subscribeCanvasAnnotationsForTest(listener: () => void): () => void {
  attachCrossWindowStorageListener()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Test-only helpers to verify durable persistence, cross-window locking, fail-closed guards & >400 image writes. */
export function setCanvasAnnotationStorageForTest(storage: CanvasAnnotationStorage | null | undefined): void {
  storageOverride = storage
  hotCache.clear()
  pendingOps.clear()
  pendingViews.clear()
  lastKnownDiskBase.clear()
  persistErrors.clear()
  clearingBuckets.clear()
  clearErrors.clear()
}

export function setCanvasAnnotationLockForTest(lockFn: CanvasAnnotationLockFn | null | undefined): void {
  lockOverride = lockFn
}

export async function flushCanvasAnnotationsForTest(): Promise<void> {
  await flushCanvasAnnotations()
}

export function resetCanvasAnnotationHotCacheForTest(): void {
  hotCache.clear()
}

export function useCanvasAnnotations(scopeKey: string) {
  const subscribe = useCallback((listener: () => void) => {
    attachCrossWindowStorageListener()
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])
  const getSnapshot = useCallback(() => getCanvasAnnotations(scopeKey), [scopeKey])
  const getErrorSnapshot = useCallback(() => getCanvasAnnotationError(scopeKey), [scopeKey])
  const pins = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const persistError = useSyncExternalStore(subscribe, getErrorSnapshot, getErrorSnapshot)

  const addPin = useCallback(
    (pin: CanvasAnnotationPin) => {
      void addCanvasAnnotation(scopeKey, pin)
    },
    [scopeKey],
  )
  const updatePin = useCallback(
    (pinId: string, note: string) => {
      void updateCanvasAnnotation(scopeKey, pinId, note)
    },
    [scopeKey],
  )
  const removePin = useCallback(
    (pinId: string) => {
      void removeCanvasAnnotation(scopeKey, pinId)
    },
    [scopeKey],
  )

  return { pins, persistError, addPin, updatePin, removePin }
}
