import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { physicalTmpdir } from './physical-tmpdir.mjs'
import { MemoryStore } from '../bridge/memory-store.mjs'
import { WikiStore } from '../bridge/wiki-store.mjs'
import { MobileLink } from '../bridge/mobile-link.mjs'
import { deviceIdFor } from '../bridge/mobile-noise.mjs'
import { createRpcRegistry } from '../bridge/rpc/registry.mjs'
import { reversePeerRpc, startPeerSync, syncRpc } from '../bridge/rpc/sync.mjs'
import { PeerMesh } from '../bridge/peer-mesh.mjs'
import { PeerSyncEngine } from '../bridge/sync/sync-engine.mjs'
import { WikiRound } from '../bridge/sync/wiki-round.mjs'
import { PAGE_MAX } from '../bridge/wiki/io.mjs'
import { defer, removeTemp } from './test-teardown.mjs'

async function temp(t) {
  const root = await mkdtemp(join(physicalTmpdir(), 'hsocial-peer-sync-'))
  defer(t, () => removeTemp(root))
  return root
}

async function until(predicate) {
  for (let i = 0; i < 300; i++) {
    if (await predicate()) return
    await delay(20)
  }
  assert.fail('等待同步超时')
}

// Only the wire is in-process. Calls use the reverse Noise connection's
// authenticated-key adapter, live MobileLink grants and the actual registries.
async function pair(t, grant = 'full', debounceMs = 60_000) {
  const root = await temp(t)
  const make = letter => ({ id: letter.repeat(26), key: randomBytes(32), events: [], calls: [], dir: join(root, letter) })
  const a = make('a'), b = make('b')
  for (const [s, other] of [[a, b], [b, a]]) {
    const target = s === a ? 'desktop' : 'daemon'
    const registry = createRpcRegistry({ target, modules: [syncRpc], context: () => ({ syncEngine: s.engine }) })
    s.rpc = (method, params) => registry.dispatch(method, params)
    s.link = new MobileLink({ homeDir: join(s.dir, 'mobile'), subscribeEvents: () => () => {},
      dispatch: (method, params) => registry.dispatch(method, params, { remote: true }) })
    defer(t, () => s.link.dispose())
    s.link.identity = { hostId: s.id }
    s.link.settings.enabled = true
    const deviceId = deviceIdFor(other.key)
    s.link.devices = [{ deviceId, role: 'peer', grant, hostId: other.id }]
    s.peer = { name: other.id[0], hostId: other.id, deviceId, grant, online: false, revoked: false }
    s.call = (method, params = {}) => {
      s.calls.push(method)
      return other.link.handleExternalPeerRpc({ remoteStaticKey: s.key, method, params: structuredClone(params) })
    }
    s.mesh = {
      status: () => ({ localHost: { hostId: s.id }, peers: [s.peer] }),
      matchesSavedPeerIdentity: (host, device) => host === other.id && device === deviceId && !s.peer.revoked,
      callPeer: (id, method, params) => {
        assert.equal(id, other.id)
        return s.call(method, params)
      },
    }
    s.memory = await new MemoryStore({ dir: join(s.dir, 'memory'), onChange: (_, meta) => s.events.push(meta) }).init()
    s.wiki = new WikiStore({ dir: join(s.dir, 'wiki'), workbenchManager: {
      listProjects: () => [{ id: 'p', name: 'project', path: s.dir }],
    } })
    s.start = async () => {
      s.engine = await startPeerSync({ peerMesh: s.mesh, mobileLink: s.link, wikiStore: s.wiki, memoryStore: s.memory,
        dir: join(s.dir, 'sync'), debounceMs, emitEvent: e => s.events.push(e) })
    }
    await s.start()
    defer(t, () => s.engine.dispose())
    s.now = async domains => {
      const res = await s.rpc('sync.now', { domains })
      assert.equal(res.results[0]?.ok, true)
      return res.results[0]
    }
    s.read = async (slug = 'note') => (await s.wiki.readPage({ slug })).page
    s.edit = async (body, slug = 'note') => s.wiki.savePage({ slug, body, title: slug, expectedVersion: (await s.read(slug)).version })
    s.peer.online = true
  }
  return [a, b]
}

const row = (id, text, extra = {}) => ({ id, text, at: new Date().toISOString(), projectId: null, ...extra })

test('memory v1, LWW ties, normalized duplicates, project isolation, delete replay and secret filter', async t => {
  const [a, b] = await pair(t)
  await mkdir(a.memory.dir)
  const legacy = row('legacy', 'hello')
  await writeFile(a.memory.file, JSON.stringify({ v: 1, enabled: false, items: [legacy] }))
  await a.memory.save({ text: 'local', projectId: 'p' })
  const project = a.memory.items[0]
  await b.memory.save({ text: 'hello' })
  await a.now(['memory'])
  assert.equal(a.memory.enabled, false)
  assert.equal(b.memory.items.length, 1)
  assert.deepEqual(await a.memory.syncSnapshot(), await b.memory.syncSnapshot())
  const id = b.memory.items[0].id
  const at = new Date(Date.now() + 5).toISOString()
  const updates = [row(id, 'alpha', { at, originHostId: a.id }), row(id, 'beta', { at, originHostId: b.id })]
  await a.memory.applySyncSnapshot(updates, [], { remoteHostId: b.id })
  await b.memory.applySyncSnapshot(updates.reverse(), [], { remoteHostId: a.id })
  assert.equal(b.memory.items[0].text, 'beta')
  await a.memory.applySyncSnapshot([
    row(project.id, 'bad'), row('p', 'other', { projectId: 'q' }), row('missing', 'scope', { projectId: undefined }),
    row('long', 'x'.repeat(401)), row('blank', '  '), row('mask', 'sk-' + 'x'.repeat(25)),
    row('entropy', 'a1'.repeat(20)), row('secret', 'password=' + 'example'),
  ], [{ id: project.id, deletedAt: at }], { remoteHostId: b.id })
  assert.deepEqual(a.memory.items.find(x => x.projectId), project)
  assert.equal(a.memory.items.length, 2)
  const old = await b.memory.syncSnapshot()
  await a.memory.remove(id)
  await b.now(['memory'])
  await b.memory.applySyncSnapshot(old.items, [], { remoteHostId: a.id })
  assert.deepEqual(b.memory.items, [])
  assert.ok(b.events.some(e => e.source === 'sync'))
  assert.deepEqual(a.memory.items, [project])
  assert.equal(JSON.parse(await readFile(a.memory.file)).v, 1)
})

