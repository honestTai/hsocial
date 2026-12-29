import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentEventLog, scanEventLog } from '../bridge/agent-event-log.mjs'

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'hsocial-log-'))
  const previous = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const dir = join(home, 'dashboard', 'sessions')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return { log: new AgentEventLog(), path: join(dir, 's.ndjson') }
}
const line = (seq) => JSON.stringify({ seq, type: 'assistant.delta', payload: { text: `line ${seq}`, privateField: 'omit' } }) + '\n'

test('sequence scan retains no payload, page only projects selected records', (t) => {
  const { log, path } = setup(t)
  const text = [10, 11, 12].map(line).join('')
  writeFileSync(path, text, { mode: 0o600 })
  assert.deepEqual(scanEventLog(text).records, [])
  assert.deepEqual(scanEventLog(text, 10, 1).records.map((r) => r.seq), [11])
  const batch = log.readBatch('s', { afterSeq: 5, limit: 2 })
  assert.equal(batch.truncatedBeforeSeq, 10)
  assert.equal(batch.hasMore, true)
  assert.equal(batch.latestSeq, 12)
  assert.deepEqual(batch.events.map((e) => e.payload), [{ text: 'line 10' }, { text: 'line 11' }])
  assert.equal(log.readBatch('s', { afterSeq: 11, limit: 1 }).hasMore, false)
  log.readBatch = () => assert.fail('watermark cannot use public projection')
  assert.equal(log.getLatestSeq('s'), 12)
})

test('malformed suffix invalidates even page one and blocks append', (t) => {
  const { log, path } = setup(t)
  for (const suffix of ['{', '{bad}\n', line(4), line(2), line(0), line(1.5)]) {
    const raw = line(1) + line(2) + suffix
    writeFileSync(path, raw, { mode: 0o600 })
    const batch = log.readBatch('s', { limit: 1 })
    assert.equal(batch.corrupted, true)
    assert.deepEqual(batch.events, [])
    assert.equal(log.getLatestSeq('s'), 0)
    assert.equal(log.append('s', 'turn.end'), null)
    assert.equal(readFileSync(path, 'utf8'), raw)
  }
})

test('independent writers share the sequence across compaction and rollback', (t) => {
  const { log, path } = setup(t)
  const other = new AgentEventLog()
  writeFileSync(path, Array.from({ length: 719 }, (_, i) => line(i + 1)).join(''), { mode: 0o600 })
  assert.equal(log.append('s', 'turn.end').seq, 720)
  assert.equal(other.readBatch('s', { limit: 600 }).events.length, 600)
  assert.equal(other.append('s', 'turn.start').seq, 721)
  assert.equal(log.deleteSessionWithCommit('s', () => false).committed, false)
  assert.equal(log.getLatestSeq('s'), 721)
  assert.equal(log.append('s', 'turn.end').seq, 722)
})

test('symlink logs cannot be read, appended or deleted', (t) => {
  const { log, path } = setup(t)
  writeFileSync(path + '.target', line(1), { mode: 0o600 })
  try { symlinkSync(path + '.target', path) } catch (e) { if (e.code === 'EPERM') return t.skip('symlinks unavailable'); throw e }
  assert.ok(log.readBatch('s').readError)
  assert.equal(log.getLatestSeq('s'), 0)
  assert.equal(log.append('s', 'turn.start'), null)
  assert.equal(log.deleteSessionWithCommit('s', () => true).ok, false)
  assert.equal(readFileSync(path + '.target', 'utf8'), line(1))
})


test('separate processes allocate consecutive sequences under the same lock', async (t) => {
  const { log } = setup(t)
  const moduleUrl = new URL('../bridge/agent-event-log.mjs', import.meta.url).href
  const writer = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { AgentEventLog } from ${JSON.stringify(moduleUrl)}
    const log = new AgentEventLog()
    for (let i = 0; i < 40; i++) if (!log.append('s', 'turn.start')) process.exit(1)
  `])
  await Promise.all([writer(), writer()])
  const result = log.readBatch('s')
  assert.equal(result.corrupted, false)
  assert.deepEqual(result.events.map((e) => e.seq), Array.from({ length: 80 }, (_, i) => i + 1))
})
