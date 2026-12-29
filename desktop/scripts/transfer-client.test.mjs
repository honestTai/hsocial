import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { FileTransfers } from '../bridge/file-transfers.mjs'

const host = 'a'.repeat(26)

// Exercise the real renderer, workspace routing, Tauri JS bindings and inbox.
// Only the IPC boundary is simulated. The on-disk writer has its own Rust tests.
async function client(t, intercept) {
  const root = mkdtempSync(join(tmpdir(), 'hsocial-client-'))
  const spool = new FileTransfers(join(root, 'inbox'))
  const calls = []
  const ipc = []
  const previous = globalThis.window
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
    spool.dispose()
    rmSync(root, { recursive: true, force: true })
  })
  const outfile = join(root, 'client.mjs')
  await build({
    entryPoints: [fileURLToPath(new URL('../src/lib/transfers.ts', import.meta.url))],
    bundle: true, outfile, platform: 'browser', format: 'esm',
  })
  globalThis.window = {
    setTimeout, clearTimeout,
    __TAURI_INTERNALS__: {
      async invoke(command, args) {
        if (command !== 'bridge_rpc') {
          ipc.push({ command, ...args })
          return intercept?.(command, args, true) ?? true
        }
        assert.equal(args.method, 'peers.rpc')
        const { method, params, hostId } = args.params
        assert.equal(hostId, host)
        assert.equal(params.expectedHostId, host)
        calls.push({ method, ...params })
        const result = await spool.dispatch(method, params)
        return intercept?.(method, params, result) ?? result
      },
    },
  }
  const url = pathToFileURL(outfile).href
  return { ...await import(url), calls, ipc, reload: () => import(url + '?reload') }
}

function fastReconnect(t) {
  const delay = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => delay(fn, ms === 800 || ms === 1600 ? 0 : ms, ...args))
}

test('Pending counts use incoming direction, exclude chat attachments and receipts match host, file, digest and size', async (t) => {
  const api = await client(t)
  const own = { ...await api.uploadFile(host, new File(['hello'], 'test.txt')), incoming: false, canRemove: false }
  const chatFile = { ...await api.uploadFile(host, new File(['shot'], 'chat.png'), undefined, 'chat-req-0001', 'attachment'), incoming: true, canRemove: true, purpose: 'attachment' }
  const received = { ...own, id: 'received', incoming: true, canRemove: true, purpose: 'inbox' }
  const legacy = { ...own, id: 'legacy', incoming: undefined }
  assert.equal(api.calls.find((c) => c.method === 'transfers.begin' && c.name === 'test.txt').purpose, 'inbox')
  assert.equal(api.calls.find((c) => c.method === 'transfers.begin' && c.name === 'chat.png').purpose, 'attachment')
  assert.equal(api.isAttachmentInboxFile(chatFile), true)
  assert.equal(api.isIncomingInboxFile(chatFile), false)
  assert.equal(api.isIncomingInboxFile(legacy), true)
  assert.equal(api.getInboxFileStatus(host, own).status, 'uploaded')
  assert.equal(api.getInboxFileStatus(host, chatFile).status, 'attachment')
  assert.equal(api.getInboxFileStatus(host, received).status, 'pending')
  api.syncInboxSnapshot(host, [received, own, legacy, chatFile])
  api.syncInboxSnapshot('local', [legacy, chatFile])
  assert.equal(api.getPendingInboxCount(host), 2)
  assert.equal(api.getTotalPendingInboxCount(), 3)
  api.markTransferVerified(host, legacy)
  assert.equal(api.getInboxFileStatus(host, legacy).status, 'verified')
  assert.equal(api.getInboxFileStatus('local', legacy).status, 'pending')
  assert.equal(api.getInboxFileStatus(host, { ...legacy, size: 0 }).status, 'pending')
  assert.equal(api.getInboxFileStatus(host, { ...legacy, sha256: '0'.repeat(64) }).status, 'pending')
  assert.equal(api.getPendingInboxCount(host), 1)
  api.syncInboxSnapshot(host, [])
  assert.equal(api.getTotalPendingInboxCount(), 1)
})