test('capacity never evicts an existing row, edits still work, tombstones expire and are bounded', async t => {
  const dir = await temp(t)
  const items = Array.from({ length: 200 }, (_, i) => row(String(i), 'v' + i, { projectId: i === 0 ? 'p' : null }))
  await writeFile(join(dir, 'memory.json'), JSON.stringify({ v: 1, items }))
  const m = await new MemoryStore({ dir, hostId: 'local' }).init()
  const opt = { remoteHostId: 'remote' }
  const later = new Date(Date.now() + 1000).toISOString()
  const changes = [row('new', 'new'), row('1', 'changed', { updatedAt: later })]
  assert.equal((await m.applySyncSnapshot(changes, [], opt)).overflow, true)
  assert.equal(m.items.length, 200)
  assert.deepEqual(m.items[0], items[0])
  assert.equal(m.items[1].text, 'changed')
  assert.ok(!m.items.some(x => x.id === 'new'))
  const tombstones = Array.from({ length: 400 }, (_, i) => ({ id: 'r' + i, deletedAt: later }))
  await m.applySyncSnapshot([], tombstones, opt)
  await m.applySyncSnapshot([], [{ id: 'expired', deletedAt: new Date(0).toISOString() }, { id: 'extra', deletedAt: later }], opt)
  assert.equal(m.tombstones.length, 400)
  assert.ok(!m.tombstones.some(t => t.id === 'expired'))
})

test('wiki fast-forward in both directions, persisted base, idempotent deletion and unchanged manifest', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'one' })
  assert.equal((await b.now()).wikiPulled, 1)
  await b.edit('two')
  await a.now()
  assert.equal((await a.read()).body, 'two')
  await a.engine.dispose()
  await a.start()
  await a.edit('three')
  assert.equal((await a.now()).wikiPushed, 1)
  assert.equal((await b.read()).body, 'three')
  assert.equal(b.engine.status().recentConflicts.length, 0)
  assert.ok(b.events.some(e => e.channel === 'wiki:changed' && e.vaultId === 'global' && e.source === 'sync'))
  a.calls.length = 0
  await a.now()
  assert.deepEqual(a.calls, ['sync.manifest'])
  await a.wiki.deletePage({ slug: 'note', confirmed: true })
  await b.now()
  await a.now()
  await assert.rejects(b.read())
  assert.equal((await b.wiki.listPages()).pages.length, 0)
  assert.doesNotMatch(await readFile(join(b.wiki.dir, 'index.md'), 'utf8'), /note/)
  assert.match(await readFile(join(b.wiki.dir, 'log.md'), 'utf8'), /sync delete/)
})

test('wiki divergent edits preserve the losing revision exactly once, even during concurrent reconciliation', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'base' })
  await a.now()
  await a.edit('left')
  await b.edit('right')
  // Either peer can reject a stale batch while the other is merging. The
  // following fresh rounds must converge without duplicating the conflict.
  const concurrent = await Promise.all([a.rpc('sync.now'), b.rpc('sync.now')])
  for (const { results: [result] } of concurrent) {
    assert.deepEqual(result.errors, [])
    assert.equal(result.ok, !result.needsResync)
    assert.deepEqual(result.staleDomains, result.ok ? [] : ['wiki'])
    assert.ok(result.succeededDomains.includes('memory'))
  }
  await a.now()
  await b.now()
  for (const s of [a, b]) {
    assert.equal((await s.read()).body, 'right')
    const { pages } = await s.wiki.listPages({ tag: 'sync-conflict' })
    assert.equal(pages.length, 1)
    assert.match(pages[0].slug, /^note--conflict-a{8}-\d{8}-\d{4}$/)
    const copy = await s.read(pages[0].slug)
    assert.match(copy.body, /left/)
    assert.equal(copy.links[0].slug, 'note')
    assert.equal(s.engine.status().recentConflicts.length, 1)
  }
})

test('wiki deletion versus concurrent edit preserves the edit under a conflict slug', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'base' })
  await a.now()
  await a.edit('must survive')
  await b.wiki.deletePage({ slug: 'note', confirmed: true })
  await b.now()
  await a.now()
  for (const s of [a, b]) {
    await assert.rejects(s.read())
    const { pages } = await s.wiki.listPages({ tag: 'sync-conflict' })
    assert.equal(pages.length, 1)
    assert.match((await s.read(pages[0].slug)).body, /must survive/)
  }
})

test('wiki firewall excludes raw, project and custom data, hidden redactions and unsafe input', async t => {
  const [a, b] = await pair(t)
  const mount = join(a.dir, 'mount')
  await mkdir(mount)
  const { vault } = await a.wiki.mountVault({ path: mount })
  for (const vaultId of ['project:p', vault.id]) await a.wiki.savePage({ vaultId, title: 'private', body: 'local' })
  await a.wiki.ingestRaw({ name: 'raw.md', content: 'raw' })
  const file = join(a.wiki.dir, 'pages', 'note.md')
  const secret = 'sk-' + 'x'.repeat(28)
  await writeFile(file, secret)
  assert.equal((await b.call('sync.manifest')).wiki.entries.length, 0)
  assert.deepEqual((await b.call('sync.pull', { wiki: ['note', 'private', 'raw'] })).wiki.pages, [])
  const push = row => b.call('sync.push', { wiki: { expected: { note: null }, pages: [{ slug: 'note', content: 'ok', ...row }] } })
  for (const bad of [{ content: secret }, { redacted: true }, { vaultId: 'project:p' }, { slug: '../note' },
    { slug: '__proto__' }, { content: 'x'.repeat(PAGE_MAX + 1) }, { content: '---\ntitle: "sk\\u002d' + 'x'.repeat(25) + '"\n---\n' }]) {
    await assert.rejects(push(bad))
  }
  await push({})
  assert.equal(await readFile(file, 'utf8'), secret)
  await assert.rejects(b.call('sync.pull', { wiki: Array(9).fill('note') }))
  await b.now()
  assert.deepEqual((await b.wiki.listPages()).pages, [])
})

test('live grants, spoofed fields, phone forwarding, readonly and direct full push', async t => {
  const [a, b] = await pair(t, 'readonly')
  await b.memory.save({ text: 'remember' })
  await b.wiki.savePage({ title: 'note', body: 'public' })
  const spoof = { _grant: 'full', grant: 'full', _deviceId: 'spoof', _peerHostId: 'spoof' }
  const read = await a.call('sync.manifest', spoof)
  assert.equal(read.wiki.entries.length, 1)
  assert.ok(!read.memory)
  const pulled = await a.call('sync.pull', { ...spoof, wiki: ['note'], memory: true })
  assert.ok(!pulled.memory)
  assert.equal(pulled.wiki.pages.length, 1)
  const memory = { items: [row('test', 'remote')], tombstones: [] }
  const wiki = { expected: { 'from-a': null }, pages: [{ slug: 'from-a', content: 'hello' }] }
  await assert.rejects(a.call('sync.push', { ...spoof, wiki, memory }), { code: 'grant_required' })
  await assert.rejects(a.call('sync.notify', { ...spoof, sourceHostId: b.id, domains: ['memory'] }))
  await assert.rejects(a.call('sync.configure', { enabled: false }))
  await assert.rejects(b.rpc('sync.push', { ...spoof, memory }))
  assert.equal(b.link._meshManageSpec('sync.push'), null)
  b.link.devices[0].grant = 'confirm_writes'
  const result = await a.call('sync.push', { ...spoof, wiki, memory })
  assert.equal(result.wiki.count, 1)
  assert.ok(!result.memory)
  assert.equal(b.memory.items.length, 1)
  await assert.rejects(a.call('memory.save', { text: 'bad' }), { code: 'grant_required' })
  b.link.devices[0].grant = 'full'
  await a.call('sync.push', { memory })
  assert.equal(b.memory.items.length, 2)
  b.peer.revoked = true
  await assert.rejects(a.call('sync.pull', { memory: true }))
})

