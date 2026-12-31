import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { physicalTmpdir } from './physical-tmpdir.mjs'
import { WikiStore } from '../bridge/wiki-store.mjs'
import { createRpcRegistry } from '../bridge/rpc/registry.mjs'
import { wikiRpc } from '../bridge/rpc/wiki.mjs'
import { manageSpec, runManage } from '../bridge/remote-manage.mjs'
import { AcpHost } from '../bridge/acp-host.mjs'

function fixture(t) {
  const home = mkdtempSync(join(physicalTmpdir(), 'hsocial-wiki-'))
  const prev = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = home
  t.after(() => {
    if (prev === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = prev
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const project = join(home, 'project')
  mkdirSync(project)
  const wikiStore = new WikiStore({ workbenchManager: { listProjects: () => [{ id: 'p', name: 'Project', path: project }] } })
  const registry = createRpcRegistry({ modules: [wikiRpc], context: { wikiStore } })
  return { home, project, wikiStore, registry }
}

test('Markdown CRUD, concurrent writes, backlinks, multilingual search, graph and managed index', async t => {
  const { wikiStore: w, project } = fixture(t)
  assert.deepEqual((await w.listVaults()).vaults.map(v => v.id), ['global', 'project:p'])
  await Promise.all([
    w.savePage({ slug: 'alpha', title: 'Alpha', tags: ['Git', '中文'], body: '# Intro\n## 概念\n[[beta|见这里]] [[missing]]', sources: ['a,b'] }),
    w.savePage({ slug: 'beta', title: 'Beta', body: '中文 Alpha' }),
  ])
  const { page } = await w.readPage({ slug: 'alpha' })
  assert.match(page.content, /^---\ntitle: "Alpha"/)
  assert.deepEqual(page.sources, ['a,b'])
  assert.deepEqual(page.headings[1], { level: 2, text: '概念', id: '概念' })
  assert.deepEqual(page.links[0], { slug: 'beta', label: '见这里', exists: true })
  assert.equal((await w.readPage({ slug: 'beta' })).page.backlinks[0].slug, 'alpha')
  assert.equal((await w.listPages({ tag: 'Git' })).pages.length, 1)
  assert.equal((await w.search({ query: 'aLpHa', limit: 1 })).results[0].slug, 'alpha')
  assert.equal((await w.search({ query: '中文' })).results.length, 2)
  assert.equal((await w.graph()).nodes.find(n => n.id === 'missing').missing, true)
  assert.match(readFileSync(join(w.dir, 'index.md'), 'utf8'), /#Git/)
  assert.equal((await w.savePage({ slug: 'alpha', expectedVersion: page.version, title: 'Updated', body: 'no links' })).created, false)
  assert.deepEqual((await w.readPage({ slug: 'alpha' })).page.sources, ['a,b'])
  assert.deepEqual((await w.readPage({ slug: 'beta' })).page.backlinks, [])
  await assert.rejects(w.deletePage({ slug: 'beta' }))
  await w.deletePage({ slug: 'beta', confirmed: true })
  assert.doesNotMatch(readFileSync(join(w.dir, 'index.md'), 'utf8'), /beta/)
  assert.match(readFileSync(join(w.dir, 'log.md'), 'utf8'), /delete beta/)
  await w.savePage({ vaultId: 'project:p', title: '项目', body: '内容' })
  assert.ok(existsSync(join(project, '.hsocial', 'wiki', 'pages', '项目.md')))
})

test('custom Markdown mounts and raw bytes preserve original files', async t => {
  const { home, project, wikiStore: w } = fixture(t)
  const path = join(home, 'notes')
  mkdirSync(path)
  const original = '---\ntitle: Notes\ntags:\n  - tag1\n  - tag2\n---\n[[new]]'
  writeFileSync(join(path, 'index.md'), original)
  const { vault } = await w.mountVault({ path, name: 'Notes' })
  assert.equal(vault.id, 'custom:notes')
  assert.deepEqual((await w.readPage({ vaultId: vault.id, slug: 'index' })).page.tags, ['tag1', 'tag2'])
  await w.savePage({ vaultId: vault.id, title: 'New', body: 'ok' })
  assert.equal(readFileSync(join(path, 'index.md'), 'utf8'), original)
  assert.ok(!existsSync(join(path, 'log.md')))
  await w.unmountVault({ vaultId: vault.id })
  assert.ok(existsSync(join(path, 'pages', 'new.md')))
  const data = Buffer.from([0, 1, 255, 3])
  writeFileSync(join(project, 'file.bin'), data)
  await w.ingestRaw({ name: 'file.bin', projectId: 'p', sourcePath: 'file.bin' })
  assert.deepEqual(readFileSync(join(w.dir, 'raw', 'file.bin')), data)
  await w.ingestRaw({ name: 'note.md', content: '素材' })
  assert.equal((await w.listRaw()).items.length, 2)
  await assert.rejects(w.ingestRaw({ name: 'note.md', content: 'replace' }))
  assert.match(readFileSync(join(w.dir, 'log.md'), 'utf8'), /ingest note.md/)
})

test('wiki rejects secrets, traversal, unsafe raw sources and directory junctions', async t => {
  const { wikiStore: w, project } = fixture(t)
  const draft = { title: 'safe', body: 'text' }
  for (const body of ['password=' + 'fixture', 'sk-' + 'x'.repeat(20), 'Cookie: ' + 'fixture', 'api_key=' + 'A1'.repeat(25)]) {
    await assert.rejects(w.savePage({ ...draft, body }), /密钥/)
    await assert.rejects(w.ingestRaw({ name: 'a', content: body }), /密钥/)
  }
  for (const slug of ['../evil', '..\\evil', '/root', 'C:/evil', 'dir/../../evil', '.git/config']) {
    await assert.rejects(w.savePage({ ...draft, slug }))
  }
  await assert.rejects(w.ingestRaw({ name: '../outside', content: 'x' }))
  await assert.rejects(w.ingestRaw({ name: 'file', sourcePath: '../wiki/log.md', projectId: 'p' }))
  const second = new WikiStore({ dir: join(w.dir, 'second') })
  mkdirSync(second.dir, { recursive: true })
  symlinkSync(project, join(second.dir, 'pages'), 'junction')
  await assert.rejects(second.savePage(draft))
  assert.ok(!existsSync(join(project, 'safe.md')))
})

test('paired wiki RPC grants strip paths, reject mounts and never accept local source paths', async t => {
  const { registry } = fixture(t)
  const spec = manageSpec('wiki.listVaults')
  assert.equal(spec.grant, 'readonly')
  const { vaults } = await runManage(spec, 'wiki.listVaults', {}, registry.dispatch)
  assert.ok(!('path' in vaults[0]))
  assert.equal(manageSpec('wiki.mountVault'), null)
  assert.equal(manageSpec('wiki.savePage').grant, 'confirm_writes')
  assert.deepEqual(manageSpec('wiki.ingestRaw').params({ name: 'x', sourcePath: 'local' }), { name: 'x' })
  await assert.rejects(registry.dispatch('wiki.mountVault', {}, { remote: true }))
  assert.equal(createRpcRegistry({ target: 'daemon', modules: [wikiRpc] }).has('wiki.mountVault'), false)
})

test('MCP advertises tools and loopback enforces live permissions, attribution and secret checks', async t => {
  const { wikiStore } = fixture(t)
  const out = execFileSync(process.execPath, [fileURLToPath(new URL('../bridge/agent-collab-mcp.mjs', import.meta.url))], {
    input: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }) + '\n', encoding: 'utf8',
    env: { ...process.env, HSOCIAL_MCP_URL: '' },
  })
  const tools = JSON.parse(out).result.tools.filter(tool => tool.name.startsWith('wiki_'))
  assert.equal(tools.length, 5)
  assert.equal(tools.filter(tool => tool.annotations?.readOnlyHint).length, 4)
  const session = { id: 'acp_test', agentId: 'codex', permissionMode: 'readonly', entries: [] }
  const host = new AcpHost({ store: { getSession: () => session }, emitEvent() {} })
  host.attachWiki(wikiStore)
  host.activeRuns.set(session.id, {})
  const call = (tool, args) => host._handleCollabCall({ callerSessionId: session.id, tool, args })
  const input = { confirm: true, title: 'MCP', body: 'message', agentId: 'fake' }
  await assert.rejects(call('wiki_upsert', input), /只读/)
  session.permissionMode = 'full'
  host.activeRuns.set(session.id, { permissionCeiling: 'readonly' })
  await assert.rejects(call('wiki_upsert', input), /只读/)
  host.activeRuns.set(session.id, {})
  assert.ok(tools.find(tool => tool.name === 'wiki_upsert').inputSchema.required.includes('confirm'))
  await assert.rejects(call('wiki_upsert', { ...input, confirm: undefined }), /confirm/)
  await wikiStore.ingestRaw({ name: 'test.md', content: 'sample' })
  assert.equal((await call('wiki_read_raw', { name: 'test.md' })).content, 'sample')
  await assert.rejects(call('wiki_upsert', { ...input, body: 'token=' + 'example' }), /密钥/)
  const { page } = await call('wiki_upsert', input)
  assert.equal(page.sessionId, session.id)
  assert.equal(page.agentId, session.agentId)
  const read = await call('wiki_read', { slug: page.slug })
  assert.equal(read.version, page.version)
  const update = { ...input, slug: page.slug, body: 'updated' }
  await assert.rejects(call('wiki_upsert', update), /已存在|版本/)
  await assert.rejects(call('wiki_upsert', { ...update, expected_version: 'old' }), /版本/)
  const saved = await call('wiki_upsert', { ...update, expected_version: read.version })
  assert.equal(saved.version, saved.page.version)
  assert.notEqual(saved.version, page.version)
  session.permissionMode = 'readonly'
  assert.equal((await call('wiki_read', { slug: 'mcp' })).page.title, 'MCP')
  assert.equal((await call('wiki_list', {})).pages.length, 1)
  assert.equal((await call('wiki_search', { query: 'updated' })).results.length, 1)
})

test('Obsidian edits keep YAML, comments, line endings, IDs and enforce source versions', async t => {
  const { home, wikiStore: w } = fixture(t)
  const path = join(home, 'obsidian')
  mkdirSync(path)
  const file = join(path, 'note.md')
  const custom = '# My note\r\naliases:\r\n  - "Original"\r\ncustom:\r\n  title: nested\r\n  pinned: true\r\n'
  const body = 'ab12'.repeat(10) + ' ' + 'QzM7'.repeat(10)
  writeFileSync(file, '\uFEFF---\r\ntitle: Old  # keep\r\n' + custom + 'tags: [one, two]\r\n---\r\n' + body)
  const vaultId = (await w.mountVault({ path })).vault.id
  const key = { vaultId, slug: 'note' }
  const { page } = await w.readPage(key)
  assert.equal(page.redacted, false)
  assert.equal(page.body, body)
  assert.match(page.version, /^[0-9a-f]{64}$/)
  const draft = { ...key, title: 'New', tags: page.tags, body, expectedVersion: page.version }
  const next = await w.savePage(draft)
  assert.notEqual(next.page.version, page.version)
  assert.equal(next.page.redacted, false)
  const disk = readFileSync(file, 'utf8')
  assert.ok(disk.startsWith('\uFEFF---\r\n') && disk.includes(custom) && disk.includes('  # keep\r\n') && disk.includes('tags: [one, two]\r\n'))
  writeFileSync(file, disk + ' external edit')
  await assert.rejects(w.savePage({ ...draft, expectedVersion: next.page.version }), /版本|已变化/)
  assert.equal(readFileSync(file, 'utf8'), disk + ' external edit')
  writeFileSync(file, disk + '\r\npassword=' + 'fixture')
  const masked = (await w.readPage(key)).page
  assert.equal(masked.redacted, true)
  assert.ok(!JSON.stringify(masked).includes('fixture'))
  await assert.rejects(w.savePage({ ...draft, expectedVersion: masked.version }), /敏感/)
  assert.ok(readFileSync(file, 'utf8').endsWith('fixture'))
})

test('readRaw returns only bounded scrubbed UTF-8 text', async t => {
  const { wikiStore: w, registry } = fixture(t)
  await w.ingestRaw({ name: 'input.md', content: '中文' })
  assert.equal((await registry.dispatch('wiki.readRaw', { name: 'input.md' })).content, '中文')
  writeFileSync(join(w.dir, 'raw', 'input.md'), 'token=' + 'fixture')
  assert.ok(!(await w.readRaw({ name: 'input.md' })).content.includes('fixture'))
  for (const name of ['../index.md', '/note', '.hidden']) await assert.rejects(w.readRaw({ name }))
  for (const bytes of [Buffer.from([255]), Buffer.from([0]), Buffer.alloc(8 * 1024 * 1024 + 1, 65)]) {
    writeFileSync(join(w.dir, 'raw', 'test'), bytes)
    await assert.rejects(w.readRaw({ name: 'test' }))
  }
})

test('explicit slugs cannot overwrite a concurrent creation, and updates and deletes check versions', async t => {
  const { wikiStore: w } = fixture(t)
  const draft = { slug: 'missing', title: 'New', body: 'edited elsewhere' }
  const { page } = await w.savePage({ ...draft, mode: 'create' })
  const expectedVersion = page.version
  await assert.rejects(w.savePage(draft), /已存在|版本/)
  await assert.rejects(w.savePage({ ...draft, mode: 'create', expectedVersion }), /已存在|新建/)
  await assert.rejects(w.savePage({ ...draft, mode: 'update' }), /版本/)
  await assert.rejects(w.savePage({ ...draft, mode: 'other' }))
  const changed = await w.savePage({ ...draft, mode: 'update', expectedVersion, body: 'new content' })
  await assert.rejects(w.deletePage({ slug: draft.slug, confirmed: true, expectedVersion }), /版本/)
  assert.equal((await w.readPage(draft)).page.body, 'new content')
  const deletion = { slug: draft.slug, confirmed: true, expectedVersion: changed.page.version }
  assert.deepEqual(manageSpec('wiki.deletePage').params(deletion), deletion)
  assert.equal(manageSpec('wiki.savePage').params({ mode: 'create' }).mode, 'create')
  await w.deletePage(deletion)
  await assert.rejects(w.savePage({ ...draft, mode: 'update', expectedVersion }), /版本|不存在/)
})

test('scalar, spaced and block tags round-trip verbatim and multiline scalar edits fail closed', async t => {
  const { home, wikiStore: w } = fixture(t)
  const path = join(home, 'tags')
  mkdirSync(path)
  const forms = ['single', '["machine learning"]', '\n  - machine learning', '|\n  two\n  lines', '>\n  folded\n  text']
  forms.forEach((form, i) => writeFileSync(join(path, i + '.md'), '---\ntags: ' + form + '\nother: true\n---\nbody'))
  const vaultId = (await w.mountVault({ path })).vault.id
  for (const [i, form] of forms.entries()) {
    const key = { vaultId, slug: String(i) }
    const { page } = await w.readPage(key)
    const draft = { ...key, title: 'Edited', body: 'changed' }
    const saved = await w.savePage({ ...draft, expectedVersion: page.version })
    const next = { ...draft, expectedVersion: saved.page.version }
    if (i < 3) {
      assert.deepEqual(page.tags, [i === 0 ? 'single' : 'machine learning'])
      await w.savePage({ ...next, tags: page.tags })
    } else {
      await assert.rejects(w.savePage({ ...next, tags: ['replaced'] }), /YAML|多行/)
    }
    assert.ok(readFileSync(join(path, i + '.md'), 'utf8').includes('tags: ' + form + '\nother: true'))
  }
})

test('sequential vault reads share a short-lived index and mutations invalidate it', async t => {
  const { wikiStore: w, home } = fixture(t)
  const { page } = await w.savePage({ title: 'Cached', body: 'cached' })
  const vault = await w.catalog.vault()
  const index = () => w.pages(vault)
  await w.listPages()
  let before = await index()
  await w.readPage({ slug: page.slug })
  await w.graph()
  assert.equal(await index(), before)
  const check = async () => {
    const after = await index()
    assert.notEqual(after, before)
    before = after
  }
  await w.ingestRaw({ name: 'input.md', content: 'source' })
  await check()
  const path = join(home, 'vault')
  mkdirSync(path)
  const { vault: custom } = await w.mountVault({ path })
  await check()
  await w.unmountVault({ vaultId: custom.id })
  await check()
  await w.savePage({ title: 'Added', body: 'extra' })
  await check()
  await w.deletePage({ slug: page.slug, confirmed: true })
  await check()
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 2500)
  await check()
})

test('historical permission placeholders remain unavailable after projection and reformatting', async () => {
  const { permissionDetails, projectPermission } = await import('../bridge/sessions/projection.mjs')
  for (const command of [
    '请求执行写入或敏感操作（需您确认后继续）',
    'Request to execute: Approval required (requires confirmation).',
    'Execute: Approval required to continue this write action!',
    'Approve to continue', 'Action Approval', 'Permission Request', 'Confirm sensitive action',
    'Allow writing to wiki page', 'Confirm write action', 'Approval required to continue',
    'Write to wiki', 'Write to wiki page', 'allow', 'confirm', 'write', 'approve',
    '确认后继续执行', '确认执行', '需要您确认后才能继续执行写入或互动操作',
    '请求执行：允许写入知识库（需要您确认后继续）', '写入知识库页面',
    'Request execute：Execute: APPROVE (confirm to continue)?',
    '请求执行：允许写入知识库页面？',
    '请求执行：允许写入知识库页面？（需您确认后继续）。',
    '请求执行：请求执行：确认执行写入操作 (需您确认后继续)!',
  ]) {
    assert.equal(projectPermission({ command }).detailsAvailable, false, command)
    assert.equal(permissionDetails(command).detailsAvailable, false, command)
    assert.equal(projectPermission(permissionDetails(command)).detailsAvailable, false, command)
  }
  assert.equal(projectPermission({ command: '请求执行：写入 notes.md（需您确认后继续）' }).detailsAvailable, true)
})

test('respondPermission blocks incomplete approvals but keeps the request available for rejection', async t => {
  fixture(t)
  const { DashboardStore } = await import('../bridge/dashboard-store.mjs')
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent() {} })
  const session = host.createSession({ agentId: 'codex', permissionMode: 'confirm_writes' })
  try {
    for (const command of ['', '请求执行：允许写入知识库页面？', 'x'.repeat(4001)]) {
      const pending = host._promptUserPermission(session, command)
      const entry = session.entries.at(-1)
      const respond = decision => host.respondPermission({ permissionId: entry.id, sessionId: session.id, decision })
      for (const decision of ['allow_once', 'allow_always']) {
        assert.equal(respond(decision).ok, false)
        assert.equal(entry.status, 'pending')
        assert.equal(host.alwaysAllowedSessions.has(session.id), false)
      }
      host._widenActiveRun(session, { permissionMode: 'confirm_writes' }, 'confirm_writes', 'full')
      assert.equal(entry.status, 'pending')
      assert.equal(respond('reject').ok, true)
      assert.equal(await pending, 'reject')
      assert.equal(entry.status, 'rejected')
    }
  } finally {
    await host.dispose()
    store.saveNow()
  }
})

