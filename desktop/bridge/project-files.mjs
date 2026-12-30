/** @typedef {{gitDirectory:(id:string,path?:string)=>Promise<{dir:string,project:{id:string,name:string,path:string}}|null>}} Manager */
import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { projectGitEnv } from './project-git.mjs'
import { checked, inside } from './safe-local.mjs'

const execFileAsync = promisify(execFile)

/** @param {Manager} manager @param {string} projectId @param {string} relPath @param {string} [worktreePath] */
export async function resolveProjectPath(manager, projectId, relPath, worktreePath) {
  const resolvedProj = await manager.gitDirectory(projectId, worktreePath)
  if (!resolvedProj) throw Object.assign(new Error('未找到有效的已注册项目目录'), { code: 'NOT_FOUND' })
  const rootReal = await realpath(resolvedProj.dir)
  const cleanRel = String(relPath || '').replace(/\\/g, '/')
  if (/^(?:\/|[a-z]:)/i.test(cleanRel) || cleanRel.includes('\0') || cleanRel.split('/').includes('..')) {
    throw Object.assign(new Error('非法相对路径'), { code: 'USAGE' })
  }
  const targetAbs = cleanRel ? resolve(rootReal, cleanRel) : rootReal
  if (targetAbs !== rootReal && !inside(rootReal, targetAbs)) {
    throw Object.assign(new Error('禁止访问项目目录之外的路径'), { code: 'USAGE' })
  }
  const lst = await lstat(targetAbs).catch(() => null)
  if (!lst) throw Object.assign(new Error('目标路径不存在'), { code: 'NOT_FOUND' })
  if (lst.isSymbolicLink()) throw Object.assign(new Error('安全限制：不支持直接读取符号链接'), { code: 'USAGE' })
  const targetReal = await realpath(checked(targetAbs))
  if (targetReal !== rootReal && !inside(rootReal, targetReal)) {
    throw Object.assign(new Error('禁止访问项目目录之外的路径'), { code: 'USAGE' })
  }
  return { project: resolvedProj.project, rootReal, targetReal, lstatInfo: lst }
}

/** Agents often cite a file by its last path segments: look those up when the path itself doesn't exist. */
/** @param {Manager} manager @param {string} projectId @param {string} relPath @param {string} [worktreePath] */
export async function lookupProjectFile(manager, projectId, relPath, worktreePath) {
  if (!relPath) throw Object.assign(new Error('请指定文件路径'), { code: 'USAGE' })
  let relPaths = [String(relPath).replace(/\\/g, '/').replace(/^\.\//, '')]
  const locate = () => resolveProjectPath(manager, projectId, relPaths[0], worktreePath)
  const found = await locate().catch(async (err) => {
    const dir = err.code === 'NOT_FOUND' && (await manager.gitDirectory(projectId, worktreePath))?.dir
    if (!dir) throw err
    const { stdout } = await execFileAsync('git', ['--no-optional-locks', '-C', dir, 'ls-files', '-z', '-co', '--exclude-standard'],
      { env: projectGitEnv(), timeout: 5000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }).catch(() => ({ stdout: '' }))
    const matches = [...new Set(stdout.split('\0'))].filter((path) => path.endsWith(`/${relPaths[0]}`)).slice(0, 12)
    if (!matches.length) throw err
    relPaths = matches
    return locate()
  })
  if (!found.lstatInfo.isFile()) throw Object.assign(new Error('目标路径不是普通文件'), { code: 'USAGE' })
  return { ...found, relPaths }
}