test('confirm_writes converges by notify and pull without echoing a memory push', async t => {
  const [a, b] = await pair(t, 'confirm_writes', 20)
  a.peer.online = b.peer.online = false
  await a.memory.save({ text: 'alpha' })
  await b.memory.save({ text: 'beta' })
  a.peer.online = b.peer.online = true
  await a.now(['memory'])
  await until(() => b.memory.items.length === 2 && !b.engine.status().syncing)
  assert.deepEqual(await a.memory.syncSnapshot(), await b.memory.syncSnapshot())
  assert.deepEqual(a.calls, ['sync.manifest', 'sync.pull', 'sync.notify'])
  assert.deepEqual(b.calls, ['sync.manifest', 'sync.pull'])
  assert.equal(a.engine.pending.size + b.engine.pending.size, 0)
})

test('automatic online and local edit, strict settings, single flight, persisted modes and teardown', async t => {
  const [a, b] = await pair(t, 'full', 30)
  await a.rpc('sync.configure', { autoSync: false })
  await a.memory.save({ text: 'first' })
  await a.rpc('sync.configure', { autoSync: true })
  await until(() => b.memory.items.length === 1 && !a.engine.status().syncing)
  await b.memory.save({ text: 'second' })
  await until(() => a.memory.items.length === 2 && !b.engine.status().syncing)
  a.engine.onStatus(a.mesh.status())
  await until(() => !a.engine.pending.size && !a.engine.status().syncing)
  for (const bad of [{ enabled: 'no' }, { extra: true }, { peerModes: { x: 'bad' } }, { peerModes: null }]) {
    await assert.rejects(a.rpc('sync.configure', bad))
  }
  await assert.rejects(a.rpc('sync.now', { domains: ['projects'] }))
  await a.rpc('sync.configure', { peerModes: { [b.id]: 'manual' } })
  a.calls.length = 0
  await Promise.all(Array.from({ length: 8 }, () => a.now()))
  assert.deepEqual(a.calls, ['sync.manifest'])
  assert.ok(a.events.some(e => e.channel === 'sync:status' && e.status.syncing))
  await a.rpc('sync.configure', { peerModes: { [b.id]: 'off' } })
  assert.deepEqual((await a.rpc('sync.now')).results, [])
  await a.engine.dispose()
  await a.start()
  assert.equal((await a.rpc('sync.status')).peers[0].mode, 'off')
  const { file, dir } = a.engine.state
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.equal((await stat(dir)).mode & 0o777, 0o700)
  } else assert.equal((await stat(file)).mode & 0o600, 0o600)
  assert.equal(a.engine.pending.size, 0)
  const alias = join(a.dir, 'alias')
  await symlink(dir, alias, 'junction')
  await assert.rejects(new PeerSyncEngine({ peerMesh: a.mesh, dir: alias }).init())
})

test('failed Wiki publication restores pages, index, log and sync base without emitting refresh', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'before' })
  await a.now()
  const prior = await b.read()
  const files = ['index.md', 'log.md'].map(name => join(b.wiki.dir, name))
  const contents = () => Promise.all(files.map(file => readFile(file, 'utf8')))
  const original = await contents()
  const record = b.wiki.record.bind(b.wiki)
  b.wiki.record = async (...args) => { await record(...args); throw new Error('injected failure') }
  b.events.length = 0
  await a.edit('after')
  const wiki = (await b.call('sync.pull', { wiki: ['note'] })).wiki
  await assert.rejects(a.call('sync.push', { wiki: { ...wiki, expected: { note: prior.version } } }))
  assert.equal((await b.read()).version, prior.version)
  assert.equal(b.engine.state.data.lastSynced[a.id].note, prior.version)
  assert.deepEqual(await contents(), original)
  assert.ok(!b.events.some(e => e.channel === 'wiki:changed'))
  await assert.rejects(b.wiki.deletePage({ slug: 'note', confirmed: true }))
  assert.equal((await b.read()).version, prior.version)
  assert.deepEqual(await contents(), original)
})

test('a registered domain exchanges through the same grant boundary without modifying the RPC registry', async t => {
  const [a, b] = await pair(t)
  const adapter = value => ({
    id: 'example', value, canRead: grant => grant === 'full', canWrite: grant => grant === 'full',
    manifest() { return { hash: this.value } },
    pull() { return this.value },
    apply(next) { this.value = next; return { count: 1 } },
    async reconcile(remote, ctx) { this.apply(await ctx.pull(true)); await ctx.push(this.value) },
  })
  const x = adapter('a'), y = adapter('b')
  a.engine.registerDomain(x)
  b.engine.registerDomain(y)
  assert.throws(() => a.engine.registerDomain(x))
  await a.now(['example'])
  assert.equal(x.value, 'b')
  b.link.devices[0].grant = 'readonly'
  assert.deepEqual(await a.call('sync.pull', { data: { example: true }, _grant: 'full' }), {})
})

test('wiki rejects a junction in a requested subtree and keeps the external file untouched', async t => {
  const [a, b] = await pair(t)
  const external = join(b.dir, 'external')
  const pages = join(b.wiki.dir, 'pages')
  await mkdir(external)
  await mkdir(pages, { recursive: true })
  await writeFile(join(external, 'page.md'), 'original')
  await symlink(external, join(pages, 'nested'), 'junction')
  await assert.rejects(a.call('sync.push', { wiki: { expected: { 'nested/page': null }, pages: [{ slug: 'nested/page', content: 'new' }] } }))
  assert.equal(await readFile(join(external, 'page.md'), 'utf8'), 'original')
})

test('Noise IK: directly paired desktops exchange memory and wiki automatically', async t => {
  const root = await temp(t)
  const a = await noiseNode(t, root, 'one')
  const b = await noiseNode(t, root, 'two')
  await connect(a, b)
  await until(() => b.engine.status().peers[0]?.online)
  await a.memoryStore.save({ text: 'from one' })
  await b.wikiStore.savePage({ title: 'shared', body: 'from two' })
  await until(async () => b.memoryStore.items.length === 1 && (await a.wikiStore.listPages()).pages.length === 1)
  assert.equal((await a.wikiStore.readPage({ slug: 'shared' })).page.body, 'from two')
  assert.equal(b.memoryStore.items[0].text, 'from one')
})

test('grant revoked while a push waits on disk blocks publication, including on a spoofed retry', async t => {
  const [a, b] = await pair(t)
  const read = b.memory._read.bind(b.memory)
  let release
  const blocked = new Promise(resolve => { release = resolve })
  let entered = false
  b.memory._read = async () => {
    entered = true
    await blocked
    return read()
  }
  const request = a.call('sync.push', { memory: { items: [row('incoming', 'no')], tombstones: [] } })
  await until(() => entered)
  b.link.devices[0].grant = 'readonly'
  b.link.deviceGrantEpochs.set(b.peer.deviceId, 2)
  release()
  await assert.rejects(request)
  assert.equal(b.memory.items.length, 0)
  await assert.rejects(a.call('sync.push', { _grant: 'full', memory: { items: [], tombstones: [] } }))
})