test('legacy truncation markers block both new and stored approvals', async () => {
  const { canApprovePermission, permissionDetails, projectPermission } = await import('../bridge/sessions/projection.mjs')
  for (const marker of ['[truncated]', '...(已截断)', '…(已截断)', '…[TRUNCATED]', '已截断)', '已截断）']) {
    const command = 'edit notes.md ' + marker
    const entry = { command, status: 'pending', detailsAvailable: true, commandTruncated: false }
    assert.equal(permissionDetails(command).commandTruncated, true, marker)
    assert.equal(projectPermission(entry).commandTruncated, true, marker)
    assert.equal(canApprovePermission(entry), false)
  }
  assert.equal(projectPermission({ command: 'x'.repeat(3989) }).commandTruncated, false)
  assert.equal(projectPermission({ command: 'x'.repeat(3990) }).commandTruncated, true)
  assert.equal(projectPermission(permissionDetails('x'.repeat(4000))).commandTruncated, false)
})

test('BM25 ranks fields and phrases, splits camelCase, matches prefixes and CJK spans, and stops after one hop', async t => {
  const { wikiStore: w } = fixture(t)
  const dir = join(w.dir, 'pages')
  mkdirSync(dir, { recursive: true })
  const add = (slug, title, body, tags = []) => writeFileSync(join(dir, slug + '.md'),
    '---\ntitle: ' + title + '\ntags: ' + JSON.stringify(tags) + '\n---\n' + body)
  add('main', '跨设备 P2P 自动同步', '[[next]] peerMeshSync HTTPServer_v2-beta')
  add('fuzzy', '多机同步记忆', '前言'.repeat(260) + '记忆同步流程')
  add('exact', '跨设备记忆同步', '')
  add('next', 'related', '[[distant]]')
  add('distant', 'unrelated', '')
  add('reverse', 'inbound', '[[main]]')
  add('latin', 'notes', 'intro '.repeat(200) + 'serverStatus')
  add('title', 'Nebula', '')
  add('tag', 'notes', '', ['Nebula'])
  add('nebula', 'notes', '')
  add('body', 'notes', 'Nebula')
  const search = async query => (await w.search({ query, vaultId: 'global' })).results
  const query = '跨设备记忆同步'
  const hits = await search(query)
  assert.equal(hits[0].slug, 'exact')
  assert.deepEqual(new Set(hits.slice(0, 3).map(p => p.slug)), new Set(['main', 'fuzzy', 'exact']))
  assert.match(hits.find(p => p.slug === 'fuzzy').snippet, /记忆同步/)
  assert.deepEqual(new Set(hits.slice(3).map(p => p.slug)), new Set(['next', 'reverse']))
  assert.ok(hits[2].score > hits[3].score)
  assert.ok((await search('忆')).some(p => p.slug === 'fuzzy'))
  assert.equal((await search('P2P')).at(0).slug, 'main')
  assert.equal((await search('meshSy')).at(0).slug, 'main')
  assert.equal((await search('http serv v2 bet')).at(0).slug, 'main')
  assert.match((await search('unknown SERV')).find(p => p.slug === 'latin').snippet, /serverStatus/)
  assert.deepEqual((await search('nebula')).map(p => p.slug), ['title', 'tag', 'nebula', 'body'])
  const list = await w.listPages({ query })
  assert.deepEqual(new Set(list.pages.map(p => p.slug)), new Set(hits.map(p => p.slug)))
  assert.ok(list.pages.every(p => !('score' in p) && !('body' in p)))
})

