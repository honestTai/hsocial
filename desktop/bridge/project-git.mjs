// @ts-check
import { randomUUID } from 'node:crypto'
import { hsocialHome } from './core-io.mjs'
import { checked, ensureLocal, info, inside, segment } from './safe-local.mjs'
import { publicText, cleanText } from './secret-guard.mjs'
import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
/** @param {string} message */
const failure = (message) => Object.assign(new Error(message), { code: 'GIT_BRANCH' })

// A bridge started from a hook or another checkout must never read or modify
// that checkout instead of the selected project, including during remote review.
export function projectGitEnv() {
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_EXTERNAL_DIFF']) {
    delete env[key]
  }
  for (const key of Object.keys(env)) {
    if (/^GIT_(CONFIG|TRACE|CURL_VERBOSE|SSH_COMMAND|ASKPASS|EXEC_PATH|CEILING_DIRECTORIES)/i.test(key)) delete env[key]
  }
  return env
}

/** @param {string} dir @param {string[]} args */
async function git(dir, args) {
  const { stdout } = await run('git', ['--no-optional-locks', '-C', dir, ...args], {
    env: projectGitEnv(), timeout: args.includes('push') ? 90000 : 20000, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  })
  return stdout.trimEnd()
}

/** @param {string} dir @param {string} projectId */
export async function projectBranches(dir, projectId, summaryOnly = false) {
  const entry = await lstat(join(dir, '.git')).catch(() => null)
  /** @type {{projectId:string,isGit:boolean,branch:string|null,head:string|null,local:string[],remote:string[],occupied:string[]}} */
  const empty = { projectId, isGit: false, branch: null, head: null, local: [], remote: [], occupied: [] }
  if (!entry || (!entry.isDirectory() && !entry.isFile())) return empty
  try {
    // Accept a linked worktree but never fall back to an enclosing repository.
    const root = await git(dir, ['rev-parse', '--show-toplevel'])
    if (await realpath(root) !== await realpath(dir)) return empty
    const [ref, head, refs] = await Promise.all([
      git(dir, ['symbolic-ref', '-q', 'HEAD']).catch((err) => {
        if (err.code !== 1) throw err
        return ''
      }),
      git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch((err) => {
        if (err.code !== 1) throw err
        return null
      }),
      // Send occupancy only. A linked worktree may be outside the registered folder.
      summaryOnly ? '' : git(dir, ['for-each-ref', '--sort=-committerdate',
        '--format=%(refname)%09%(symref)%09%(if)%(worktreepath)%(then)1%(else)0%(end)', 'refs/heads/', 'refs/remotes/']),
    ])
    const state = { ...empty, isGit: true, branch: ref.replace(/^refs\/heads\//, '') || null, head }
    for (const row of refs.split('\n')) {
      const [name, symbolic, inUse] = row.split('\t')
      if (symbolic) continue
      if (name.startsWith('refs/heads/') && name !== ref) {
        state.local.push(name.slice(11))
        if (inUse === '1') state.occupied.push(name.slice(11))
      }
      if (name.startsWith('refs/remotes/')) state.remote.push(name.slice(13))
    }
    if (state.branch && !summaryOnly) state.local.unshift(state.branch)
    return state
  } catch (cause) {
    const err = /** @type {{stderr:string,code:string,killed:boolean}} */ (cause)
    if (err.killed || ['EACCES', 'EPERM'].includes(err.code) || /permission denied|operation not permitted/i.test(err.stderr)) {
      throw failure('无法访问项目，请在执行设备上确认文件夹读取权限后刷新')
    }
    throw failure('无法读取 Git 分支，请检查执行设备上的 Git 和项目目录')
  }
}

/** @param {string} dir
 * @param {{projectId:string, kind:string, name:string, expectedBranch:string|null, expectedHead:string|null, confirmed:boolean}} params
 * @param {()=>void} assertAvailable */
export async function switchBranch(dir, params, assertAvailable) {
  const { projectId, kind, name, expectedBranch, expectedHead, confirmed } = params
  if (confirmed !== true || typeof name !== 'string' || !name || name.startsWith('-') ||
      name.includes('\0') || name === 'HEAD' || name === '@' || !['local', 'remote', 'create'].includes(kind)) {
    throw failure('请选择有效分支并确认切换')
  }
  const current = await projectBranches(dir, projectId)
  if (!current.isGit) throw failure('所选项目不是 Git 仓库')
  if (expectedBranch !== current.branch || expectedHead !== current.head) {
    throw failure('当前分支或提交已变化，请刷新后重新选择')
  }
  const args = ['switch', '--no-guess', '--no-recurse-submodules', '--no-overwrite-ignore']
  let destination = name
  if (kind === 'local') {
    if (!current.local.includes(name)) throw failure('本地分支已变化，请刷新后重新选择')
    if (current.occupied.includes(name)) throw failure('该分支已在另一个工作树中使用')
    args.push('--', name)
  } else {
    if (kind === 'remote') {
      if (!current.remote.includes(name) || !name.includes('/')) throw failure('远程分支已变化，请刷新后重新选择')
      destination = name.slice(name.indexOf('/') + 1)
    }
    if (current.local.includes(destination)) throw failure('同名本地分支已存在，请直接选择本地分支')
    const valid = await git(dir, ['check-ref-format', '--branch', destination]).catch(() => null)
    if (valid !== destination || destination === '@') throw failure('分支名无效，请使用合法的 Git 分支名')
    args.push('-c', destination)
    if (kind === 'remote') args.push('--track', '--', `refs/remotes/${name}`)
  }
  assertAvailable()
  try {
    await git(dir, args)
  } catch (cause) {
    const err = /** @type {{stderr:string,code:string,killed:boolean}} */ (cause)
    // Never return Git stderr to a paired device. It can contain paths or URLs.
    if (/overwritten|would be removed|not uptodate/i.test(err.stderr)) {
      throw failure('切换会覆盖工作区文件，请先提交或贮藏改动，或移走冲突文件')
    }
    if (/already (checked out|used by worktree)/i.test(err.stderr)) throw failure('该分支已在另一个工作树中使用')
    throw failure('Git 未能完成切换，请刷新分支并检查工作区或正在进行的合并')
  }
  const result = await projectBranches(dir, projectId, true)
  if (result.branch !== destination) throw failure('工作区分支已变化，请刷新确认')
  return result
}

/** @param {string} dir @param {string[]} args */
async function command(dir, args) {
  try { return await git(checked(dir), args) }
  catch { throw failure('Git 操作失败，请检查仓库状态、分支和权限') }
}

/** @param {string} dir */
async function repository(dir) {
  if (!info(join(checked(dir), '.git'))) throw failure('请选择 Git 项目')
  const root = await command(dir, ['rev-parse', '--show-toplevel'])
  if (relative(dir, checked(root))) throw failure('项目目录与 Git 仓库不符')
  return checked(await command(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
}

/** @param {string} id */
function managedRoot(id) {
  if (!/^[\w-]{1,64}$/.test(segment(id))) throw failure('无效项目编号')
  return checked(join(hsocialHome(), 'worktrees', id))
}

/** @param {string} dir @param {string} name */
async function branchName(dir, name) {
  if (!publicText(name) || /^[-@]|^refs\/|^HEAD$|[\p{Cc}]/u.test(name) ||
      await command(dir, ['check-ref-format', '--branch', name]) !== name) throw failure('分支名无效')
  return name
}

/** @param {string} dir @param {string} projectId */
async function activeTrees(dir, projectId) {
  const common = await repository(dir)
  const base = managedRoot(projectId)
  const records = (await command(dir, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0')
  const trees = []
  for (const [i, record] of records.entries()) {
    const fields = record.split('\0')
    if (!fields[0].startsWith('worktree ') || fields.some(f => /^prunable\b/.test(f))) continue
    const path = checked(fields[0].slice(9))
    for (const part of path.split(sep)) publicText(part)
    if (!info(path)?.isDirectory() || relative(common, await repository(path))) continue
    const ref = fields.find(f => f.startsWith('branch refs/heads/'))
    const branch = ref ? publicText(ref.slice('branch refs/heads/'.length)) : null
    const head = fields.find(f => f.startsWith('HEAD '))?.slice(5) || null
    trees.push({ path, branch, head, isMain: i === 0, isManaged: inside(base, path) })
  }
  return trees
}

/** @param {string} dir @param {string} projectId @param {string} worktreePath */
async function treeFor(dir, projectId, worktreePath) {
  const path = checked(worktreePath)
  const tree = (await activeTrees(dir, projectId)).find(t => !relative(t.path, path))
  if (!tree) throw failure('工作树不属于该项目或已移除')
  return tree
}

/** @param {string} dir @param {string} projectId @param {string} worktreePath */
export async function resolveWorktree(dir, projectId, worktreePath) {
  return (await treeFor(dir, projectId, worktreePath)).path
}

/** @param {string} path */
async function dirty(path) {
  return !!(await command(path, ['status', '--porcelain=v1', '-z', '-uall', '--ignore-submodules=none']))
}

/** @param {string} dir @param {string} projectId */
export async function listWorktrees(dir, projectId) {
  if (!info(join(checked(dir), '.git'))) return { projectId, isGit: false, worktrees: [] }
  const trees = await activeTrees(dir, projectId)
  const worktrees = await Promise.all(trees.map(async t => ({ ...t, dirty: await dirty(t.path) })))
  return { projectId, isGit: true, worktrees }
}

/** @param {string} dir @param {{projectId:string, branch?:string,baseBranch?:string,sessionTitle?:string}} params */
export async function createWorktree(dir, { projectId, branch, baseBranch, sessionTitle = '' }) {
  await repository(dir)
  const base = managedRoot(projectId)
  await ensureLocal(base)
  const slug = (cleanText(sessionTitle || branch || 'session').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')
    .slice(0, 18).replace(/^-+|-+$/g, '') || 'session') + '-' + randomUUID().slice(0, 8)
  const path = checked(join(base, slug))
  if (info(path)) throw failure('工作树路径已存在')
  const name = await branchName(dir, branch ?? 'hsocial/' + slug)
  const start = baseBranch && baseBranch !== 'HEAD' ? await branchName(dir, baseBranch) : 'HEAD'
  await command(dir, ['worktree', 'add', '-b', name, path, start])
  const tree = await treeFor(dir, projectId, path)
  return { projectId, worktreePath: tree.path, branch: name, head: tree.head, baseBranch: start }
}

/** @param {boolean} confirmed */
function confirmAction(confirmed) {
  if (confirmed !== true) throw failure('请确认 Git 操作')
}

const caches = new Set(['node_modules', '.vite', '.turbo', '__pycache__', '.pytest_cache', '.mypy_cache', '.cache'])
const documentExt = /\.(?:md|pdf|docx|pptx|xlsx|csv|png|jpe?g|webp|svg|mp4|zip|txt|html|json)$/i

/** @param {string} path */
function ignoredDeliverable(path) {
  if (!path) return false
  if (documentExt.test(path)) return true
  const parts = path.split('/')
  const name = parts.pop()
  if (name === '.DS_Store' || name === 'Thumbs.db') return false
  return !parts.some((dir, i) => caches.has(dir) || (dir === '.next' && parts[i + 1] === 'cache'))
}

/** @param {string} dir @param {boolean} force @param {boolean} confirmDeliverablesLoss */
async function assertDisposable(dir, force, confirmDeliverablesLoss) {
  if (!force && await dirty(dir)) throw failure('工作树有未提交的改动')
  if (force && confirmDeliverablesLoss) return
  const [ignored, untracked] = await Promise.all([
    command(dir, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']),
    command(dir, ['ls-files', '--others', '--exclude-standard', '-z']),
  ])
  // Git separates ignored and ordinary untracked files. Every export is protected, even cache names.
  const exported = /(?:^|\/)exports\//i
  const files = [...new Set([
    ...ignored.split('\0').filter(path => exported.test(path) || ignoredDeliverable(path)),
    ...untracked.split('\0').filter(path => exported.test(path)),
  ])]
  if (!files.length) return
  const examples = files.slice(0, 8).map(path => cleanText(path).replace(/[\p{Cc}\p{Cf}]/gu, '?').slice(0, 180))
  const hint = force ? '如已备份并确定要丢弃这些文件，请明确设置 confirmDeliverablesLoss: true' : '请先备份或移走这些文件'
  throw failure('工作树有 ' + files.length + ' 个未跟踪或被 Git 忽略的文件，包括 ' + examples.join('、') + '。' + hint)
}

/** @typedef {{assertIdle?:(path:string)=>void, removed?:(path:string)=>void}} RemovalHooks */
/** @param {string} dir @param {{projectId:string,worktreePath:string,deleteBranch?:boolean,force?:boolean,confirmDeliverablesLoss?:boolean,confirmed:boolean}} params @param {RemovalHooks} [hooks] */
export async function removeWorktree(dir, { projectId, worktreePath, deleteBranch = false, force = false, confirmDeliverablesLoss, confirmed }, hooks = {}) {
  confirmAction(confirmed)
  const tree = await treeFor(dir, projectId, worktreePath)
  if (tree.isMain || !relative(dir, tree.path)) throw failure('不能移除主工作树或当前项目')
  const branch = deleteBranch === true && tree.branch ? await branchName(dir, tree.branch) : null
  await assertDisposable(tree.path, force === true, confirmDeliverablesLoss === true)
  hooks.assertIdle?.(tree.path)
  await command(dir, ['worktree', 'remove', ...(force === true ? ['--force'] : []), '--', checked(tree.path)])
  hooks.removed?.(tree.path)
  if (branch) {
    try { await command(dir, ['branch', force === true ? '-D' : '-d', '--', branch]) }
    catch { throw failure('工作树已移除，分支未删除，请检查分支合并状态') }
  }
  return { ok: true, removedPath: tree.path, deletedBranch: branch }
}

/** @param {string} dir @param {string} path */
export function gitRelativePath(dir, path) {
  if (typeof path !== 'string' || path.startsWith('-')) throw failure('无效文件路径')
  const parts = path.split(/[\\/]/).map(segment)
  if (parts.some(p => p.toLowerCase() === '.git')) throw failure('禁止访问 Git 元数据')
  const file = checked(resolve(dir, ...parts))
  if (!inside(dir, file)) throw failure('文件超出工作树范围')
  return parts.join('/')
}

/** @typedef {{paths?:string[],all?:boolean}} Files */
/** @param {string} dir @param {Files} params @param {boolean} stage */
async function updateIndex(dir, { paths = [], all = false }, stage) {
  await repository(dir)
  if (!Array.isArray(paths) || paths.length > 500 || (!paths.length && all !== true)) throw failure('请选择文件')
  const valid = paths.map(p => gitRelativePath(dir, p))
  // Mixed reset with a literal pathspec also works before the first commit.
  const args = stage ? ['add', '-A'] : ['reset', '-q']
  await command(dir, ['--literal-pathspecs', ...args, '--', ...(all === true ? ['.'] : valid)])
  return { ok: true }
}

/** @param {string} dir @param {Files} params */
export const stageFiles = (dir, params) => updateIndex(dir, params, true)
/** @param {string} dir @param {Files} params */
export const unstageFiles = (dir, params) => updateIndex(dir, params, false)

/** @typedef {{expectedHead?:string|null, expectedBranch?:string|null}} ExpectedRef */
/** @param {string} dir @param {ExpectedRef} expected */
async function checkRef(dir, { expectedHead, expectedBranch }) {
  if (expectedHead === undefined && expectedBranch === undefined) return
  const { branch, head } = await projectBranches(dir, '', true)
  if ((expectedHead !== undefined && expectedHead !== head) ||
      (expectedBranch !== undefined && expectedBranch !== branch)) {
    throw failure('当前分支或提交已变化，请刷新后再确认操作')
  }
}

/** @param {string} dir @param {ExpectedRef & {message:string,confirmed:boolean}} params */
export async function commitChanges(dir, { message, confirmed, ...expected }) {
  confirmAction(confirmed)
  await repository(dir)
  if (!publicText(message).trim() || message.includes('\0')) throw failure('请填写提交说明')
  await checkRef(dir, expected)
  await command(dir, ['commit', '-m', message])
  const sha = await command(dir, ['rev-parse', 'HEAD'])
  const branch = await command(dir, ['branch', '--show-current'])
  return { ok: true, sha, branch: publicText(branch) || null, summary: message.trim().split(/\r?\n/)[0] }
}

/** @param {string} dir @param {string} remote @param {string} branch @param {string} [base] */
async function compare(dir, remote, branch, base) {
  const url = await command(dir, ['remote', 'get-url', '--push', '--', remote]).catch(() => '')
  const match = /^(?:https:\/\/(?:[^/@\s]+@)?|(?:ssh:\/\/)?git@)(github\.com|gitlab\.com)[:/]([\w.-]+(?:\/[\w.-]+)+)$/i.exec(url)
  if (!match || match[2].split('/').some(s => s === '.' || s === '..')) return null
  if (cleanText(match[2]) !== match[2]) return null
  const root = 'https://' + match[1].toLowerCase() + '/' + match[2].replace(/\.git$/, '')
  const src = encodeURIComponent(branch)
  return match[1].toLowerCase() === 'github.com'
    ? root + '/compare/' + (base ? encodeURIComponent(base) + '...' : '') + src + '?expand=1'
    : root + '/-/merge_requests/new?merge_request[source_branch]=' + src +
      (base ? '&merge_request[target_branch]=' + encodeURIComponent(base) : '')
}

/** @param {string} dir @param {ExpectedRef & {setUpstream?:boolean,confirmed:boolean}} params */
export async function pushBranch(dir, { setUpstream = true, confirmed, ...expected }) {
  confirmAction(confirmed)
  await repository(dir)
  await checkRef(dir, expected)
  const branch = await branchName(dir, await command(dir, ['branch', '--show-current']))
  const remote = await command(dir, ['config', '--get', 'branch.' + branch + '.remote']).catch(() => 'origin')
  if (!/^[\w][\w.-]*$/.test(remote) || !(await command(dir, ['remote'])).split('\n').includes(remote)) throw failure('远端名称无效')
  publicText(remote)
  const upstream = await command(dir, ['rev-parse', '--abbrev-ref', '@{upstream}']).catch(() => '')
  // Explicit refspec prevents a configured wildcard/forced push or push.default=matching.
  await checkRef(dir, { ...expected, expectedBranch: branch })
  await command(dir, ['push', ...(setUpstream === true && !upstream ? ['-u'] : []), '--', remote,
    'refs/heads/' + branch + ':refs/heads/' + branch])
  return { ok: true, branch, remote, compareUrl: await compare(dir, remote, branch) }
}

/** @param {string} dir @param {ExpectedRef & {title:string,body?:string,baseBranch?:string,draft?:boolean,confirmed:boolean}} params */
export async function createPullRequest(dir, { title, body = '', baseBranch, draft = false, confirmed, ...expected }) {
  confirmAction(confirmed)
  await repository(dir)
  if (!publicText(title).trim() || publicText(body).includes('\0') || title.includes('\0')) throw failure('请检查 PR 标题和内容')
  await checkRef(dir, expected)
  const branch = await branchName(dir, await command(dir, ['branch', '--show-current']))
  if (baseBranch) await branchName(dir, baseBranch)
  const fallbackUrl = await compare(dir, 'origin', branch, baseBranch)
  const fallback = { ok: false, usedGh: false, url: null, fallbackUrl, message: 'GitHub CLI 不可用或创建失败，请手动创建合并请求' }
  const options = { cwd: dir, windowsHide: true, timeout: 45000, env: { ...projectGitEnv(), GH_PROMPT_DISABLED: '1' } }
  if (!fallbackUrl?.startsWith('https://github.com/')) return fallback
  try {
    await run('gh', ['auth', 'status', '--hostname', 'github.com'], options)
  } catch { return fallback }
  await checkRef(dir, { ...expected, expectedBranch: branch })
  try {
    const { stdout } = await run('gh', ['pr', 'create', '--repo', fallbackUrl.split('/compare/')[0], '--head', branch,
      '--title', title, '--body', body, ...(baseBranch ? ['--base', baseBranch] : []), ...(draft === true ? ['--draft'] : [])], options)
    const url = stdout.trim()
    if (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url)) return { ok: true, usedGh: true, url }
  } catch { /* Do not expose gh diagnostics or remote credentials. */ }
  return fallback
}


/** @param {string} dir @param {string} projectId @param {string} projectName */
export async function projectGitStatus(dir, projectId, projectName) {
  checked(join(dir, '.git'))
  const { isGit, branch, head } = await projectBranches(dir, projectId, true)
  const records = isGit ? (await command(dir, ['status', '--porcelain=v1', '-z', '-uall'])).split('\0') : []
  let totalChangedCount = 0
  const changedFiles = []
  for (let i = 0; i < records.length; i++) {
    const row = records[i]
    if (!row) continue
    const [x, y] = row
    const oldPath = /[RC]/.test(x + y) ? records[++i] : undefined
    if (++totalChangedCount > 200) continue
    // Keep literal pathspecs intact. Refuse to expose credential-bearing names.
    const path = publicText(row.slice(3))
    changedFiles.push({
      path, ...(oldPath ? { oldPath: publicText(oldPath) } : {}),
      code: (x + y).trim(), staged: x !== ' ' && x !== '?', unstaged: y !== ' ', untracked: x + y === '??',
    })
  }
  return { projectId, projectName, isGit, branch: branch && cleanText(branch), head, changedFiles,
    totalChangedCount, truncated: totalChangedCount > changedFiles.length }
}

const tree = ['projectId', 'worktreePath']
const approved = [...tree, 'confirmed', 'expectedBranch', 'expectedHead']
/** @template {Function} F
 * @param {F} handler @param {string[]} params
 * @param {{access?:'read'|'write', slowTimeout?:boolean, projectLevel?:boolean}} [options] */
function action(handler, params, { access = 'write', slowTimeout = false, projectLevel = false } = {}) {
  return Object.freeze({ handler, params, access, slowTimeout, projectLevel })
}

export const GIT_ACTIONS = Object.freeze({
  worktrees: action(/** @param {string} dir @param {{projectId:string}} p */ (dir, p) => listWorktrees(dir, p.projectId),
    ['projectId'], { access: 'read', projectLevel: true }),
  createWorktree: action(createWorktree, ['projectId', 'branch', 'baseBranch', 'sessionTitle'], { projectLevel: true }),
  removeWorktree: action(removeWorktree, [...tree, 'deleteBranch', 'force', 'confirmDeliverablesLoss', 'confirmed'], { projectLevel: true }),
  gitStage: action(stageFiles, [...tree, 'paths', 'all']),
  gitUnstage: action(unstageFiles, [...tree, 'paths', 'all']),
  gitCommit: action(commitChanges, [...approved, 'message']),
  gitPush: action(pushBranch, [...approved, 'setUpstream'], { slowTimeout: true }),
  gitCreatePr: action(createPullRequest, [...approved, 'title', 'body', 'baseBranch', 'draft'], { slowTimeout: true }),
})