test('bounded wiki batches, disabled domains and sanitized transport failures', async t => {
  const [a, b] = await pair(t)
  await a.rpc('sync.configure', { syncMemory: false })
  await a.memory.save({ text: 'private' })
  for (let i = 0; i < 10; i++) await a.wiki.savePage({ slug: 'note' + i, title: 'note', body: 'v' + i })
  const scans = t.mock.method(WikiRound.prototype, 'scan')
  await b.now()
  assert.equal(scans.mock.callCount(), 2, 'one inventory per device across three batches')
  assert.equal((await b.wiki.listPages()).pages.length, 10)
  assert.equal(b.calls.filter(m => m === 'sync.pull').length, 3)
  assert.deepEqual(b.memory.items, [])
  b.mesh.callPeer = async () => { throw new Error('sensitive diagnostic') }
  const res = await b.rpc('sync.now')
  assert.equal(res.results[0].ok, false)
  assert.equal(res.status.peers[0].state, 'error')
  assert.doesNotMatch(JSON.stringify(res), /sensitive diagnostic/)
})

test('a stale page cannot undo a committed deletion and a concurrent different-version delete preserves the page', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'base' })
  await b.now()
  const old = (await b.call('sync.pull', { wiki: ['note'] })).wiki
  await b.wiki.deletePage({ slug: 'note', confirmed: true })
  await b.now()
  await b.call('sync.push', { wiki: { ...old, expected: { note: (await b.call('sync.manifest')).wiki.entries[0].version } } })
  await assert.rejects(a.read())
  await a.wiki.savePage({ title: 'note', body: 'new page' })
  await a.now()
  const tombstone = { slug: 'note', deletedAt: new Date(Date.now() + 100).toISOString(),
    baseVersion: old.pages[0].version, originHostId: b.id }
  await b.call('sync.push', { wiki: { expected: { note: (await a.read()).version }, tombstones: [tombstone] } })
  assert.equal((await a.wiki.listPages({ tag: 'sync-conflict' })).pages.length, 1)
})

async function noiseNode(t, root, name, headless = false) {
  const homeDir = join(root, name)
  const node = {}
  const registry = createRpcRegistry({ target: headless ? 'daemon' : 'desktop', modules: [syncRpc],
    context: () => ({ syncEngine: node.engine }) })
  const link = new MobileLink({
    homeDir, hostName: name, headless, lanHost: '127.0.0.1', lanPort: 0, lanAdvertiseHost: '127.0.0.1',
    advertiseLan: false, defaultRelay: '', subscribeEvents: () => () => {},
    dispatch: (method, params) => registry.dispatch(method, params, { remote: true }),
    onReciprocalPeerReady: spec => void mesh.addAuthorizedPeer(spec),
    onStatus: () => node.engine?.onStatus(),
    onInboundPeerChange: (...args) => mesh.notifyInboundPeerChange(...args),
  })
  const mesh = new PeerMesh({
    homeDir, localName: name, localHeadless: headless, getLocalHostId: () => link.identity?.hostId,
    ensureIdentity: () => link.ensureIdentity(), onStatus: () => node.engine?.onStatus(),
    getLocalRoutes: () => ({ name, headless, addresses: link.currentLanAddresses(), relays: [] }),
    authorizeInboundPeer: args => link.authorizePeerDevice(args),
    getInboundPeer: (...args) => link.getOpenInboundPeer(...args),
    callInboundPeer: (...args) => link.callInboundPeer(...args),
    onReverseRequest: args => reversePeerRpc(mesh, link, args),
  })
  defer(t, async () => {
    const stopped = node.engine?.dispose()
    await mesh.dispose()
    await link.dispose()
    await Promise.allSettled([stopped, link.saveChain, mesh.saveChain])
  })
  await link.init({ autoStart: false })
  await link.setEnabled({ enabled: true })
  const memoryStore = await new MemoryStore({ dir: join(homeDir, 'memory') }).init()
  const wikiStore = new WikiStore({ dir: join(homeDir, 'wiki') })
  node.engine = await startPeerSync({ peerMesh: mesh, mobileLink: link, memoryStore, wikiStore,
    dir: join(homeDir, 'sync'), debounceMs: 40, intervalMs: 700 })
  await mesh.init()
  return { ...node, link, mesh, memoryStore, wikiStore, id: link.identity.hostId }
}

async function connect(from, to) {
  await from.mesh.pairWithLink(to.link.createPairing().link, { bidirectional: true, reciprocalGrant: 'confirm_writes' })
  await until(() => to.link.status().requests.length)
  await to.link.approvePairing({ requestId: to.link.status().requests[0].requestId, approve: true, grant: 'confirm_writes' })
  await until(() => from.mesh.status().peers.some(p => p.hostId === to.id && p.online))
}

test('Noise IK: two desktops converge via a headless node without granting the node desktop control', async t => {
  const root = await temp(t)
  const a = await noiseNode(t, root, 'first')
  const b = await noiseNode(t, root, 'second')
  const server = await noiseNode(t, root, 'server', true)
  await a.memoryStore.save({ text: 'from desktop' })
  await server.memoryStore.save({ text: 'from daemon' })
  await connect(a, server)
  await connect(b, server)
  assert.equal(a.link.devices.length, 0)
  assert.equal(server.mesh.saved.size, 0)
  assert.equal(a.mesh.saved.get(server.id).syncGrant, 'confirm_writes')
  await assert.rejects(server.link.callInboundPeer(a.id, 'memory.list', {}, 2000, server.link.devices[0].deviceId))
  await until(() => [a, b, server].every(n => n.memoryStore.items.length === 2))
  await b.wikiStore.savePage({ title: 'note', body: 'via server' })
  await until(async () => (await a.wikiStore.listPages()).pages.length === 1)
  await a.memoryStore.remove(a.memoryStore.items.find(row => row.text === 'from desktop').id)
  await until(() => [a, b, server].every(n => n.memoryStore.items.length === 1))
  assert.equal(b.memoryStore.items[0].text, 'from daemon')
})

test('matching digests skip adapter reconciliation and state writes on periodic and reconnect checks', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'one' })
  await a.memory.save({ text: 'memory one' })
  await a.now()
  const writes = [a, b].map(s => t.mock.method(s.engine.state, 'update'))
  const reconciles = [...a.engine.domains.values()].map(domain => t.mock.method(domain, 'reconcile'))
  const before = await readFile(a.engine.state.file, 'utf8')
  const wire = t.mock.method(a.mesh, 'callPeer')
  a.calls.length = 0
  await delay(10)
  assert.ok((await a.engine.run({}, { auto: true })).results[0].ok)
  a.peer.online = false
  a.engine.onStatus()
  a.engine.debounceMs = 5
  a.peer.online = true
  a.engine.onStatus()
  await until(() => !a.engine.pending.size && !a.engine.running.size)
  assert.deepEqual(a.calls, ['sync.manifest', 'sync.manifest'])
  for (const call of wire.mock.calls) {
    const response = await call.result
    assert.deepEqual(Object.keys(response.wiki), ['hash'])
    assert.deepEqual(Object.keys(response.memory), ['hash'])
    assert.equal(response.wiki.hash, call.arguments[2].known.wiki)
    assert.equal(response.memory.hash, call.arguments[2].known.memory)
  }
  assert.deepEqual(writes.map(f => f.mock.callCount()), [0, 0])
  assert.deepEqual(reconciles.map(f => f.mock.callCount()), [0, 0])
  assert.equal(await readFile(a.engine.state.file, 'utf8'), before)
  await b.memory.save({ text: 'memory two' })
  assert.equal((await a.now()).memoryPulled, 1)
  assert.equal(a.engine.domains.get('wiki').reconcile.mock.callCount(), 0)
})

