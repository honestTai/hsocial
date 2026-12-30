import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as agent from '../bridge/agent-files.mjs'
import { listPreviewableFiles } from '../bridge/file-preview.mjs'
import { DashboardStore, sanitizeSessionForStorage } from '../bridge/dashboard-store.mjs'
import { MobileLink } from '../bridge/mobile-link.mjs'
import { WorkbenchManager } from '../bridge/workbench-manager.mjs'
import { defer, removeTemp } from './test-teardown.mjs'

const hostId = 'a'.repeat(26)
const hash = data => createHash('sha256').update(data).digest('hex')
const slash = path => path.replaceAll('\\', '/')
async function setup(t, tree = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hsocial-cross-files-')))
  const before = process.env.HSOCIAL_HOME
  const home = process.env.HSOCIAL_HOME = join(root, '.hsocial')
  defer(t, () => removeTemp(root))
  defer(t, () => { if (before == null) delete process.env.HSOCIAL_HOME; else process.env.HSOCIAL_HOME = before })
  const path = join(root, 'Project')
  for (const dir of [path, join(home, 'workspace'), join(home, 'exports'), join(home, 'auth')]) mkdirSync(dir, { recursive: true })
  const manager = new WorkbenchManager({ homeDir: join(root, 'state'), skillRoots: [] })
  defer(t, () => manager.dispose())
  await manager.init()
  const { id: projectId } = await manager.addProject({ path })
  const project = manager.getProjectSync(projectId)
  const session = { id: 'sess_one', projectId, projectPath: path, entries: [], artifacts: [] }
  const dir = tree ? join(home, 'worktrees', projectId, 'branch') : path
  if (tree) {
    session.worktreePath = dir
    manager.gitDirectory = async (id, requested) => {
      assert.equal(id, projectId)
      assert.equal(requested, dir)
      return { project, dir }
    }
  }
  mkdirSync(join(dir, 'exports'), { recursive: true })
  const store = { getSessionForFileAccess: id => id === session.id ? session : null }
  const link = new MobileLink({ homeDir: join(home, 'mobile'), ...agent.sessionFileServices(() => manager, store),
    dispatch: async (method, p) => {
      assert.equal(p.remote, true)
      if (method === 'files.list') return agent.listSessionFiles(manager, store, p)
      if (method === 'files.readAgent') return agent.readAgentFile(p, { manager, store, remote: true, _grant: p._grant })
      throw new Error('unexpected route ' + method)
    },
  })
  defer(t, () => link.dispose())
  link.identity = { hostId }
  link.devices = ['readonly', 'confirm_writes', 'full'].map((grant, i) => ({ grant, role: i ? 'peer' : 'mobile', deviceId: grant }))
  const call = (grant, method, params) => link.handleMethod(link.devices.find(d => d.grant === grant), method, { expectedHostId: hostId, ...params })
  const scope = { sessionId: session.id, projectId, worktreePath: session.worktreePath }
  return { root, home, dir, project, session, scope, link, call, manager, store }
}

test('overlapping registered export roots collapse to the first real file', async t => {
  const { dir, project } = await setup(t)
  writeFileSync(join(dir, 'exports/a.txt'), 'one')
  const alias = ['win32', 'darwin'].includes(process.platform) ? dir.toLowerCase() : dir
  const files = await listPreviewableFiles({ projects: [project, { ...project, path: alias, id: 'prj_alias' }] })
  assert.deepEqual(files.map(f => f.projectId), [project.id])
})

test('only exact assistant, output tool and published paths count as evidence', async t => {
  const { dir, session } = await setup(t)
  const path = join(dir, 'exports/chart.png')
  session.artifacts = [{ id: 'art_test', relPath: 'exports/chart.png' }]
  assert.equal(agent.sessionMentionsFile(session, path), true)
  session.artifacts = []
  for (const command of ['write_file exports/chart.png', `generate_image ${path}`, 'publish_artifact {"path":"exports/chart.png"}']) {
    session.entries = [{ kind: 'tool', status: 'completed', command }]
    assert.equal(agent.sessionMentionsFile(session, 'exports/chart.png'), true)
    assert.equal(agent.sessionMentionsFile(session, path), true)
    if (['win32', 'darwin'].includes(process.platform)) assert.equal(agent.sessionMentionsFile(session, path.toUpperCase()), true)
  }
  session.entries = [{ kind: 'assistant', text: '`/other/exports/chart.png` `exports/chart.png.key`' },
    { kind: 'user', text: path }, { kind: 'tool', command: `cat ${path}` },
    { kind: 'tool', status: 'done', command: 'write_file {"path":"other.txt","content":"exports/chart.png"}' }]
  assert.equal(agent.sessionMentionsFile(session, path), false)
})

