import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { physicalTmpdir } from './physical-tmpdir.mjs'
import { MobileLink } from '../bridge/mobile-link.mjs'
import { syncTransport } from '../bridge/sync/transport.mjs'
import { PeerSyncEngine } from '../bridge/sync/sync-engine.mjs'
import { counts, exchange } from '../bridge/sync/exchange.mjs'
import { defer, removeTemp } from './test-teardown.mjs'

async function setup(t, manifest) {
  const dir = await mkdtemp(join(physicalTmpdir(), 'hsocial-sync-report-'))
  defer(t, () => removeTemp(dir))
  const peer = { hostId: 'other', deviceId: 'paired', grant: 'full', online: true }
  const peerMesh = {
    epochFor: p => p.epoch ?? 1,
    status: () => ({ localHost: { hostId: 'local' }, peers: [peer] }),
    matchesSavedPeerIdentity: (host, device) => host === peer.hostId && device === peer.deviceId,
    callPeer: async (_, method) => {
      assert.equal(method, 'sync.manifest')
      return { grant: 'full', ...manifest }
    },
  }
  const engine = new PeerSyncEngine({ dir, peerMesh, grantFor: () => 'full', debounceMs: 60000 })
  registerTestDomains(engine)
  await engine.init()
  defer(t, () => engine.dispose())
  assert.ok(engine.settings.syncMemory && engine.settings.syncWiki)
  return { engine, peer }
}

function registerTestDomains(engine) {
  for (const id of ['memory', 'wiki']) engine.registerDomain({
    id, setting: id === 'wiki' ? 'syncWiki' : 'syncMemory', canRead: () => true, canWrite: () => true,
    manifest: async () => ({ hash: 'same' }), pull() {}, apply() {},
    async reconcile() { if (id === 'wiki') throw new Error('private diagnostic') },
  })
}

const changed = { hash: 'changed' }, same = { hash: 'same' }
for (const [label, manifest, attempted, succeeded] of [
  ['only shared domain fails', { wiki: changed }, ['wiki'], []],
  ['partial success', { wiki: changed, memory: changed }, ['wiki', 'memory'], ['memory']],
  ['no common domains', {}, [], []],
  ['equal digests', { memory: same, wiki: same }, ['wiki', 'memory'], ['wiki', 'memory']],
  ['peer manifest failure', { domainErrors: { wiki: 'private diagnostic' }, memory: same }, ['wiki', 'memory'], ['memory']],
]) test(`round4 exchange and run report actual domains for ${label}`, async t => {
  const { engine, peer } = await setup(t, manifest)
  const report = await exchange(engine, peer, engine.select(), counts(), {})
  const { results: [result] } = await engine.run()
  for (const value of [report, result]) {
    assert.deepEqual(value.attemptedDomains, attempted)
    assert.deepEqual(value.succeededDomains, succeeded)
    assert.equal(value.errors.length, attempted.length - succeeded.length)
    assert.deepEqual(Object.keys(value.domainErrors ?? {}), attempted.filter(id => !succeeded.includes(id)))
    assert.doesNotMatch(JSON.stringify(value), /private diagnostic/)
    if (!attempted.length) {
      assert.equal(value.skipped, 'no-shared-domains')
      assert.deepEqual(value.errors, [])
    }
  }
  assert.equal(result.ok, attempted.length > 0 && attempted.length === succeeded.length)
})

test('round5 stale Wiki and a hard Memory error retain both outcomes', async t => {
  const { engine, peer } = await setup(t, { wiki: changed, domainErrors: { memory: 'private diagnostic' } })
  t.mock.method(engine.domains.get('wiki'), 'reconcile', async () => ({ stale: true }))
  const report = await exchange(engine, peer, engine.select(), counts(), {})
  const { results: [result], status } = await engine.run()
  for (const value of [report, result]) {
    assert.deepEqual(value.attemptedDomains, ['wiki', 'memory'])
    assert.deepEqual(value.staleDomains, ['wiki'])
    assert.deepEqual(value.succeededDomains, [])
    assert.equal(value.needsResync, true)
    assert.equal(value.unchanged, undefined)
    assert.deepEqual(Object.keys(value.domainErrors), ['memory'])
    assert.deepEqual(value.errors, [{ domain: 'memory', message: value.domainErrors.memory }])
    assert.doesNotMatch(JSON.stringify(value), /private diagnostic/)
  }
  assert.equal(result.ok, false)
  assert.equal(result.error, '设备同步未完成，请检查设备授权、存储空间和连接')
  assert.equal(status.peers[0].lastError, result.error)
  assert.equal(status.lastSyncAt, null)
})