test('Receipt history is bounded, contains no filenames and survives unavailable storage in memory', async (t) => {
  const api = await client(t)
  const file = await api.uploadFile(host, new File(['ok'], 'private-report.pdf'))
  let stored
  window.localStorage = { setItem: (_, value) => { stored = value } }
  for (let i = 0; i <= 500; i++) api.markTransferVerified(host, { ...file, id: `file-${i}` })
  assert.equal(JSON.parse(stored).length, 500)
  assert.ok(!stored.includes(file.name))
  assert.equal(api.getTransferReceipt(host, { ...file, id: 'file-0' }), undefined)
  Object.defineProperty(window, 'localStorage', { get() { throw new Error('storage disabled') } })
  const fresh = await api.reload()
  fresh.markTransferVerified(host, file)
  assert.equal(fresh.getTransferReceipt(host, file).sha256, file.sha256)
})

test('An inbox refresh invalidates paused handles on removal or grant revocation, but not when offline', async (t) => {
  fastReconnect(t)
  let mode = 'offline'
  const api = await client(t, (method, params, result) => {
    if (method === 'transfers.read' && params.offset) throw { code: 'OFFLINE', message: 'offline' }
    if (method === 'transfers.list') {
      if (mode === 'removed') return { ...result, files: [] }
      throw { code: mode, message: mode }
    }
  })
  const file = { ...await api.uploadFile(host, new File([randomBytes(65537)], 'test.txt')), incoming: true }
  api.syncInboxSnapshot(host, [file])
  await assert.rejects(api.downloadFile(host, file), /offline/)
  await assert.rejects(api.listInbox(host), /offline/)
  assert.equal(api.getInboxFileStatus(host, file).status, 'paused')
  mode = 'removed'
  await api.listInbox(host)
  assert.equal(api.ipc.at(-1).commit, false)
  assert.equal(api.getTotalPendingInboxCount(), 0)
  await assert.rejects(api.downloadFile(host, file), /offline/)
  mode = 'REVOKED'
  await assert.rejects(api.listInbox(host), /REVOKED/)
  assert.equal(api.ipc.at(-1).commit, false)
  assert.equal(api.getInboxFileStatus(host, file).status, 'pending')
})

test('Exhausted reads pause the same native handle and retry verifies the entire file before recording delivery', async (t) => {
  fastReconnect(t)
  let offline = true
  const bytes = randomBytes(131077)
  const api = await client(t, (method, params) => {
    if (method === 'transfers.read' && params.offset && offline) throw { code: 'OFFLINE', message: 'offline' }
    if (method === 'end_download' && params.commit) {
      assert.equal(api.getTransferReceipt(host, file), undefined)
      const writes = api.ipc.filter((p) => p.command === 'write_download')
      const all = Buffer.concat(writes.map((p) => Buffer.from(p.data, 'base64')))
      assert.equal(createHash('sha256').update(all).digest('hex'), file.sha256)
    }
  })
  const storage = new Map()
  window.localStorage = { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) }
  const file = { ...await api.uploadFile(host, new File([bytes], 'report.pdf')), incoming: true }
  api.syncInboxSnapshot(host, [file])
  await assert.rejects(api.downloadFile(host, file), /offline/)
  assert.deepEqual(api.ipc.map((p) => p.command), ['begin_download', 'write_download'])
  const paused = api.getInboxFileStatus(host, file)
  assert.equal(paused.status, 'paused')
  assert.equal(paused.downloadedBytes, 65536)
  assert.equal(paused.progress, 65536 / file.size)
  assert.equal(api.getPendingInboxCount(host), 1)
  offline = false
  paused.retry()
  assert.equal(api.getInboxFileStatus(host, file).status, 'downloading')
  await api.downloadFile(host, file) // A second click joins the active retry.
  assert.deepEqual(api.calls.filter((p) => p.method === 'transfers.read').map((p) => p.offset), [0, 65536, 65536, 65536, 65536, 131072])
  assert.ok(api.ipc.every((p) => p.id === api.ipc[0].id))
  assert.equal(api.ipc.at(-1).commit, true)
  assert.equal(api.getInboxFileStatus(host, file).status, 'verified')
  assert.equal(api.getTotalPendingInboxCount(), 0)
  assert.ok(storage.has('hsocial:transfer-receipts:v1'))
  assert.deepEqual((await api.reload()).getTransferReceipt(host, file), api.getTransferReceipt(host, file))
})