for (const tree of [false, true]) test(`unshared ${tree ? 'worktree' : 'project'} deliverables list, preview and download on both devices`, async t => {
  const { project, home, dir, session, scope, call } = await setup(t, tree)
  assert.ok(!project.shareExports)
  for (const name of ['report.html', 'chart.png', 'private.txt']) writeFileSync(join(dir, 'exports', name), name)
  writeFileSync(join(home, 'workspace/local.md'), 'workspace')
  writeFileSync(join(home, 'exports/home.md'), 'home')
  session.artifacts.push({ id: 'art_1234', relPath: 'exports/report.html', projectId: project.id })
  session.entries.push({ kind: 'tool', status: 'done', command: 'generate_image exports/chart.png' },
    { kind: 'assistant', text: [join(dir, 'exports/chart.png'), join(home, 'workspace/local.md'), join(home, 'exports/home.md'), 'missing.pdf'].map(p => '`' + p + '`').join(' ') })
  for (const grant of ['readonly', 'confirm_writes', 'full']) {
    const rpc = (method, params = {}) => call(grant, method, { ...scope, ...params })
    const { files } = await rpc('mobile.files.list')
    assert.deepEqual(files.map(f => f.name).sort(), ['chart.png', 'home.md', 'local.md', 'report.html'])
    for (const file of files) {
      assert.equal(file.realPath, undefined)
      assert.match(file.relPath, /^session-files\/sess_one\//)
      const { file: preview } = await rpc('mobile.files.read', { target: file.relPath })
      assert.equal(preview.name, file.name)
      const opened = await rpc('transfers.openExport', { target: file.relPath })
      const { data } = await rpc('transfers.read', { id: opened.id, offset: 0 })
      assert.equal(hash(Buffer.from(data, 'base64')), opened.sha256)
    }
    const alias = `project-exports/${project.id}/report.html`
    assert.equal((await rpc('mobile.files.read', { target: alias })).text, 'report.html')
    assert.equal((await rpc('transfers.openExport', { target: alias })).name, 'report.html')
    await assert.rejects(rpc('mobile.files.read', { target: `project-exports/${project.id}/private.txt` }))
    const target = `project-files/${project.id}/exports/report.html`
    for (const method of ['files.read', 'files.readAgent']) {
      const preview = await rpc(method, { target })
      assert.equal(preview.text, 'report.html')
      assert.equal((await rpc('transfers.openExport', { target: preview.file.id })).name, 'report.html')
    }
    await assert.rejects(rpc('files.readAgent', { target, sessionId: 'other' }))
    await assert.rejects(rpc('files.list', { worktreePath: project.path }))
    await assert.rejects(rpc('transfers.openExport', { target: `session-files/${session.id}/exports/private.txt` }))
  }
  project.shareExports = true
  const shared = await call('readonly', 'files.list', scope)
  assert.equal(shared.files.filter(f => f.name === 'chart.png').length, 1)
})

test('grants cannot be forged or raised by a relay, session reads reject links, traversal, state and hidden files', async t => {
  const { home, dir, project, session, scope, call } = await setup(t)
  const target = `project-files/${project.id}/source.js`
  writeFileSync(join(dir, 'source.js'), 'source')
  for (const grant of ['readonly', 'confirm_writes']) for (const method of ['mobile.files.read', 'files.readAgent']) {
    await assert.rejects(call(grant, method, { ...scope, target, _grant: 'full', grant: 'full', remote: false }))
  }
  assert.equal((await call('full', 'mobile.files.read', { target })).text, 'source')
  await assert.rejects(call('full', 'files.read', { target, permissionCeiling: 'readonly' }))
  const auth = join(home, 'auth/account.json')
  writeFileSync(auth, '{}')
  writeFileSync(join(dir, '.hidden.txt'), 'hidden')
  symlinkSync(join(dir, 'exports'), join(dir, 'alias'), 'junction')
  writeFileSync(join(dir, 'exports/real.txt'), 'file')
  session.entries.push({ kind: 'assistant', text: `\`${auth}\` \`.hidden.txt\` \`alias/real.txt\` \`exports/../source.js\`` })
  for (const path of [auth, '.hidden.txt', 'alias/real.txt', 'exports/../source.js', 'source.js']) {
    for (const method of ['files.readAgent', 'transfers.openExport']) await assert.rejects(call('full', method, { ...scope, target: `session-files/${session.id}/${slash(path)}` }))
  }
  assert.deepEqual((await call('readonly', 'files.list', scope)).files, [])
})

test('remote preview cap is independent of download, session authorization is checked again on read', async t => {
  const { session, scope, dir, call } = await setup(t)
  writeFileSync(join(dir, 'exports/large.txt'), Buffer.alloc(8 * 1024 * 1024 + 1, 65))
  session.entries.push({ kind: 'tool', command: 'write_file exports/large.txt', status: 'done' })
  const params = { ...scope, target: `session-files/${session.id}/exports/large.txt` }
  for (const method of ['files.readAgent', 'mobile.files.read']) {
    await assert.rejects(call('readonly', method, params), err => {
      assert.equal(err.code, 'too_large')
      assert.deepEqual(err.detail, { downloadTarget: params.target, file: { id: params.target, name: 'large.txt',
        relPath: 'exports/large.txt', ext: '.txt', kind: 'text', mime: 'text/plain', size: 8 * 1024 * 1024 + 1 } })
      return true
    })
  }
  const { id } = await call('readonly', 'transfers.openExport', params)
  await assert.rejects(call('full', 'transfers.read', { id, offset: 0 }))
  session.entries.length = 0
  await assert.rejects(call('readonly', 'transfers.read', { id, offset: 0 }))
})

async function upload(link, purpose, source = {}) {
  const data = Buffer.from('hello')
  const rpc = (op, args) => link.transfers.dispatch('transfers.' + op, { ...args, ...source })
  const { id } = await rpc('begin', { purpose, requestId: randomUUID(), name: 'hello.txt', sha256: hash(data), size: data.length })
  await rpc('write', { id, offset: 0, data: data.toString('base64') })
  await rpc('finish', { id })
  return id
}

test('only real chat attachments can cross owners for preview, never private inbox, chunks or agent inputs', async t => {
  const { session, link, call } = await setup(t)
  for (const source of [{}, { sourceDeviceId: 'full', sourceGrantEpoch: 1 }]) {
    const id = await upload(link, 'attachment', source)
    const inbox = await upload(link, 'inbox', source)
    const params = { id, sessionId: session.id, target: 'attachment/' + id }
    session.entries = [{ kind: 'assistant', text: id }]
    await assert.rejects(call('readonly', 'transfers.preview', params))
    session.entries.push({ kind: 'user', attachments: [{ id }, { id: inbox }] })
    for (const grant of ['readonly', 'confirm_writes']) {
      for (const method of ['mobile.files.read', 'files.read', 'transfers.preview']) assert.equal((await call(grant, method, params)).text, 'hello')
      await assert.rejects(call(grant, 'transfers.preview', { id, sessionId: 'other' }))
      await assert.rejects(call(grant, 'files.read', { ...params, target: 'attachment/' + inbox, sourceDeviceId: 'full' }))
      await assert.rejects(call(grant, 'transfers.read', { ...params, offset: 0 }))
      await assert.rejects(link.transfers.attachments([id], { sourceDeviceId: grant, sourceGrantEpoch: 1, sessionId: session.id }))
    }
    writeFileSync(link.transfers.path(link.transfers.files.get(id)), 'wrong')
    await assert.rejects(call('readonly', 'transfers.preview', params))
  }
})

test('older clients without a session id require a posted user attachment, including after restart', async t => {
  const { link, manager, call } = await setup(t)
  const id = await upload(link, 'attachment')
  const pending = await upload(link, 'attachment')
  const history = new DashboardStore(() => {})
  history.upsertSession({ id: 'cold', entries: [{ id: 'msg', kind: 'user', text: pending, attachments: [{ id }] }] })
  history.upsertSession({ id: 'queued', entries: [], queuedPrompts: [{ id: 'draft', text: 'pending', attachmentIds: [pending] }] })
  assert.ok(history.saveNow())
  const store = new DashboardStore(() => {})
  link.transfers.isSessionAttachment = agent.sessionFileServices(() => manager, store).isSessionAttachment
  assert.equal((await call('readonly', 'transfers.preview', { id })).text, 'hello')
  await assert.rejects(call('readonly', 'transfers.preview', { id: pending }))
  await assert.rejects(call('readonly', 'transfers.preview', { id, sessionId: 'wrong' }))
  assert.equal(store.repository.details.has('cold'), false)
})

test('a phone forwarded through a full-access hub keeps its own grant and inbox identity', async t => {
  const { link, session, dir, project, scope } = await setup(t)
  writeFileSync(join(dir, 'source.js'), 'private')
  const hub = new MobileLink({ getEntitlements: () => ({ maxMobileDevices: 8, maxPeers: 8, allowPeerMesh: true }),
    callMeshPeer: (_, method, params) => link.handleMethod(link.devices[2], method, params) })
  defer(t, () => hub.dispose())
  const phone = { deviceId: 'phone', role: 'mobile', grant: 'readonly' }
  hub.devices = [phone]
  const rpc = (method, target) => hub.handleMethod(phone, 'mobile.peers.call', {
    hostId, method, params: { ...scope, target, viaDeviceId: 'another', _grant: 'full', permissionCeiling: 'full' },
  })
  const target = `project-files/${project.id}/source.js`
  for (const method of ['files.read', 'mobile.files.read', 'files.readAgent']) await assert.rejects(rpc(method, target))
  session.entries.push({ kind: 'tool', status: 'done', command: 'write_file source.js' })
  assert.equal((await rpc('files.read', target)).text, 'private')
  const inbox = await upload(link, 'inbox', { sourceDeviceId: 'full', sourceGrantEpoch: 1 })
  await assert.rejects(rpc('mobile.files.read', 'attachment/' + inbox))
  const own = await upload(link, 'inbox', { sourceDeviceId: 'full', viaDeviceId: 'phone', sourceGrantEpoch: 1 })
  assert.equal((await rpc('mobile.files.read', 'attachment/' + own)).text, 'hello')
})

test('remote previews and downloads refuse credential-bearing text even across chunk boundaries', async t => {
  const { session, scope, dir, call } = await setup(t)
  writeFileSync(join(dir, 'exports/config.txt'), ' '.repeat(65532) + 'client_secret=' + randomUUID())
  session.entries.push({ kind: 'tool', status: 'done', command: 'write_file exports/config.txt' })
  for (const method of ['mobile.files.read', 'transfers.openExport']) {
    await assert.rejects(call('readonly', method, { ...scope, target: `session-files/${session.id}/exports/config.txt` }))
  }
})

test('round2 only completed writes, published files or deliverables authorize remote access', async t => {
  const { dir, scope, session, call } = await setup(t)
  writeFileSync(join(dir, 'code.js'), 'private')
  const target = `session-files/${session.id}/code.js`
  const read = method => call('readonly', method, { ...scope, target })
  for (const status of [undefined, 'pending', 'running', 'cancelled', 'canceled', 'aborted', 'failed', 'error', 'done', 'completed']) {
    session.entries = [{ kind: 'tool', command: 'write_file code.js', status }, { kind: 'assistant', text: '请参考 `code.js`' }]
    const saved = sanitizeSessionForStorage(session)
    assert.equal(agent.sessionMentionsFile(saved, 'code.js'), ['done', 'completed'].includes(status))
    if (['done', 'completed'].includes(status)) {
      assert.equal((await read('files.readAgent')).text, 'private')
      const { id } = await read('transfers.openExport')
      session.entries[0].status = 'aborted'
      await assert.rejects(call('readonly', 'transfers.read', { id, offset: 0 }))
    } else {
      for (const method of ['files.readAgent', 'mobile.files.read', 'transfers.openExport']) await assert.rejects(read(method))
      await assert.rejects(call('confirm_writes', 'files.readAgent', { ...scope, target: `project-files/${scope.projectId}/code.js` }))
    }
  }
})

test('round2 remote preview and download inspect UTF-16 and reject undecodable configs', async t => {
  const { dir, scope, session, call } = await setup(t)
  const relPath = 'exports/config.json'
  const target = `session-files/${session.id}/${relPath}`
  session.artifacts.push({ id: 'art_1234', relPath })
  const read = method => call('readonly', method, { ...scope, target })
  for (const bom of ['', '\ufeff']) for (const be of [false, true]) {
    const encode = s => { const b = Buffer.from(bom + s, 'utf16le'); return be ? b.swap16() : b }
    writeFileSync(join(dir, relPath), encode('   '.repeat(10922) + JSON.stringify({ client_secret: randomUUID() })))
    for (const method of ['mobile.files.read', 'transfers.openExport']) await assert.rejects(read(method))
    writeFileSync(join(dir, relPath), encode('{"title":"正常"}'))
    assert.equal((await read('mobile.files.read')).text, '{"title":"正常"}')
    await read('transfers.openExport')
  }
  for (const bytes of [[255,255,1], [255,254,0], [0,0,0,0]]) {
    writeFileSync(join(dir, relPath), Buffer.from(bytes))
    for (const method of ['mobile.files.read', 'transfers.openExport']) await assert.rejects(read(method))
  }
})

test('round3 six exits reject nested, CLI, auth and multiline credentials', async t => {
  const { dir, session, scope, call } = await setup(t)
  const { MemoryStore } = await import('../bridge/memory-store.mjs')
  const { parsePage } = await import('../bridge/wiki/frontmatter.mjs')
  const { buildSessionContextHandoff } = await import('../bridge/sessions/handoff.mjs')
  const memory = await new MemoryStore({ dir: join(dir, 'memory') }).init()
  const { redact } = await import('../../dist/core/log.js')
  const { cleanText } = await import('../bridge/secret-guard.mjs')
  const { contentGuard } = await import('../bridge/file-content-guard.mjs')
  const value = randomUUID().slice(0, 12)
  const json = JSON.stringify({ client_secret: value })
  const relPath = 'exports/test.txt'
  session.artifacts.push({ id: 'art_1234', relPath })
  for (const text of [
    ...['--cookie', '--cookies', '-b'].flatMap(flag => [`cmd ${flag} a=${value}`, `cmd ${flag}="a=one; b=${value}"`]),
    ...['--authorization', '--token'].flatMap(flag => [`${flag} Bearer ${value}`, `${flag} "Bearer ${value}"`, `${flag}='Basic ${value}'`]),
    ...['cookie', 'cookies', 'authorization', 'api_key', 'client_secret', 'password'].flatMap(key =>
      ['|', '>-', '|+'].map(style => `${key}: ${style} # note\r\n  ${value}\r\n\r\n  second-${value}\r\nvisible: yes`)),
    JSON.stringify(json), JSON.stringify({ nested: JSON.stringify(json) }),
    String.raw`log: \"api_key\": \"${value}\"`, `client_secret: | # comment\n  first\n  ${value}`, `api_key: >- # note\n  ${value}`,
    ...['--api-key', '--client-secret', '--token', '--password', '-p', '--secret-key', '--access-key'].map(flag => `cmd ${flag} "two words ${value}"`)]) {
    assert.ok(!String(redact(text)).includes(value))
    assert.ok(!cleanText(text).includes(value))
    assert.throws(() => contentGuard('test.txt')(Buffer.from(text), true))
    await assert.rejects(async () => memory.save({ text }))
    await memory.applySyncSnapshot([{ id: 'incoming', projectId: null, text, at: new Date().toISOString() }], [], { remoteHostId: 'peer' })
    assert.equal(memory.items.length, 0)
    const page = parsePage('global', 'pages/a.md', 'a', text, new Date())
    assert.ok(page.redacted && !page.content.includes(value))
    assert.ok(!buildSessionContextHandoff([{ kind: 'user', text }]).includes(value))
    writeFileSync(join(dir, relPath), text)
    for (const method of ['mobile.files.read', 'transfers.openExport']) {
      await assert.rejects(call('readonly', method, { ...scope, target: `session-files/${session.id}/${relPath}` }))
    }
  }
})

test('round2 published worktree and non-export targets survive projection and scoped probes', async t => {
  const { clientArtifacts } = await import('../bridge/artifacts.mjs')
  const { probeTargets } = await import('../bridge/artifact-gallery.mjs')
  const { manager, scope, session, dir, call } = await setup(t, true)
  const store = { getSession: id => id === session.id ? session : null }
  for (const relPath of ['result.html', 'exports/result.html']) {
    writeFileSync(join(dir, relPath), 'worktree only')
    session.artifacts = [{ id: 'art_1234', projectId: session.projectId, relPath }]
    const [{ target }] = clientArtifacts(session)
    assert.equal(target, `session-files/${session.id}/${relPath}`)
    if (!relPath.startsWith('exports/')) assert.equal(clientArtifacts({ ...session, worktreePath: null })[0].target, target)
    assert.equal((await call('readonly', 'mobile.files.read', { ...scope, target })).text, 'worktree only')
    const list = [target, `project-files/${session.projectId}/${relPath}`]
    assert.deepEqual((await probeTargets(list, { manager, store, ...scope })).missing, [])
    assert.deepEqual((await probeTargets(list, { manager, store, ...scope, projectId: 'prj_wrong' })).missing, list)
  }
})

test('round2 shared export preview error exposes only whitelisted download metadata', async t => {
  const { dir, project } = await setup(t)
  const { readPreviewFilePayload } = await import('../bridge/file-preview.mjs')
  const { remoteErrorFields } = await import('../bridge/remote-manage.mjs')
  const id = `project-exports/${project.id}/large.txt`
  writeFileSync(join(dir, 'exports/large.txt'), Buffer.alloc(8 * 1024 * 1024 + 1, 65))
  await assert.rejects(readPreviewFilePayload(id, { remote: true, projects: [project] }), err => {
    const safe = remoteErrorFields(err)
    assert.equal(safe.detail.downloadTarget, id)
    assert.equal(safe.detail.file.relPath, id)
    assert.ok(!JSON.stringify(safe).includes('realPath'))
    err.detail.file.id = 'project-files/prj_other/large.txt'
    assert.deepEqual(remoteErrorFields(err), {})
    return true
  })
})

test('round3 media prose alone never grants unshared project reads or downloads', async t => {
  const { dir, session, scope, call, project } = await setup(t)
  const paths = ['docs/review.pdf', 'src/icon.svg', 'src/logo.png', 'exports/internal.pdf']
  for (const sub of ['docs', 'src']) mkdirSync(join(dir, sub))
  session.entries.push({ kind: 'assistant', text: 'Reviewed ' + paths.map(p => '`' + p + '`').join(' ') })
  for (const file of paths) writeFileSync(join(dir, file), 'internal')
  for (const grant of ['readonly', 'confirm_writes']) {
    assert.equal((await call(grant, 'files.list', scope)).files.length, 0)
    for (const file of paths) for (const root of [`session-files/${session.id}`, `project-files/${project.id}`]) {
      for (const method of ['mobile.files.read', 'files.readAgent', 'transfers.openExport']) {
        await assert.rejects(call(grant, method, { ...scope, target: `${root}/${file}` }))
      }
    }
  }
  const target = `session-files/${session.id}/exports/internal.pdf`
  project.shareExports = true
  const { id } = await call('readonly', 'transfers.openExport', { ...scope, target })
  project.shareExports = false
  await assert.rejects(call('readonly', 'transfers.read', { id, offset: 0 }))
})

test('round3 remote preview rechecks session after disk read and before returning oversize metadata', async t => {
  const { syncBuiltinESMExports } = await import('node:module')
  const { default: fs } = await import('node:fs/promises')
  const { dir, session, scope, call, store } = await setup(t, true)
  const path = join(dir, 'note.txt')
  const target = `session-files/${session.id}/note.txt`
  const original = { ...session }, lookup = store.getSessionForFileAccess
  const { open, realpath } = fs
  let revoke, oversize = false
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args)
    if (args[0] === path) {
      const read = handle.read.bind(handle)
      handle.read = async (...params) => { const result = await read(...params); revoke(); return result }
    }
    return handle
  })
  let checks = 0
  t.mock.method(fs, 'realpath', async (...args) => {
    const result = await realpath(...args)
    if (oversize && args[0] === path && ++checks === 2) revoke()
    return result
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  for (const large of [false, true]) {
    oversize = large
    writeFileSync(path, large ? Buffer.alloc(8 * 1024 * 1024 + 1) : 'private')
    for (const change of [() => { store.getSessionForFileAccess = () => null }, () => { session.entries = [] },
      () => { session.worktreePath = dir + '-other' }, () => { session.projectId = 'prj_moved' }]) {
      store.getSessionForFileAccess = lookup
      Object.assign(session, original, { entries: [{ kind: 'tool', command: 'write_file note.txt', status: 'done' }] })
      checks = 0
      let revoked = false
      revoke = () => { revoked = true; change() }
      await assert.rejects(call('readonly', 'mobile.files.read', { ...scope, target }), err => err.code === 'FORBIDDEN' && !err.detail)
      assert.ok(revoked)
    }
  }
})