for (const memory of [same, changed]) test(`round6 queued Memory (${memory.hash}) cannot clear stale Wiki`, async t => {
  const manifest = { memory, wiki: changed }
  const { engine, peer } = await setup(t, manifest)
  const run = domain => engine.run({ domains: [domain] })
  const before = (await run('memory')).status.lastSyncAt
  assert.ok(before)
  await delay(5)
  const entered = Promise.withResolvers(), resume = Promise.withResolvers()
  t.mock.method(engine.domains.get('wiki'), 'reconcile', async () => {
    entered.resolve()
    await resume.promise
    return { stale: true }
  })
  const wiki = run('wiki')
  await entered.promise
  const queued = run('memory')
  resume.resolve()
  const [first, second] = await Promise.all([wiki, queued])
  assert.equal(first.results[0].needsResync, true)
  assert.equal(second.results[0].ok, true)
  assert.deepEqual(second.results[0].succeededDomains, ['memory'])
  const current = second.status.peers[0]
  assert.equal(current.state, 'error')
  assert.equal(current.lastError, first.results[0].error)
  assert.equal(current.lastSyncAt, before)
  assert.equal(second.status.lastSyncAt, before)
  const persisted = async () => JSON.parse(await readFile(engine.state.file, 'utf8')).peers[peer.hostId]
  assert.equal((await persisted()).lastError, current.lastError)
  assert.equal((await persisted()).lastSyncAt, before)
  manifest.wiki = same
  const recovered = (await run('wiki')).status.peers[0]
  assert.equal(recovered.state, 'synced')
  assert.equal(recovered.lastError, null)
  assert.ok(recovered.lastSyncAt > before)
  assert.equal((await persisted()).lastError, null)
})

for (const stale of [true, false]) test(`round6 failed status write preserves ${stale ? 'stale' : 'hard error'} across a digest hit`, async t => {
  const manifest = { wiki: changed, memory: changed }
  const { engine, peer } = await setup(t, manifest)
  const before = (await engine.run({ domains: ['memory'] })).status.lastSyncAt
  assert.ok(before)
  if (stale) t.mock.method(engine.domains.get('wiki'), 'reconcile', async () => ({ stale: true }))
  const write = t.mock.method(engine.state, 'update', async () => { throw new Error('disk unavailable') })
  const { results: [failed], status } = await engine.run({ domains: ['wiki'] })
  write.mock.restore()
  assert.equal(failed.ok, false)
  assert.equal(engine.state.data.peers[peer.hostId].lastError, null)
  assert.equal(status.peers[0].state, 'error')
  assert.equal(status.peers[0].lastError, failed.error)
  assert.equal(status.peers[0].lastSyncAt, before)
  manifest.memory = same
  const next = await engine.run({ domains: ['memory'] })
  assert.equal(next.status.peers[0].state, 'error')
  assert.equal(next.status.lastSyncAt, before)
  assert.equal(engine.state.data.peers[peer.hostId].lastError, failed.error)
  await engine.configure({ syncWiki: false })
  const clear = (await engine.run({ domains: ['memory'] })).status.peers[0]
  assert.equal(clear.state, 'synced')
  assert.equal(clear.lastError, null)
  await engine.configure({ syncWiki: true })
  assert.equal(engine.status().peers[0].lastError, null)
})

test('round6 unresolved errors survive restart and skipped rounds, but not peer revocation', async t => {
  const { engine, peer } = await setup(t, { wiki: changed, memory: same })
  await engine.run({ domains: ['wiki'] })
  await engine.dispose()
  const restarted = new PeerSyncEngine({ dir: engine.state.dir, peerMesh: engine.peerMesh, grantFor: () => 'full', debounceMs: 60000 })
  for (const domain of engine.domains.values()) restarted.registerDomain(domain)
  await restarted.init()
  defer(t, () => restarted.dispose())
  const { status } = await restarted.run({ domains: ['memory'] })
  assert.equal(status.peers[0].state, 'error')
  assert.equal(status.lastSyncAt, null)
  await restarted.configure({ syncMemory: false })
  const skipped = await restarted.run({ domains: ['memory'] })
  assert.equal(skipped.status.peers[0].state, 'error')
  peer.revoked = true
  restarted.onStatus()
  await Promise.all(restarted.operations)
  peer.revoked = false
  restarted.onStatus()
  assert.equal(restarted.status().peers[0].lastError, null)
})