test('equal first contact persists common bases once, survives restart and fast-forwards without a conflict', async t => {
  const [a, b] = await pair(t)
  const before = await Promise.all([a, b].map(s => readFile(s.engine.state.file, 'utf8')))
  await a.now()
  assert.equal(a.engine.status().peers[0].state, 'synced')
  assert.deepEqual(await Promise.all([a, b].map(s => readFile(s.engine.state.file, 'utf8'))), before)
  for (const s of [a, b]) {
    await assert.rejects(stat(s.wiki.dir), { code: 'ENOENT' })
    await mkdir(join(s.wiki.dir, 'pages'), { recursive: true })
    await writeFile(join(s.wiki.dir, 'pages', 'note.md'), '# common')
  }
  await a.now()
  assert.deepEqual(a.calls, ['sync.manifest', 'sync.manifest'])
  for (const s of [a, b]) {
    const data = JSON.parse(await readFile(s.engine.state.file, 'utf8'))
    assert.equal(data.lastSynced[s.peer.hostId].note, (await s.read()).version)
  }
  const writes = [a, b].map(s => t.mock.method(s.engine.state, 'update'))
  await a.now()
  assert.deepEqual(writes.map(w => w.mock.callCount()), [0, 0])
  for (const s of [a, b]) { await s.engine.dispose(); await s.start() }
  await a.edit('updated')
  await a.now()
  assert.equal((await b.read()).body, 'updated')
  assert.equal((await b.wiki.listPages()).pages.length, 1)
  assert.deepEqual(b.engine.status().recentConflicts, [])
})

function pauseOnce(t, target, method, predicate = () => true) {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const original = target[method].bind(target)
  let paused = false
  t.mock.method(target, method, async (...args) => {
    const value = await original(...args)
    if (!paused && predicate(...args)) {
      paused = true
      entered.resolve()
      await release.promise
    }
    return value
  })
  t.after(() => release.resolve())
  return { ready: entered.promise, resume: release.resolve }
}

test('audit late pull cannot overwrite a newer push or advance a stale acknowledgement', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'initial' })
  await a.now()
  const base = (await a.read()).version
  await b.edit('older')
  const older = (await b.read()).version
  const gate = pauseOnce(t, a.mesh, 'callPeer', (_, method) => method === 'sync.pull')
  const late = a.rpc('sync.now', { domains: ['wiki'] })
  await gate.ready
  await b.edit('latest')
  await b.now(['wiki'])
  const latest = (await a.read()).version
  const retry = t.mock.method(a.engine, 'schedule')
  gate.resume()
  const { results: [result] } = await late
  assert.equal(result.needsResync, true)
  assert.deepEqual(result.staleDomains, ['wiki'])
  assert.equal((await a.read()).body, 'latest')
  assert.ok(retry.mock.calls.some(c => c.arguments[0] === b.id && c.arguments[1][0] === 'wiki'))
  await a.engine.domains.get('wiki').acknowledge(a.peer, [{ slug: 'note', version: older, expectedBase: base }])
  assert.equal(a.engine.state.data.lastSynced[b.id].note, latest)
})

test('audit memory dedup retains old versions, cap and retention survive restart and replay', async t => {
  const [a, b] = await pair(t)
  const old = new Date(Date.now() - 45 * 86400000).toISOString()
  const opt = { remoteHostId: b.id }
  await a.memory.applySyncSnapshot([row('one', 'same', { at: old }), row('two', 'same', { at: old })], [], opt)
  assert.equal((await a.memory.syncSnapshot()).tombstones[0]?.deletedAt, old)
  const stale = row('forgotten', 'stale', { at: old })
  await a.memory.applySyncSnapshot([stale], [], opt)
  await a.memory.remove(stale.id)
  const deletedAt = new Date(Date.now() + 100).toISOString()
  await a.memory.applySyncSnapshot([], Array.from({ length: 400 }, (_, i) => ({ id: 'd' + i, deletedAt })), opt)
  const restarted = await new MemoryStore({ dir: a.memory.dir, hostId: a.id }).init()
  assert.equal(restarted.tombstones.length, 400)
  assert.ok((await restarted.syncSnapshot()).tombstoneFloorAt)
  await restarted.applySyncSnapshot([stale, row('offline', 'unrelated', { at: old })], [], opt)
  assert.ok(!restarted.items.some(x => x.id === stale.id))
  assert.ok(restarted.items.some(x => x.id === 'offline'))
  await b.memory.applySyncSnapshot([stale], [], { remoteHostId: a.id })
  await b.now(['memory'])
  assert.ok(!b.memory.items.some(x => x.id === stale.id))
  assert.ok(b.engine.state.data.memoryProgress[a.id])
})

test('audit memory capacity error does not block wiki or hide domain failures', async t => {
  const [a, b] = await pair(t)
  await a.memory.applySyncSnapshot(Array.from({ length: 200 }, (_, i) => row('id' + i, 'memory ' + i)), [], { remoteHostId: b.id })
  await b.memory.save({ text: 'extra' })
  await b.wiki.savePage({ title: 'note', body: 'still transferred' })
  const { results: [result] } = await a.rpc('sync.now')
  assert.equal(result.ok, false)
  assert.equal(result.wikiPulled, 1)
  assert.ok(result.domainErrors.memory)
  assert.equal(a.memory.items.length, 200)
})

test('audit readonly reverse grant, disabled domains and manual peer cannot mutate local memory', async t => {
  const [a, b] = await pair(t)
  await b.memory.save({ text: 'blocked' })
  a.link.devices[0].grant = 'readonly'
  const skipped = await a.engine.run({ domains: ['memory'] }, { auto: true })
  assert.equal(a.memory.items.length, 0)
  assert.equal(skipped.results[0].skipped, 'no-shared-domains')
  assert.equal(skipped.status.peers[0].lastSyncAt, null)
  a.link.devices[0].grant = 'full'
  await b.engine.configure({ syncMemory: false, syncWiki: false })
  assert.equal((await a.rpc('sync.now')).results[0].skipped, 'no-shared-domains')
  await b.engine.configure({ syncMemory: true, syncWiki: true })
  await a.engine.configure({ peerModes: { [b.id]: 'manual' } })
  await assert.rejects(b.call('sync.push', { memory: await b.memory.syncSnapshot() }))
  await assert.rejects(b.call('sync.notify', { sourceHostId: b.id, domains: ['memory'] }))
  await a.now(['memory'])
  assert.equal(a.memory.items.length, 1)
})

