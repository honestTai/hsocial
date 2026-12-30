import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DashboardStore } from '../bridge/dashboard-store.mjs'
import { AcpHost, sanitizeSessionForClient } from '../bridge/acp-host.mjs'
import { MobileLink, digestSession } from '../bridge/mobile-link.mjs'
import { AgentEventLog } from '../bridge/agent-event-log.mjs'
import { digestPage, projectSessionDigest, prioritize } from '../bridge/sessions/digest.mjs'
import { liveRetry, projectionStats } from '../bridge/sessions/projection.mjs'
import { retainedSlice, toolOutputTail } from '../bridge/sessions/text.mjs'
import { createRpcRegistry } from '../bridge/rpc/registry.mjs'
import { sessionsRpc } from '../bridge/rpc/sessions.mjs'
import { dashboardRpc } from '../bridge/rpc/dashboard.mjs'
import { diagnosticsRpc } from '../bridge/rpc/diagnostics.mjs'
import { createOutboundQueue, markStreamSnapshot } from '../bridge/runtime/outbound-queue.mjs'
import { createStreamEncoder } from '../bridge/runtime/stream-frames.mjs'
import { createStreamDecoder } from '../src/infrastructure/stream-frames.ts'
import { UsageReader } from '../bridge/usage-reader.mjs'
import { resolveAgentFile } from '../bridge/agent-files.mjs'