test('round6 a successful retry clears only its own issue and never affects another peer', async t => {
  const manifest = { wiki: changed, memory: changed }
  const { engine, peer } = await setup(t, manifest)
  const other = { ...peer, hostId: 'second', deviceId: 'second-device' }
  const peers = [peer, other]
  engine.peerMesh.status = () => ({ peers })
  engine.peerMesh.matchesSavedPeerIdentity = (host, device) => peers.some(p => p.hostId === host && p.deviceId === device)
  t.mock.method(engine.domains.get('wiki'), 'reconcile', async () => ({ stale: true }))
  t.mock.method(engine.domains.get('memory'), 'reconcile', async () => { throw new Error('storage') })
  const first = await engine.run({ hostId: peer.hostId })
  assert.ok(first.results[0].domainErrors.memory)
  assert.equal(first.results[0].needsResync, true)
  manifest.memory = same
  const { status } = await engine.run({ domains: ['memory'] })
  assert.equal(status.peers[0].lastError, '检测到并发修改，需要重新同步')
  assert.equal(status.peers[0].lastSyncAt, null)
  assert.equal(status.peers[1].state, 'synced')
  assert.ok(status.peers[1].lastSyncAt)
  manifest.wiki = same
  const recovered = await engine.run({ hostId: peer.hostId, domains: ['wiki'] })
  assert.equal(recovered.status.peers[0].state, 'synced')
  assert.equal(recovered.status.peers[1].lastSyncAt, status.peers[1].lastSyncAt)
})

// Pause after the callback has staged the first record, while the actual file
// transaction still owns its lock and before the final atomic publish guard.
function pauseFirstProgressWrite(t, engine, hostId) {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers()
  const update = engine.state.update.bind(engine.state)
  const writes = []
  let first = true
  t.mock.method(engine.state, 'update', async (change, check) => {
    if (!first) return update(change, check)
    first = false
    const result = await update(async data => {
      await change(data)
      entered.resolve()
      await resume.promise
    }, check)
    writes.push(engine.state.data.peers[hostId])
    return result
  })
  defer(t, () => resume.resolve())
  return { ready: entered.promise, release: resume.resolve, writes }
}

for (const event of ['remove', 'revoke', 'deviceId', 'epoch']) for (const during of [false, true]) {
  test(`round7 ${event} ${during ? 'during' : 'after'} the first progress write isolates re-pairing`, async t => {
    const { engine, peer } = await setup(t, { wiki: changed })
    const { hostId } = peer
    const peers = [peer]
    engine.peerMesh.status = () => ({ peers })
    if (event === 'remove' || event === 'epoch') {
      t.mock.method(engine.domains.get('wiki'), 'reconcile', async () => ({ stale: true }))
    }
    const gate = pauseFirstProgressWrite(t, engine, hostId)
    const old = engine.run({ domains: ['wiki'] })
    await gate.ready
    if (!during) {
      gate.release()
      await old
      assert.equal(engine.status().peers[0].state, 'error')
    } else assert.equal(engine.state.data.peers[hostId], undefined)
    if (event === 'remove') peers.pop()
    if (event === 'revoke') peer.revoked = true
    if (event === 'deviceId') peer.deviceId = 'replacement'
    if (event === 'epoch') peer.epoch = 2
    engine.onStatus()
    // Reuse the exact same host/device/epoch after removal or revocation.
    if (event === 'remove') peers.push(peer)
    if (event === 'revoke') peer.revoked = false
    engine.onStatus()
    gate.release()
    await old
    await Promise.all(engine.operations)
    const current = engine.status().peers[0]
    assert.equal(current.state, 'idle')
    assert.equal(current.lastError, null)
    assert.equal(current.lastSyncAt, null)
    assert.equal(engine.state.data.peers[hostId], undefined)
    assert.equal(JSON.parse(await readFile(engine.state.file, 'utf8')).peers[hostId], undefined)
    assert.equal(gate.writes.length, during ? 0 : 1)
    assert.equal(engine.state.update.mock.callCount(), 2)
  })
}

