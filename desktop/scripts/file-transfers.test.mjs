import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, readdirSync, mkdirSync, linkSync, lstatSync, writeFileSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileTransfers } from '../bridge/file-transfers.mjs'
import { MobileLink } from '../bridge/mobile-link.mjs'
import { AcpHost, sanitizeSessionForClient } from '../bridge/acp-host.mjs'
import { DashboardStore } from '../bridge/dashboard-store.mjs'
import { BotManager } from '../bridge/bot-manager.mjs'
import { createRpcRegistry } from '../bridge/rpc/registry.mjs'
import { sessionsRpc } from '../bridge/rpc/sessions.mjs'

function unsafeLink(target, path) {
  try { symlinkSync(target, path) } catch (err) {
    if (process.platform !== 'win32' || err.code !== 'EPERM') throw err
    mkdirSync(target + '.dir')
    symlinkSync(target + '.dir', path, 'junction')
  }
  assert.ok(lstatSync(path).isSymbolicLink())
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'hsocial-transfer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const meta = (buf) => ({ name: '../测试/附件.pdf', mime: 'application/pdf', size: buf.length, sha256: hash(buf), requestId: randomUUID() })
const call = (service, source = {}) => (op, p) => service.dispatch(`transfers.${op}`, { ...p, ...source })
const emptyInbox = { total: 0, incoming: 0, latestId: null, latestCreatedAt: null }
const manifest = (root, id) => JSON.parse(readFileSync(join(root, `${id}.json`), 'utf8'))
async function upload(run, buf, request = meta(buf)) {
  const { id, offset, chunkBytes } = await run('begin', request)
  for (let pos = offset; pos < buf.length; pos += chunkBytes) {
    const data = buf.subarray(pos, pos + chunkBytes)
    assert.equal((await run('write', { id, offset: pos, data: data.toString('base64') })).offset, pos + data.length)
  }
  const done = await run('finish', { id })
  assert.equal(done.sha256, hash(buf))
  assert.equal(done.path, undefined)
  assert.doesNotMatch(done.name, /[/\\]/)
  return done
}

test('Chat uploads stay accessible without a toast or an inbox count, explicit inbox deliveries stay incoming', async (t) => {
  const notices = []
  const host = new MobileLink({ homeDir: setup(t), onInboxChange: (notice) => notices.push(notice) })
  t.after(() => host.dispose())
  host.devices = [{ deviceId: 'phone', role: 'mobile', grant: 'full' }]
  host.identity = { hostId: 'a'.repeat(26) }
  const source = { sourceDeviceId: 'phone', sourceGrantEpoch: 1 }
  const phone = (op, p) => host.handleMethod(host.devices[0], `transfers.${op}`, { expectedHostId: host.identity.hostId, ...p })
  const local = call(host.transfers)
  const buf = Buffer.from('same file, different purpose')
  const chat = await upload(phone, buf, { ...meta(buf), purpose: 'attachment' })
  assert.equal(chat.purpose, 'attachment')
  assert.deepEqual(await phone('finish', { id: chat.id }), chat)
  assert.deepEqual(notices, [{ channel: 'transfers:changed', added: true, incoming: false }])
  assert.deepEqual(await host.transfers.summary({}), emptyInbox)
  assert.deepEqual(await host.transfers.summary(source), emptyInbox)
  assert.deepEqual((await local('list')).files, [{ ...chat, incoming: false, canRemove: true }])
  assert.deepEqual((await phone('list')).files, [{ ...chat, incoming: false, canRemove: true }])
  assert.equal((await local('read', { id: chat.id, offset: 0 })).data, buf.toString('base64'))

  const inbox = await upload(phone, buf, { ...meta(buf), purpose: 'inbox' })
  assert.equal(inbox.purpose, 'inbox')
  assert.deepEqual(notices.at(-1), { channel: 'transfers:changed', added: true, incoming: true })
  await host.transfers.attachments([inbox.id], source, { markChatAttachment: true })
  assert.equal(notices.length, 2)
  const later = await upload(phone, buf, { ...meta(buf), purpose: 'attachment' })
  assert.deepEqual((await local('list')).files.find((f) => f.id === inbox.id), { ...inbox, incoming: true, canRemove: true })
  assert.deepEqual(await host.transfers.summary({}), { total: 1, incoming: 1, latestId: inbox.id, latestCreatedAt: inbox.createdAt })
  assert.deepEqual(await host.transfers.summary(source), { ...emptyInbox, total: 1 })
  await local('remove', { id: later.id, confirmed: true })
  assert.deepEqual(notices.slice(2), [true, false].map((added) => ({ channel: 'transfers:changed', added, incoming: false })))
})

test('Purpose is validated on begin and reload and cannot be changed or omitted on resume', async (t) => {
  const root = setup(t)
  const first = new FileTransfers(root, { recipients: () => [{ deviceId: 'phone' }] })
  const run = call(first)
  const buf = Buffer.from('resume')
  for (const purpose of [null, '', 'chat', true, 1, ['attachment']]) {
    await assert.rejects(run('begin', { ...meta(buf), purpose }), { code: 'TRANSFER', message: '无效的传输用途' })
  }
  await assert.rejects(run('begin', { ...meta(buf), purpose: 'attachment', recipientDeviceId: 'phone' }),
    { code: 'TRANSFER', message: '投递给手机的文件不能标记为聊天附件' })
  assert.deepEqual(readdirSync(root), [])
  const requests = [meta(buf), { ...meta(buf), purpose: 'inbox' }, { ...meta(buf), purpose: 'attachment' }]
  const pending = await Promise.all(requests.map((request) => run('begin', request)))
  first.dispose()
  const next = new FileTransfers(root)
  const resume = call(next)
  for (const [i, request] of requests.entries()) {
    const { id } = pending[i]
    assert.equal(manifest(root, id).purpose, request.purpose)
    for (const { purpose } of requests) {
      if (purpose !== request.purpose) await assert.rejects(resume('begin', { ...request, purpose }), /文件或授权已改变，请重新传输/)
    }
    assert.equal((await upload(resume, buf, request)).id, id)
    assert.equal(manifest(root, id).purpose, request.purpose)
  }
  next.dispose()
  for (const [i, purpose] of [null, 'unknown'].entries()) {
    const { id } = pending[i]
    writeFileSync(join(root, `${id}.json`), JSON.stringify({ ...manifest(root, id), purpose }))
  }
  const restarted = new FileTransfers(root)
  t.after(() => restarted.dispose())
  assert.deepEqual((await call(restarted)('list')).files.map((f) => [f.id, f.purpose]), [[pending[2].id, 'attachment']])
})

test('Legacy classification requires a verified batch and the exact uploading device, then persists and refreshes once', async (t) => {
  const root = setup(t)
  const changes = []
  const svc = new FileTransfers(root, { validate: () => ({ valid: true, epoch: 1, grant: 'full' }), onChange: (e) => changes.push(e) })
  const source = { sourceDeviceId: 'hub', viaDeviceId: 'phone', sourceGrantEpoch: 1 }
  const buf = Buffer.from('preview')
  const file = await upload(call(svc, source), buf, { ...meta(buf), name: 'chat.txt' })
  assert.equal(file.purpose, 'inbox')
  assert.equal(changes[0].incoming, true)
  const mark = { markChatAttachment: true }
  await call(svc, source)('preview', { id: file.id })
  await svc.attachments([file.id], source)
  await svc.attachments([file.id], {}, mark)
  await assert.rejects(svc.attachments([file.id], { ...source, viaDeviceId: 'other' }, mark), /无权/)
  await assert.rejects(svc.attachments([file.id, `ft_${randomUUID()}`], source, mark), /无权/)
  assert.equal(manifest(root, file.id).purpose, undefined)
  assert.equal((await svc.summary({})).incoming, 1)
  assert.equal(changes.length, 1)
  const [attached] = await svc.attachments([file.id], source, mark)
  assert.equal(attached.purpose, 'attachment')
  await svc.attachments([file.id], source, mark)
  assert.deepEqual(changes.map(({ added, incoming }) => [added, incoming]), [[true, true], [false, false]])
  assert.equal(manifest(root, file.id).purpose, 'attachment')
  svc.dispose()
  const restarted = new FileTransfers(root)
  t.after(() => restarted.dispose())
  assert.deepEqual(await restarted.summary({}), emptyInbox)
  assert.deepEqual((await call(restarted)('list')).files, [{ ...file, purpose: 'attachment', incoming: false, canRemove: true }])
})

test('Legacy phone submissions through acp.prompt and foreground bots.chat clear the badge and survive restart', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hsocial-transfer-chat-'))
  const prev = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = root
  const store = new DashboardStore(() => {})
  const acpHost = new AcpHost({ store, emitEvent() {} })
  acpHost.listAgents = async () => ({ agents: [{ id: 'codex', installed: true, binary: 'test', models: [] }] })
  acpHost._executeTurn = async () => {}
  const manager = new BotManager({ homeDir: join(root, 'bots'), acpHost, autonomous: false })
  const rpc = createRpcRegistry({ modules: [sessionsRpc], context: { acpHost } })
  const notices = []
  const mobile = new MobileLink({
    homeDir: join(root, 'mobile'),
    onInboxChange: (event) => notices.push(event),
    dispatch: (method, params) => method === 'bots.chat' ? manager.sendChatMessage(params) : rpc.dispatch(method, params, { remote: true }),
  })
  t.after(async () => {
    acpHost.activeRuns.clear()
    manager.dispose()
    await acpHost.dispose()
    mobile.dispose()
    store.saveNow()
    if (prev === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = prev
    rmSync(root, { recursive: true, force: true })
  })
  const phone = { deviceId: 'phone', role: 'mobile', grant: 'full' }
  mobile.devices = [phone]
  mobile.identity = { hostId: 'a'.repeat(26) }
  acpHost.transfers = mobile.transfers
  acpHost.attachDeviceGrantValidator((id) => mobile.getDeviceGrantState(id))
  await manager.init()
  const bot = await manager.upsertBot({ templateId: 'office', handle: 'chat' })
  const send = (method, params) => mobile.handleMethod(phone, method, { ...params, expectedHostId: mobile.identity.hostId })
  for (const method of ['acp.prompt', 'bots.chat']) {
    const file = await upload((op, params) => send(`transfers.${op}`, params), Buffer.from(method))
    assert.equal((await mobile.transfers.summary({})).incoming, 1)
    const { sessionId } = await send(method, { agentId: 'codex', botId: bot.id, text: 'read', attachmentIds: [file.id] })
    assert.equal(store.getSession(sessionId).entries.find((e) => e.kind === 'user').attachments[0].id, file.id)
    assert.deepEqual(notices.splice(0), [
      { channel: 'transfers:changed', added: true, incoming: true },
      { channel: 'transfers:changed', added: false, incoming: false },
    ])
    assert.deepEqual(await mobile.transfers.summary({}), emptyInbox)
  }
  const restarted = new FileTransfers(mobile.transfers.dir)
  t.after(() => restarted.dispose())
  assert.deepEqual((await call(restarted)('list')).files.map((f) => f.purpose), ['attachment', 'attachment'])
  assert.deepEqual(await restarted.summary({}), emptyInbox)
})

test('Reconciliation is serialized and idempotent, and migrates only completed, referenced legacy transfers', async (t) => {
  const root = setup(t)
  const changes = []
  const svc = new FileTransfers(root, { onChange: (event) => changes.push(event) })
  t.after(() => svc.dispose())
  const local = call(svc)
  const buf = Buffer.from('identical content')
  const legacy = await upload(local, buf)
  const inbox = await upload(local, buf, { ...meta(buf), purpose: 'inbox' })
  const unrelated = await upload(local, buf)
  const pending = await local('begin', meta(buf))
  const refs = new Set([legacy.id, inbox.id, pending.id, `ft_${randomUUID()}`])
  changes.length = 0
  const before = (id) => readFileSync(join(root, `${id}.json`), 'utf8')
  const unchanged = [inbox, unrelated, pending].map((f) => before(f.id))
  await Promise.all([svc.reconcileReferencedAttachments(refs), svc.reconcileReferencedAttachments(refs)])
  assert.deepEqual(changes.map(({ added, incoming }) => [added, incoming]), [[false, false]])
  assert.equal(manifest(root, legacy.id).purpose, 'attachment')
  assert.deepEqual([inbox, unrelated, pending].map((f) => before(f.id)), unchanged)
  assert.deepEqual(await svc.summary({}), { ...emptyInbox, total: 2 })
})

test('Unsafe manifest replacement cannot relabel a file in memory or prevent other historical repairs', async (t) => {
  const root = setup(t)
  const svc = new FileTransfers(root)
  t.after(() => svc.dispose())
  const bad = await upload(call(svc), Buffer.from('first'))
  const good = await upload(call(svc), Buffer.from('second'))
  const path = join(root, `${bad.id}.json`)
  const target = join(root, 'untouched')
  writeFileSync(target, 'intact')
  unlinkSync(path)
  unsafeLink(target, path)
  await assert.rejects(svc.attachments([bad.id], {}, { markChatAttachment: true }), { code: 'TRANSFER' })
  await svc.reconcileReferencedAttachments(new Set([bad.id, good.id]))
  assert.equal(readFileSync(target, 'utf8'), 'intact')
  assert.ok(lstatSync(path).isSymbolicLink())
  assert.equal((await svc.attachments([bad.id], {}))[0].purpose, 'inbox')
  assert.equal(manifest(root, good.id).purpose, 'attachment')
})

test('Startup reconciliation reads cold sessions, queues, suspended turns and local bot jobs without populating the detail cache', async (t) => {
  const root = setup(t)
  const prev = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = root
  t.after(() => { if (prev === undefined) delete process.env.HSOCIAL_HOME; else process.env.HSOCIAL_HOME = prev })
  const dir = join(root, 'mobile', 'inbox')
  const original = new FileTransfers(dir)
  const buf = Buffer.from('same')
  const files = []
  for (let i = 0; i < 7; i++) files.push(await upload(call(original), buf))
  const [cold, queued, suspended, job, remote, textOnly, unsafe] = files
  original.dispose()
  const store = new DashboardStore(() => {})
  store.upsertSession({ id: 'cold', entries: [{ id: 'user', kind: 'user', text: textOnly.id, attachments: [cold] }] })
  store.upsertSession({ id: 'queue', entries: [], queuedPrompts: [{ id: 'q', text: 'read', attachmentIds: [queued.id] }] })
  store.upsertSession({ id: 'paused', entries: [], resume: { at: Date.now(), turn: { text: 'read', attachmentIds: [suspended.id] } } })
  store.upsertSession({ id: 'changed', entries: [] })
  assert.ok(store.saveNow())
  const loaded = new DashboardStore(() => {})
  assert.ok(loaded.repository.fromIndex)
  assert.equal(loaded.repository.details.has('cold'), false)
  const cache = loaded.sessionCacheStats()
  const changed = join(loaded.sessionsDir, 'changed.json')
  writeFileSync(changed, JSON.stringify({ id: 'changed', entries: [{ attachments: [unsafe] }] }))
  const botsDir = join(root, 'bots')
  mkdirSync(botsDir, { mode: 0o700 })
  writeFileSync(join(botsDir, 'bots.json'), JSON.stringify({ bots: [{ handle: 'tester', workLedger: [
    { targetHostId: 'local', attachmentIds: [job.id] },
    { targetHostId: 'remote', attachmentIds: [remote.id] },
  ] }] }), { mode: 0o600 })
  const manager = new BotManager({ homeDir: botsDir, autonomous: false })
  t.after(() => manager.dispose())
  await manager.init()
  const refreshes = []
  const restarted = new FileTransfers(dir, { onChange: (event) => refreshes.push(event) })
  t.after(() => restarted.dispose())
  await restarted.reconcileHistory(loaded, manager.bots)
  assert.deepEqual(refreshes.map(({ added, incoming }) => [added, incoming]), [[false, false]])
  assert.deepEqual(loaded.sessionCacheStats(), cache)
  for (const file of [cold, queued, suspended, job]) assert.equal(manifest(dir, file.id).purpose, 'attachment')
  for (const file of [remote, textOnly, unsafe]) assert.equal(manifest(dir, file.id).purpose, undefined)
  assert.deepEqual(await restarted.summary({}), { ...emptyInbox, total: 3 })
})

test('FileTransfers canonicalizes spool root with native realpath matching fs/promises.realpath', async (t) => {
  const root = setup(t)
  const svc = new FileTransfers(root)
  t.after(() => svc.dispose())
  const bytes = randomBytes(1024)
  const done = await upload(call(svc), bytes)
  const [file] = await svc.attachments([done.id], {})
  assert.equal(file.path, await (await import('node:fs/promises')).realpath(file.path))
})

test('Transfer resume after restart, duplicate ACK, collision-safe names, bounded chunk and verified download', async (t) => {
  const root = setup(t)
  const buf = randomBytes(134513)
  const request = meta(buf)
  const a = call(new FileTransfers(root))
  const { id } = await a('begin', request)
  const part = lstatSync(join(root, id + '.part'))
  assert.ok(part.isFile() && part.nlink === 1)
  // Windows exposes 0666 for writable files regardless of the directory ACL.
  if (process.platform !== 'win32') assert.equal(part.mode & 0o777, 0o600)
  await assert.rejects(a('write', { id, offset: 0, data: buf.toString('base64') }))
  const block = { id, offset: 0, data: buf.subarray(0, 131).toString('base64') }
  const writes = await Promise.allSettled([a('write', block), a('write', block)])
  assert.equal(writes.filter((r) => r.status === 'fulfilled').length, 1)
  await assert.rejects(a('finish', { id }))
  const b = call(new FileTransfers(root))
  assert.equal((await b('begin', request)).offset, 131)
  const done = await upload(b, buf, request)
  assert.equal(done.id, id)
  assert.deepEqual(await b('finish', { id }), done)
  const other = await upload(b, buf)
  assert.notEqual(other.id, id)
  let result = Buffer.alloc(0)
  while (result.length < buf.length) {
    const part = await b('read', { id, offset: result.length })
    result = Buffer.concat([result, Buffer.from(part.data, 'base64')])
    assert.equal(part.offset, result.length)
  }
  assert.deepEqual(result, buf)
  assert.equal((await b('list')).files.length, 2)
  await b('remove', { id, confirmed: true })
  await assert.rejects(b('read', { id, offset: 0 }))
  assert.equal((await b('list')).files.length, 1)
})

test('Reserved extensions stay intact and either interruption of the atomic publish is recoverable', async (t) => {
  const root = setup(t)
  const bytes = randomBytes(123)
  for (const ext of ['json', 'PART', 'xlsx']) {
    const request = { ...meta(bytes), name: `document.${ext}` }
    const before = new FileTransfers(root)
    const { id } = await call(before)('begin', request)
    await call(before)('write', { id, data: bytes.toString('base64'), offset: 0 })
    before.dispose()
    const partial = join(root, id + '.part')
    const finished = join(root, id + (ext === 'xlsx' ? '.' : '.data.') + ext)
    linkSync(partial, finished)
    const middle = new FileTransfers(root)
    assert.equal((await upload(call(middle), bytes, request)).id, id)
    middle.dispose()
    linkSync(finished, partial)
    const after = new FileTransfers(root)
    const [f] = await after.attachments([id], {})
    assert.equal(f.name, request.name)
    assert.deepEqual(readFileSync(f.path), bytes)
    assert.equal(lstatSync(finished).nlink, 1)
    await call(after)('remove', { id, confirmed: true })
    after.dispose()
  }
  assert.deepEqual(readdirSync(root), [])
})

test('Cancellation, quota, corrupted data, stale epoch and symlink are rejected before use', async (t) => {
  const root = setup(t)
  const state = { valid: true, grant: 'confirm_writes', epoch: 3 }
  const spool = new FileTransfers(root, { validate: () => state })
  const run = call(spool, { sourceDeviceId: 'paired', sourceGrantEpoch: 3 })
  const buf = randomBytes(17)
  const { id } = await run('begin', { ...meta(buf), sha256: '0'.repeat(64) })
  await run('write', { id, offset: 0, data: buf.toString('base64') })
  await assert.rejects(run('finish', { id }), /校验/)
  assert.deepEqual(readdirSync(root), [])
  await assert.rejects(run('begin', { ...meta(buf), size: 65 * 1024 * 1024 }))
  const pending = await Promise.all([1, 2, 3].map(() => run('begin', meta(buf))))
  await assert.rejects(run('begin', meta(buf)), /同时/)
  for (const task of pending) await run('cancel', { id: task.id })
  assert.deepEqual(readdirSync(root), [])
  const done = await upload(run, buf)
  const file = join(root, `${done.id}.pdf`)
  const target = join(root, 'other')
  writeFileSync(target, randomBytes(buf.length))
  unlinkSync(file)
  unsafeLink(target, file)
  await assert.rejects(run('read', { id: done.id, offset: 0 }))
  await assert.rejects(spool.attachments([done.id], {}))
  state.epoch++
  await assert.rejects(run('list'), /权限/)
})

test('Direct and proxied inbox ownership, explicit PC to phone delivery and per-hop write ceiling', async (t) => {
  const root = setup(t)
  const hostId = 'a'.repeat(26)
  const hubPeer = { role: 'peer', deviceId: 'pc', grant: 'full' }
  const a = { role: 'mobile', deviceId: 'a', name: 'iPhone', grant: 'confirm_writes' }
  const b = { ...a, deviceId: 'b' }
  function link(name, devices, callMeshPeer) {
    const l = new MobileLink({ homeDir: join(root, name), dispatch: async (_, p) => p, subscribeEvents: () => () => {}, callMeshPeer })
    l.devices = devices
    l.identity = { hostId }
    t.after(() => l.dispose())
    return l
  }
  const cloud = link('cloud', [hubPeer])
  const hub = link('hub', [a, b], (_, method, params) => cloud.handleMethod(hubPeer, method, params))
  const route = (device, method, params) => hub.handleMethod(device, 'mobile.peers.call', { hostId, method, params })
  const proxy = (device) => (op, p) => route(device, `transfers.${op}`, { ...p, viaDeviceId: 'a', sourceDeviceId: 'other' })
  const content = randomBytes(83021)
  const file = await upload(proxy(a), content)
  assert.equal((await proxy(a)('list')).files[0].incoming, false)
  assert.equal((await proxy(b)('list')).files.length, 0)
  await assert.rejects(proxy(b)('read', { id: file.id, offset: 0 }))
  const params = await route(a, 'acp.prompt', { attachmentIds: [file.id] })
  const [attachment] = await cloud.transfers.attachments(params.attachmentIds, params)
  assert.deepEqual(readFileSync(attachment.path), content)
  await assert.rejects(cloud.transfers.attachments(params.attachmentIds, { ...params, viaDeviceId: 'b' }))
  await assert.rejects(route(a, 'acp.prompt', { attachments: [{ path: '/raw-path' }] }))
  await assert.rejects(route(a, 'transfers.list', { expectedHostId: 'wrong' }))
  const sent = await upload(call(hub.transfers), content, { ...meta(content), recipientDeviceId: a.deviceId })
  const direct = (device, op, p = {}) => hub.handleMethod(device, `transfers.${op}`, { expectedHostId: hostId, ...p })
  assert.equal((await direct(a, 'list')).files[0].id, sent.id)
  const reply = await upload((op, p) => direct(a, op, p), content)
  const directions = (list) => Object.fromEntries(list.files.map((f) => [f.id, [f.incoming, f.canRemove]]))
  assert.deepEqual(directions(await direct(a, 'list')), { [sent.id]: [true, false], [reply.id]: [false, true] })
  assert.deepEqual(directions(await call(hub.transfers)('list')), { [sent.id]: [false, true], [reply.id]: [true, true] })
  assert.deepEqual(await hub.transfers.summary({}), { total: 2, incoming: 1, latestId: reply.id, latestCreatedAt: reply.createdAt })
  assert.equal((await direct(b, 'list', { viaDeviceId: 'a' })).files.length, 0)
  await assert.rejects(direct(a, 'remove', { id: sent.id, confirmed: true }))
  const prompts = []
  const botHost = {
    transfers: hub.transfers,
    createSession: () => ({ id: 'mock' }),
    sendPrompt: async (p) => prompts.push(await hub.transfers.attachments(p.attachmentIds, p)),
  }
  const destination = { hostId, name: 'Cloud', online: true, grant: 'full' }
  const manager = new BotManager({ homeDir: join(root, 'bots'), acpHost: botHost, peerMesh: {
    status: () => ({ peers: [destination] }),
    async callPeer(id, method, p) {
      assert.equal(id, hostId)
      const ctx = await cloud.handleMethod(hubPeer, method, p)
      prompts.push(await cloud.transfers.attachments(ctx.attachmentIds, ctx))
      return { sessionId: 'remote-task' }
    },
  } })
  t.after(() => manager.dispose())
  await manager.init()
  const bot = await manager.upsertBot({ templateId: 'office', handle: 'remote' })
  const chat = async (phone, id, dest) => manager.sendChatMessage(await hub.handleMethod(phone, 'bots.chat', {
    expectedHostId: hostId, botId: bot.id, background: true, targetHostId: dest, text: 'read', attachmentIds: [id],
  }))
  await chat(a, sent.id, 'local')
  assert.equal(manifest(hub.transfers.dir, sent.id).purpose, undefined, 'recipient must not relabel the desktop delivery')
  await chat(a, file.id, hostId)
  assert.deepEqual(prompts.map(([f]) => f.id), [sent.id, file.id])
  await assert.rejects(chat(b, file.id, hostId), /无权/)
  destination.online = false
  await assert.rejects(chat(a, file.id, hostId), /离线/)
  assert.equal(prompts.length, 2)
  await chat(a, reply.id, 'local')
  assert.equal(prompts.at(-1)[0].purpose, 'attachment')
  const restarted = new FileTransfers(hub.transfers.dir)
  t.after(() => restarted.dispose())
  assert.deepEqual(await restarted.summary({}), { ...emptyInbox, total: 1 })
  assert.deepEqual(directions(await direct(a, 'list')), { [sent.id]: [true, false], [reply.id]: [false, true] })
  assert.equal((await call(restarted)('list')).files.find((f) => f.id === reply.id).purpose, 'attachment')
  hubPeer.grant = 'readonly'
  await assert.rejects(proxy(a)('begin', meta(content)), /只读/)
  hubPeer.grant = 'full'
  a.grant = 'readonly'
  await assert.rejects(proxy(a)('begin', meta(content)), /只读/)
  await assert.rejects(direct(a, 'begin', meta(content)), /只读/)
})

test('Mobile welcome isolates offline deliveries and a reconnected phone resumes the verified original', async (t) => {
  const host = new MobileLink({ homeDir: setup(t), advertiseLan: false })
  t.after(() => host.dispose())
  const hostId = 'h'.repeat(26)
  host.identity = { hostId, staticKey: { publicKey: Buffer.alloc(32) } }
  host.emitStatus = () => {}
  host.mutateDevices = async () => {}
  host.devices = ['a', 'b', 'pc'].map((deviceId) => ({ deviceId, role: deviceId === 'pc' ? 'peer' : 'mobile', grant: 'readonly' }))
  host.deviceGrantEpochs.set('a', 7)
  const connect = async (deviceId) => {
    const messages = []
    const peer = Object.assign(host.attachPeer({ kind: 'relay', close() {} }), {
      deviceId, stage: 'hello', channel: { sendJson: (msg) => messages.push(msg) },
    })
    await host.openPeer(peer)
    assert.deepEqual(messages.map((m) => m.type), ['welcome'])
    assert.deepEqual(messages[0].transfers, { version: 1, chunkBytes: 65536, maxBytes: 64 * 1024 * 1024, hash: 'sha256' })
    assert.ok(!JSON.stringify(messages).includes('private-report.pdf'))
    return { peer, welcome: messages[0] }
  }
  host.dropPeer((await connect('a')).peer)
  const bytes = randomBytes(131081)
  const request = { ...meta(bytes), name: 'private-report.pdf', recipientDeviceId: 'a' }
  const file = await upload(call(host.transfers), bytes, request)
  await call(host.transfers)('begin', { ...request, requestId: randomUUID() })
  const a = await connect('a')
  assert.deepEqual(a.welcome.inbox, { total: 1, incoming: 1, latestId: file.id, latestCreatedAt: file.createdAt })
  const b = await connect('b')
  assert.deepEqual(b.welcome.inbox, { total: 0, incoming: 0, latestId: null, latestCreatedAt: null })
  assert.ok(!JSON.stringify(b.welcome).includes(file.id))
  assert.ok(!('inbox' in (await connect('pc')).welcome))
  await assert.rejects(host.transfers.summary({ sourceDeviceId: 'a', sourceGrantEpoch: 6 }), /权限/)
  const read = (peer, offset) => host.handleMethod(peer, 'transfers.read', { expectedHostId: hostId, id: file.id, offset })
  const first = await read(a.peer, 0)
  assert.equal(first.offset, 65536)
  host.dropPeer(a.peer)
  await assert.rejects(read(b.peer, first.offset), /无权/)
  const resumed = await connect('a')
  const chunks = [Buffer.from(first.data, 'base64')]
  for (let offset = first.offset; offset < bytes.length;) {
    const next = await read(resumed.peer, offset)
    chunks.push(Buffer.from(next.data, 'base64'))
    offset = next.offset
  }
  assert.equal(hash(Buffer.concat(chunks)), file.sha256)
  host.dropPeer(resumed.peer)
  host.transfers.summary = async () => { throw new Error('unavailable') }
  assert.ok(!('inbox' in (await connect('a')).welcome))
})

test('A queued summary cannot put events before welcome or outlive the authenticated grant', { timeout: 3000 }, async (t) => {
  const host = new MobileLink({ homeDir: setup(t), advertiseLan: false })
  t.after(() => host.dispose())
  host.identity = { hostId: 'h'.repeat(26), staticKey: { publicKey: Buffer.alloc(32) } }
  host.emitStatus = () => {}
  host.mutateDevices = async () => {}
  host.devices = [{ deviceId: 'a', role: 'mobile', grant: 'readonly' }]
  const messages = []
  const open = () => host.openPeer(Object.assign(host.attachPeer({ kind: 'relay', close() {} }), {
    stage: 'hello', deviceId: 'a', channel: { sendJson: (msg) => messages.push(msg) },
  }))
  let release, scope
  host.transfers.summary = (source) => new Promise((resolve) => { scope = source; release = resolve })
  const opening = open()
  assert.deepEqual(scope, { sourceDeviceId: 'a', sourceGrantEpoch: 1 })
  host.transfers.onChange({ recipient: 'a', added: true })
  assert.deepEqual(messages, [])
  host.deviceGrantEpochs.set('a', 2)
  release({ total: 1, incoming: 1 })
  await opening
  assert.deepEqual(messages, [{ type: 'closing', reason: 'restricted' }])
  await open() // Busy spool: welcome must still complete without a hint.
  assert.equal(messages.at(-1).type, 'welcome')
  assert.ok(!('inbox' in messages.at(-1)))
})

test('Only the addressed phone receives an inbox change, with no file metadata or duplicate delivery', async (t) => {
  const local = []
  const host = new MobileLink({ homeDir: setup(t), onInboxChange: (notice) => local.push(notice) })
  t.after(() => { host.peers.clear(); host.dispose() })
  const messages = []
  for (const deviceId of ['first', 'second']) {
    host.devices.push({ deviceId, role: 'mobile', grant: 'readonly' })
    host.peers.add({ deviceId, role: 'mobile', stage: 'open', channel: { sendJson: (msg) => messages.push([deviceId, msg]) } })
  }
  const run = call(host.transfers)
  const data = randomBytes(135)
  const file = await upload(run, data, { ...meta(data), recipientDeviceId: 'first' })
  await run('finish', { id: file.id })
  await run('remove', { id: file.id, confirmed: true })
  assert.deepEqual(messages, [true, false].map((added) => ['first', { type: 'event', event: { channel: 'transfers:changed', added } }]))
  assert.deepEqual(local, [true, false].map((added) => ({ channel: 'transfers:changed', incoming: false, added })))
  await upload(call(host.transfers, { sourceDeviceId: 'first', sourceGrantEpoch: 1, permissionCeiling: 'confirm_writes' }), data)
    .then(() => assert.fail('readonly upload accepted'), (err) => assert.match(err.message, /权限/))
  host.devices[0].grant = 'confirm_writes'
  await upload(call(host.transfers, { sourceDeviceId: 'first', sourceGrantEpoch: 1 }), data)
  assert.equal(local.at(-1).incoming, true)
  assert.equal(messages.length, 2)
})

test('Shared large originals use the export index and stop serving immediately on unshare', async (t) => {
  const root = setup(t)
  const project = { path: root, name: 'Demo', id: 'prj_test' }
  const buf = randomBytes(11 * 1024 * 1024)
  mkdirSync(join(root, 'exports'))
  writeFileSync(join(root, 'exports', 'report.pptx'), buf)
  let shared = [project]
  const run = call(new FileTransfers(join(root, 'spool'), { projects: () => shared }))
  await assert.rejects(run('openExport', { target: join(root, 'exports', 'report.pptx') }))
  const f = await run('openExport', { target: 'project-exports/prj_test/report.pptx' })
  assert.equal(f.sha256, hash(buf))
  assert.equal((await run('read', { id: f.id, offset: 0 })).offset, 65536)
  shared = []
  await assert.rejects(run('read', { id: f.id, offset: 65536 }))
})

test('Agent receives a verified local file on initial send, live follow-up and persistent queue, no paths in transcript', async (t) => {
  const root = setup(t)
  const prev = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = root
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent() {} })
  t.after(async () => { await host.dispose(); store.saveNow(); if (prev) process.env.HSOCIAL_HOME = prev; else delete process.env.HSOCIAL_HOME })
  host.transfers = new FileTransfers(join(root, 'mobile', 'inbox'))
  t.after(() => host.transfers.dispose())
  const file = await upload(call(host.transfers), Buffer.from('sample data'))
  host.listAgents = async () => ({ agents: [{ id: 'codex', installed: true, binary: 'test', models: [] }] })
  let prompt
  host._executeTurn = async (_, __, text) => { prompt = text }
  const params = { agentId: 'codex', text: 'analyze', attachmentIds: [file.id] }
  const { sessionId } = await host.sendPrompt(params)
  assert.ok(prompt.includes(`${file.id}.pdf`))
  assert.equal(manifest(host.transfers.dir, file.id).purpose, 'attachment')
  const restarted = new FileTransfers(host.transfers.dir)
  t.after(() => restarted.dispose())
  assert.deepEqual(await restarted.summary({}), emptyInbox)
  const run = host.activeRuns.get(sessionId)
  run.steerer = async (text, full) => { assert.equal(text, 'analyze'); assert.equal(full, prompt); return true }
  assert.equal((await host.sendPrompt({ ...params, sessionId })).steered, true)
  run.steerer = null
  assert.equal((await host.sendPrompt({ ...params, sessionId })).queued, true)
  assert.ok(store.saveNow())
  const session = new DashboardStore(() => {}).getSession(sessionId)
  assert.deepEqual(session.queuedPrompts[0].attachmentIds, [file.id])
  assert.equal(session.entries.find((e) => e.kind === 'user').attachments[0].name, file.name)
  const live = store.getSession(sessionId)
  const path = (await host.transfers.attachments([file.id], {}))[0].path
  live.entries.push({ id: 'log', kind: 'tool', command: `cat ${path}`, output: path })
  assert.ok(!JSON.stringify(sanitizeSessionForClient(live)).includes(root))
  host.activeRuns.delete(sessionId)
})