for (const [id, method] of [['memory', 'pull'], ['wiki', 'manifest'], ['wiki', 'pull'], ['memory', 'manifest']]) {
  test('audit disabled in-flight ' + id + ' ' + method + ' returns no payload', async t => {
    const [a, b] = await pair(t)
    const adapter = b.engine.domains.get(id)
    const gate = pauseOnce(t, adapter, method)
    const request = a.call('sync.' + method, { domains: [id], [id]: id === 'memory' ? true : ['note'] })
    await gate.ready
    await b.engine.configure({ [adapter.setting]: false })
    gate.resume()
    assert.ok(!(await request.catch(() => ({})))[id])
  })
}

test('audit local grant downgrade after pull and before commit rejects imported memory', async t => {
  const [a, b] = await pair(t)
  await b.memory.save({ text: 'blocked' })
  const gate = pauseOnce(t, a.mesh, 'callPeer', (_, method) => method === 'sync.pull')
  const request = a.engine.run({ domains: ['memory'] }, { auto: true })
  await gate.ready
  a.link.devices[0].grant = 'readonly'
  gate.resume()
  await request
  assert.equal(a.memory.items.length, 0)
})

test('audit conflict copy preserves a full MiB source without truncation', async t => {
  const [a, b] = await pair(t)
  await mkdir(join(a.wiki.dir, 'pages'), { recursive: true })
  const full = 'a'.repeat(PAGE_MAX - 5) + 'tail!'
  await writeFile(join(a.wiki.dir, 'pages', 'note.md'), full)
  await delay(10)
  await b.wiki.savePage({ title: 'note', body: 'winner' })
  await a.now(['wiki'])
  await b.now(['wiki'])
  for (const s of [a, b]) {
    const [copy] = (await s.wiki.listPages({ tag: 'sync-conflict' })).pages
    assert.ok((await s.read(copy.slug)).body.includes(full))
  }
})

test('audit rollback preserves the only conflict copy if primary restoration fails, restart repairs index', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'only copy' })
  await delay(10)
  await b.wiki.savePage({ title: 'note', body: 'winner' })
  const record = a.wiki.record.bind(a.wiki)
  a.wiki.record = async (...args) => {
    await record(...args)
    await writeFile(join(a.wiki.dir, 'pages', 'note.md'), 'external edit')
    throw new Error('injected')
  }
  const result = await a.rpc('sync.now', { domains: ['wiki'] })
  assert.equal(result.results[0].ok, false)
  const copies = (await a.wiki.listPages({ tag: 'sync-conflict' })).pages
  assert.equal(copies.length, 1)
  assert.match((await a.read(copies[0].slug)).body, /only copy/)
  const journals = async () => (await readdir(a.engine.state.dir)).filter(f => f.startsWith('wiki-'))
  const [name] = await journals()
  const path = join(a.engine.state.dir, name)
  assert.doesNotMatch(await readFile(path, 'utf8'), /only copy|winner|external edit/)
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600)
  a.wiki.record = record
  await a.engine.dispose()
  await a.start()
  assert.deepEqual(await journals(), [])
  assert.ok((await readFile(join(a.wiki.dir, 'index.md'), 'utf8')).includes(copies[0].slug))
  assert.equal((await a.read()).body, 'external edit')
  assert.equal(a.engine.status().recentConflicts.length, 1)
})

test('audit a late tombstone cannot delete a newer synchronized page', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'v1' })
  await a.now()
  await b.wiki.deletePage({ slug: 'note', confirmed: true })
  const gate = pauseOnce(t, a.mesh, 'callPeer', (_, method) => method === 'sync.pull')
  const late = a.rpc('sync.now', { domains: ['wiki'] })
  await gate.ready
  await b.wiki.savePage({ title: 'note', body: 'v2' })
  await b.now(['wiki'])
  gate.resume()
  await late
  assert.equal((await a.read()).body, 'v2')
  assert.equal(a.engine.state.data.lastSynced[b.id].note, (await b.read()).version)
  assert.equal(a.engine.status().recentConflicts.length, 0)
})

test('audit memory import rechecks authorization inside the transaction and denies unverified reverse grants', async t => {
  const [a, b] = await pair(t, 'confirm_writes')
  await b.memory.save({ text: 'do not import' })
  let calls = 0
  const gate = pauseOnce(t, a.memory, '_read', () => ++calls === 2)
  const pending = a.engine.run({ domains: ['memory'] }, { auto: true })
  await gate.ready
  a.link.devices[0].grant = 'readonly'
  gate.resume()
  assert.equal((await pending).results[0].ok, false)
  for (const grant of [undefined, 'invalid']) {
    a.link.devices[0].grant = grant
    await a.engine.run({ domains: ['memory'] }, { auto: true })
  }
  a.link.devices = []
  await a.engine.run({ domains: ['memory'] }, { auto: true })
  assert.deepEqual(a.memory.items, [])
  await assert.rejects(stat(a.memory.file), { code: 'ENOENT' })
})

test('audit revoked read and mode changes during RPC suppress even earlier domain results', async t => {
  const [a, b] = await pair(t)
  await b.memory.save({ text: 'sensitive context' })
  const gate = pauseOnce(t, b.engine.domains.get('wiki'), 'manifest')
  const pending = a.call('sync.manifest')
  await gate.ready
  await b.engine.configure({ syncMemory: false })
  gate.resume()
  assert.ok(!(await pending.catch(() => ({}))).memory)
  await b.engine.configure({ syncMemory: true })
  const read = pauseOnce(t, b.engine.domains.get('memory'), 'pull')
  const data = a.call('sync.pull', { memory: true })
  await read.ready
  b.link.devices[0].grant = 'readonly'
  read.resume()
  await assert.rejects(data)
  const mode = pauseOnce(t, b.engine.domains.get('wiki'), 'pull')
  const request = a.call('sync.pull', { wiki: ['note'] })
  await mode.ready
  await b.engine.configure({ peerModes: { [a.id]: 'off' } })
  mode.resume()
  await assert.rejects(request)
})

test('audit expired deletes survive replay while a newer deliberate edit can win', async t => {
  const dir = await temp(t)
  const deletedAt = new Date(Date.now() - 35 * 86400000).toISOString()
  await writeFile(join(dir, 'memory.json'), JSON.stringify({ v: 1, items: [], tombstones: [
    { id: 'expired', deletedAt, originHostId: 'remote' },
  ] }))
  const store = await new MemoryStore({ dir }).init()
  const opt = { remoteHostId: 'remote' }
  assert.equal(store.tombstones.length, 0)
  await store.applySyncSnapshot([row('expired', 'old', { at: new Date(0).toISOString() })], [], opt)
  assert.deepEqual(store.items, [])
  await store.applySyncSnapshot([row('expired', 'new')], [], opt)
  assert.equal(store.items[0].text, 'new')
})

test('audit remote memory manifest failure leaves wiki available', async t => {
  const [a, b] = await pair(t)
  await b.wiki.savePage({ title: 'note', body: 'available' })
  t.mock.method(b.engine.domains.get('memory'), 'manifest', async () => { throw new Error('private error') })
  const { results: [report] } = await a.rpc('sync.now')
  assert.equal(report.ok, false)
  assert.ok(report.domainErrors.memory)
  assert.deepEqual(report.attemptedDomains, ['wiki', 'memory'])
  assert.deepEqual(report.succeededDomains, ['wiki'])
  assert.doesNotMatch(JSON.stringify(report), /private error/)
  assert.equal((await a.read()).body, 'available')
})