test('round7 abandoned failed write cannot seed errors or absorb a fresh same-domain run', async t => {
  const manifest = { wiki: changed }
  const { engine, peer } = await setup(t, manifest)
  const entered = Promise.withResolvers(), resume = Promise.withResolvers()
  defer(t, () => resume.resolve())
  t.mock.method(engine.state, 'update', async () => {
    entered.resolve()
    await resume.promise
    throw new Error('old write failed')
  }, { times: 1 })
  const old = engine.run({ domains: ['wiki'] })
  await entered.promise
  peer.revoked = true
  engine.onStatus()
  peer.revoked = false
  engine.onStatus()
  manifest.wiki = same
  const fresh = engine.run({ domains: ['wiki'] })
  resume.resolve()
  const [prior, next] = await Promise.all([old, fresh])
  assert.equal(prior.results[0].ok, false)
  assert.equal(next.results[0].ok, true)
  assert.equal(engine.status().peers[0].state, 'synced')
  assert.equal(engine.status().peers[0].lastError, null)
  assert.ok(!engine.progress.unsaved.has(peer.hostId))
})

test('round7 successive pairing resets finish before the newest pairing publishes progress', async t => {
  const { engine, peer } = await setup(t, { memory: changed })
  const entered = Promise.withResolvers(), resume = Promise.withResolvers()
  defer(t, () => resume.resolve())
  const update = engine.state.update.bind(engine.state)
  let calls = 0
  t.mock.method(engine.state, 'update', async (...args) => {
    if (++calls === 1) {
      entered.resolve()
      await resume.promise
    }
    return update(...args)
  })
  peer.deviceId = 'replacement'
  engine.onStatus()
  await entered.promise
  peer.deviceId = 'newest'
  engine.onStatus()
  const newest = engine.run({ domains: ['memory'] })
  await new Promise(resolve => setImmediate(resolve))
  const callsBeforeRelease = calls
  resume.resolve()
  assert.equal(callsBeforeRelease, 1)
  assert.equal((await newest).results[0].ok, true)
  await Promise.all(engine.operations)
  assert.equal(engine.status().peers[0].state, 'synced')
  assert.ok(JSON.parse(await readFile(engine.state.file, 'utf8')).peers[peer.hostId].lastSyncAt)
})

test('round7 live epoch blocks publication even before status notification', async t => {
  const { engine, peer } = await setup(t, { wiki: changed })
  const gate = pauseFirstProgressWrite(t, engine, peer.hostId)
  const old = engine.run({ domains: ['wiki'] })
  await gate.ready
  peer.epoch = 2
  gate.release()
  await old
  assert.equal(gate.writes.length, 0)
  assert.equal(engine.status().peers[0].state, 'idle')
  assert.equal(engine.status().peers[0].lastError, null)
  assert.equal(JSON.parse(await readFile(engine.state.file, 'utf8')).peers[peer.hostId], undefined)
})

async function restartProgress(t, engine) {
  const restarted = new PeerSyncEngine({ dir: engine.state.dir, peerMesh: engine.peerMesh,
    grantFor: () => 'full', debounceMs: 60000 })
  for (const domain of engine.domains.values()) restarted.registerDomain(domain)
  await restarted.init()
  defer(t, () => restarted.dispose())
  return restarted
}

const diskProgress = async (engine, peer) => JSON.parse(await readFile(engine.state.file, 'utf8')).peers[peer.hostId]

async function removeWithFailedCleanup(t, engine, peer) {
  const previous = await diskProgress(engine, peer)
  assert.ok(previous.lastError)
  t.mock.method(engine.state, 'update', async () => { throw new Error('write unavailable') }, { times: 1 })
  peer.revoked = true
  engine.onStatus()
  await Promise.all(engine.operations)
  assert.deepEqual(await diskProgress(engine, peer), previous)
}

