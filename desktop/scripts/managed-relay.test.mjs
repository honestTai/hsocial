import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { AccountAndRelayStore, selectRelayTargets } from '../bridge/account-store.mjs'
import { isTestEnvironment } from '../bridge/portal-traffic.mjs'
import { MobileLink } from '../bridge/mobile-link.mjs'
import { PeerConnection } from '../bridge/peer-client.mjs'
import { PeerMesh } from '../bridge/peer-mesh.mjs'
import { RemoteControl } from '../bridge/remote-control.mjs'
import { DesktopHost, DesktopViewer } from '../bridge/remote-desktop.mjs'
import { relayTransport, desktopStatus } from '../bridge/relay-policy.mjs'
import { StreamMux } from '../bridge/stream-mux.mjs'
import { FINAL_CODES, parsePacket } from '../src/lib/remote-desktop.ts'
import { decodePairingLink, deviceIdFor, relayHostId } from '../bridge/mobile-noise.mjs'
import { createRelayServer, generateRelayAccessKey, RELAY_VERSION, runRelayServerCli, signInText, verifyRelayTicket } from '../bridge/relay-server.mjs'

const issuer = generateKeyPairSync('ed25519')
const ticketPublicKey = issuer.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const host = generateKeyPairSync('ed25519')
const publicKey = host.publicKey.export({ format: 'jwk' }).x
const hostId = relayHostId(Buffer.from(publicKey, 'base64url'))
const nodeId = 'hk-free-1'
const managed = { ticketPublicKey, nodeId, nodeSecret: randomUUID(), portalUrl: 'http://127.0.0.1:1' }
const now = Math.floor(Date.now() / 1000)
function issue(overrides = {}) {
  const payload = { v: 1, iss: 'hsocial-portal', hid: hostId, rids: [nodeId], iat: now, exp: now + 86400, maxDevices: 2, ...overrides }
  const message = `HSRT1.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`
  return `${message}.${sign(null, Buffer.from(message), issuer.privateKey).toString('base64url')}`
}
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hsocial-managed-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}
async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (check()) return
    await sleep(10)
  }
  assert.fail('Timed out waiting for relay')
}

test('HSRT1 verifies the signature, issuer, version, host, node, tier and exact lifetime boundaries', () => {
  const check = (token) => verifyRelayTicket(token, ticketPublicKey, { expectedHostId: hostId, expectedNodeId: nodeId, nowSec: now })
  assert.equal(check(issue()).exp, now + 86400)
  for (const rids of [['*'], [nodeId]]) assert.ok(check(issue({ rids, exp: now + 1, tier: 'free' })))
  assert.ok(check(issue({ iat: now + 300, exp: now + 90300 })))
  for (const claims of [{ exp: now }, { exp: now - 1 }, { tier: 'other' }, { iat: undefined }, { iat: now + 301 },
    { exp: now + 90001 }, { rids: undefined }, { rids: [] }, { maxDevices: 0 }, { exp: 'forever' }, { hid: 'other' }, { iss: 'other' }, { v: 2 }, { rids: ['other'] }, { maxBps: -1 }, { maxBps: 0.5 }, { maxBps: '100' }]) {
    assert.ok(!check(issue(claims)))
  }
  assert.ok(!check(issue().replace(/^HSRT1\../, 'HSRT1.a')))
  assert.throws(() => createRelayServer({ ticketPublicKey: '' }), /public key/)
})

const next = (ws, name = 'message') => new Promise(resolve => ws.addEventListener(name, resolve, { once: true }))
const json = async ws => JSON.parse((await next(ws)).data)
const send = (ws, frame) => ws.send(JSON.stringify(frame))

async function register(origin, ticket) {
  const url = `${origin.replace('http:', 'ws:')}/v1/hosts/${hostId}`
  const control = new WebSocket(url)
  const { nonce } = await json(control)
  const signature = sign(null, Buffer.from(signInText(origin, hostId, nonce)), host.privateKey).toString('base64url')
  send(control, { type: 'sign-in', publicKey, signature, ticket })
  assert.equal((await json(control)).type, 'ready')
  async function tunnel() {
    const device = new WebSocket(`${url}/connect`)
    device.binaryType = 'arraybuffer'
    await next(device, 'open')
    const incoming = json(control)
    send(device, { type: 'connect' })
    const accept = new WebSocket(`${url}/accept/${(await incoming).token}`)
    accept.binaryType = 'arraybuffer'
    await Promise.all([next(accept, 'open'), json(device).then(m => assert.equal(m.type, 'joined'))])
    return { device, accept }
  }
  return { control, tunnel }
}

const KiB = 1024
for (const [name, node, ticket] of [['node', 256, null], ['ticket', 0, 256], ['stricter ticket', 1024, 256], ['stricter node', 256, 1024]]) {
  test(`host bandwidth shares the ${name} limit across tunnels and both directions`, { timeout: 8000 }, async t => {
    const relay = createRelayServer({ maxBpsPerHost: node * KiB, ...(ticket && managed) })
    t.after(() => relay.close())
    const origin = `http://127.0.0.1:${(await relay.listen(0)).port}`
    const v1 = await (await fetch(`${origin}/v1`)).json()
    assert.deepEqual(Object.keys(v1).sort(), ['features', 'protocol', 'relay', 'ticketRequired', 'version'])
    assert.equal(v1.features.includes('rate-limit'), !!node)
    assert.equal(v1.features.includes('ticket'), !!ticket)
    const { control, tunnel } = await register(origin, ticket && issue({ maxBps: ticket * KiB }))
    const a = await tunnel(), b = await tunnel()
    const begin = performance.now()
    a.accept.send(Buffer.from('chat'))
    assert.equal(Buffer.from((await next(a.device)).data).toString(), 'chat')
    assert.ok(performance.now() - begin < 300)
    let bytes = 0
    for (const socket of [a.device, a.accept, b.device, b.accept]) {
      socket.onmessage = e => { bytes += e.data.byteLength }
      for (let i = 0; i < 4; i++) socket.send(Buffer.alloc(24 * KiB, i))
    }
    await until(() => relay.stats().bufferedBytes > 0)
    send(control, { type: 'ping', ts: 1 })
    assert.equal((await json(control)).type, 'pong')
    assert.ok(bytes < 384 * KiB)
    await until(() => bytes === 384 * KiB)
    const elapsed = performance.now() - begin
    assert.ok(elapsed >= 450 && elapsed < 2500, `384 KiB took ${elapsed} ms`)
    assert.equal(relay.stats().bufferedBytes, 0)
    for (const ws of [a.device, a.accept, b.device, b.accept, control]) ws.close()
    await until(() => relay.stats().hosts === 0 && relay.stats().tunnels === 0)
  })
}