test('round3 completed multi-file edits retain exact outputs across ACP updates and cold storage', async t => {
  const { dir, session, scope, call, store } = await setup(t)
  const { AcpHost } = await import('../bridge/acp-host.mjs')
  const { fileChangePatch } = await import('../bridge/session-file-refs.mjs')
  const history = new DashboardStore(() => {})
  const host = new AcpHost({ store: history, emitEvent: () => {} })
  const paths = ['first, name.txt', 'second.txt']
  const changes = [{ path: join(dir, paths[0]), kind: { type: 'add' } }, { path: paths[1], kind: 'update' },
    { path: 'deleted.txt', kind: { type: 'delete' } }, { path: '../unsafe.txt' }]
  for (const path of [...paths, 'deleted.txt']) writeFileSync(join(dir, path), path)
  const update = (status, completed = true) => host._upsertToolEntry(session, {
    toolCallId: 'edit', ...fileChangePatch({ status, changes }, completed, dir),
  })
  for (const entry of [update('running', false), update('failed')]) assert.deepEqual(entry.writtenPaths, [])
  assert.deepEqual(update('completed').writtenPaths, paths)
  assert.equal(session.entries.length, 1)
  history.upsertSession(session)
  assert.ok(history.saveNow())
  const cold = new DashboardStore(() => {})
  store.getSessionForFileAccess = id => cold.getSessionForFileAccess(id)
  assert.deepEqual(store.getSessionForFileAccess(session.id).entries[0].writtenPaths, paths)
  for (const file of paths) {
    const target = `session-files/${session.id}/${file}`
    assert.equal((await call('readonly', 'mobile.files.read', { ...scope, target })).text, file)
    assert.equal((await call('confirm_writes', 'transfers.openExport', { ...scope, target })).name, file)
  }
  await assert.rejects(call('readonly', 'files.readAgent', { ...scope, target: `session-files/${session.id}/deleted.txt` }))
  const legacy = { ...session, entries: [{ kind: 'tool', status: 'done', command: 'edit second.txt' }] }
  assert.ok(agent.sessionMentionsFile(legacy, 'second.txt'))
  assert.ok(!agent.sessionMentionsFile({ ...session, entries: [update('cancelled')] }, 'second.txt'))
})

