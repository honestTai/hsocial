import test from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs'
import { physicalTmpdir } from './physical-tmpdir.mjs'
import { WikiStore } from '../bridge/wiki-store.mjs'
import { DashboardStore } from '../bridge/dashboard-store.mjs'
import { createRpcRegistry } from '../bridge/rpc/registry.mjs'
import { sessionImportRpc } from '../bridge/rpc/session-import.mjs'
import { SessionImporter } from '../bridge/session-importer.mjs'

function fixture(t) {
  const home = mkdtempSync(join(physicalTmpdir(), 'hsocial-histories-'))
  const prev = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = join(home, '.hsocial')
  t.after(() => {
    if (prev === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = prev
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const store = new DashboardStore(() => {})
  const importer = new SessionImporter({ home, store })
  const write = (file, rows) => {
    const path = join(home, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, file.endsWith('.jsonl') ? rows.map(row => JSON.stringify(row)).join('\n') + '\n{' : JSON.stringify(rows))
    return path
  }
  return { home, store, importer, write }
}

test('scans three providers, handles broken tails, masks sensitive data and persists dedup across restart', async t => {
  const { home, store, importer, write } = fixture(t)
  const secret = 'fixture-value-only'
  const cwd = join(home, 'workspace')
  const timestamp = '2026-01-02T03:04:05.000Z'
  const path = write('.claude/projects/test/1.jsonl', [
    { sessionId: '1', type: 'user', cwd, timestamp, message: { content: 'password=' + secret } },
    { sessionId: '1', type: 'assistant', timestamp, message: { model: 'claude', content: [{ type: 'text', text: 'answer' }, { type: 'tool_use', text: secret }] } },
  ])
  const original = readFileSync(path)
  write('.codex/sessions/2026/01/1.jsonl', [
    { type: 'session_meta', timestamp, payload: { id: '1', cwd } },
    { type: 'turn_context', timestamp, payload: { model: 'codex-test' } },
    { type: 'response_item', timestamp, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] } },
    { type: 'event_msg', timestamp, payload: { type: 'user_message', message: 'hello' } },
    { type: 'response_item', timestamp, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'api_key=' + secret }] } },
  ])
  write('.t3code/store.json', { sessions: [{ id: '1', projectPath: cwd, title: 'T3', messages: [
    { role: 'user', text: 'hello', timestamp }, { role: 'assistant', content: 'Cookie: ' + secret },
  ] }] })
  const registry = createRpcRegistry({ modules: [sessionImportRpc], context: { sessionImporter: importer } })
  const scan = await registry.dispatch('sessions.scanExternal')
  assert.deepEqual(scan.counts, { claudeCode: 1, codex: 1, t3code: 1 })
  assert.ok(scan.sessions.every(s => !s.alreadyImported && s.projectPath === cwd && s.messageCount === 2))
  assert.equal(scan.sessions.find(s => s.source === 'codex').modelId, 'codex-test')
  assert.equal((await importer.scanExternal({ sources: ['claude-code'] })).sessions.length, 1)
  assert.ok(!JSON.stringify(scan).includes(secret))
  const ids = scan.sessions.map(s => s.externalId)
  const result = await registry.dispatch('sessions.importExternal', { externalIds: [...ids, ids[0], 'unknown'] })
  assert.equal(result.importedCount, 3)
  assert.equal(result.skippedCount, 2)
  assert.equal(result.sessions.length, 3)
  assert.ok(result.sessions.every(s => s.permissionMode === 'readonly'))
  // An imported session can distill a page without its generated ID matching a secret.
  const wiki = new WikiStore()
  const sessionId = result.importedSessionIds[0]
  assert.equal((await wiki.savePage({ sessionId, title: 'Imported', body: 'Note' })).page.sessionId, sessionId)
  const reloaded = new DashboardStore(() => {})
  assert.ok(reloaded.repository.fromIndex)
  const again = new SessionImporter({ home, store: reloaded })
  assert.ok((await again.scanExternal()).sessions.every(s => s.alreadyImported))
  assert.equal((await again.importExternal({ externalIds: ids })).skippedCount, 3)
  for (const id of result.importedSessionIds) {
    assert.ok(!readFileSync(join(store.sessionsDir, id + '.json'), 'utf8').includes(secret))
    assert.deepEqual(reloaded.getSession(id).entries.map(e => e.kind), ['user', 'assistant'])
    assert.ok(reloaded.getSession(id).importedExternalId)
  }
  assert.deepEqual(readFileSync(path), original)
})

test('absent sources, symlinked stores and remote access are excluded', async t => {
  const { home, importer, write } = fixture(t)
  write('other/session.jsonl', [{ role: 'user', content: 'skip' }])
  symlinkSync(join(home, 'other'), join(home, '.t3code'), 'junction')
  assert.deepEqual((await importer.scanExternal()).counts, { claudeCode: 0, codex: 0, t3code: 0 })
  const registry = createRpcRegistry({ modules: [sessionImportRpc], context: { sessionImporter: importer } })
  await assert.rejects(registry.dispatch('sessions.scanExternal', {}, { remote: true }))
  await assert.rejects(registry.dispatch('sessions.importExternal', { externalIds: [] }, { remote: true }))
  assert.equal(createRpcRegistry({ modules: [sessionImportRpc], target: 'daemon' }).has('sessions.scanExternal'), false)
})