test('renewal updates a paused tunnel immediately, and shutdown cancels long waits', { timeout: 6000 }, async () => {
  const relay = createRelayServer({ ...managed, limits: { heartbeatMs: 60, drainGraceMs: 30 } })
  const origin = `http://127.0.0.1:${(await relay.listen(0)).port}`
  try {
    const { control, tunnel } = await register(origin, issue({ maxBps: 1 }))
    const { device, accept } = await tunnel()
    let count = 0
    device.onmessage = () => count++
    const burst = () => { for (let i = 0; i < 2; i++) accept.send(Buffer.alloc(64 * KiB)) }
    burst()
    await until(() => count === 1 && relay.stats().bufferedBytes > 0)
    const pong = next(accept)
    accept.send('ping')
    assert.equal((await pong).data, 'pong')
    await sleep(180)
    assert.equal(count, 1)
    send(control, { type: 'refresh-ticket', ticket: issue() })
    assert.equal((await json(control)).type, 'ticket-refreshed')
    await until(() => count === 2)
    send(control, { type: 'refresh-ticket', ticket: issue({ maxBps: 1 }) })
    assert.equal((await json(control)).type, 'ticket-refreshed')
    burst()
    await until(() => count === 3 && relay.stats().bufferedBytes > 0)
    accept.send(Buffer.alloc(64 * KiB))
    await until(() => relay.stats().bufferedBytes > 64 * KiB)
  } finally { await relay.close() }
  for (const key of ['hosts', 'devices', 'tunnels', 'bufferedBytes']) assert.equal(relay.stats()[key], 0)
})

test('live ticket refresh extends waiting and established sockets across the old deadline', { timeout: 10000 }, async t => {
  const accessKey = generateRelayAccessKey()
  const relay = createRelayServer(managed)
  t.after(() => relay.close())
  const { port } = await relay.listen(0)
  const origin = `http://127.0.0.1:${port}`
  const url = `ws://127.0.0.1:${port}/v1/hosts/${hostId}`
  const login = async fields => {
    const ws = new WebSocket(url)
    const challenge = await json(ws)
    send(ws, { type: 'sign-in', publicKey, signature: sign(null, Buffer.from(signInText(origin, hostId, challenge.nonce)), host.privateKey).toString('base64url'), ...fields })
    return ws
  }
  for (const fields of [{}, { ticket: issue({ rids: ['elsewhere'] }) }]) assert.equal((await next(await login(fields), 'close')).code, 4401)
  assert.equal((await next(await login({ token: accessKey }), 'close')).code, 4401)
  const exp = now + 300
  const ws = await login({ ticket: issue({ exp }) })
  assert.deepEqual(await json(ws), { type: 'ready', ticketExpiresAt: exp * 1000 })
  assert.equal((await next(await login({ ticket: issue({ exp: now }) }), 'close')).code, 4401)
  async function connect() {
    const device = new WebSocket(`${url}/connect`)
    device.binaryType = 'arraybuffer'
    await next(device, 'open')
    send(device, { type: 'connect' })
    return device
  }
  const first = await connect()
  const accept = new WebSocket(`${url}/accept/${(await json(ws)).token}`)
  accept.binaryType = 'arraybuffer'
  assert.equal((await json(first)).type, 'joined')
  const waiter = await connect()
  const pending = await json(ws)
  assert.equal((await next(await connect(), 'close')).code, 4429)
  send(ws, { type: 'refresh-ticket', ticket: issue({ hid: 'other' }) })
  assert.equal((await json(ws)).type, 'ticket-refresh-error')
  accept.send(Buffer.from('before'))
  assert.equal(Buffer.from((await next(first)).data).toString(), 'before')
  send(ws, { type: 'refresh-ticket', ticket: issue({ maxDevices: 3 }) })
  assert.deepEqual(await json(ws), { type: 'ticket-refreshed', ticketExpiresAt: (now + 86400) * 1000 })
  t.mock.method(Date, 'now', () => (exp + 120) * 1000)
  const second = new WebSocket(`${url}/accept/${pending.token}`)
  assert.equal((await json(waiter)).type, 'joined')
  first.send(Buffer.from('after'))
  assert.equal(Buffer.from((await next(accept)).data).toString(), 'after')
  const third = await connect()
  assert.equal((await json(ws)).type, 'incoming')
  for (const path of ['/healthz', '/v1']) {
    const data = await (await fetch(origin + path)).json()
    for (const key of ['hosts', 'devices', 'tunnels', 'bufferedBytes']) assert.ok(!(key in data))
    if (path === '/v1') assert.ok(data.features.includes('ticket'))
    else assert.deepEqual(data, { ok: true, ticketRequired: true })
    assert.equal(data.ticketRequired, true)
    assert.ok(!JSON.stringify(data).includes(accessKey) && !JSON.stringify(data).includes(ticketPublicKey))
  }
  assert.equal(relay.stats().tunnels, 2)
  for (const socket of [third, second, waiter, first, accept, ws]) socket.close()
})

test('heartbeat reports only aggregate counters, retries failures and stops on close', async t => {
  const nodeSecret = randomUUID()
  const reports = []
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    reports.push({ url: req.url, method: req.method, authorized: req.headers.authorization === `Bearer ${nodeSecret}`, body: JSON.parse(body) })
    res.writeHead(reports.length === 1 ? 503 : 204).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const relay = createRelayServer({ allowOpenManaged: true, nodeId, nodeSecret, portalUrl: `http://127.0.0.1:${server.address().port}`, heartbeatIntervalMs: 20 })
  const origin = `http://127.0.0.1:${(await relay.listen(0)).port}`
  try {
    const { tunnel } = await register(origin)
    await tunnel()
    await until(() => reports.length >= 2 && reports.at(-1).body.tunnels === 1)
    const stats = relay.stats()
    for (const key of ['hosts', 'devices', 'tunnels', 'bufferedBytes']) assert.equal(stats[key], reports.at(-1).body[key])
  } finally { await relay.close() }
  assert.equal(reports[0].body.hosts, 0)
  assert.deepEqual(reports.at(-1), { method: 'POST', url: '/api/internal/relays/heartbeat', authorized: true,
    body: { relayId: nodeId, version: RELAY_VERSION, hosts: 1, devices: 1, tunnels: 1, bufferedBytes: 0, draining: false } })
  const count = reports.length
  await sleep(70)
  assert.equal(reports.length, count)
})

const profile = (id, overrides = {}) => ({ id, url: `https://${id}.example`, name: id, authMode: 'ticket', status: 'active', priority: 50, ...overrides })
const readState = async store => JSON.parse(await readFile(store.filePath, 'utf8'))

test('relay summaries hide official origins and probe only disconnected routes over HTTP', async t => {
  const homeDir = await temp(t)
  const official = profile('free')
  const custom = 'https://private.example'
  const calls = []
  const store = new AccountAndRelayStore({ homeDir, fetchImpl: async url => {
    calls.push(url)
    return Response.json({ relays: [official] })
  } })
  await store.fetchOfficialRelayCatalog()
  await store.saveRelay({ url: custom })
  const summary = url => store.listRelays({ relayUrl: url, defaultRelayUrl: url, enabled: true, relayConnection: 'online' })
  const free = await summary('https://FREE.example.:443/')
  assert.equal(free.activeRelayUrl, '')
  assert.equal(free.defaultRelayUrl, '')
  assert.equal(free.officialRelays[0].isConnected, true)
  const privateList = await summary(custom)
  assert.equal(privateList.activeRelayUrl, custom)
  assert.equal(privateList.defaultRelayUrl, custom)

  calls.length = 0
  await store.probeAllRelays({
    settings: { relays: [] },
    status: () => ({}),
    setRelays: async () => ({}),
    probeConnectedRelay: async url => url === official.url ? 246 : null,
  })
  assert.deepEqual(calls, [`${custom}/healthz`])
  assert.equal((await readState(store)).officialRelays.latencyById.free, 246)
})