test('audit abrupt exit between primary and index publication recovers both revisions exactly once', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'original revision' })
  await a.engine.dispose()
  // Exit with both locks still held and no chance to execute rollback/finally.
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { WikiStore } from './wiki-store.mjs'
    import { WikiSyncDomain } from './sync/wiki-domain.mjs'
    import { PeerSyncEngine } from './sync/sync-engine.mjs'
    const [dir, sync, local, remote] = process.argv.slice(1)
    const wiki = new WikiStore({ dir })
    const domain = new WikiSyncDomain(wiki)
    const peer = { hostId: remote, name: 'other' }
    const peerMesh = { status: () => ({ localHost: { hostId: local }, peers: [peer] }) }
    await new PeerSyncEngine({ peerMesh, dir: sync }).registerDomain(domain).init()
    wiki.record = () => process.exit(73)
    await domain.apply({ pages: [{ slug: 'note', content: 'incoming revision', updatedAt: new Date().toISOString() }] },
      { peer, check() {} })
  `, a.wiki.dir, a.engine.state.dir, a.id, b.id], {
    cwd: new URL('../bridge/', import.meta.url), timeout: 15000, windowsHide: true,
  })
  assert.equal(child.status, 73)
  for (let i = 0; i < 2; i++) {
    if (i) await a.engine.dispose()
    await a.start()
    assert.equal((await a.read()).body, 'incoming revision')
    assert.equal(a.engine.state.data.lastSynced[b.id].note, (await a.read()).version)
    const { pages } = await a.wiki.listPages({ tag: 'sync-conflict' })
    assert.equal(pages.length, 1)
    assert.match((await a.read(pages[0].slug)).body, /original revision/)
    assert.ok((await readFile(join(a.wiki.dir, 'index.md'), 'utf8')).includes(pages[0].slug))
    assert.equal(a.engine.status().recentConflicts.length, 1)
  }
})

test('audit RPC boundary rechecks live settings after the engine has produced a response', async t => {
  const [a, b] = await pair(t)
  await b.memory.save({ text: 'late response' })
  const gate = pauseOnce(t, b.engine, 'receive', method => method === 'pull')
  const request = a.call('sync.pull', { memory: true })
  await gate.ready
  await b.engine.configure({ syncMemory: false })
  gate.resume()
  await assert.rejects(request)
})

for (const reverse of [false, true]) test(`round2 late first push cannot roll back a newer pull (reverse=${reverse})`, async t => {
  const devices = await pair(t)
  const [a, b] = reverse ? devices.reverse() : devices
  await a.wiki.savePage({ title: 'note', body: 'v1' })
  const arrived = Promise.withResolvers(), release = Promise.withResolvers()
  t.after(() => release.resolve())
  const call = a.call
  let reply
  a.call = async (method, params) => {
    if (method !== 'sync.push' || !params.data.wiki.pages?.length) return call(method, params)
    arrived.resolve(params.data.wiki)
    await release.promise
    return reply = await call(method, params)
  }
  const late = a.rpc('sync.now', { domains: ['wiki'] })
  const pushed = await arrived.promise
  await a.edit('v2')
  await b.now(['wiki'])
  release.resolve()
  const { results: [result], status } = await late
  assert.equal(result.ok, false)
  assert.equal(result.needsResync, true)
  assert.deepEqual(result.staleDomains, ['wiki'])
  assert.equal(status.peers[0].state, 'error')
  assert.equal(status.lastSyncAt, null)
  await a.now(['wiki'])
  for (const s of devices) {
    assert.equal((await s.read()).body, 'v2')
    assert.equal((await s.wiki.listPages()).pages.length, 1)
  }
  assert.equal(pushed.expected.note, null)
  assert.deepEqual(reply.wiki.stale, ['note'])
  const legacy = await call('sync.push', { data: { wiki: { ...pushed, expected: {} } } })
  assert.deepEqual(legacy.wiki.stale, ['note'])
  assert.equal((await b.read()).body, 'v2')
})

test('round2 readonly wiki auto pull cannot edit or delete, explicit pull still works', async t => {
  const [a, b] = await pair(t)
  await b.wiki.savePage({ title: 'note', body: 'old' })
  await b.now(['wiki'])
  a.link.devices[0].grant = 'readonly'
  const auto = () => a.engine.run({ domains: ['wiki'] }, { auto: true })
  await b.edit('new')
  await auto()
  assert.equal((await a.read()).body, 'old')
  await a.now(['wiki'])
  assert.equal((await a.read()).body, 'new')
  await b.wiki.deletePage({ slug: 'note', confirmed: true })
  await auto()
  assert.equal((await a.read()).body, 'new')
  a.link.devices[0].grant = 'full'
  const gate = pauseOnce(t, a.wiki, 'prepare')
  const pending = auto()
  await gate.ready
  a.link.devices[0].grant = 'readonly'
  gate.resume()
  await pending
  assert.equal((await a.read()).body, 'new')
})

test('round3 legacy and batched pushes require explicit receiver versions before any Wiki mutation', async t => {
  const [a, b] = await pair(t)
  await a.wiki.savePage({ title: 'note', body: 'v1' })
  const { wiki } = await b.call('sync.pull', { wiki: ['note'] })
  const push = payload => a.call('sync.push', payload)
  for (const payload of [{ wiki }, { data: { wiki } }, { data: {}, wiki }]) {
    assert.deepEqual((await push(payload)).wiki.stale, ['note'])
    await assert.rejects(b.read())
  }
  assert.equal((await push({ wiki: { ...wiki, expected: { note: null } } })).wiki.count, 1)
  await a.edit('v2')
  await b.now(['wiki'])
  const v2 = (await b.read()).version
  for (const expected of [undefined, {}, { note: null }, { note: wiki.pages[0].version }]) {
    assert.deepEqual((await push({ wiki: { ...wiki, expected } })).wiki.stale, ['note'])
    assert.equal((await b.read()).version, v2)
  }
  const mixed = { pages: [{ slug: 'extra', content: 'extra' }, ...wiki.pages], expected: { extra: null } }
  assert.equal((await push({ wiki: mixed })).wiki.count, 0)
  await assert.rejects(b.read('extra'))
  const tombstones = [{ slug: 'note', deletedAt: new Date().toISOString(), baseVersion: v2 }]
  assert.deepEqual((await push({ wiki: { tombstones } })).wiki.stale, ['note'])
  assert.equal((await b.read()).version, v2)
})

for (const envelope of [false, true]) test(`round4 atomic Wiki push including acknowledgements (envelope=${envelope})`, async t => {
  const [a, b] = await pair(t)
  const push = wiki => a.call('sync.push', envelope ? { data: { wiki } } : { wiki })
  await b.wiki.savePage({ title: 'note', body: 'v1' })
  await a.now(['wiki'])
  const old = (await b.read()).version
  await b.edit('v2')
  for (const title of ['remove', 'ack']) await b.wiki.savePage({ title, body: title })
  const note = (await b.read()).version, remove = (await b.read('remove')).version
  const ack = { slug: 'ack', version: (await b.read('ack')).version, expectedBase: null }
  const batch = {
    pages: [{ slug: 'fresh', content: 'new' }, { slug: 'note', content: 'incoming' }],
    tombstones: [{ slug: 'remove', deletedAt: new Date().toISOString(), baseVersion: remove }],
    expected: { fresh: null, note, remove }, acks: [ack],
  }
  const snapshot = async () => Promise.all([b.engine.state.file, ...['index.md', 'log.md', 'pages/note.md', 'pages/remove.md']
    .map(file => join(b.wiki.dir, file))].map(file => readFile(file, 'utf8')))
  const before = await snapshot(), state = structuredClone(b.engine.state.data)
  const prepare = t.mock.method(b.wiki, 'prepare')
  b.events.length = 0
  for (const change of [{ expected: { ...batch.expected, note: old } }, { expected: { ...batch.expected, remove: old } },
    { acks: [{ ...ack, expectedBase: old }] }, { acks: [{ ...ack, version: old }] }]) {
    const { wiki } = await push({ ...batch, ...change })
    assert.equal(wiki.count, 0)
    assert.equal(wiki.conflicts, 0)
    assert.deepEqual(wiki.matches, [])
    assert.ok(wiki.stale.length)
    assert.equal(prepare.mock.callCount(), 0)
    assert.deepEqual(await snapshot(), before)
    assert.deepEqual(b.engine.state.data, state)
    assert.deepEqual((await readdir(join(b.wiki.dir, 'pages'))).sort(), ['ack.md', 'note.md', 'remove.md'])
    assert.ok(!b.events.some(e => e.channel === 'wiki:changed'))
  }
  await assert.rejects(push({ ...batch, pages: [...batch.pages, { slug: 'invalid', content: 'bad', version: old }] }))
  assert.deepEqual(await snapshot(), before)
  // Another page in the same packet must not overwrite a planned conflict copy.
  const conflict = 'note--conflict-aaaaaaaa-20200101-0000'
  await assert.rejects(push({ ...batch, expected: { ...batch.expected, [conflict]: null }, pages: [
    batch.pages[0], { ...batch.pages[1], updatedAt: '2020-01-01T00:00:00.000Z' }, { slug: conflict, content: 'different' },
  ] }))
  assert.equal(prepare.mock.callCount(), 0)
  assert.deepEqual(await snapshot(), before)
  assert.deepEqual(b.engine.state.data, state)
  // The same write set succeeds when every condition holds.
  const { wiki } = await push(batch)
  assert.deepEqual(wiki.stale, [])
  assert.equal((await b.read('fresh')).body, 'new')
  await assert.rejects(b.read('remove'))
  assert.equal(b.engine.state.data.lastSynced[a.id].ack, ack.version)
})

for (const mode of ['manual', 'partial', 'ack']) test(`round5 sender reports a stale Wiki push (${mode})`, async t => {
  const [a, b] = await pair(t)
  const partial = mode === 'partial', ack = mode === 'ack'
  const domains = partial ? ['wiki', 'memory'] : ['wiki']
  if (mode === 'manual') await a.engine.configure({ peerModes: { [b.id]: 'manual' } })
  await a.wiki.savePage({ title: 'note', body: 'base' })
  await a.now(domains)
  if (partial) await a.now(domains) // Keep the last successful digest check in memory.
  const before = a.engine.status().lastSyncAt
  assert.ok(before)
  if (partial) await b.memory.save({ text: 'still synchronized' })
  await (ack ? b : a).edit('first edit')
  const call = a.call
  let rejected
  a.call = async (method, params) => {
    if (method !== 'sync.push' || !params.data.wiki) return call(method, params)
    assert.equal(Boolean(params.data.wiki.acks), ack)
    await b.edit('concurrent edit')
    const reply = await call(method, params)
    rejected = reply.wiki.stale
    return reply
  }
  const retry = t.mock.method(a.engine, 'schedule')
  const { status, results: [result] } = await a.rpc('sync.now', { domains })
  assert.deepEqual(rejected, ['note'])
  assert.equal(result.ok, false)
  assert.equal(result.needsResync, true)
  assert.deepEqual(result.attemptedDomains, domains)
  assert.deepEqual(result.succeededDomains, partial ? ['memory'] : [])
  assert.deepEqual(result.staleDomains, ['wiki'])
  assert.deepEqual(result.errors, [])
  assert.equal(result.domainErrors, undefined)
  assert.equal(result.error, '检测到并发修改，需要重新同步')
  assert.equal(status.peers[0].lastError, result.error)
  assert.equal(status.peers[0].state, 'error')
  assert.equal(status.lastSyncAt, before)
  assert.equal(status.peers[0].lastSyncAt, before)
  assert.equal(a.engine.state.data.peers[b.id].lastSyncAt, before)
  assert.ok(retry.mock.calls.some(c => c.arguments[0] === b.id && c.arguments[1][0] === 'wiki'))
  assert.equal(a.engine.pending.has(b.id), mode !== 'manual')
  if (partial) assert.equal(a.memory.items[0].text, 'still synchronized')
  a.call = call
  const recovered = await a.now(domains)
  assert.deepEqual(recovered.staleDomains, [])
  assert.ok(!recovered.needsResync)
  assert.equal(a.engine.status().peers[0].state, 'synced')
  assert.equal(a.engine.status().peers[0].lastError, null)
})

for (const ack of [false, true]) test(`round6 stale first Wiki batch survives a later transport failure (acks=${ack})`, async t => {
  const [a, b] = await pair(t)
  for (let i = 0; i < 6; i++) await (ack ? b : a).wiki.savePage({ title: `page-${i}`, body: `revision ${i}` })
  const call = a.call, sizes = []
  let rejected
  a.call = async (method, params) => {
    if (method !== 'sync.push') return call(method, params)
    const batch = params.data.wiki
    const rows = ack ? batch.acks : batch.pages
    sizes.push(rows.length)
    if (sizes.length === 2) throw new Error('private network diagnostic')
    const slug = rows[0].slug
    if (ack) await b.edit('concurrent edit', slug)
    else await b.wiki.savePage({ title: slug, body: 'concurrent creation' })
    const response = await call(method, params)
    rejected = response.wiki.stale
    return response
  }
  const { results: [result], status } = await a.rpc('sync.now', { domains: ['wiki'] })
  assert.deepEqual(sizes, [4, 2])
  assert.equal(rejected.length, 4)
  assert.equal(result.ok, false)
  assert.deepEqual(result.staleDomains, ['wiki'])
  assert.equal(result.needsResync, true)
  assert.deepEqual(result.succeededDomains, [])
  assert.deepEqual(result.attemptedDomains, ['wiki'])
  assert.ok(result.domainErrors.wiki)
  assert.deepEqual(result.errors, [{ domain: 'wiki', message: result.domainErrors.wiki }])
  assert.doesNotMatch(JSON.stringify(result), /private network diagnostic/)
  assert.equal(status.peers[0].state, 'error')
  assert.equal(status.lastSyncAt, null)
})
