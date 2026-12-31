import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { physicalTmpdir } from './physical-tmpdir.mjs'
import { WikiStore } from '../bridge/wiki-store.mjs'
import { defer, removeTemp } from './test-teardown.mjs'
import { AcpHost, buildSessionContextHandoff } from '../bridge/acp-host.mjs'
import { sanitizeSessionForStorage } from '../bridge/dashboard-store.mjs'

const heading = '[本会话关联的知识库词条（换模型后可调用 wiki_read 按需恢复上下文）]'

test('handoff recovers scoped wiki references before compaction and the tail, masks secrets and budgets the envelope', () => {
  const secret = 'sk-' + 'q'.repeat(24)
  const history = [
    { kind: 'tool', command: 'mcp__workbench_agents__wiki_upsert', rawInput: { vault_id: 'project:demo', slug: 'early', body: 'hidden draft' } },
    { kind: 'tool', name: 'wiki_read_raw', arguments: JSON.stringify({ name: 'brief.md' }) },
    { kind: 'user', text: 'old request [[alpha|alias]] pages/sub/note.md [[../escape]]' },
    { kind: 'tool', title: 'wiki_read', input: { slug: 'alpha' } },
    { kind: 'tool', title: 'wiki_read', input: { slug: secret } },
    { kind: 'compaction', summary: 'summary' },
    { kind: 'user', text: 'next request' },
    { kind: 'assistant', text: '{"vault_id":"custom:local","slug":"early"} [[alpha#details]]' },
    ...Array.from({ length: 23 }, () => ({ kind: 'assistant', text: 'long text '.repeat(300) })),
  ]
  const out = buildSessionContextHandoff(history)
  assert.ok(out.includes(heading))
  assert.ok(out.length <= 14000 && out.endsWith('</hsocial_session_history>'))
  assert.ok(!out.includes(secret) && !/old request|hidden draft|escape/.test(out))
  assert.equal(out.match(/alpha/g)?.length, 1)
  for (const key of ['project:demo', 'custom:local', 'sub/note', 'brief.md', 'summary']) assert.ok(out.includes(key), key)
  const capped = buildSessionContextHandoff([{ kind: 'user', text: Array.from({ length: 25 }, (_, i) => '[[topic-' + i + ']]').join(' ') }, { kind: 'compaction', summary: 'ok' }, { kind: 'user', text: 'next request' }])
  assert.equal(capped.match(/topic-/g)?.length, 12)
  const unsafe = buildSessionContextHandoff([{ kind: 'assistant', text: '[[' + secret + ']]' }])
  assert.ok(!unsafe.includes(secret) && !unsafe.includes(heading))
  assert.equal(buildSessionContextHandoff([]), '')
  const plain = buildSessionContextHandoff([{ kind: 'user', text: 'ordinary request' }])
  assert.ok(plain.includes('ordinary request') && !plain.includes(heading))
  const invalid = buildSessionContextHandoff([
    { kind: 'tool', title: 'wiki_read', input: { slug: 'unsafe' }, result: { page: { slug: 'unsafe', redacted: true } } },
    { kind: 'tool', title: 'wiki_read', input: { vault_id: '../bad', slug: 'escape' } },
    { kind: 'tool', title: 'mcp__unrelated__wiki_read', input: { slug: 'foreign' } },
    { kind: 'compaction', summary: 'safe' },
  ])
  assert.ok(!invalid.includes(heading))
})

test('actual MCP results retain only validated references across session storage and compaction', async t => {
  const dir = await mkdtemp(join(physicalTmpdir(), 'hsocial-handoff-'))
  defer(t, () => removeTemp(dir))
  const session = { id: 'acp_wiki', agentId: 'codex', permissionMode: 'full', entries: [{ kind: 'user', text: 'create' }] }
  const host = new AcpHost({ store: { getSession: () => session }, emitEvent() {} })
  host.attachWiki(new WikiStore({ dir }))
  host.activeRuns.set(session.id, {})
  const call = (tool, args) => host._handleCollabCall({ callerSessionId: session.id, tool, args })
  await call('wiki_upsert', { title: 'A New Page', body: 'private draft', confirm: true })
  await call('wiki_read', { slug: 'a-new-page' })
  session.entries.push({ kind: 'compaction', summary: 'done' })
  const saved = sanitizeSessionForStorage(session)
  assert.deepEqual(saved.entries[0].wikiRefs, [{ vault_id: 'global', slug: 'a-new-page' }])
  assert.ok(!JSON.stringify(saved).includes('private draft'))
  const history = buildSessionContextHandoff(saved.entries)
  assert.ok(history.includes(heading))
  assert.equal(history.match(/a-new-page/g)?.length, 1)
})

test('audit latest correction and recent successful actual wiki identities survive a saturated handoff', () => {
  const history = Array.from({ length: 18 }, (_, i) => ({ kind: 'tool', title: 'wiki_read', input: { slug: 'entry-' + i } }))
  history.push({ kind: 'tool', title: 'wiki_read', input: { slug: 'wrong' }, result: { page: { vaultId: 'custom:x', slug: 'actual' } } },
    { kind: 'tool', title: 'wiki_read', status: 'error', input: { slug: 'failed' } },
    { kind: 'compaction', summary: 's'.repeat(3200) },
    ...Array.from({ length: 22 }, () => ({ kind: 'assistant', text: 'x'.repeat(3000) })),
    { kind: 'user', text: 'latest correction' }, { kind: 'assistant', text: 'latest reply' })
  const out = buildSessionContextHandoff(history)
  assert.ok(out.length <= 14000 && out.includes('latest correction') && out.includes('latest reply'))
  assert.ok(out.includes('actual') && out.indexOf('actual') < out.indexOf('entry-17'))
  assert.doesNotMatch(out, /failed|wrong|entry-0/)
})

test('audit mixed inline references preserve recency and prefer actual tool results over provisional names', () => {
  const history = [
    { kind: 'assistant', text: '[[older]] pages/prior.md vault_id=global slug=latest' },
    { kind: 'tool', name: 'wiki_read', input: { slug: 'wrong' }, output: { isError: true } },
    { kind: 'tool', name: 'wiki_read', input: { slug: 'wrong' }, result: { status: 'failed' } },
    { kind: 'tool', name: 'wiki_read', input: { slug: 'wrong' }, result: { structuredContent: { page: { slug: 'actual' } } } },
    { kind: 'compaction', summary: 'summary' },
  ]
  const out = buildSessionContextHandoff(history)
  assert.doesNotMatch(out, /wrong/)
  assert.deepEqual([...out.matchAll(/"slug":"([^"]+)"/g)].map(m => m[1]), ['actual', 'latest', 'prior', 'older'])
})

test('round2 last user correction survives a compaction and tool-only tail exactly once', () => {
  const text = '最终改用分支 beta'
  for (const summary of ['earlier work', 'summary\r\n' + text]) {
    const out = buildSessionContextHandoff([{ kind: 'user', text }, { kind: 'compaction', summary },
      ...Array.from({ length: 24 }, () => ({ kind: 'tool', title: 'x'.repeat(120), datasetIds: ['y'.repeat(250)] }))])
    assert.equal(out.split(text).length, 2)
    assert.ok(out.length <= 14000)
  }
})

test('round3 a negated summary must not suppress the actual user correction', () => {
  const out = buildSessionContextHandoff([{ kind: 'user', text: '改用生产分支' },
    { kind: 'compaction', summary: '不要改用生产分支' }, { kind: 'tool', title: 'check' }])
  assert.ok(out.includes('[历史用户输入]:\n改用生产分支') && out.includes('不要改用生产分支'))
})