for (const mode of ['clean', 'failed-device', 'failed-epoch', 'offline-device', 'offline-epoch', 'offline-time', 'unchanged']) {
  test(`round8 restart checks persisted pairing identity (${mode})`, async t => {
    const { engine, peer } = await setup(t, { wiki: changed, memory: same })
    peer.pairedAt = '2026-01-01T00:00:00.000Z'
    engine.onStatus()
    if (mode.includes('epoch') || mode === 'unchanged') {
      t.mock.method(engine.domains.get('wiki'), 'reconcile', async () => ({ stale: true }))
    }
    const { results: [prior] } = await engine.run({ domains: ['wiki'] })
    assert.equal(prior.ok, false)
    const saved = await diskProgress(engine, peer)
    if (mode === 'clean') {
      peer.revoked = true
      engine.onStatus()
      await Promise.all(engine.operations)
      assert.equal(await diskProgress(engine, peer), undefined)
    } else if (mode.startsWith('failed')) await removeWithFailedCleanup(t, engine, peer)
    await engine.dispose()
    peer.revoked = false
    if (mode.endsWith('device')) peer.deviceId = 'replacement'
    if (mode.endsWith('epoch')) peer.epoch = 2
    if (mode.endsWith('time')) peer.pairedAt = '2026-02-01T00:00:00.000Z'
    const fresh = await restartProgress(t, engine)
    const current = fresh.status().peers[0]
    assert.equal(current.state, mode === 'unchanged' ? 'error' : 'idle')
    assert.equal(current.lastError, mode === 'unchanged' ? prior.error : null)
    assert.equal(current.lastSyncAt, null)
    await Promise.all(fresh.operations)
    assert.deepEqual(await diskProgress(fresh, peer), mode === 'unchanged' ? saved : undefined)
    assert.equal(saved.deviceId, 'paired')
    assert.equal(saved.epoch, 1)
    const memory = await fresh.run({ domains: ['memory'] })
    assert.equal(memory.status.peers[0].state, mode === 'unchanged' ? 'error' : 'synced')
  })
}

for (const via of ['status', 'transaction']) test(`round8 retry a failed purge via ${via}`, async t => {
  const { engine, peer } = await setup(t, { wiki: changed })
  await engine.run({ domains: ['wiki'] })
  await removeWithFailedCleanup(t, engine, peer)
  if (via === 'status') engine.onStatus()
  else await engine.state.update(() => {})
  await Promise.all(engine.operations)
  assert.equal(await diskProgress(engine, peer), undefined)
  peer.revoked = false
  engine.onStatus()
  assert.equal(engine.status().peers[0].state, 'idle')
})

test('round8 status masks mismatches before notification and the next fresh write survives cleanup', async t => {
  const { engine, peer } = await setup(t, { wiki: changed, memory: changed })
  await engine.run({ domains: ['wiki'] })
  peer.deviceId = 'replacement'
  assert.equal(engine.status().peers[0].state, 'idle')
  await engine.run({ domains: ['memory'] })
  await Promise.all(engine.operations)
  const record = await diskProgress(engine, peer)
  assert.equal(record.deviceId, peer.deviceId)
  assert.equal(record.epoch, 1)
  assert.equal(record.lastError, null)
  assert.ok(record.lastSyncAt)
})

test('round8 legacy records retain issues when identity is unknown, including transports without epochs', async t => {
  const { engine, peer } = await setup(t, { wiki: changed, memory: changed })
  await engine.run({ domains: ['wiki'] })
  await engine.state.update(data => {
    delete data.peers[peer.hostId].deviceId
    delete data.peers[peer.hostId].epoch
  })
  await engine.dispose()
  delete engine.peerMesh.epochFor
  const restored = await restartProgress(t, engine)
  assert.equal(restored.status().peers[0].state, 'error')
  await restored.run({ domains: ['memory'] })
  const record = await diskProgress(restored, peer)
  assert.equal(record.deviceId, peer.deviceId)
  assert.equal(record.epoch, undefined)
  assert.ok(record.issues.wiki.error)
})

for (const replaced of [false, true]) test(`round8 defer identity checks until the mesh loads (replacement=${replaced})`, async t => {
  const { engine, peer } = await setup(t, { wiki: changed })
  await engine.run({ domains: ['wiki'] })
  await engine.dispose()
  const peers = []
  engine.peerMesh.status = () => ({ peers })
  const restored = await restartProgress(t, engine)
  assert.ok((await diskProgress(restored, peer)).lastError)
  if (replaced) peer.deviceId = 'new-device'
  peers.push(peer)
  restored.onStatus()
  assert.equal(restored.status().peers[0].state, replaced ? 'idle' : 'error')
  await Promise.all(restored.operations)
  assert.equal(Boolean(await diskProgress(restored, peer)), !replaced)
})

test('round8 an aborted cleanup retry keeps the purge pending until a successful fresh write', async t => {
  const { engine, peer } = await setup(t, { wiki: changed, memory: changed })
  await engine.run({ domains: ['wiki'] })
  await removeWithFailedCleanup(t, engine, peer)
  await assert.rejects(engine.state.update(() => { throw new Error('aborted') }))
  assert.ok((await diskProgress(engine, peer)).lastError)
  peer.revoked = false
  peer.epoch = 2
  assert.equal(engine.status().peers[0].state, 'idle')
  await engine.run({ domains: ['memory'] })
  const current = await diskProgress(engine, peer)
  assert.equal(current.epoch, 2)
  assert.equal(current.lastError, null)
  await engine.state.update(() => {})
  assert.deepEqual(await diskProgress(engine, peer), current)
})