test('Codex merges distinct event turns and collapses equivalent response items', async t => {
  const { importer, write, store } = fixture(t)
  const timestamp = '2026-01-01T00:00:00Z'
  const rows = [
    { timestamp, type: 'event_msg', payload: { type: 'user_message', message: 'first' } },
    { timestamp, type: 'response_item', payload: { type: 'message', role: 'user', content: 'first' } },
    { timestamp: '2026-01-01T00:00:01Z', type: 'event_msg', payload: { type: 'agent_message', message: 'only event' } },
  ]
  write('.codex/sessions/one.jsonl', rows)
  write('.codex/sessions/moved.jsonl', rows)
  const { sessions } = await importer.scanExternal()
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].messageCount, 2)
  const id = sessions[0].externalId
  const result = await importer.importExternal({ externalIds: [id, id, 'absent'] })
  assert.deepEqual(result.skippedReasons, { duplicate: 1, missing: 1, capacity: 0 })
  assert.deepEqual(store.getSession(result.importedSessionIds[0]).entries.map(e => e.text), ['first', 'only event'])
})

test('reserving the last import slot never evicts an existing session if a live session wins', async t => {
  const { store, importer, write } = fixture(t)
  write('.codex/sessions/last.jsonl', [{ role: 'user', text: 'waiting' }])
  const { externalId } = (await importer.scanExternal()).sessions[0]
  const repo = store.repository
  const row = id => ({ id, title: id, entries: [], updatedAt: '2026-01-01T00:00:00Z' })
  for (let i = 0; i < 1999; i++) {
    const id = 's' + i
    repo.ids.push(id)
    repo.summaries.set(id, row(id))
  }
  const skips = { duplicate: 0, capacity: 0 }
  const pending = repo.importSessions([{ ...row('incoming'), importedExternalId: externalId }], skips)
  assert.equal(repo.importReservations.size, 1)
  repo.upsert(row('live'), true)
  assert.deepEqual(await pending, [])
  assert.equal(skips.capacity, 1)
  assert.equal(repo.importReservations.size, 0)
  assert.equal(repo.deleted.size, 0)
  assert.equal(repo.ids.length, 2000)
  assert.ok(repo.summaries.has('live') && repo.summaries.has('s0'))
  const result = await importer.importExternal({ externalIds: [externalId, externalId, 'unknown'] })
  assert.deepEqual(result.skippedReasons, { duplicate: 1, capacity: 1, missing: 1 })
  assert.equal(repo.deleted.size, 0)
})

test('preview reports retained count and stable identities across T3 reorder', async t => {
  const { write, importer } = fixture(t)
  const rows = [{ messages: Array.from({ length: 1002 }, (_, i) => ({ role: 'user', text: String(i) })) },
    { messages: [{ role: 'user', text: 'second' }] }]
  write('.t3code/sessions.json', rows)
  const { sessions } = await importer.scanExternal()
  const first = sessions.find(s => s.messageCount === 1002)
  assert.equal(first.truncated, true)
  assert.equal(first.retainedCount, 1000)
  write('.t3code/sessions.json', rows.reverse())
  assert.equal((await importer.scanExternal()).sessions.find(s => s.truncated).externalId, first.externalId)
})

test('a normal creation while the import index is publishing also preserves every existing session', async t => {
  const { store } = fixture(t)
  const repo = store.repository
  const row = id => ({ id, title: id, entries: [], updatedAt: '2026-01-01T00:00:00Z' })
  for (let i = 0; i < 1999; i++) {
    const id = 'prior' + i
    repo.ids.push(id)
    repo.summaries.set(id, { ...row(id), archived: true })
  }
  const snapshot = repo.indexText.bind(repo)
  let created = false
  repo.indexText = pending => {
    const text = snapshot(pending)
    if (!created) {
      created = true
      queueMicrotask(() => repo.upsert(row('normal'), true))
    }
    return text
  }
  const reasons = { duplicate: 0, capacity: 0 }
  const ids = await repo.importSessions([row('unpublished')], reasons)
  assert.equal(created, true)
  assert.equal(repo.ids.length, 2000)
  assert.ok(repo.summaries.has('normal'))
  assert.equal(repo.ids.filter(id => id.startsWith('prior')).length, 1999)
  assert.equal(repo.deleted.size, 0)
  assert.deepEqual(ids, [])
  assert.equal(reasons.capacity, 1)
  assert.equal(existsSync(repo.files.path('unpublished')), false)
})

test('anonymous sessions with equal openings and different later turns get distinct stable ids', async t => {
  const { importer, write, store } = fixture(t)
  const sessions = ['done', 'still failing'].map(text => ({ projectPath: '/same', messages: [
    { role: 'user', text: 'fix tests' }, { role: 'assistant', text },
  ] }))
  write('.t3code/anonymous.json', sessions)
  const ids = (await importer.scanExternal()).sessions.map(s => s.externalId)
  assert.equal(new Set(ids).size, 2)
  const result = await importer.importExternal({ externalIds: ids })
  assert.equal(result.importedCount, 2)
  assert.deepEqual(result.importedSessionIds.map(id => store.getSession(id).entries[1].text).sort(), ['done', 'still failing'])
  write('.t3code/anonymous.json', sessions.reverse())
  assert.deepEqual((await importer.scanExternal()).sessions.map(s => s.externalId).sort(), ids.sort())
})