test('disconnected relay probes keep the health check result when warm ping fails', async t => {
  const calls = []
  const server = http.createServer((req, res) => {
    calls.push(req.url)
    if (req.url === '/healthz') res.end('ok')
    else res.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const store = new AccountAndRelayStore({ homeDir: await temp(t) })
  await store.saveRelay({ url: `http://127.0.0.1:${server.address().port}` })
  const { relays } = await store.probeAllRelays()
  assert.deepEqual(calls, ['/healthz', '/v1/ping'])
  assert.equal(relays[0].lastStatus, 'ok')
  assert.ok(relays[0].lastLatencyMs >= 1)
})

test('v2 migration, private telemetry, catalog cache and self-hosted priority survive offline use', async t => {
  const homeDir = await temp(t)
  const calls = []
  let offline = false
  const key = generateRelayAccessKey()
  const catalog = [profile('slow'), profile('fast'), profile('low', { priority: 1, authMode: 'open' }),
    profile('preferred', { maxBpsPerHost: 345678, allowRemoteDesktop: true }), profile('down', { healthStatus: 'offline' }), profile('maintenance', { status: 'draining' }),
    profile('bad', { url: `https://bad.example#key=${key}` })]
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    if (offline) throw new Error('offline')
    if (url.endsWith('/healthz')) return Response.json({ ok: true })
    if (url.endsWith('/ticket')) return Response.json({ ok: true, ticket: issue(), expiresAt: now + 86400, ttlSec: 86400, ticketEnabled: true })
    return Response.json({ ok: true, relays: catalog })
  }
  const store = new AccountAndRelayStore({ homeDir, fetchImpl })
  const other = new AccountAndRelayStore({ homeDir, fetchImpl })
  const custom = { id: 'mine', url: 'https://private.example', name: 'VPS', accessKey: key, lastLatencyMs: 500 }
  await writeFile(store.filePath, JSON.stringify({ v: 2, relays: [custom], updatePrefs: { channel: 'beta' } }), { mode: 0o600 })
  const [headers, second] = await Promise.all([store.getClientTelemetryHeaders(), other.getClientTelemetryHeaders()])
  const saved = await readState(store)
  assert.equal(saved.v, 3)
  assert.equal(saved.updatePrefs.channel, 'beta')
  assert.equal(saved.officialRelays.enabled, true)
  assert.match(saved.installId, /^[a-f0-9-]{14}4[a-f0-9-]{21}$/)
  assert.deepEqual(headers, second)
  assert.equal(headers['X-Hsocial-Install'], createHash('sha256').update(saved.installId).digest('hex').slice(0, 24))
  const link = {
    settings: { relays: [] },
    status() { return { enabled: true, relayUrl: this.settings.relays[0]?.origin, relays: this.settings.relays.map(({ origin, isOfficial, relayId }) =>
      ({ url: origin, isOfficial, relayId, connection: 'online' })) } },
    async setRelays(targets) { this.settings.relays = targets; return this.status() },
  }
  assert.equal((await store.fetchOfficialRelayCatalog({ appVersion: '1.2.3' })).length, 6)
  await store.fetchOfficialRelayCatalog()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.headers['X-Hsocial-Version'], '1.2.3')
  assert.equal(calls[0].init.headers['X-Hsocial-Test'], undefined)
  await store.probeAllRelays(link)
  assert.equal(calls.filter(r => r.url.endsWith('/healthz')).length, 7)
  assert.ok((await readState(store)).officialRelays.latencyById.fast > 0)
  await store._mutate(({ officialRelays: pool }) => { pool.latencyById = { fast: 3, low: 3, slow: 50, preferred: 100 } })
  const list = await store.setOfficialRelayPreferred('preferred', link)
  assert.deepEqual(link.settings.relays.map(r => r.origin), [custom.url, 'https://preferred.example'])
  assert.ok(link.settings.relays[0].accessKey === key)
  assert.equal(list.activeMode, 'mixed')
  assert.equal(link.settings.relays[1].maxBpsPerHost, 345678)
  assert.equal(link.settings.relays[1].allowRemoteDesktop, true)
  assert.equal(list.officialRelays.find(r => r.id === 'preferred').allowRemoteDesktop, true)
  const reopened = new AccountAndRelayStore({ homeDir, fetchImpl })
  await reopened.listRelays()
  assert.equal(reopened.relayPolicy('https://preferred.example').maxBpsPerHost, 345678)
  assert.equal(reopened.relayPolicy('https://fast.example').allowRemoteDesktop, false)
  await assert.rejects(reopened.saveRelay({ url: 'https://FAST.example.:443', accessKey: key }), /官方免费中继/)
  assert.equal(reopened.isOfficialRelay('https://fast.example'), true)

  assert.equal(list.officialRelays.find(r => r.isPreferred).isConnected, true)
  assert.equal(list.officialRelays.find(r => r.id === 'down').isActive, false)
  const args = { hostId, relayIds: ['preferred'], mobileStatus: link.status(), appVersion: '1.2.3' }
  const grant = await store.requestOfficialRelayTicket(args)
  assert.ok(grant?.ticket && grant.ttlSec === 86400)
  const request = calls.at(-1)
  assert.equal(request.init.method, 'POST')
  assert.equal(request.init.headers['X-Hsocial-Relay-Mode'], 'mixed')
  assert.equal(request.init.headers['X-Hsocial-Relay-Id'], 'preferred')
  assert.equal(JSON.parse(request.init.body).hostId, hostId)
  for (const secret of [saved.installId, key, custom.url]) assert.ok(!JSON.stringify(request).includes(secret))
  assert.ok(!JSON.stringify(list).includes(key) && !JSON.stringify(await readState(store)).includes(grant.ticket))
  offline = true
  assert.equal((await store.fetchOfficialRelayCatalog({ force: true })).length, 6)
  assert.ok((await store.requestOfficialRelayTicket(args))?.ticket === grant.ticket)
  assert.equal(await store.requestOfficialRelayTicket({ ...args, relayIds: ['slow'] }), null)
  assert.equal((await store.setOfficialRelaysEnabled(false, link)).activeMode, 'custom')
  assert.deepEqual(link.settings.relays.map(r => r.origin), [custom.url])
  await store.setOfficialRelaysEnabled(true, link)
  await store.deleteRelay('mine', link)
  assert.equal((await store.listRelays(link.status())).activeMode, 'official')
})