test('stat cache reuses parsed snapshots without sharing link state and checks disk on edits and deletes', async t => {
  const { wikiStore: w } = fixture(t)
  const dir = join(w.dir, 'pages')
  mkdirSync(dir, { recursive: true })
  const source = join(dir, 'source.md'), dest = join(dir, 'dest.md')
  writeFileSync(source, '[[Target]]')
  writeFileSync(dest, '# Target\nOriginal')
  const put = t.mock.method(w.pageCache, 'put')
  const read = async slug => (await w.readPage({ slug })).page
  const first = await read('dest')
  assert.equal(first.backlinks.length, 1)
  assert.equal((await read('source')).links[0].slug, 'dest')
  assert.equal(put.mock.callCount(), 2)
  w.indexes.clear()
  const second = await read('dest')
  assert.notEqual(second, first)
  assert.deepEqual(second, first)
  assert.equal(put.mock.callCount(), 2)
  writeFileSync(dest, '# Renamed\nNew body')
  await assert.rejects(w.savePage({ slug: 'dest', title: 'Overwritten', body: '', expectedVersion: first.version }), /版本/)
  assert.equal((await read('dest')).title, 'Renamed')
  assert.equal(put.mock.callCount(), 3)
  assert.deepEqual((await read('source')).links[0], { slug: 'Target', label: 'Target', exists: false })
  rmSync(dest)
  w.indexes.clear()
  await assert.rejects(read('dest'), /不存在/)
  assert.equal(w.pageCache.entries.has(dest), false)
  assert.equal((await w.listPages()).pages.length, 1)
  assert.equal(put.mock.callCount(), 3)
})