test('Delegation lists only current-turn attachments and requires approval before cross-host copy', async (t) => {
  const root = setup(t)
  const prev = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = root
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent() {} })
  const other = new FileTransfers(join(root, 'target'))
  host.transfers = new FileTransfers(join(root, 'source'))
  t.after(async () => {
    other.dispose(); host.transfers.dispose(); await host.dispose(); store.saveNow()
    if (prev) process.env.HSOCIAL_HOME = prev; else delete process.env.HSOCIAL_HOME
  })
  const buf = randomBytes(100002)
  const file = await upload(call(host.transfers), buf)
  const hidden = await upload(call(host.transfers), randomBytes(1))
  const session = host.createSession({ permissionMode: 'confirm_writes', agentId: 'codex' })
  const active = { turnId: 'one', permissionMode: 'confirm_writes', attachmentIds: new Set([file.id]), sentAttachments: new Map() }
  host.activeRuns.set(session.id, active)
  const target = { hostId: 'a'.repeat(26), online: true, grant: 'confirm_writes', name: 'Server' }
  const calls = []
  host.attachPeerMesh({
    listTargets: async () => ({ targets: [] }),
    status: () => ({ peers: [target] }),
    resolvePeer: (id) => id === target.hostId ? { hostId: id, conn: { host: target } } : null,
    callPeer: async (id, method, params) => {
      assert.equal(id, target.hostId)
      assert.equal(params.expectedHostId, target.hostId)
      assert.ok(!JSON.stringify(params).includes(root))
      calls.push(method)
      if (method === 'transfers.begin') assert.equal(params.purpose, 'attachment')
      if (method === 'peer.collab') return { session_id: 'child', ids: params.args.attachment_ids }
      return other.dispatch(method, params)
    },
  })
  const invoke = (tool, args) => host._handleCollabCall({ callerSessionId: session.id, tool, args })
  const files = await invoke('list_attachments')
  assert.deepEqual(files.files.map((f) => f.id), [file.id])
  assert.ok(!JSON.stringify(files).includes(root))
  const send = (id) => invoke('send_attachment', { host: target.hostId, id })
  await assert.rejects(send(hidden.id), /当前任务/)
  active.permissionMode = 'readonly'
  await assert.rejects(send(file.id), /只读/)
  active.permissionMode = 'confirm_writes'
  const delegate = (id) => invoke('start_session', { host: target.hostId, prompt: 'read', attachment_ids: [id] })
  await assert.rejects(delegate(file.id), /先将附件/)
  host._promptUserPermission = async () => 'reject'
  await assert.rejects(send(file.id), /拒绝/)
  assert.deepEqual(calls, [])
  host._promptUserPermission = async (_, prompt) => { assert.ok(prompt.includes(target.hostId)); return 'allow_once' }
  const copy = await send(file.id)
  assert.notEqual(copy.id, file.id)
  assert.equal(manifest(host.transfers.dir, file.id).purpose, undefined)
  assert.equal((await call(other)('list')).files[0].purpose, 'attachment')
  assert.deepEqual(await other.summary({}), emptyInbox)
  assert.deepEqual(readFileSync((await other.attachments([copy.id], {}))[0].path), buf)
  assert.deepEqual((await delegate(copy.id)).ids, [copy.id])
  host.activeRuns.delete(session.id)
  await assert.rejects(invoke('list_attachments'), /当前任务/)
})