test('Star counts only clean local ACP turns, persists decisions and caches zero stars', async t => {
  const homeDir = await temp(t)
  let hits = 0
  const store = new AccountAndRelayStore({ homeDir, fetchImpl: async () => {
    if (++hits > 1) throw new Error('offline')
    return Response.json({ ok: true, data: { stars: 0 } })
  } })
  const status = () => store.getStarStatus({ fetchCount: false })
  assert.equal((await status()).state, 'pending')
  assert.equal(hits, 0)
  const events = ['failed', 'cancelled', 'completed'].map(status => ({ channel: 'acp:event', event: { type: 'turn.end', payload: { status } } }))
  const spy = t.mock.method(store, 'recordStarMilestone')
  for (const event of events) store.observeSessionEvent(event)
  store.observeSessionEvent({ channel: 'peer:event', event: events[2] })
  assert.equal(spy.mock.callCount(), 1)
  await spy.mock.calls[0].result
  await Promise.all(Array.from({ length: 3 }, () => store.recordStarMilestone('turn_completed')))
  assert.equal((await status()).state, 'pending')
  assert.equal((await store.recordStarMilestone('turn_completed')).eligible, true)
  assert.equal((await store.getStarStatus()).starCount, 0)
  assert.equal((await store.getStarStatus()).completedTurns, 5)
  assert.equal(hits, 1)
  await store.recordStarMilestone('dismiss')
  assert.equal((await store.recordStarMilestone('device_paired')).state, 'dismissed')
  await store._mutate(({ starPrompt: s }) => { s.starCountFetchedAt = null })
  assert.equal((await store.getStarStatus()).starCount, 0)
  assert.equal(hits, 2)
  const reopened = new AccountAndRelayStore({ homeDir })
  assert.equal((await reopened.recordStarMilestone('touch_day')).state, 'dismissed')
})

test('pairing and a second UTC day each qualify independently, and Star stays closed', async t => {
  const store = new AccountAndRelayStore({ homeDir: await temp(t) })
  const paired = await store.recordStarMilestone('device_paired')
  assert.ok(paired.eligible && paired.pairedDeviceEver)
  assert.equal((await store.recordStarMilestone('mark_starred')).state, 'starred')
  const days = new AccountAndRelayStore({ homeDir: await temp(t) })
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 1, 1) })
  for (let i = 0; i < 12; i++) {
    const state = await days.recordStarMilestone('touch_day')
    assert.equal(state.activeDaysCount, Math.min(10, i + 1))
    assert.equal(state.eligible, i !== 0)
    t.mock.timers.tick(86400_000)
  }
  await days.recordStarMilestone('open_star')
  assert.equal((await days.recordStarMilestone('turn_completed')).state, 'starred')
})

test('MobileLink renews on the same socket, silently backs off, and never persists grants', { timeout: 12000 }, async t => {
  const homeDir = await temp(t)
  const relay = createRelayServer(managed)
  const { port } = await relay.listen(0)
  const origin = `http://127.0.0.1:${port}`
  const timers = []
  const realTimeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    const timer = realTimeout(fn, ms, ...args)
    if (ms >= 60_000) timers.push({ fn, ms, timer })
    return timer
  })
  let attempts = 0
  const link = new MobileLink({ homeDir, lanHost: '127.0.0.1', lanPort: 0, advertiseLan: false, subscribeEvents: () => () => {},
    getRelayTicket: async ({ hostId: hid, relayId, origin: requested }) => {
      assert.equal(relayId, nodeId)
      assert.equal(requested, origin)
      attempts++
      if (attempts === 2) throw new Error('offline')
      if (attempts === 3) return null
      if (attempts === 4) return { ticket: issue({ hid: 'other' }) }
      return { ticket: issue({ hid, exp: Math.floor(Date.now() / 1000) + 86400 }) }
    },
  })
  t.after(async () => { link.dispose(); await relay.close() })
  await link.init()
  await link.setRelays([{ origin, relayId: nodeId, isOfficial: true, authMode: 'ticket', ticket: issue() }])
  await link.setEnabled({ enabled: true })
  await until(() => link.status().relayConnection === 'online')
  const control = link.controls.get(origin)
  const ws = control.ws
  assert.equal(link.relayStatuses()[0].relayId, nodeId)
  assert.equal(link.relayStatuses()[0].isOfficial, true)
  assert.ok(!(await readFile(link.files.settings, 'utf8')).includes('HSRT1.'))
  const scheduled = () => timers.find(r => r.timer === control.renewalTimer)
  for (const delay of [18 * 60, 5, 15, 30]) {
    await until(() => scheduled() != null)
    const task = scheduled()
    assert.ok(Math.abs(task.ms - delay * 60_000) < 3000)
    clearTimeout(task.timer)
    await task.fn()
    assert.ok(control.ws === ws && link.status().relayConnection === 'online' && !control.error)
  }
  await until(() => scheduled()?.ms > 17 * 3600_000)
  assert.equal(attempts, 5)
  assert.ok(control.ws === ws)
  link.disconnect()
  await scheduled().fn()
  assert.equal(attempts, 5)
})

test('explicit ticket-disabled response signs in without credentials and official metadata survives restart', async t => {
  const homeDir = await temp(t)
  const relay = createRelayServer()
  const { port } = await relay.listen(0)
  const origin = `http://127.0.0.1:${port}`
  let signedIn = false
  class InspectSocket extends WebSocket {
    send(data) {
      const message = JSON.parse(data)
      if (message.type === 'sign-in') signedIn = !message.token && !Object.hasOwn(message, 'ticket')
      super.send(data)
    }
  }
  const options = { homeDir, lanHost: '127.0.0.1', lanPort: 0, advertiseLan: false, subscribeEvents: () => () => {},
    WebSocketImpl: InspectSocket, getRelayTicket: async () => ({ ticket: null, ticketEnabled: false }) }
  const first = new MobileLink(options)
  const link = new MobileLink(options)
  t.after(async () => { link.dispose(); await relay.close() })
  await first.init()
  await first.setRelays([{ origin, isOfficial: true, relayId: nodeId, authMode: 'ticket', maxBpsPerHost: 123456, allowRemoteDesktop: true, accessKey: generateRelayAccessKey() }])
  first.dispose()
  await link.init()
  assert.equal(link.settings.relays[0].authMode, 'ticket')
  assert.equal(link.relayStatuses()[0].maxBpsPerHost, 123456)
  assert.equal(link.relayStatuses()[0].allowRemoteDesktop, true)
  assert.equal(link.settings.relays[0].relayId, nodeId)
  await link.setEnabled({ enabled: true })
  await until(() => link.status().relayConnection === 'online')
  assert.ok(signedIn && !link.controls.get(origin).renewalTimer)
})

test('test runners and temporary homes are isolated without disabling ordinary desktop profiles', () => {
  const profile = process.platform === 'win32' ? 'C:\\Users\\example\\.hsocial' : '/home/example/.hsocial'
  for (const env of [{}, { CI: 'false' }, { CI: '0' }, { NODE_ENV: 'production' }]) {
    assert.equal(isTestEnvironment(profile, env), false)
  }
  for (const env of [{ NODE_TEST_CONTEXT: 'child-v8' }, { NODE_ENV: 'test' }, { VITEST: 'true' },
    { CI: '1' }, { CI: 'true' }, { HSOCIAL_DISABLE_TELEMETRY: '1' }, { HSOCIAL_OFFLINE_TEST: '1' }]) {
    assert.equal(isTestEnvironment(profile, env), true)
  }
  assert.equal(isTestEnvironment(join(tmpdir(), 'bridge'), {}), true)
  assert.equal(isTestEnvironment('/tmp-persistent/bridge', {}), false)
  if (process.platform === 'darwin') assert.equal(isTestEnvironment('/private/var/folders/xx/example/T/bridge', {}), true)
})