test('160-page warm rescan has no parse misses and repeated queries reuse the index', async t => {
  const { wikiStore: w } = fixture(t)
  const dir = join(w.dir, 'pages')
  mkdirSync(dir, { recursive: true })
  for (let i = 0; i < 160; i++) writeFileSync(join(dir, i + '.md'), '# Note ' + i + '\n' + '跨设备PeerMesh 同步文档 '.repeat(40))
  const query = () => w.search({ query: '设备同步 peerMe', vaultId: 'global' })
  const initial = await query()
  assert.equal(initial.results.length, 20)
  const put = t.mock.method(w.pageCache, 'put')
  w.indexes.clear()
  const start = performance.now()
  assert.deepEqual(await query(), initial)
  const warm = performance.now()
  for (let i = 0; i < 100; i++) await query()
  const ms = (performance.now() - warm) / 100
  t.diagnostic('warm scan ' + (warm - start).toFixed(2) + ' ms, repeated query ' + ms.toFixed(3) + ' ms')
  assert.equal(put.mock.callCount(), 0)
  assert.ok(warm - start < 3000 && ms < 15, 'generous limits for parallel CI')
})

test('audit immutable reads and immediate external edits, rename, delete and junction invalidation', async t => {
  const { wikiStore: w, project } = fixture(t)
  await w.savePage({ title: 'note', tags: ['tag'], body: '# Hello\n[[other]]' })
  const get = async () => (await w.readPage({ slug: 'note' })).page
  const p = await get()
  p.links[0].slug = 'bad'
  p.tags.push('bad')
  p.headings[0].text = 'bad'
  ;(await w.search({ query: 'note' })).results[0].tags.push('bad')
  ;(await w.listPages()).pages[0].tags.push('bad')
  ;(await w.graph()).nodes[0].tags.push('bad')
  const original = await get()
  assert.deepEqual(original.tags, ['tag'])
  assert.equal(original.links[0].slug, 'other')
  assert.equal(original.headings[0].text, 'Hello')
  const file = join(w.dir, 'pages', 'note.md')
  writeFileSync(file, p.content.replace('Hello', 'World'))
  assert.match((await get()).body, /World/)
  const { renameSync } = await import('node:fs')
  renameSync(file, join(w.dir, 'pages', 'moved.md'))
  await assert.rejects(get())
  w.invalidate('global')
  assert.equal((await w.listPages()).pages[0].slug, 'moved')
  renameSync(join(w.dir, 'pages'), join(w.dir, 'prior'))
  symlinkSync(project, join(w.dir, 'pages'), 'junction')
  await assert.rejects(w.readPage({ slug: 'moved' }))
})