test('round4 attachment preview rechecks the session, binding and purpose after reading, preserving owner access', async t => {
  const { syncBuiltinESMExports } = await import('node:module')
  const { default: fs } = await import('node:fs/promises')
  const { session, link, store, call } = await setup(t)
  const id = await upload(link, 'attachment', { sourceDeviceId: 'full', sourceGrantEpoch: 1 })
  const params = { id, sessionId: session.id, target: 'attachment/' + id }
  const file = link.transfers.files.get(id), path = link.transfers.path(file)
  const { open } = fs, lookup = store.getSessionForFileAccess
  let revoke, reads = 0
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args)
    if (args[0] === path) {
      const read = handle.read.bind(handle)
      handle.read = async (...params) => {
        const part = await read(...params)
        // First read verifies SHA-256. Revoke during the actual preview read.
        if (++reads === 2) revoke()
        return part
      }
    }
    return handle
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  for (const method of ['transfers.preview', 'mobile.files.read']) {
    for (const change of [() => { store.getSessionForFileAccess = () => null },
      () => { session.entries = [] }, () => { file.purpose = 'inbox' }]) {
      store.getSessionForFileAccess = lookup
      session.entries = [{ kind: 'user', attachments: [{ id }] }]
      file.purpose = 'attachment'
      reads = 0
      revoke = change
      await assert.rejects(call('readonly', method, params), err => err.code === 'TRANSFER' && !err.detail)
      assert.equal(reads, 2)
      assert.equal((await call('full', method, params)).text, 'hello')
    }
  }
})