test('default relay transport stays local until forced and marks only production requests', async t => {
  const homeDir = await temp(t)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push([url, init.headers['X-Hsocial-Test']])
    return Response.json({ relays: [] })
  })
  const store = new AccountAndRelayStore({ homeDir })
  const intervals = t.mock.method(globalThis, 'setInterval')
  const stop = store.startRelayRefresh({ status: () => ({ enabled: false }) }, '1.2.3')
  t.after(stop)
  await store.fetchOfficialRelayCatalog()
  assert.equal(intervals.mock.calls.some(call => call.arguments[1] === 6 * 3600_000), false)
  assert.deepEqual(requests, [])
  await store.fetchOfficialRelayCatalog({ force: true })
  const local = new AccountAndRelayStore({ homeDir, portalUrl: 'http://127.0.0.1:4000' })
  await local.fetchOfficialRelayCatalog({ force: true })
  assert.deepEqual(requests, [
    ['https://hsocial.app/api/relays/catalog', '1'],
    ['http://127.0.0.1:4000/api/relays/catalog', undefined],
  ])
})

test('background refresh uses the six-hour cache and synchronizes changes without rewriting identical routes', async t => {
  const homeDir = await temp(t)
  let calls = 0
  const store = new AccountAndRelayStore({ homeDir, fetchImpl: async () => Response.json({ relays: [profile(++calls < 3 ? 'hk' : 'sg')] }) })
  const writes = []
  const link = {
    settings: { enabled: true, relays: [] },
    status: () => ({ enabled: true, relays: [] }),
    async setRelays(targets) { this.settings.relays = targets; writes.push(targets[0].relayId); return this.status() },
  }
  await store.fetchOfficialRelayCatalog()
  const intervals = t.mock.method(globalThis, 'setInterval')
  const stop = store.startRelayRefresh(link, '1.2.3')
  t.after(stop)
  await until(() => writes.length === 1)
  assert.equal(calls, 1)
  const interval = intervals.mock.calls.find(entry => entry.arguments[1] === 6 * 3600_000)
  assert.equal(interval.result.hasRef(), false)
  await interval.arguments[0]()
  assert.equal(calls, 2)
  assert.equal(writes.length, 1)
  await interval.arguments[0]()
  assert.deepEqual(writes, ['hk', 'sg'])
})

const disabled = {
  code: 'free_relay_desktop_disabled',
  message: '官方免费中继不支持远程桌面（仅支持对话、审批、终端与文件传输），请在局域网下使用或配置自建私有中继。',
}
const free = { kind: 'relay', isOfficial: true, allowRemoteDesktop: false }
const lan = { kind: 'lan' }
const desktopRequest = { action: 'open', streamId: 1, isOfficial: false, allowRemoteDesktop: true, relay: false }
const assertBlocked = result => {
  assert.equal(result.allowed, true)
  assert.deepEqual(result.desktop, { supported: true, blockedByFreeRelay: true, blockedReason: disabled.message })
}
const endedPacket = data => JSON.parse(data.subarray(1).toString('utf8'))

// Exercise the real RemoteControl and DesktopHost without accessing the test machine's screen.
function remoteControl() {
  const tools = { terminals: { sessions: new Map() }, browser: { pages: new Map() }, usage: new Map(), computer: { status: () => ({}) } }
  return new RemoteControl(tools, { supported: true, helper: () => Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), kill() {},
  }) })
}

test('paired relay RPC, reverse RPC and Hub enforce local policy while terminal and other methods work', { timeout: 15000 }, async t => {
  const root = await temp(t)
  const relay = createRelayServer()
  const origin = `http://127.0.0.1:${(await relay.listen(0)).port}`
  const official = { origin, isOfficial: true, authMode: 'open', relayId: 'free' }
  const options = { lanHost: '127.0.0.1', lanPort: 0, advertiseLan: false, defaultRelay: '',
    dispatch: async method => ({ ok: true, method, jobs: [] }), subscribeEvents: () => () => {} }
  const target = new MobileLink({ ...options, homeDir: join(root, 'target') })
  const mesh = new PeerMesh({ localName: 'Hub' })
  const hub = new MobileLink({ ...options, homeDir: join(root, 'hub'),
    callMeshPeer: (...args) => mesh.callPeer(...args), openMeshStream: (...args) => mesh.openDesktop(...args),
    meshDesktopBlocked: id => mesh.desktopRouteBlocked(id) })
  target.remote = remoteControl()
  hub.remote = remoteControl()
  t.after(async () => {
    mesh.dispose()
    for (const link of [hub, target]) { link.remote.screen.dispose(); link.dispose(); await link.saveChain }
    await relay.close()
  })
  await target.init({ autoStart: false })
  await target.setRelays([official])
  await target.setEnabled({ enabled: true })
  await until(() => target.status().relayConnection === 'online')
  await hub.init({ autoStart: false })
  await hub.setRelays([official])
  await hub.setEnabled({ enabled: true })
  const identity = await hub.ensureIdentity()
  const pairing = decodePairingLink(target.createPairing().link)
  const id = target.identity.hostId
  const conn = new PeerConnection({ identity, pairing, localHostId: identity.hostId,
    host: { ...pairing, addresses: [], relays: [origin] }, getRelayPolicy: url => hub.relayPolicy(url),
    onReverseRequest: args => hub.handleExternalPeerRpc(args) })
  mesh.connections.set(id, conn)
  mesh.saved.set(id, { ...conn.host, hostStatic: conn.host.hostStatic.toString('base64url') })
  conn.start()
  await until(() => target.status().requests.length === 1)
  await target.approvePairing({ requestId: target.status().requests[0].requestId, approve: true, grant: 'full', bidirectional: false })
  await until(() => conn.snapshot().online)
  await target.setDeviceRemote(target.devices[0].deviceId, true)
  const peer = [...target.peers].find(p => p.stage === 'open')
  assert.equal(peer.transport.origin, origin)
  assert.equal(peer.transport.isOfficial, true)
  assert.equal(conn.snapshot().routeIsOfficialRelay, true)
  assert.equal(mesh.status().peers[0].remoteDesktopBlockedByFreeRelay, true)
  const direct = (method, params = {}) => conn.call(method, { expectedHostId: id, ...params }, 3000)
  await assert.rejects(direct('remote.desktop', desktopRequest), disabled)
  assertBlocked(await direct('remote.status'))
  await assert.rejects(mesh.openDesktop(id, {}, {}), disabled)
  assert.equal(conn.mux.streams, 0)
  assert.equal(target.remote.screen.viewers().length, 0)
  const phone = { deviceId: 'phone', role: 'mobile', grant: 'full', transport: lan, mux: new StreamMux(() => {}) }
  hub.devices = [{ deviceId: deviceIdFor(target.identity.staticKey.publicKey), role: 'peer', grant: 'full', remoteControl: true },
    { deviceId: phone.deviceId, role: 'mobile', grant: 'full', remoteControl: true }]
  await assert.rejects(target.callInboundPeer(identity.hostId, 'remote.desktop', { ...desktopRequest, expectedHostId: identity.hostId }), disabled)
  const viaHub = (method, params = {}) => hub.handleMethod(phone, 'mobile.peers.call', { hostId: id, method, params })
  await assert.rejects(viaHub('remote.desktop', desktopRequest), disabled)
  assertBlocked(await viaHub('remote.status'))
  for (const call of [direct, viaHub]) {
    assert.deepEqual(await call('remote.terminal', { action: 'list' }), { terminals: [] })
    for (const method of ['acp.agents', 'acp.prompt', 'bots.chat']) assert.equal((await call(method)).method, method)
    assert.deepEqual(await call('acp.permission', { decision: 'allow_once' }), { ok: true })
    assert.deepEqual((await call('transfers.list')).files, [])
    assert.deepEqual((await call('schedules.list')).jobs, [])
  }
  // Even if the controlled computer allows video, the Hub enforces its own catalog.
  await target.setRelays([{ ...official, allowRemoteDesktop: true }])
  assert.equal((await direct('remote.status')).desktop.blockedByFreeRelay, false)
  await assert.rejects(viaHub('remote.desktop', desktopRequest), disabled)
  assertBlocked(await viaHub('remote.status'))
  await hub.setRelays([{ ...official, allowRemoteDesktop: true }])
  phone.transport = free
  assertBlocked(await viaHub('remote.status'))
  await assert.rejects(viaHub('remote.desktop', desktopRequest), disabled)
  assert.deepEqual(await viaHub('remote.terminal', { action: 'list' }), { terminals: [] })
  phone.transport = lan
  const packets = []
  phone.mux = new StreamMux((_, data) => packets.push(endedPacket(data)))
  assert.equal((await viaHub('remote.desktop', desktopRequest)).ok, true)
  await hub.setRelays([official])
  await until(() => packets.length > 0)
  assert.deepEqual(packets, [{ type: 'ended', ...disabled }])
  await until(() => target.remote.screen.viewers().length === 0)
  // A duplicate or legacy private setting cannot downgrade an established official tunnel.
  await hub.setRelays([official, { origin }])
  assert.equal(conn.snapshot().routeIsOfficialRelay, true)
  await assert.rejects(mesh.openDesktop(id, {}, {}), disabled)
  await target.setRelays([{ origin }, official])
  await target.setRelays([{ origin }])
  assert.equal(peer.transport.isOfficial, true)
  await assert.rejects(direct('remote.desktop', desktopRequest), disabled)
  assertBlocked(await direct('remote.status'))
  target.officialEnabled = false
  await until(() => !target.peers.has(peer) && !target.controls.has(origin))
  conn.dispose()
  await target.setRelays([official])
  const local = new PeerConnection({ identity, localHostId: identity.hostId,
    host: { ...pairing, addresses: target.currentLanAddresses(), relays: [] } })
  mesh.connections.set(id, local)
  local.start()
  await until(() => local.snapshot().online)
  assert.equal(local.snapshot().transport, 'lan')
  assert.equal(local.snapshot().remoteDesktopBlockedByFreeRelay, false)
  const localStream = await mesh.openDesktop(id, {}, {})
  localStream.send(Buffer.from('{"op":"stop"}'))
  localStream.close()
})