test('Cancellation, permission loss and failed native commit discard paused jobs without receipts', async (t) => {
  fastReconnect(t)
  let mode = 'offline'
  const api = await client(t, (method, params) => {
    if (method === 'transfers.read' && params.offset) {
      if (mode === 'offline') throw { code: 'timeout', message: 'timeout' }
      if (mode === 'revoked') throw { code: 'restricted', message: '权限已变化' }
    }
    if (method === 'end_download' && params.commit) throw new Error('校验失败')
  })
  const file = { ...await api.uploadFile(host, new File([randomBytes(65537)], 'a.txt')), incoming: true }
  const status = () => api.getInboxFileStatus(host, file)
  const rejected = async (pattern) => {
    await assert.rejects(api.downloadFile(host, file), pattern)
    assert.equal(api.getTransferReceipt(host, file), undefined)
  }
  await rejected(/timeout/)
  status().cancel()
  assert.equal(api.ipc.at(-1).commit, false)
  assert.equal(status().status, 'pending')
  await rejected(/timeout/)
  mode = 'revoked'
  await rejected(/权限/)
  assert.equal(api.ipc.at(-1).commit, false)
  assert.equal(status().status, 'pending')
  mode = 'corrupt'
  await rejected(/校验/)
  assert.equal(api.ipc.at(-1).commit, false)
  assert.equal(status().status, 'pending')
  assert.equal(api.ipc.filter((p) => p.command === 'begin_download').length, 3)
})

test('Web resume hashes both sides of the break, requires close and expires the prefix after 30 minutes', async (t) => {
  fastReconnect(t)
  let mode = 'offline'
  const api = await client(t, (method, params, result) => {
    if (method !== 'transfers.read' || !params.offset) return
    if (mode === 'offline') throw { code: 'network', message: 'network' }
    if (mode === 'corrupt') return { ...result, data: Buffer.from([0]).toString('base64') }
  })
  const bytes = Buffer.alloc(65537, 42)
  const file = { ...await api.uploadFile(host, new File([bytes], 'a.txt')), incoming: true }
  const { invoke } = window.__TAURI_INTERNALS__
  delete window.__TAURI_INTERNALS__
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const data = await invoke('bridge_rpc', JSON.parse(body))
    return { json: async () => ({ ok: true, data }) }
  })
  let saved = 0
  window.showSaveFilePicker = async () => ({
    createWritable: async () => ({
      async write(blob) { assert.deepEqual(Buffer.from(await blob.arrayBuffer()), bytes) },
      async close() {
        assert.equal(api.getTransferReceipt(host, file), undefined)
        if (mode === 'disk') throw new Error('disk full')
        saved++
      },
      async abort() {},
    }),
  })
  const download = () => api.downloadFile(host, file)
  const status = () => api.getInboxFileStatus(host, file).status
  await assert.rejects(download(), /network/)
  assert.equal(status(), 'paused')
  mode = 'corrupt'
  await assert.rejects(download(), /校验/)
  assert.equal(status(), 'pending')
  assert.equal(saved, 0)
  mode = 'disk'
  await assert.rejects(download(), /disk full/)
  assert.equal(status(), 'pending')
  mode = 'offline'
  await assert.rejects(download(), /network/)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 1800001)
  const reads = () => api.calls.filter((p) => p.method === 'transfers.read').map((p) => p.offset)
  const before = reads().length
  await assert.rejects(download(), /network/)
  assert.equal(reads()[before], 0)
  mode = 'ok'
  await download()
  assert.deepEqual(reads().slice(before), [0, 65536, 65536, 65536, 65536])
  assert.equal(saved, 1)
  assert.equal(status(), 'verified')
})

