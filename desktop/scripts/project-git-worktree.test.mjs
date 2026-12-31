import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { physicalTmpdir } from './physical-tmpdir.mjs'
import { WorkbenchManager } from '../bridge/workbench-manager.mjs'
import { DashboardStore } from '../bridge/dashboard-store.mjs'
import { AcpHost } from '../bridge/acp-host.mjs'
import { createRpcRegistry } from '../bridge/rpc/registry.mjs'
import { desktopSessionsRpc } from '../bridge/rpc/desktop-sessions.mjs'
import { sessionsRpc } from '../bridge/rpc/sessions.mjs'
import { projectGitRpc } from '../bridge/rpc/project-git.mjs'
import { projectGitEnv } from '../bridge/project-git.mjs'
import { artifactTarget } from '../src/lib/file-preview-utils.ts'
import { artifactCall } from '../bridge/artifacts.mjs'
import { listGallery } from '../bridge/artifact-gallery.mjs'
import { previewProjectsFor, readAgentFile } from '../bridge/agent-files.mjs'
import { readPreviewFilePayload } from '../bridge/file-preview.mjs'
import { FileTransfers } from '../bridge/file-transfers.mjs'
import { manageSpec } from '../bridge/remote-manage.mjs'

function fixture(t) {
  const home = mkdtempSync(join(physicalTmpdir(), 'hsocial-trees-'))
  const previous = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = home
  const dir = join(home, 'repo')
  mkdirSync(dir)
  const mgr = new WorkbenchManager({ homeDir: home, skillRoots: [] })
  const projectId = 'prj_demo'
  mgr.projects = [{ id: projectId, path: dir, name: 'Demo' }]
  const store = new DashboardStore(() => {})
  const acpHost = new AcpHost({ store, emitEvent() {} })
  acpHost.attachWorkbench(mgr)
  const registry = createRpcRegistry({ modules: [projectGitRpc, sessionsRpc, desktopSessionsRpc], context: { acpHost, store, workbenchManager: mgr } })
  t.after(() => {
    store.saveNow()
    mgr.dispose()
    if (previous === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = previous
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: projectGitEnv() }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.hooksPath', join(home, 'empty'))
  writeFileSync(join(dir, 'hello.txt'), 'original\n')
  git('add', '.')
  git('commit', '-qm', 'first')
  const call = (action, params = {}) => registry.dispatch('projects.' + action, { projectId, ...params })
  return { dir, home, git, call, mgr, projectId, store, acpHost, registry }
}

test('worktrees isolate index, status, staged/unstaged diff, untracked preview and commits', async t => {
  const { dir, home, call, mgr, projectId, git } = fixture(t)
  const { worktreePath, branch, head } = await call('createWorktree', { sessionTitle: '新功能' })
  assert.match(branch, /^hsocial\//)
  assert.equal(head, git('rev-parse', 'HEAD'))
  assert.ok(worktreePath.startsWith(join(home, 'worktrees', projectId)))
  const trees = (await call('worktrees')).worktrees
  assert.equal(trees.length, 2)
  assert.ok(trees[0].isMain && trees[1].isManaged && !trees[1].dirty)
  writeFileSync(join(worktreePath, 'hello.txt'), 'isolated\n')
  writeFileSync(join(worktreePath, 'new.txt'), 'new note')
  assert.equal((await mgr.getProjectGitStatus(projectId)).changedFiles.length, 0)
  assert.equal((await mgr.getProjectGitStatus(projectId, worktreePath)).changedFiles.length, 2)
  const diff = (path, staged = false) => mgr.getProjectGitDiff(projectId, path, staged, true, worktreePath)
  assert.match((await diff('new.txt')).diff, /new note/)
  assert.match((await diff('hello.txt')).diff, /isolated/)
  const params = { worktreePath, paths: ['hello.txt'] }
  await call('gitStage', params)
  assert.match((await diff('hello.txt', true)).diff, /isolated/)
  await call('gitUnstage', params)
  assert.equal((await diff('hello.txt', true)).diff, '')
  await call('gitStage', { worktreePath, all: true })
  await assert.rejects(call('gitCommit', { worktreePath, message: 'test' }), /确认/)
  await assert.rejects(call('gitCommit', { worktreePath, message: ' ', confirmed: true }))
  const result = await call('gitCommit', { worktreePath, message: 'test', confirmed: true })
  assert.equal(result.branch, branch)
  assert.notEqual(result.sha, head)
  assert.equal(readFileSync(join(dir, 'hello.txt'), 'utf8'), 'original\n')
  await call('removeWorktree', { worktreePath, confirmed: true })
  assert.ok(!existsSync(worktreePath))
  await assert.rejects(mgr.getProjectGitStatus(projectId, worktreePath))
})

test('rejects foreign paths, option injection, symlinks and unconfirmed operations', async t => {
  const { home, dir, call, mgr, projectId, git } = fixture(t)
  for (const branch of ['--detach', 'bad..name', '@{-1}']) await assert.rejects(call('createWorktree', { branch }))
  await assert.rejects(call('createWorktree', { baseBranch: '--orphan' }))
  for (const path of ['../outside', dir, '-A', ':!foo', '.git/config']) await assert.rejects(call('gitStage', { paths: [path] }))
  await assert.rejects(mgr.getProjectGitStatus(projectId, home))
  await assert.rejects(mgr.getProjectGitDiff(projectId, 'hello.txt', false, true, home))
  for (const action of ['gitPush', 'gitCreatePr', 'removeWorktree']) {
    assert.equal(manageSpec('projects.' + action).grant, 'full')
    await assert.rejects(call(action, { confirmed: 'true' }), /确认/)
  }
  await assert.rejects(call('removeWorktree', { confirmed: true, worktreePath: dir, force: true }))
  const { worktreePath } = await call('createWorktree', { branch: 'feature/safe', baseBranch: 'main' })
  const link = join(home, 'junction')
  symlinkSync(worktreePath, link, 'junction')
  await assert.rejects(mgr.getProjectGitStatus(projectId, link))
  writeFileSync(join(worktreePath, 'new.txt'), 'local')
  await assert.rejects(call('removeWorktree', { worktreePath, confirmed: true }), /改动/)
  assert.equal((await call('removeWorktree', { worktreePath, confirmed: true, force: true, deleteBranch: true })).deletedBranch, 'feature/safe')
  assert.equal(git('branch', '--list', 'feature/safe'), '')
  git('remote', 'add', 'origin', 'https://gitlab.com/team/repo.git')
  const pr = await call('gitCreatePr', { title: 'test', confirmed: true })
  assert.equal(pr.ok, false)
  assert.match(pr.fallbackUrl, /^https:\/\/gitlab\.com\/team\/repo\/-\/merge_requests/)
})

test('worktree session survives reload, resolves cwd and fails closed after removal', async t => {
  const { registry, projectId, store, acpHost, call } = fixture(t)
  const { session } = await registry.dispatch('acp.createSession', { projectId, useWorktree: true, worktreeBranch: 'session/a' })
  assert.equal(session.worktreeBranch, 'session/a')
  assert.ok(store.saveNow())
  const reloaded = new DashboardStore(() => {})
  assert.equal(reloaded.listSessions()[0].worktreePath, session.worktreePath)
  const restored = reloaded.getSession(session.id)
  assert.equal(await acpHost._resolveSessionCwd(restored), session.worktreePath)
  await call('removeWorktree', { confirmed: true, worktreePath: session.worktreePath })
  await assert.rejects(acpHost._resolveSessionCwd(restored))
})

test('a first prompt can create an isolated session without a separate createSession RPC', async t => {
  const { registry, acpHost, store, projectId, dir } = fixture(t)
  acpHost.listAgents = async () => ({ agents: [{ id: 'codex', installed: true, binary: process.execPath, models: [] }] })
  let received
  acpHost._executeTurn = async session => { received = session }
  const params = { projectId, text: 'isolated first turn', useWorktree: true, agentId: 'codex' }
  await assert.rejects(registry.dispatch('acp.prompt', { ...params, permissionCeiling: 'readonly' }), /完全访问/)
  const { sessionId } = await registry.dispatch('acp.prompt', params)
  assert.equal(received.id, sessionId)
  const session = store.getSession(sessionId)
  assert.ok(session.worktreePath && session.worktreePath !== dir)
  assert.equal(await acpHost._resolveSessionCwd(session), session.worktreePath)
  acpHost.activeRuns.clear()
})

test('push to an offline bare fixture sets tracking and refuses non-fast-forward updates', async t => {
  const { call, home, git } = fixture(t)
  const target = join(home, 'bare')
  git('init', '--bare', '-q', target)
  git('remote', 'add', 'origin', target)
  const result = await call('gitPush', { confirmed: true })
  assert.equal(result.remote, 'origin')
  assert.equal(result.compareUrl, null)
  assert.equal(git('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/main')
  git('commit', '--allow-empty', '-qm', 'ahead')
  await call('gitPush', { confirmed: true })
  git('switch', '-q', '-c', 'side', 'HEAD~1')
  git('branch', '-m', 'main', 'previous')
  git('branch', '-m', 'main')
  git('commit', '--allow-empty', '-qm', 'diverged')
  await assert.rejects(call('gitPush', { confirmed: true }), /Git 操作失败/)
})

test('active sessions and ignored exports block removal, then cleanup updates all bound sessions', async t => {
  const { call, projectId, registry, acpHost, store } = fixture(t)
  const { session } = await registry.dispatch('acp.createSession', { projectId, useWorktree: true })
  const { worktreePath } = session
  const params = { worktreePath, confirmed: true }
  acpHost.activeRuns.set(session.id, {})
  await assert.rejects(call('removeWorktree', { ...params, force: true }), /运行/)
  acpHost.activeRuns.clear()
  writeFileSync(join(worktreePath, '.gitignore'), 'exports/\nnode_modules/\n')
  await call('gitStage', { worktreePath, paths: ['.gitignore'] })
  await call('gitCommit', { ...params, message: 'ignore generated folders' })
  mkdirSync(join(worktreePath, 'exports'))
  writeFileSync(join(worktreePath, 'exports', 'result.md'), 'user document')
  await assert.rejects(call('removeWorktree', params), /exports/)
  assert.ok(existsSync(join(worktreePath, 'exports', 'result.md')))
  await assert.rejects(call('removeWorktree', { ...params, force: true }), /exports/)
  await call('removeWorktree', { ...params, force: true, confirmDeliverablesLoss: true })
  assert.equal(store.getSession(session.id).worktreeRemoved, true)
  assert.equal(store.listSessions()[0].worktreeRemoved, true)
  assert.equal(acpHost.getSanitizedSession(session.id).worktreeRemoved, true)
})

test('delegation, files, branches and gallery stay on the selected worktree', async t => {
  const { acpHost, projectId, mgr: manager, store, call, dir, registry } = fixture(t)
  const parent = await acpHost.createSession({ projectId, useWorktree: true })
  const childParams = { parentSessionId: parent.id, projectId }
  acpHost.sendPrompt = async () => ({ running: true })
  const { session: child } = await registry.dispatch('acp.delegateSession', { ...childParams, prompt: 'inspect' })
  assert.equal(child.worktreePath, parent.worktreePath)
  assert.equal(child.worktreeBranch, parent.worktreeBranch)
  const sibling = await acpHost.createSession({ ...childParams, useWorktree: true })
  assert.notEqual(child.worktreePath, sibling.worktreePath)
  const path = 'exports/result.html'
  for (const session of [parent, sibling]) {
    const { worktreePath } = session
    mkdirSync(join(worktreePath, 'exports'))
    writeFileSync(join(worktreePath, path), session.id)
    const result = await artifactCall({ action: 'publish', path }, { manager, session, check() {}, save: () => store.upsertSession(session) })
    assert.equal(result.published, true)
    const artifact = acpHost.getSanitizedSession(session.id).artifacts[0]
    const target = artifactTarget(artifact, session.id)
    assert.equal(target, 'session-files/' + session.id + '/' + path)
    assert.equal((await readAgentFile({ target }, { manager, store })).text, session.id)
    assert.equal((await manager.readProjectFile(projectId, path, worktreePath)).text, session.id)
    assert.equal((await manager.listProjectFiles(projectId, 'exports', worktreePath)).entries[0].relPath, path)
    const branches = await manager.getProjectBranches({ projectId, worktreePath })
    assert.equal(branches.branch, session.worktreeBranch)
    const projects = await previewProjectsFor(manager, store, { sessionId: session.id })
    assert.equal((await readPreviewFilePayload('project-exports/' + projectId + '/result.html', { projects })).text, session.id)
    assert.equal((await readPreviewFilePayload(path, { projects })).text, session.id)
    const params = { target: 'project-files/' + projectId + '/' + path, sessionId: session.id }
    assert.equal((await readAgentFile(params, { manager, store })).text, session.id)
    for (const file of [target, params.target]) {
      const request = { target: file, sessionId: session.id, worktreePath, projectId }
      assert.equal((await readAgentFile(request, { manager, store })).text, session.id)
      await assert.rejects(readAgentFile({ ...request, projectId: 'prj_other' }, { manager, store }), /项目/)
    }
    await assert.rejects(readAgentFile({ ...params, worktreePath: dir }, { manager, store }))
  }
  const gallery = await listGallery({ manager, store })
  assert.equal(gallery.items.length, 2)
  for (const item of gallery.items) {
    assert.equal((await readAgentFile({ target: item.target }, { manager, store })).text, item.sessionId)
  }
  await call('removeWorktree', { worktreePath: parent.worktreePath, confirmed: true, force: true, confirmDeliverablesLoss: true })
  assert.equal(store.getSession(child.id).worktreeRemoved, true)
  await assert.rejects(acpHost.createSession(childParams), /移除/)
  await assert.rejects(readAgentFile({ target: 'session-files/' + child.id + '/hello.txt' }, { manager, store }), /移除/)
  assert.equal((await listGallery({ manager, store })).items.length, 1)
})

test('status preserves renamed paths and counts beyond 200, stale reviews block every external action', async t => {
  const { dir, git, call, mgr, projectId } = fixture(t)
  const folder = 'desktop/bridge/example/project1/relative-path'
  mkdirSync(join(dir, folder), { recursive: true })
  const path = folder + '/index.ts'
  git('mv', 'hello.txt', path)
  for (let n = 0; n < 204; n++) writeFileSync(join(dir, 'z-' + n), 'new')
  const status = await mgr.getProjectGitStatus(projectId)
  assert.equal(status.totalChangedCount, 205)
  assert.equal(status.truncated, true)
  assert.equal(status.changedFiles.length, 200)
  assert.equal(status.head, git('rev-parse', 'HEAD'))
  assert.equal(status.changedFiles[0].path, path)
  assert.equal(status.changedFiles[0].oldPath, 'hello.txt')
  assert.match((await mgr.getProjectGitDiff(projectId, path, true)).diff, /original/)
  await call('gitUnstage', { paths: [path, 'hello.txt'] })
  await call('gitStage', { paths: [path, 'hello.txt'] })
  for (const action of ['gitCommit', 'gitPush', 'gitCreatePr']) {
    for (const stale of [{ expectedHead: 'outdated' }, { expectedBranch: 'other' }]) {
      await assert.rejects(call(action, { confirmed: true, message: 'test', title: 'test', ...stale }), /变化/)
    }
  }
  assert.equal(git('rev-parse', 'HEAD'), status.head)
})

test('force needs explicit loss acknowledgement for ignored build, target and cache documents', async t => {
  const { call, dir, git } = fixture(t)
  writeFileSync(join(dir, '.gitignore'), 'build/\ntarget/\n.cache/\n.next/\nnode_modules/\n')
  git('add', '.gitignore')
  git('commit', '-qm', 'ignore')
  const { worktreePath } = await call('createWorktree')
  const params = { confirmed: true, worktreePath }
  const put = name => {
    mkdirSync(join(worktreePath, name.split('/').slice(0, -1).join('/')), { recursive: true })
    writeFileSync(join(worktreePath, name), 'keep')
  }
  const docs = ['build/notes.md', 'target/report.pdf', '.cache/photo.png', '.next/other.dat']
  for (const path of [...docs, 'node_modules/tool.js', '.next/cache/tmp.bin']) put(path)
  for (const options of [{}, { force: true }, { force: true, confirmDeliverablesLoss: 'true' }]) {
    await assert.rejects(call('removeWorktree', { ...params, ...options }), err =>
      err.message.includes('4') && docs.every(path => err.message.includes(path)))
    assert.ok(docs.every(path => existsSync(join(worktreePath, path))))
  }
  const ack = { ...params, force: true, confirmDeliverablesLoss: true }
  assert.deepEqual(manageSpec('projects.removeWorktree').params({ projectId: 'prj_demo', ...ack }), { projectId: 'prj_demo', ...ack })
  await call('removeWorktree', ack)
  assert.equal(existsSync(worktreePath), false)
})

test('force protects unignored, untracked files anywhere under exports until loss is acknowledged', async t => {
  const { call, git, home } = fixture(t)
  git('config', 'core.excludesFile', join(home, 'empty-excludes'))
  const { worktreePath } = await call('createWorktree')
  const docs = ['exports/result.bin', 'nested/exports/Thumbs.db']
  for (const name of docs) {
    mkdirSync(join(worktreePath, name, '..'), { recursive: true })
    writeFileSync(join(worktreePath, name), 'keep')
  }
  assert.deepEqual(git('-C', worktreePath, 'ls-files', '--others', '--exclude-standard').split('\n'), docs)
  const params = { worktreePath, confirmed: true, force: true }
  await assert.rejects(call('removeWorktree', params), err =>
    err.message.includes('confirmDeliverablesLoss') && docs.every(name => err.message.includes(name)))
  for (const name of docs) assert.equal(readFileSync(join(worktreePath, name), 'utf8'), 'keep')
  await call('removeWorktree', { ...params, confirmDeliverablesLoss: true })
  assert.equal(existsSync(worktreePath), false)
})

test('paired export downloads keep the validated worktree and recheck sharing on chunk reads', async t => {
  const { acpHost, projectId, mgr, store, home, dir } = fixture(t)
  const first = await acpHost.createSession({ projectId, useWorktree: true })
  const second = await acpHost.createSession({ projectId, useWorktree: true })
  for (const [root, text] of [[dir, 'main'], [first.worktreePath, 'first'], [second.worktreePath, 'second']]) {
    mkdirSync(join(root, 'exports'))
    writeFileSync(join(root, 'exports/result.html'), text)
  }
  const spool = new FileTransfers(join(home, 'spool'), {
    validate: () => ({ valid: true, epoch: 1, grant: 'readonly' }),
    projects: remote => mgr.previewProjects(remote),
    scopedProjects: params => previewProjectsFor(mgr, store, params),
  })
  const rpc = (action, params) => spool.dispatch('transfers.' + action, { ...params, sourceDeviceId: 'peer', sourceGrantEpoch: 1 })
  const open = scope => rpc('openExport', { target: 'project-exports/' + projectId + '/result.html', ...scope })
  mgr.projects[0].shareExports = true
  const a = await open({ sessionId: first.id })
  const b = await open({ projectId, worktreePath: second.worktreePath })
  const download = async ({ id }) => Buffer.from((await rpc('read', { id, offset: 0 })).data, 'base64').toString()
  assert.equal(await download(a), 'first')
  assert.equal(await download(b), 'second')
  await assert.rejects(open({ sessionId: first.id, worktreePath: second.worktreePath }))
  await assert.rejects(open({ projectId, worktreePath: home }))
  mgr.projects[0].shareExports = false
  await assert.rejects(download(a))
  await assert.rejects(open({ sessionId: second.id, remote: false }))
})