test('audit common config secrets are rejected by memory, wiki and handoff, even in unknown frontmatter', async t => {
  const { wikiStore: w, home } = fixture(t)
  const { MemoryStore } = await import('../bridge/memory-store.mjs')
  const { buildSessionContextHandoff } = await import('../bridge/sessions/handoff.mjs')
  const { parsePage } = await import('../bridge/wiki/frontmatter.mjs')
  const { redact } = await import('../bridge/core-io.mjs')
  const m = await new MemoryStore({ dir: join(home, 'memory') }).init()
  const value = 'sentinel' + 'Value'
  assert.equal(redact('Basic search options'), 'Basic search options')
  for (const text of ['private_key: |\n  first\n  ' + value, 'client-secret: "two words ' + value + '"', 'Bearer ' + value]) {
    assert.ok(!redact(text).includes(value))
    await assert.rejects(w.savePage({ title: 'test', body: text }))
    assert.ok(!buildSessionContextHandoff([{ kind: 'user', text }]).includes(value))
  }
  for (const key of ['client_secret', 'ACCESS_KEY', 'access_key_id', 'secret_access_key', 'privateKey', 'refreshToken',
    'session-token', 'auth_token', 'bearer', 'api-key', 'password', 'AWS_SECRET_ACCESS_KEY', 'clientSecret']) {
    assert.ok(redact({ [key]: value })[key] !== value, key)
    for (const text of [key + ': ' + value, key + '=' + value, JSON.stringify({ [key]: value })]) {
      assert.ok(!redact(text).includes(value), key)
      await assert.rejects(async () => m.save({ text }))
      await m.applySyncSnapshot([{ id: 'unsafe', projectId: null, text, at: new Date().toISOString() }], [], { remoteHostId: 'peer' })
      assert.equal(m.items.length, 0)
      await assert.rejects(w.savePage({ title: 'test', body: text }))
      const parsed = parsePage('global', 'pages/p.md', 'p', '---\n' + text + '\n---\nok', new Date())
      assert.ok(parsed.redacted && !parsed.content.includes(value))
      assert.ok(!buildSessionContextHandoff([{ kind: 'user', text }]).includes(value))
    }
  }
})

test('round2 warm index detects identical metadata even with fractional timestamps', async t => {
  const { wikiStore: w } = fixture(t)
  const dir = join(w.dir, 'pages'), file = join(dir, 'same.md')
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, '# First\nbefore')
  assert.equal((await w.readPage({ slug: 'same' })).page.title, 'First')
  const { stamps } = [...w.indexes.values()][0]
  // Simulate a filesystem returning exactly the same metadata, including ctime and inode.
  t.mock.method(stamps, 'stamp', path => stamps.files.get(path))
  writeFileSync(file, '# Other\nsecond')
  const page = (await w.listPages()).pages[0]
  assert.equal(page.title, 'Other')
  assert.ok(page.excerpt.includes('second'))
})