test('Upload uses the acknowledged offset and native download retries only the interrupted block', async (t) => {
  let lostWrite = false
  let lostRead = false
  const api = await client(t, (method, params) => {
    if (method === 'transfers.write' && !lostWrite) {
      lostWrite = true
      throw { code: 'OFFLINE', message: 'lost write reply' }
    }
    if (method === 'transfers.read' && params.offset === 65536 && !lostRead) {
      lostRead = true
      throw { code: 'timeout', message: 'lost read reply' }
    }
  })
  const bytes = randomBytes(131077)
  const file = await api.uploadFile(host, new File([bytes], 'report.json'))
  assert.equal(file.hostId, host)
  assert.equal(file.sha256, createHash('sha256').update(bytes).digest('hex'))
  assert.deepEqual((await api.listInbox(host)).files.map((f) => f.id), [file.id])
  const byOp = (op) => api.calls.filter((p) => p.method === 'transfers.' + op)
  assert.equal(byOp('begin').length, 2)
  assert.equal(byOp('begin')[0].requestId, byOp('begin')[1].requestId)
  assert.deepEqual(byOp('write').map((p) => p.offset), [0, 65536, 131072])
  await api.downloadFile(host, file)
  assert.deepEqual(byOp('read').map((p) => p.offset), [0, 65536, 65536, 131072])
  assert.deepEqual(api.ipc.map((p) => p.command), ['begin_download', 'write_download', 'write_download', 'write_download', 'end_download'])
  assert.equal(api.ipc[0].sha256, file.sha256)
  assert.ok(api.ipc.every((p) => p.id === api.ipc[0].id))
  assert.equal(api.ipc.at(-1).commit, true)
  const writes = api.ipc.filter((p) => p.command === 'write_download')
  assert.deepEqual(writes.map((p) => p.offset), [0, 65536, 131072])
  assert.deepEqual(Buffer.concat(writes.map((p) => Buffer.from(p.data, 'base64'))), bytes)
})

test('Cancellation, mismatched devices and revoked access never publish partial downloads', async (t) => {
  let accept = false
  const api = await client(t, (method, params) => {
    if (method === 'begin_download') return accept
    if (method === 'transfers.read' && params.offset) throw { code: 'restricted', message: '设备权限已变化，请重新连接' }
  })
  const file = await api.uploadFile(host, new File([randomBytes(65537)], 'photo.png'))
  await assert.rejects(api.downloadFile('local', file), /设备/)
  assert.equal(api.ipc.length, 0)
  await assert.rejects(api.downloadFile(host, file), /取消/)
  assert.equal(api.ipc.length, 1)
  assert.ok(!api.calls.some((p) => p.method === 'transfers.read'))
  accept = true
  await assert.rejects(api.downloadFile(host, file), /权限/)
  assert.equal(api.calls.filter((p) => p.method === 'transfers.read').length, 2)
  assert.deepEqual(api.ipc.slice(1).map((p) => p.command), ['begin_download', 'write_download', 'end_download'])
  assert.equal(api.ipc.at(-1).commit, false)
})

test('Unsupported versions, invalid offsets and mismatched digests stop the transfer', async (t) => {
  let corrupt = true
  const api = await client(t, (method, _, result) => {
    if (method === 'transfers.list') return { ...result, version: 2 }
    if (method === 'transfers.finish' && corrupt) return { ...result, sha256: '0'.repeat(64) }
    if (method === 'transfers.read') return { ...result, offset: 0 }
  })
  await assert.rejects(api.listInbox(host), /协议/)
  const input = new File(['data'], 'text.txt')
  await assert.rejects(api.uploadFile(host, input), /校验/)
  corrupt = false
  const file = await api.uploadFile(host, input)
  await assert.rejects(api.downloadFile(host, file), /偏移/)
  assert.deepEqual(api.ipc.map((p) => p.command), ['begin_download', 'end_download'])
  assert.equal(api.ipc.at(-1).commit, false)
})