test('Attachments preview by id with their original name, within the same access rules as reading them', async (t) => {
  const root = setup(t)
  const grants = { phone: { valid: true, epoch: 1, grant: 'confirm_writes' }, other: { valid: true, epoch: 1, grant: 'full' } }
  const service = new FileTransfers(root, { validate: (id) => grants[id] })
  t.after(() => service.dispose())
  const local = call(service)
  const phone = call(service, { sourceDeviceId: 'phone', sourceGrantEpoch: 1 })
  const other = call(service, { sourceDeviceId: 'other', sourceGrantEpoch: 1 })
  const png = randomBytes(300)
  const image = await upload(phone, png, { ...meta(png), name: '截图.png' })
  const shown = await local('preview', { id: image.id })
  assert.deepEqual([shown.file.id, shown.file.name, shown.file.kind], [`attachment/${image.id}`, '截图.png', 'image'])
  assert.deepEqual(Buffer.from(shown.base64, 'base64'), png)
  assert.doesNotMatch(JSON.stringify(shown.file), /hsocial-transfer-/)
  assert.equal((await phone('preview', { id: image.id })).file.size, 300)
  await assert.rejects(other('preview', { id: image.id }), /无权访问/)

  const code = Buffer.from('export const a = 1')
  const source = await upload(local, code, { ...meta(code), name: 'a.ts' })
  assert.equal((await local('preview', { id: source.id })).text, 'export const a = 1')
  const large = Buffer.alloc(8 * 1024 * 1024 + 1, 65)
  const big = await upload(phone, large, { ...meta(large), name: 'big.txt' })
  await assert.rejects(phone('preview', { id: big.id }), /跨设备预览上限/)
  assert.equal((await local('preview', { id: big.id })).file.size, large.length)
  await local('remove', { id: image.id, confirmed: true })
  await assert.rejects(local('preview', { id: image.id }), /不存在/)
})