test('Hub rechecks both hops during open, on traffic in either direction, and while idle', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  for (const phase of ['open', 'input', 'frame', 'idle']) {
    const packets = [], upstream = []
    let blocked = false, handlers, closed = 0
    const phone = { role: 'mobile', deviceId: 'phone', grant: 'full', transport: lan,
      mux: new StreamMux((_, data) => packets.push(data)) }
    const hub = new MobileLink({ meshDesktopBlocked: () => blocked, openMeshStream: async (_, params, h) => {
      handlers = h
      if (phase === 'open') blocked = true
      return { send: d => upstream.push(d.toString()), close: () => { closed++ } }
    } })
    t.after(() => hub.dispose())
    hub.devices = [{ deviceId: phone.deviceId, grant: 'full', remoteControl: true }]
    const request = hub._relayStream(phone, hostId, desktopRequest)
    if (phase === 'open') await assert.rejects(request, disabled)
    else {
      await request
      if (phase === 'input' || phase === 'idle') phone.transport = free
      else blocked = true
      if (phase === 'input') phone.mux.receive(0x80000001, Buffer.from('input'))
      if (phase === 'frame') handlers.onData(Buffer.from([1, 2]))
      if (phase === 'idle') t.mock.timers.tick(1000)
    }
    handlers.onClose()
    t.mock.timers.tick(2000)
    assert.deepEqual(packets.map(endedPacket), [{ type: 'ended', ...disabled }])
    assert.deepEqual(upstream, ['{"op":"stop"}'])
    assert.equal(closed, 1)
  }
})

test('mesh falls back only to an authorized reverse mux, desktop viewer preserves final errors', async t => {
  let streamId
  const incoming = { transport: free, mux: new StreamMux(() => {}) }
  const mesh = new PeerMesh({ localName: 'A', getInboundPeer: () => incoming,
    callInboundPeer: async (_, method, params, timeout, expected, peer) => {
      assert.equal(method, 'remote.desktop')
      assert.ok(peer === incoming)
      streamId = params.streamId
    } })
  mesh.saved.set(hostId, { hostId, hostStatic: Buffer.alloc(32, 4) })
  const conn = { state: 'connected', transport: free, mux: new StreamMux(() => {}),
    call: method => {
      assert.equal(method, 'remote.status')
      return { allowed: true, desktop: { supported: true, blockedByFreeRelay: true, blockedReason: disabled.message } }
    }, snapshot: () => ({ online: true, remoteDesktopBlockedByFreeRelay: true }), dispose() {} }
  mesh.connections.set(hostId, conn)
  t.after(() => mesh.dispose())
  assert.equal(FINAL_CODES.has(disabled.code), true)
  const viewer = new DesktopViewer((...args) => mesh.openDesktop(...args))
  t.after(() => viewer.dispose())
  async function view() {
    const ws = new WebSocket((await viewer.open({ hostId })).url)
    ws.binaryType = 'arraybuffer'
    return new Promise(resolve => {
      ws.onmessage = e => { resolve(parsePacket(e.data)?.message); ws.close() }
      ws.onclose = () => resolve(null)
    })
  }
  assert.deepEqual(await view(), { type: 'ended', ...disabled })
  incoming.transport = lan
  assert.equal(mesh.desktopRouteBlocked(hostId), false)
  assert.equal(mesh.status().peers[0].remoteDesktopBlockedByFreeRelay, false)
  assert.equal((await mesh.callPeer(hostId, 'remote.status')).desktop.blockedByFreeRelay, false)
  incoming.deviceId = 'other'
  assert.equal(mesh.desktopRouteBlocked(hostId), true)
  delete incoming.deviceId
  incoming.mux.close()
  assert.equal(mesh.status().peers[0].remoteDesktopBlockedByFreeRelay, true)
  await assert.rejects(mesh.openDesktop(hostId, {}, {}), disabled)
  incoming.mux = new StreamMux(() => {})
  const opened = view()
  await until(() => Boolean(streamId))
  incoming.transport = free
  incoming.mux.receive(streamId, Buffer.from([1, 2]))
  assert.deepEqual(await opened, { type: 'ended', ...disabled })
  incoming.transport = { kind: 'relay', isOfficial: false }
  const allowed = await mesh.openDesktop(hostId, {}, {})
  allowed.close()
})