function tempHome(t) {
  const previous = process.env.HSOCIAL_HOME
  const home = mkdtempSync(join(tmpdir(), 'hsocial-arch-'))
  process.env.HSOCIAL_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

function fixture(i, count = 1) {
  const at = new Date(1700000000000 + i).toISOString()
  return {
    id: `s_${i}`, title: `Session ${i}`, createdAt: at, updatedAt: at, agentId: 'codex', modelId: 'm',
    entries: Array.from({ length: count }, (_, n) => n % 2
      ? { id: `a_${n}`, kind: 'assistant', text: `reply ${i} ${n} ` + 'a'.repeat(1024), at }
      : { id: `t_${n}`, kind: 'tool', title: 'read', command: 'read abc', output: 'x'.repeat(1024), status: 'done', at }),
  }
}

if (process.env.HSOCIAL_BRIDGE_BENCH === '1') test('isolated bridge microbenchmark', async (t) => {
  tempHome(t)
  // Generate data in a different process so reclaimed seed objects do not
  // count towards the cold store's retained heap delta.
  const moduleUrl = new URL('../bridge/dashboard-store.mjs', import.meta.url).href
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { DashboardStore } from ${JSON.stringify(moduleUrl)}
    ${fixture.toString()}
    const initial = new DashboardStore()
    for (let i = 0; i < 120; i++) initial.upsertSession(fixture(i, 160))
    if (!initial.saveNow()) throw new Error('fixture setup failed')
  `])
  const log = new AgentEventLog()
  writeFileSync(join(process.env.HSOCIAL_HOME, 'dashboard', 'sessions', 's_0.ndjson'), Array.from({ length: 700 }, (_, i) =>
    JSON.stringify({ seq: i + 1, type: 'assistant.delta', payload: { text: 'y'.repeat(1024) } }) + '\n').join(''), { mode: 0o600 })
  const sample = (fn, n) => {
    const times = []
    for (let i = 0; i < n; i++) {
      const start = performance.now()
      fn()
      times.push(performance.now() - start)
    }
    return +times.sort((a, b) => a - b)[Math.floor(n / 2)].toFixed(4)
  }
  await new Promise((resolve) => setImmediate(resolve))
  let store
  const startup = sample(() => { store = new DashboardStore() }, 3)
  // Keep multiple stores alive to average GC noise after the timed warmup.
  global.gc()
  const heap = process.memoryUsage().heapUsed
  const replicas = Array.from({ length: 4 }, () => new DashboardStore())
  global.gc()
  const heapMiB = +((process.memoryUsage().heapUsed - heap) / replicas.length / 1048576).toFixed(3)
  assert.equal(replicas.reduce((sum, r) => sum + r.listSessions().length, 0), 480)
  replicas.length = 0
  global.gc()
  const save = sample(() => assert.ok(store.saveNow()), 5)
  const latest = sample(() => assert.equal(log.getLatestSeq('s_0'), 700), 11)
  const page = sample(() => assert.equal(log.readBatch('s_0', { limit: 5 }).events.length, 5), 11)
  const read = () => store.readSessionDigests ? store.readSessionDigests(new Set()) :
    store.state.acpSessions.map((s) => digestSession(sanitizeSessionForClient(s), false))
  const coldDigest = sample(read, 1)
  const digest = sample(read, 5)
  const session = store.getSession('s_0')
  const projection = sample(() => sanitizeSessionForClient(session), 31)
  console.log({ startup, heapMiB, save, latest, page, projection, coldDigest, digest })
})

test('large outputs and streamed tails keep exact UTF-16 boundaries and the original display limit', () => {
  const body = 'a'.repeat(1024 * 1024) + '🙂' + '中'.repeat(11999)
  assert.equal(toolOutputTail(body), body.slice(-12000))
  assert.equal(retainedSlice('中'.repeat(499) + '🙂', 0, 500), '中'.repeat(499) + '\ud83d')
  let tail = ''
  let all = ''
  for (const chunk of [body, 'text', 'b'.repeat(12000), '🙂', '', 'c'.repeat(12001)]) {
    tail = toolOutputTail(chunk, tail)
    all += chunk
    assert.equal(tail, all.slice(-12000))
  }
})

test('stored tool previews release the large backing strings after GC', () => {
  // Isolate GC from other tests. Retaining even half of these inputs would
  // exceed the budget by a wide margin. Do not depend on an exact heap size.
  const moduleUrl = new URL('../bridge/acp-host.mjs', import.meta.url).href
  const result = execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', `
    import { AcpHost } from ${JSON.stringify(moduleUrl)}
    const host = Object.assign(Object.create(AcpHost.prototype), {
      activeRuns: new Map(), _internalToolMeta: new Map(), _recordSessionEvent() {},
    })
    const session = { id: 'heap-test', entries: [] }
    function add(i) {
      const output = Buffer.alloc(1024 * 1024, 65 + i).toString('latin1')
      host._upsertToolEntry(session, { toolCallId: String(i), output, status: 'done' })
    }
    add(0)
    global.gc()
    const start = process.memoryUsage().heapUsed
    for (let i = 1; i <= 20; i++) add(i)
    global.gc()
    global.gc()
    const retained = process.memoryUsage().heapUsed - start
    console.log(JSON.stringify({ retained, chars: session.entries.reduce((n, e) => n + e.output.length, 0) }))
  `], { encoding: 'utf8' })
  const { retained, chars } = JSON.parse(result)
  assert.equal(chars, 21 * 12000)
  assert.ok(retained < 8 * 1024 * 1024, `retained ${retained} bytes after truncation`)
})

test('cached digests detach long replies, preserving the formatted preview and UTF-16 boundary', () => {
  const preview = '前'.repeat(79) + '🙂'
  const digest = projectSessionDigest({ id: 'd', entries: [
    { kind: 'assistant', text: '```ignore```\n## ' + preview + 'x'.repeat(512) },
  ] }, false)
  assert.equal(digest.line, preview.slice(0, 80))
  const moduleUrl = new URL('../bridge/sessions/digest.mjs', import.meta.url).href
  const result = execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', `
    import { projectSessionDigest, cleanText } from ${JSON.stringify(moduleUrl)}
    const rows = []
    function add(i) {
      const text = Buffer.alloc(512 * 1024, 65 + i).toString('ascii')
      const title = cleanText(' '.repeat(512 * 1024) + 'short after trimming')
      rows.push(projectSessionDigest({ id: String(i), title, entries: [{ kind: 'assistant', text }] }, false))
    }
    add(0)
    global.gc()
    const start = process.memoryUsage().heapUsed
    for (let i = 1; i <= 24; i++) add(i)
    global.gc()
    global.gc()
    console.log(JSON.stringify({ retained: process.memoryUsage().heapUsed - start, chars: rows.reduce((n, r) => n + r.line.length, 0),
      titles: rows.every((r) => r.title === 'short after trimming') }))
  `], { encoding: 'utf8' })
  const { retained, chars, titles } = JSON.parse(result)
  assert.ok(titles)
  assert.equal(chars, 25 * 80)
  assert.ok(retained < 6 * 1024 * 1024, `digests retained ${retained} bytes`)
})

test('entry projections follow in-place edits, including nested answers, options, attachments and usage', () => {
  const s = fixture(1, 2)
  s.entries.push(
    { kind: 'question', questions: [{ id: 'a', options: [{ id: 'x', label: 'old' }] }], answers: { a: ['x'] } },
    { kind: 'user', attachments: [{ name: 'old' }] },
    { kind: 'permission', command: 'read', status: 'pending' },
    { kind: 'thought', text: 'old', streaming: true },
  )
  const [tool, assistant, question, user, permission, thought] = s.entries
  tool.datasetIds = ['one']
  assistant.turnUsage = { inputTokens: 1 }
  const first = sanitizeSessionForClient(s)
  first.entries[0].datasetIds.push('poison')
  first.entries[2].answers.a.push('poison')
  const hits = projectionStats().projectionHits
  const again = sanitizeSessionForClient(s)
  assert.equal(projectionStats().projectionHits - hits, s.entries.length)
  assert.deepEqual(again.entries[0].datasetIds, ['one'])
  assert.deepEqual(again.entries[2].answers.a, ['x'])
  function edit(fn) {
    fn()
    assert.deepEqual(sanitizeSessionForClient(s), sanitizeSessionForClient(structuredClone(s)))
  }
  edit(() => { tool.output += 'more' })
  edit(() => { tool.durationMs = 5 })
  edit(() => { tool.status = 'error' })
  edit(() => { tool.datasetIds[0] = 'two' })
  edit(() => { assistant.text += 'new' })
  edit(() => { assistant.streaming = true })
  edit(() => { assistant.turnUsage.inputTokens++ })
  edit(() => { question.answers.a[0] = 'y' })
  edit(() => { question.questions[0].options[0].label = 'new' })
  edit(() => { user.attachments[0].name = 'new' })
  edit(() => { permission.localOnly = true })
  edit(() => { permission.onceOnly = true })
  edit(() => { thought.streaming = false })
  edit(() => { delete tool.durationMs })
})

test('desktop streams can skip intermediate frames without dropping edits, controls or complete history', async () => {
  const session = fixture(1, 100)
  const encode = createStreamEncoder()
  const decode = createStreamDecoder(() => assert.fail('unexpected resync'))
  const snapshot = (running = true) => markStreamSnapshot({
    channel: 'acp:session', running, sessionId: session.id, session: sanitizeSessionForClient(session),
  })
  const sent = []
  const queue = createOutboundQueue((json) => sent.push(JSON.parse(json)), JSON.stringify)
  const first = snapshot()
  const seed = encode(first)
  assert.equal(seed.streamPrefix, 0)
  assert.equal(first.streamBase, undefined, 'non-desktop sinks keep their existing payload')
  void queue.enqueue(seed)
  for (let i = 0; i < 20; i++) {
    session.entries.at(-1).text += '!'
    const frame = encode(snapshot())
    assert.equal(frame.session.entries.length, 1)
    assert.ok(JSON.stringify(frame).length < JSON.stringify(first).length / 20)
    void queue.enqueue(frame)
  }
  session.entries[90].datasetIds = ['first']
  const changed = snapshot()
  void queue.enqueue(encode(changed))
  session.entries[90].datasetIds.push('second')
  session.entries.push({ kind: 'question', id: 'q', status: 'pending', questions: [] })
  const pending = snapshot()
  assert.equal(encode(pending), pending)
  void queue.enqueue(pending)
  session.entries.pop()
  void queue.enqueue(encode(snapshot()))
  const final = snapshot(false)
  assert.equal(encode(final), final)
  void queue.enqueue(final)
  await queue.flush()
  assert.equal(sent.length, 5)
  const full = decode(sent[0])
  const updated = decode(sent[1])
  assert.equal(updated.session.entries[42], full.session.entries[42])
  assert.deepEqual(updated, JSON.parse(JSON.stringify(changed)))
  assert.deepEqual(decode(sent[2]), JSON.parse(JSON.stringify(pending)))
  assert.equal(sent[3].streamPrefix, 0)
  assert.deepEqual(decode(sent[4]), JSON.parse(JSON.stringify(final)))
})

test('stream bases are session-scoped, bounded and recover on reload, history replacement and deletion', () => {
  const encode = createStreamEncoder()
  const resync = []
  const decode = createStreamDecoder((id) => resync.push(id))
  const stream = (session) => markStreamSnapshot({
    channel: 'acp:session', running: true, sessionId: session.id, session: sanitizeSessionForClient(session),
  })
  const s = fixture(1, 18)
  s.entries[10].datasetIds = ['a']
  const first = encode(stream(s))
  s.entries[10].datasetIds[0] = 'b'
  const tail = encode(stream(s))
  assert.equal(tail.streamPrefix, 10)
  assert.equal(decode(tail), null)
  assert.deepEqual(resync, [s.id])
  decode(first)
  assert.deepEqual(decode(tail), stream(s))
  s.entries.splice(9, 3)
  assert.deepEqual(decode(encode(stream(s))), stream(s))
  s.entries.reverse()
  const replacement = encode(stream(s))
  assert.equal(replacement.streamPrefix, 0)
  assert.deepEqual(decode(replacement), stream(s))
  assert.equal(decode(tail), null)
  for (let i = 2; i < 5; i++) assert.equal(encode(stream(fixture(i, 10))).streamPrefix, 0)
  assert.equal(encode(stream(fixture(5, 10))).streamBase, undefined)
  const last = encode(stream(s))
  const deleted = { channel: 'acp:session:deleted', sessionId: s.id }
  assert.equal(decode(encode(deleted)), deleted)
  assert.equal(decode(last), null)
  assert.equal(encode(stream(s)).streamPrefix, 0)
  encode.skip(s.id)
  assert.equal(encode(stream(s)).streamBase, undefined)
})

test('mobile digest equals the full whitelist projection across states and only visits selected bodies', () => {
  const s = { ...fixture(2, 160), origin: 'schedule', scheduleId: 'id', archived: true,
    plan: { entries: [{ content: 'a', status: 'pending' }] }, projectId: 'p', projectName: 'P' }
  const before = projectionStats()
  const digest = projectSessionDigest(s, false)
  const after = projectionStats()
  assert.equal(after.projectionMisses - before.projectionMisses, 2)
  assert.equal(digest.entryCount, 160)
  assert.equal(digest.toolCount, 80)
  function compare() {
    for (const running of [false, true]) {
      assert.deepEqual(projectSessionDigest(s, running), digestSession(sanitizeSessionForClient(s), running))
    }
  }
  compare()
  s.entries.push({ kind: 'tool', status: 'running', command: 'read file' })
  compare()
  liveRetry.set(s, { attempt: 3 })
  compare()
  for (const e of [
    { kind: 'tool', status: 'error' }, { kind: 'error', text: 'timeout' }, { kind: 'unknown' },
    { kind: 'permission', localOnly: true, command: 'private' }, { kind: 'question', status: 'other' },
    { kind: 'permission', command: 'delete file', onceOnly: true }, { kind: 'permission', status: 'pending' },
    { kind: 'question', status: 'answered' }, { kind: 'user' }, { kind: 'thought' },
  ]) { s.entries.push(e); compare() }
  assert.equal(projectSessionDigest(s, false).pending.length, 2)
  s.entries = []
  compare()
})

test('mobile and peer prioritize 500 before reading bodies and keep the snapshot fallback', async (t) => {
  const home = tempHome(t)
  const store = new DashboardStore()
  for (let i = 0; i < 502; i++) store.upsertSession({ ...fixture(i, 0), archived: i > 498 })
  const rows = store.listSessions()
  const expected = prioritize(rows).map((s) => s.id)
  assert.equal(expected.length, 500)
  assert.equal(expected.at(-1), 's_501')
  assert.ok(store.saveNow())
  const cold = new DashboardStore()
  const read = cold.repository.files.read.bind(cold.repository.files)
  let reads = 0
  cold.repository.files.read = (...args) => { reads++; return read(...args) }
  const peer = { role: 'peer', grant: 'confirm_writes', stage: 'open', deviceId: 'peer' }
  const link = new MobileLink({ homeDir: join(home, 'mobile'), dispatch: () => assert.fail('unexpected dispatch'),
    subscribeEvents: () => () => {}, readSessionDigests: async () => digestPage(cold.readSessionDigests(new Set()), cold.sessionCount),
    readSessionsSnapshot: async () => assert.fail('fallback called') })
  t.after(() => link.dispose())
  const result = await link.handleMethod(peer, 'mobile.sessions', {})
  assert.equal(result.totalCount, 502)
  assert.equal(result.truncated, true)
  assert.deepEqual(result.sessions.map((s) => s.id), expected)
  assert.equal(reads, 500)
  assert.equal(cold.sessionCacheStats().residentDetails, 0)
  assert.deepEqual(await link.handleMethod({ ...peer, role: 'mobile' }, 'mobile.sessions', {}), result)
  assert.equal(reads, 500)
  link.readSessionDigests = null
  link.readSessionsSnapshot = async () => ({ sessions: rows.map((s) => sanitizeSessionForClient({ ...s, entries: [] })) })
  assert.deepEqual(await link.handleMethod(peer, 'mobile.sessions', {}), result)
  for (const count of [0, 499, 500, 501]) {
    const snapshot = { sessions: rows.slice(0, count) }
    link.readSessionsSnapshot = async () => snapshot
    link.dispatch = async method => method === 'acp.sessions' ? snapshot : null
    for (const fallback of ['snapshot', 'dispatch']) {
      if (fallback === 'dispatch') link.readSessionsSnapshot = null
      const page = await link.handleMethod(peer, 'mobile.sessions', {})
      assert.equal(page.sessions.length, Math.min(count, 500))
      assert.equal(page.totalCount, count)
      assert.equal(page.truncated, count > 500)
    }
  }

  // Normal sessions must not be starved out of the 500-item digest window by >500 newer scheduled runs
  const mixed = [
    ...Array.from({ length: 15 }, (_, i) => ({ ...fixture(i, 0), id: `normal_${i}` })),
    ...Array.from({ length: 520 }, (_, i) => ({
      ...fixture(1000 + i, 0),
      id: `sched_${i}`,
      origin: 'schedule',
      scheduleId: 'sch_hourly',
      scheduleName: 'Hourly',
    })),
  ]
  const prioritized = prioritize(mixed)
  assert.equal(prioritized.length, 500)
  for (let i = 0; i < 15; i++) {
    assert.ok(prioritized.some((s) => s.id === `normal_${i}`), `normal_${i} must survive >500 scheduled runs`)
  }
})

test('context metadata is reused, isolated and invalidated on configuration and memory changes', async (t) => {
  tempHome(t)
  const store = new DashboardStore()
  const host = new AcpHost({ store, emitEvent() {} })
  t.after(() => host.dispose())
  let count = 0
  const workbench = { instructions: 'first', resolveRuntimeMcpServers: () => { count++; return [] } }
  host.attachWorkbench(workbench)
  const s = fixture(2)
  const first = host.buildContextMeta(s)
  first.skills.names.push('poison')
  assert.deepEqual(host.buildContextMeta({ ...s, id: 'other' }).skills.names, [])
  assert.equal(count, 1)
  for (const change of [() => { s.permissionMode = 'full' }, () => { s.mcpServerIds = [] },
    () => { s.projectId = 'other' }, () => { s.agentId = 'other' }, () => { workbench.instructions = 'changed' },
    () => host.attachMemory({ enabled: true, items: [], forPrompt: () => '- hi' }), () => { host.memory.items = [] },
    () => host.onToolsChanged(), () => host.onAgentConfigChanged('other'),
    () => { for (const cached of host.contextCache.values()) cached.expires = 0 },
  ]) {
    const before = count
    change()
    assert.ok(host.buildContextMeta(s))
    assert.equal(count, before + 1)
  }
  assert.equal(host.buildContextMeta(s).memoryCount, 1)
})

test('clean restart uses just the index, saves only dirty details and respects count/byte limits and owners', (t) => {
  tempHome(t)
  const store = new DashboardStore()
  for (let i = 0; i < 48; i++) store.upsertSession(fixture(i, 3))
  assert.ok(store.saveNow())
  const cold = new DashboardStore()
  assert.equal(cold.repository.fromIndex, true)
  assert.equal(cold.listSessions().length, 48)
  assert.equal(cold.state.acpSessions.length, 48)
  assert.equal(cold.sessionCacheStats().residentDetails, 0)
  const host = new AcpHost({ store: cold, emitEvent() {} })
  const owners = Array.from({ length: 6 }, (_, i) => cold.getSession(`s_${i}`))
  host.activeRuns.set('s_0', {})
  host.liveAcpConnections.set('s_1', { session: owners[1] })
  owners[2].watch = { at: Date.now(), prompt: 'watch', sessions: [{ id: 's_3' }] }
  owners[4].entries.push({ kind: 'question', status: 'pending' })
  cold.markSessionDirty('s_2')
  cold.markSessionDirty('s_4')
  assert.ok(cold.saveNow())
  owners[5].entries[0].output = 'edited'
  cold.markSessionDirty('s_5')
  for (let i = 6; i < 48; i++) assert.ok(cold.getSession(`s_${i}`))
  assert.equal(cold.sessionCacheStats().residentDetails, 30)
  for (const s of owners) assert.equal(cold.getSession(s.id), s)
  cold.repository.maxBytes = 8000
  cold.repository.trim()
  assert.ok(cold.sessionCacheStats().residentDetails <= 8)
  const writes = []
  const write = cold.repository.files.write.bind(cold.repository.files)
  cold.repository.files.write = (id, ...args) => { writes.push(id); return write(id, ...args) }
  assert.ok(cold.saveNow())
  assert.deepEqual(writes, ['s_5'])
  cold.repository.sanitize = () => assert.fail('clean session scan')
  assert.ok(cold.saveNow())
  assert.deepEqual(writes, ['s_5'])
  const repaired = new DashboardStore()
  assert.equal(repaired.repository.fromIndex, false)
  assert.equal(repaired.getSession('s_4').entries.at(-1).status, 'cancelled')
  assert.equal(repaired.getSession('s_5').entries[0].output, 'edited')
  assert.ok(new DashboardStore().repository.fromIndex)
})

test('stale, missing, mismatched and orphan files invalidate index without authorizing from metadata', async (t) => {
  tempHome(t)
  let store = new DashboardStore()
  store.upsertSession(fixture(1))
  assert.ok(store.saveNow())
  const path = join(store.sessionsDir, 's_1.json')
  const index = store.sessionsIndexPath
  const save = (path, obj) => writeFileSync(path, JSON.stringify(obj), { mode: 0o600 })
  function repair() {
    store = new DashboardStore()
    assert.equal(store.repository.fromIndex, false)
    assert.ok(store.saveNow())
  }
  save(index, { ...JSON.parse(readFileSync(index)), version: 999 })
  repair()
  save(path, { ...fixture(1), title: 'external change' })
  repair()
  assert.equal(store.listSessions()[0].title, 'external change')
  save(join(store.sessionsDir, 's_2.json'), fixture(2))
  repair()
  assert.equal(store.sessionCount, 2)
  unlinkSync(path)
  repair()
  assert.equal(store.sessionCount, 1)
  save(join(store.sessionsDir, 'orphan.ndjson'), { seq: 1, type: 'entry.user', payload: { text: 'recover' } })
  repair()
  assert.equal(store.recoveredSessionCount, 1)
  const cold = new DashboardStore()
  const warm = new DashboardStore()
  assert.ok(warm.getSessionForFileAccess('s_2'))
  const target = join(store.sessionsDir, 's_2.json')
  unlinkSync(target)
  try { symlinkSync(index, target) } catch (e) { if (e.code === 'EPERM') return; throw e }
  assert.equal(cold.getSession('s_2'), null)
  assert.equal(warm.getSessionForFileAccess('s_2'), null)
  await assert.rejects(resolveAgentFile('session-files/s_2/unshared.bin', {
    manager: { previewProjects: () => [] }, store: cold, remote: true,
  }), { code: 'FORBIDDEN' })
})

test('batch archive saves once, preserves timestamps and only broadcasts changed sessions', (t) => {
  tempHome(t)
  const store = new DashboardStore()
  const events = []
  const host = new AcpHost({ store, emitEvent: (event) => events.push(event) })
  for (let i = 0; i < 4; i++) store.upsertSession(fixture(i))
  store.saveNow()
  let saves = 0
  const save = store.saveNow.bind(store)
  store.saveNow = () => { saves++; return save() }
  for (let i = 0; i < 2; i++) host.archiveSessions({ sessionIds: ['s_1', 's_2', 's_2'] })
  assert.equal(saves, 1)
  assert.equal(store.repository.pending, false)
  assert.deepEqual(events.map((e) => e.sessionId), ['s_2', 's_1'])
  assert.equal(events[0].session.updatedAt, fixture(2).updatedAt)
  assert.ok(new DashboardStore().getSession('s_2').archived)
})

test('concurrent usage scans share work, evict missing files and recover from failed scans', async (t) => {
  const home = tempHome(t)
  const reader = new UsageReader({ homeDir: home })
  assert.ok(await reader.recordEvent({ agentId: 'a', inputTokens: 1 }))
  let scans = 0
  const scan = reader._scanSummary.bind(reader)
  reader._scanSummary = (...args) => { scans++; return scan(...args) }
  await Promise.all([reader.getSummary(), reader.getSummary({ forceRefresh: true }), reader.getSessions()])
  assert.equal(scans, 1)
  assert.equal(reader.fileCache.size, 1)
  reader.fileCache.set('unseen', {})
  unlinkSync(reader.ledgerFile)
  await reader.getSummary({ forceRefresh: true })
  assert.equal(reader.fileCache.size, 0)
  reader._scanSummary = async () => { throw new Error('scan failed') }
  await assert.rejects(reader.getSummary({ forceRefresh: true }), /scan failed/)
  reader._scanSummary = scan
  assert.ok(await reader.getSummary({ forceRefresh: true }))
})

test('registry rejects duplicates atomically, unknown names, local methods on peers and desktop-only handlers on daemon', async () => {
  const context = { acpHost: { respondPermission: (params) => params }, store: { getSnapshot: () => ({}) } }
  const modules = [sessionsRpc, dashboardRpc, diagnosticsRpc]
  const registry = createRpcRegistry({ modules, context })
  assert.throws(() => registry.register(dashboardRpc), /Duplicate/)
  const method = dashboardRpc.methods['dashboard.snapshot']
  assert.throws(() => registry.register({ id: 'other', methods: { staged: method, 'dashboard.snapshot': method } }), /Duplicate/)
  assert.equal(registry.has('staged'), false)
  await assert.rejects(registry.dispatch('constructor'), { code: 'USAGE' })
  await assert.rejects(registry.dispatch('diagnostics.list', {}, { remote: true }), { code: 'FORBIDDEN' })
  assert.deepEqual(await registry.dispatch('dashboard.snapshot'), { hotCapablePlatforms: [] })
  const daemon = createRpcRegistry({ modules, context, target: 'daemon' })
  assert.deepEqual(await daemon.dispatch('dashboard.snapshot'), {})
  assert.equal(daemon.has('diagnostics.list'), false)
  assert.equal(daemon.has('dashboard.deleteDataset'), false)
  assert.equal((await registry.dispatch('acp.permission', { remote: false }, { remote: true })).remote, true)
  assert.equal((await daemon.dispatch('acp.permission', { remote: false })).remote, true)
})

test('slow writer only coalesces unsent streams between control frames in retained order', async () => {
  const sent = [], encoded = []
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const q = createOutboundQueue(async (value) => { sent.push(value); await gate }, (e) => { encoded.push(e.n); return e.n })
  const frame = (n, sessionId = 'a', entries = []) => markStreamSnapshot({ n, channel: 'acp:session', sessionId, running: true, session: { entries } })
  const pending = [q.enqueue(frame(0))]
  await Promise.resolve()
  for (const event of [frame(1), frame(2, 'b'), frame(3), { n: 4, id: 1, ok: true }, frame(5), frame(6),
    frame(7, 'a', [{ kind: 'permission', status: 'pending' }]), frame(8),
    frame(9, 'a', [{ kind: 'question', status: 'pending' }]), frame(10),
    { n: 11, channel: 'acp:session', sessionId: 'a', running: true },
    { n: 12, channel: 'acp:session', sessionId: 'a', running: false }, { n: 13, channel: 'acp:session:deleted' },
    { n: 14, channel: 'updater:status', status: { phase: 'restarting' } }]) pending.push(q.enqueue(event))
  assert.deepEqual(sent, [0])
  release()
  await Promise.all([...pending, q.flush()])
  assert.deepEqual(sent, [0, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14])
  assert.equal(encoded.length, sent.length)
})

test('cold partial updates preserve history and an oversized borrowed detail survives failed persistence', (t) => {
  tempHome(t)
  const store = new DashboardStore()
  store.upsertSession(fixture(0, 4))
  assert.ok(store.saveNow())
  const cold = new DashboardStore()
  cold.repository.maxBytes = 128
  const session = cold.upsertSession({ id: 's_0', title: 'changed' }, { touchUpdatedAt: false })
  assert.equal(session.entries.length, 4)
  assert.equal(session.updatedAt, session.createdAt)
  assert.ok(cold.saveNow())
  assert.equal(cold.sessionCacheStats().residentDetails, 0)
  const borrowed = cold.getSession(session.id)
  assert.equal(borrowed, session)
  borrowed.entries[0].output = 'changed while borrowed'
  assert.equal(cold.getSession(session.id), borrowed)
  cold.markSessionDirty(session.id)
  const write = cold.repository.files.write
  cold.repository.files.write = () => { throw new Error('simulated disk fault') }
  assert.equal(cold.saveNow(), false)
  assert.equal(cold.getSession(session.id), borrowed)
  assert.equal(cold.sessionCacheStats().dirtySessions, 1)
  cold.repository.files.write = write
  assert.ok(cold.saveNow())
  const saved = new DashboardStore().getSession(session.id)
  assert.equal(saved.title, 'changed')
  assert.equal(saved.entries[0].output, 'changed while borrowed')
  const touched = cold.upsertSession({ id: session.id, title: 'touch' })
  assert.notEqual(touched.updatedAt, touched.createdAt)
  assert.ok(cold.saveNow())
})

test('watch targets, resume notes and queued prompts keep their objects across eviction', (t) => {
  tempHome(t)
  const store = new DashboardStore()
  const owner = fixture(1)
  owner.watch = { sessions: [{ id: 's_2', title: 'target' }], prompt: 'resume', at: Date.now() }
  store.upsertSession(owner)
  store.upsertSession(fixture(2))
  store.upsertSession({ ...fixture(3), resume: { at: Date.now() } })
  store.upsertSession({ ...fixture(4), queuedPrompts: [{ id: 'a', text: 'next' }] })
  assert.ok(store.saveNow())
  const cold = new DashboardStore()
  cold.repository.maxDetails = 0
  assert.equal(cold.repository.fromIndex, true)
  assert.equal(cold.sessionCacheStats().residentDetails, 4)
  const target = cold.getSession('s_2')
  assert.equal(cold.getSession('s_2'), target)
  assert.equal(cold.getSession('s_4').queuedPrompts.length, 1)
  assert.ok(cold.getSession('s_3').resume)
})

test('failed deletion rolls back detail and dirty tracking before retry', (t) => {
  tempHome(t)
  const store = new DashboardStore()
  const session = store.upsertSession(fixture(3))
  assert.ok(store.saveNow())
  session.title = 'preserve me'
  store.markSessionDirty(session.id)
  const remove = store.repository.files.remove
  store.repository.files.remove = () => { throw new Error('simulated unlink fault') }
  assert.throws(() => store.deleteSession(session.id), { code: 'SESSION_DELETE_FAILED' })
  assert.equal(store.getSession(session.id), session)
  store.repository.files.remove = remove
  assert.ok(store.saveNow())
  assert.equal(new DashboardStore().getSession(session.id).title, session.title)
  assert.equal(store.deleteSession(session.id), true)
  assert.throws(() => store.upsertSession(session))
  assert.equal(new DashboardStore().sessionCount, 0)
})