// Use real devices.json persistence and live grant changes. Only the wire is stubbed.
async function mobileProgress(t, homeDir, pair) {
  const link = new MobileLink({ homeDir, headless: true, advertiseLan: false, defaultRelay: '',
    subscribeEvents: () => () => {}, dispatch: () => assert.fail('unexpected RPC') })
  defer(t, () => link.dispose())
  await link.init({ autoStart: false })
  link.settings.enabled = true
  if (pair) await link.authorizePeerDevice(pair)
  t.mock.method(link, 'getOpenInboundPeer', () => ({}))
  const manifest = { grant: 'full', wiki: changed, memory: same }
  t.mock.method(link, 'callInboundPeer', async () => manifest)
  const peerMesh = syncTransport({ saved: new Map(), status: () => ({ peers: [] }) }, link)
  const engine = new PeerSyncEngine({ dir: join(homeDir, 'sync'), peerMesh, grantFor: peerMesh.grantFor, debounceMs: 60000 })
  registerTestDomains(engine)
  await engine.init()
  defer(t, () => engine.dispose())
  return { engine, link, manifest, peer: engine.peers()[0] }
}

for (const mode of ['unchanged', 'grant-change', 're-pair', 'new-device']) {
  test(`round9 MobileLink restart keeps only the original pairing's Wiki failure (${mode})`, async t => {
    const root = await mkdtemp(join(physicalTmpdir(), 'hsocial-sync-mobile-'))
    defer(t, () => removeTemp(root))
    const pair = { staticKey: randomBytes(32), name: 'desktop', hostId: 'a'.repeat(26), grant: 'confirm_writes' }
    const { engine, link, peer } = await mobileProgress(t, root, pair)
    assert.equal(link.getDeviceGrantState(peer.deviceId).epoch, 1)
    if (mode === 'grant-change') {
      const check = engine.pairingGuard(peer)
      await link.setDeviceGrant(peer.deviceId, 'full')
      assert.equal(link.getDeviceGrantState(peer.deviceId).epoch, 2)
      assert.throws(check, { code: 'restricted' })
      engine.onStatus()
    }
    const { results: [result] } = await engine.run({ domains: ['wiki'] })
    assert.ok(result.domainErrors?.wiki)
    const prior = await diskProgress(engine, peer)
    assert.equal(prior.epoch, mode === 'grant-change' ? 2 : 1)
    assert.equal(prior.pairedAt, peer.pairedAt)
    assert.ok(prior.issues.wiki.error)
    await engine.dispose()
    const replaced = mode === 're-pair' || mode === 'new-device'
    if (replaced) {
      await link.revokeDevice(peer.deviceId)
      await link.authorizePeerDevice({ ...pair, staticKey: mode === 'new-device' ? randomBytes(32) : pair.staticKey })
    }
    await link.dispose()
    const fresh = await mobileProgress(t, root)
    assert.equal(fresh.link.getDeviceGrantState(fresh.peer.deviceId).epoch, 1)
    assert.equal(fresh.peer.grant, mode === 'grant-change' ? 'full' : pair.grant)
    assert.equal(fresh.peer.deviceId === peer.deviceId, mode !== 'new-device')
    assert.equal(fresh.peer.pairedAt === peer.pairedAt, !replaced)
    const current = fresh.engine.status().peers[0]
    assert.equal(current.state, replaced ? 'idle' : 'error')
    assert.equal(current.lastError, replaced ? null : prior.lastError)
    const { status, results: [memory] } = await fresh.engine.run({ domains: ['memory'] })
    assert.equal(memory.ok, true)
    assert.equal(status.peers[0].state, replaced ? 'synced' : 'error')
    assert.equal(status.peers[0].lastError, current.lastError)
    // Exercise the locked read/modify/write path as well as the unchanged fast path.
    fresh.manifest.memory = changed
    const updated = await fresh.engine.run({ domains: ['memory'] })
    assert.deepEqual(updated.results[0].succeededDomains, ['memory'])
    assert.equal(updated.status.peers[0].state, status.peers[0].state)
    const saved = await diskProgress(fresh.engine, fresh.peer)
    assert.equal(saved.epoch, 1)
    assert.equal(saved.lastError, current.lastError)
    assert.equal(Boolean(saved.issues?.wiki?.error), !replaced)
  })
}