test('managed startup fails closed and the TCP budget covers HTTP and upgrades', async t => {
  for (const opts of [{ nodeId }, { nodeSecret: randomUUID() }, { portalUrl: managed.portalUrl },
    { ...managed, portalUrl: 'http://portal.example' }, { ...managed, portalUrl: 'ftp://localhost' },
    { ...managed, ticketPublicKey: undefined }, { ...managed, ticketPublicKey: undefined, allowOpenManaged: 1 },
    { ...managed, accessKey: generateRelayAccessKey() }]) assert.throws(() => createRelayServer(opts), /Managed relay/)
  const relay = createRelayServer({ ...managed, limits: { maxTotalSockets: 3 } })
  t.after(() => relay.close())
  assert.throws(() => relay.setAccessKey(generateRelayAccessKey()), /Managed relay/)
  const { port } = await relay.listen(0)
  const { server } = relay
  assert.deepEqual([server.headersTimeout, server.requestTimeout, server.keepAliveTimeout, server.maxConnections], [10000, 15000, 15000, 3])
  for (const suffix of ['/accept/invalid', '/connect/extra', '/unknown', '//connect']) {
    const code = await new Promise((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${port}/v1/hosts/${hostId}${suffix}`, { headers: {
        Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': Buffer.alloc(16).toString('base64'), 'Sec-WebSocket-Version': '13',
      } }, res => { res.resume(); resolve(res.statusCode) })
      req.on('upgrade', (_, socket) => { socket.destroy(); resolve(101) })
      req.on('error', reject)
    })
    assert.equal(code, 404)
  }
})

test('reconnect shares device slots and renewal with detached tunnels, heartbeat revokes all generations', { timeout: 8000 }, async t => {
  let response = { blockedHosts: [] }
  const portal = http.createServer((req, res) => { req.resume(); res.end(JSON.stringify(response)) })
  await new Promise(resolve => portal.listen(0, '127.0.0.1', resolve))
  const relay = createRelayServer({ ...managed, portalUrl: `http://127.0.0.1:${portal.address().port}`, heartbeatIntervalMs: 40 })
  t.after(async () => { await relay.close(); portal.close() })
  const origin = `http://127.0.0.1:${(await relay.listen(0)).port}`
  const url = `${origin.replace('http:', 'ws:')}/v1/hosts/${hostId}`
  const first = await register(origin, issue({ maxDevices: 1, exp: now + 300 }))
  const { accept, device } = await first.tunnel()
  first.control.close()
  await until(() => relay.stats().hosts === 0)
  const { control } = await register(origin, issue({ maxDevices: 1 }))
  const connect = async () => {
    const ws = new WebSocket(`${url}/connect`)
    await next(ws, 'open')
    send(ws, { type: 'connect' })
    return ws
  }
  assert.equal((await next(await connect(), 'close')).code, 4429)
  send(control, { type: 'refresh-ticket', ticket: issue() })
  assert.equal((await json(control)).type, 'ticket-refreshed')
  t.mock.method(Date, 'now', () => (now + 400) * 1000)
  accept.send(Buffer.from('renewed'))
  assert.equal(Buffer.from((await next(device)).data).toString(), 'renewed')
  const pending = await connect()
  assert.equal((await json(control)).type, 'incoming')
  send(control, { type: 'pair-code', code: 'ABCDEFGH', link: 'hsocial://pair#fixture' })
  assert.ok((await json(control)).ok)
  const closed = Promise.all([accept, device, control, pending].map(ws => next(ws, 'close')))
  response = { data: { blockedHosts: [hostId] } }
  for (const event of await closed) assert.deepEqual([event.code, event.reason], [4403, 'host_blocked'])
  await until(() => !relay.stats().pairCodes && !relay.stats().hosts && !relay.stats().tunnels)
  const retry = new WebSocket(url)
  await json(retry)
  send(retry, { type: 'sign-in' })
  assert.equal((await next(retry, 'close')).code, 4403)
  response = { blockedHosts: [] }
  await sleep(150)
  ;(await register(origin, issue())).control.close()
})

test('a reconnect cannot refill the burst or jump a queued frame and paused readers expire', { timeout: 5000 }, async t => {
  const relay = createRelayServer({ maxBpsPerHost: 1024, limits: { maxBandwidthWaitMs: 450, heartbeatMs: 80 } })
  t.after(() => relay.close())
  const origin = `http://127.0.0.1:${(await relay.listen(0)).port}`
  const first = await register(origin)
  const a = await first.tunnel()
  a.accept.send(Buffer.alloc(64 * KiB))
  await next(a.device)
  a.accept.close()
  first.control.close()
  await until(() => !relay.stats().hosts && !relay.stats().tunnels)
  const second = await register(origin)
  const b = await second.tunnel()
  const c = await second.tunnel()
  const closed = next(b.accept, 'close')
  b.accept.send(Buffer.alloc(64 * KiB))
  b.accept.send(Buffer.alloc(64 * KiB))
  await until(() => relay.stats().bufferedBytes > 64 * KiB)
  await sleep(100)
  let received = false
  c.device.onmessage = () => { received = true }
  c.accept.send(Buffer.from('x'))
  await sleep(60)
  assert.equal(received, false)
  assert.equal((await closed).code, 4408)
  await until(() => received && relay.stats().bufferedBytes === 0)
})

test('official history wins over legacy private aliases and stale desktop flags are cleared', async t => {
  const homeDir = await temp(t)
  const origin = 'https://free.example'
  const alias = 'https://FREE.example.:443/'
  let relays = [profile('free', { isDefault: false, url: alias })]
  const fetchImpl = async () => Response.json({ relays })
  const store = new AccountAndRelayStore({ homeDir, fetchImpl })
  await store.saveRelay({ url: origin })
  await store.fetchOfficialRelayCatalog()
  assert.equal(store.state.officialRelays.cachedCatalog[0].isDefault, false)
  assert.equal(store.relayPolicy(alias).isOfficial, true)
  assert.deepEqual(selectRelayTargets(store.state.relays, [{ origin }], [], '', store.state.officialRelays), [])
  relays = []
  await store.fetchOfficialRelayCatalog({ force: true })
  const reopened = new AccountAndRelayStore({ homeDir, fetchImpl })
  await reopened.listRelays()
  await assert.rejects(reopened.saveRelay({ url: alias }), /官方免费中继/)
  assert.equal(reopened.relayPolicy(origin).isOfficial, true)
  let policy = { isOfficial: true, maxBpsPerHost: 10, allowRemoteDesktop: false }
  const transport = relayTransport(origin, () => policy)
  policy = { isOfficial: false, allowRemoteDesktop: true }
  assert.equal(transport.isOfficial, true)
  assert.equal(transport.allowRemoteDesktop, false)
  assert.equal(transport.maxBpsPerHost, 10)
  policy = { isOfficial: true, maxBpsPerHost: 20, allowRemoteDesktop: true }
  assert.equal(transport.allowRemoteDesktop, true)
  assert.equal(transport.maxBpsPerHost, 20)
  const status = desktopStatus({ allowed: true, desktop: { supported: true } }, true)
  assert.deepEqual(desktopStatus(status, false).desktop, { supported: true, blockedByFreeRelay: false })
})

test('only default active online relays are automatic, with one official backup at most', () => {
  const pool = { enabled: true, cachedCatalog: [profile('manual', { isDefault: false }), profile('draining', { status: 'draining' }),
    profile('down', { healthStatus: 'offline' }), profile('a'), profile('b'), profile('c')] }
  const targets = (saved = []) => selectRelayTargets(saved, [], [], '', pool).map(r => r.relayId ?? 'private')
  assert.deepEqual(targets(), ['a', 'b'])
  pool.preferredId = 'manual'
  assert.deepEqual(targets(), ['manual', 'a'])
  assert.deepEqual(targets([profile('self')]), ['private', 'manual'])
})

test('ticket requests coalesce by host and audience, expire at six hours and respect Portal backoff', async t => {
  let requests = 0, status = 200, clock = now * 1000
  t.mock.method(Date, 'now', () => clock)
  const store = new AccountAndRelayStore({ homeDir: await temp(t), fetchImpl: async () => {
    requests++
    if (status !== 200) return new Response(null, { status, headers: status === 429 ? { 'Retry-After': '120' } : {} })
    return Response.json({ ticket: issue(), expiresAt: now + 86400 })
  } })
  const ask = (relayId = nodeId, id = hostId) => store.requestOfficialRelayTicket({ hostId: id, relayIds: [relayId] })
  const grants = await Promise.all([ask(), ask(), ask()])
  assert.ok(grants.every(g => g?.ticket))
  await ask()
  assert.equal(requests, 1)
  await ask('other')
  await ask(nodeId, 'other-host')
  assert.equal(requests, 3)
  clock += 18 * 3600_000
  await ask()
  assert.equal(requests, 4)
  for (const [httpStatus, code, min] of [[429, 'rate_limited', 120000], [503, 'ticket_unavailable', 30000], [403, 'host_blocked', 3600000]]) {
    status = httpStatus
    const before = requests
    await assert.rejects(ask(), err => err.code === code && err.retryAfterMs > min && (httpStatus !== 403 || /封禁/.test(err.message)))
    await assert.rejects(ask(), { code })
    assert.equal(requests, before + 1)
    clock += min + 6000
  }
})

test('offline and disabled catalog refreshes stay local and damaged identities are never overwritten', async t => {
  const homeDir = await temp(t)
  let calls = 0
  const store = new AccountAndRelayStore({ homeDir, fetchImpl: async () => { calls++; return Response.json([]) } })
  await store.setOfficialRelaysEnabled(false)
  await store.fetchOfficialRelayCatalog({ force: true })
  await store.setOfficialRelaysEnabled(true)
  const prior = process.env.HSOCIAL_OFFLINE_TEST
  try {
    process.env.HSOCIAL_OFFLINE_TEST = '1'
    await store.fetchOfficialRelayCatalog({ force: true })
  } finally {
    if (prior == null) delete process.env.HSOCIAL_OFFLINE_TEST
    else process.env.HSOCIAL_OFFLINE_TEST = prior
  }
  assert.equal(calls, 0)
  const link = new MobileLink({ homeDir })
  t.after(() => link.dispose())
  for (const contents of ['{', 'null', '{}', '{"ed25519":{"d":"bad"}}']) {
    await writeFile(link.files.identity, contents, { mode: 0o600 })
    await assert.rejects(link.ensureIdentity(), /损坏|格式无效/)
    assert.equal(await readFile(link.files.identity, 'utf8'), contents)
  }
  if (process.platform !== 'win32') {
    for (const file of [link.files.identity, store.filePath]) await chmod(file, 0o644)
    await assert.rejects(link.ensureIdentity(), /0600/)
    await assert.rejects(store.listRelays(), /0600/)
  }
})

test('desktop rejects bad multiplexers before spawning and reaps helpers on startup failures', () => {
  let launches = 0, kills = 0, child
  const host = new DesktopHost({ supported: true, helper: () => {
    launches++
    child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => kills++ })
    if (launches === 1) child.stdin.write = () => { throw new Error('start failed') }
    return child
  } })
  const mux = new StreamMux(() => {})
  const open = (streamId, channel = mux) => host.open({ deviceId: 'test', mux: channel, check() {} }, { streamId })
  for (const id of [0, -1, 1.2, 0x80000000, '1']) assert.throws(() => open(id), { code: 'invalid_stream' })
  for (const channel of [{}, { closed: true }, { accept() { throw new Error('closed') } }]) assert.throws(() => open(1, channel))
  assert.equal(launches, 0)
  assert.throws(() => open(1), /start failed/)
  assert.equal(kills, 1)
  assert.deepEqual(host.viewers(), [])
  open(1)
  child.emit('exit', 1)
  assert.deepEqual(host.viewers(), [])
  open(2)
  child.emit('error', new Error('spawn failed'))
  assert.deepEqual(host.viewers(), [])
  child.emit('close', 1)
  mux.close()
})

test('CLI validates capacity from flags and environment and requires explicit open managed mode', async t => {
  const prior = process.env.RELAY_MAX_HOSTS
  const args = ['node', 'relay', '--host', '127.0.0.1', '--port', '0', '--node-id', nodeId,
    '--node-secret', randomUUID(), '--portal-url', managed.portalUrl]
  const signals = ['SIGINT', 'SIGTERM']
  const listeners = new Map(signals.map(name => [name, process.listeners(name)]))
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  t.after(() => {
    if (prior === undefined) delete process.env.RELAY_MAX_HOSTS
    else process.env.RELAY_MAX_HOSTS = prior
    for (const name of signals) {
      for (const handler of process.listeners(name)) if (!listeners.get(name).includes(handler)) process.off(name, handler)
    }
  })
  process.env.RELAY_MAX_HOSTS = '1'
  await assert.rejects(runRelayServerCli(args), /ticketPublicKey/)
  for (const extra of [[], ['--max-hosts', '2']]) {
    const { relay, bound } = await runRelayServerCli([...args, '--allow-open-managed', ...extra])
    try {
      const origin = `http://127.0.0.1:${bound.port}`
      await register(origin)
      const pair = generateKeyPairSync('ed25519')
      const pub = pair.publicKey.export({ format: 'jwk' }).x
      const id = relayHostId(Buffer.from(pub, 'base64url'))
      const ws = new WebSocket(`ws://127.0.0.1:${bound.port}/v1/hosts/${id}`)
      const { nonce } = await json(ws)
      const signature = sign(null, Buffer.from(signInText(origin, id, nonce)), pair.privateKey).toString('base64url')
      send(ws, { type: 'sign-in', publicKey: pub, signature })
      if (extra.length) assert.equal((await json(ws)).type, 'ready')
      else assert.equal((await next(ws, 'close')).code, 4429)
    } finally { await relay.close() }
  }
})
