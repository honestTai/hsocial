/** @import { FileManager, FileStore, FileContext, Resolution, Scope, Target } from './file-types.mjs' */
/** @import { FileItem, Project } from './file-preview.mjs' */
/** @typedef {Awaited<ReturnType<typeof sessionScope>>} DeliveryScope */
import { lstat, realpath } from 'node:fs/promises'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { HsocialError, hsocialHome } from './core-io.mjs'
import { boundDirectory } from './sessions/worktrees.mjs'
import { checked, inside } from './safe-local.mjs'
import { classifyPreviewExtension, listPreviewableFiles, openFileInOs, pathKey, readItemPayload, uniquePreviewFiles } from './file-preview.mjs'
import { filePath, sessionPath, sessionReferences, slashes } from './session-file-refs.mjs'
export { sessionMentionsFile } from './session-file-refs.mjs'

const forbidden = (message = '只能预览本会话中 Agent 生成或提到的文件') => Object.assign(new Error(message), { code: 'FORBIDDEN' })
const TARGET_RE = /^(project-files|session-files)\/([\w-]{1,80})\/(.+)$/s
// Handing anything else to the OS could run it (scripts, installers, app bundles).
const OPENABLE_EXTS = new Set(['.doc', '.ppt', '.xls', '.key', '.pages', '.numbers', '.heic', '.tiff', '.tif', '.psd'])

/** @param {unknown} target */
export const isAgentFileTarget = (target) => TARGET_RE.test(String(target || ''))

// Existing clients also construct project-exports links directly from assistant text.
// Only an exact session reference can fill in for an unshared export root.
/** @param {Target} params @param {Project[]} projects */
export function sessionExportTarget({ target, sessionId, projectId }, projects) {
  const match = /^project-exports\/(prj_[\w-]+)\/(.+)$/.exec(target)
  if (!match || !sessionId || projects.some(p => p.id === match[1])) return null
  if (projectId != null && projectId !== match[1]) throw forbidden()
  return { target: `session-files/${sessionId}/exports/${match[2]}`, projectId: match[1] }
}

/** @param {{id:string, relPath:string, realPath:string, stat:import('node:fs').Stats, project?:Project|null}} file @returns {Promise<FileItem>} */
export async function toItem({ id, relPath, realPath, stat, project }) {
  const ext = extname(realPath).toLowerCase()
  const known = classifyPreviewExtension(realPath)
  return {
    id, relPath, realPath, ext, name: basename(realPath),
    kind: known?.kind || 'text', mime: known?.mime || 'text/plain',
    ...(known || OPENABLE_EXTS.has(ext) ? {} : { revealOnly: true }),
    ...(project && { projectId: project.id, projectName: project.name }),
    size: stat.size, mtimeMs: stat.mtimeMs, updatedAt: new Date(stat.mtimeMs).toISOString(),
  }
}

/** @param {FileStore} store @param {string} id */
function fileSession(store, id) {
  return store.getSessionForFileAccess ? store.getSessionForFileAccess(id) : store.getSession(id)
}

/** @param {FileManager} manager @param {FileStore} store @param {Scope} params */
async function fileScope(manager, store, { sessionId, worktreePath, projectId }, session = sessionId ? fileSession(store, sessionId) : null) {
  if (sessionId && session?.id !== sessionId) throw forbidden()
  if (session && projectId && projectId !== session.projectId) throw new Error('会话项目不符')
  const id = projectId || session?.projectId
  if (session?.worktreePath || session?.worktreeRemoved) {
    if (!id) throw forbidden()
    const dir = await boundDirectory(manager, session)
    if (worktreePath != null && relative(dir, checked(worktreePath))) throw new Error('会话工作树不符')
    return { id, dir }
  }
  if (worktreePath == null) return null
  if (!id) throw forbidden()
  if (session) throw new Error('会话未绑定工作树')
  return { id, dir: (await manager.gitDirectory(id, worktreePath)).dir }
}

/** @param {FileManager} manager @param {FileStore} store @param {Scope & {target?:string}} params */
export async function previewProjectsFor(manager, store, params) {
  const projects = manager.previewProjects ? manager.previewProjects(params.remote) : manager.projects
  const targetId = /^project-exports\/([\w-]+)\//.exec(params.target ?? '')?.[1]
  const scope = await fileScope(manager, store, { ...params, projectId: params.projectId || targetId })
  if (!scope) return projects
  const project = projects.find(p => p.id === scope.id)
  if (!project || (targetId && scope.id !== targetId)) throw new Error('项目未共享或与工作树不符')
  return [{ ...project, path: scope.dir, worktree: true }]
}

/** @param {FileManager} manager @param {FileStore} store @param {Scope} params */
async function sessionScope(manager, store, params) {
  const { sessionId } = params
  if (typeof sessionId !== 'string' || !/^[\w-]{1,80}$/.test(sessionId)) throw forbidden()
  const session = fileSession(store, sessionId)
  if (session?.id !== sessionId) throw forbidden()
  const tree = await fileScope(manager, store, params, session)
  const project = session.projectId ? manager.getProjectSync(session.projectId) : null
  if (session.projectId && (!project || (session.projectPath && pathKey(resolve(project.path)) !== pathKey(resolve(session.projectPath))))) throw forbidden()
  const base = tree?.dir || (project ? (await manager.resolveProjectDir(project.id))?.dir : join(hsocialHome(), 'workspace'))
  if (!base || (project && !tree && relative(project.path, base))) throw forbidden()
  const refs = sessionReferences(session, base, !params.remote && !params.download, project?.shareExports)
  return { sessionId, base, project: project && { ...project }, tree, refs }
}

// Pin identifiers and the validated checkout, never the mutable session or its evidence.
// Re-read the live grant to this exact file after I/O and for each download chunk.
/** @param {FileManager} manager @param {FileStore} store @param {DeliveryScope} scope @param {string} path */
function sessionAuthorization(manager, store, { sessionId, base, project, tree }, path) {
  const key = pathKey(path)
  return () => {
    const current = fileSession(store, sessionId)
    if (!current || current.id !== sessionId || current.worktreeRemoved || (current.projectId ?? null) !== (project?.id ?? null) ||
        (current.worktreePath || null) !== (tree?.dir || null)) return false
    const live = project && manager.getProjectSync(project.id)
    if (project && (!live || live.path !== project.path || manager.switchingProjects?.has(project.id) ||
        (current.projectPath && pathKey(resolve(current.projectPath)) !== pathKey(resolve(project.path))))) return false
    return sessionReferences(current, base, false, live?.shareExports).has(key)
  }
}

/** @param {string} path @param {DeliveryScope['tree']} tree @param {boolean} remote */
function checkLocation(path, tree, remote) {
  const home = hsocialHome()
  const managed = tree && inside(join(home, 'worktrees', tree.id), tree.dir) && inside(tree.dir, path)
  const publicRoot = [join(home, 'workspace'), join(home, 'exports')].find(dir => inside(dir, path))
  if (inside(home, path) && !managed && !publicRoot) throw forbidden('应用数据目录中的文件不支持预览')
  const parts = (managed ? relative(tree.dir, path) : publicRoot ? relative(publicRoot, path) : path).split(sep)
  if ((remote || tree) && parts.some(part => part.startsWith('.'))) throw forbidden('隐藏目录中的文件不支持远程预览')
  if (remote && /^(?:(?:credentials?|secrets?|cookies?|auth|private[_-]?key)(?:\..*)?|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx|kdbx))$/i.test(basename(path))) throw forbidden()
  if (tree && !inside(tree.dir, path) && !publicRoot) throw new Error('文件不在会话工作树内')
}

/** @param {DeliveryScope} scope @param {string|null|undefined} path @param {boolean} remote */
async function sessionItem(scope, path, remote, requireEvidence = remote) {
  const { refs, base, project, sessionId, tree } = scope
  if (requireEvidence && path) {
    const reference = refs.get(pathKey(path))
    if (!reference) { checkLocation(path, tree, remote); throw forbidden() }
    path = reference
  }
  if (!path) throw forbidden()
  checkLocation(path, tree, remote)
  const stat = await lstat(checked(path)).catch(() => null)
  if (!stat?.isFile() || stat.nlink !== 1) throw new HsocialError('USAGE', '文件不存在或已被移除')
  const realPath = await realpath(path)
  if (pathKey(realPath) !== pathKey(path)) throw forbidden()
  const rel = sessionPath(base, realPath)
  const id = `session-files/${sessionId}/${rel}`
  return toItem({ id, relPath: rel, realPath, stat, project })
}

/** @param {FileManager} manager @param {FileStore} store @param {Scope & {forceRefresh?:boolean}} params */
export async function listSessionFiles(manager, store, params) {
  const { remote, sessionId, forceRefresh } = params
  const scope = sessionId != null ? await sessionScope(manager, store, params) : null
  const projectId = scope ? scope.project?.id ?? null : params.projectId
  // An unshared worktree has no shared root. Its individual deliveries are still eligible.
  let projects
  if (scope?.tree) {
    if (!scope.project) throw forbidden()
    projects = remote && scope.project.shareExports !== true ? [] : [{ ...scope.project, path: scope.base, worktree: true }]
  } else projects = await previewProjectsFor(manager, store, params)
  const items = [...await listPreviewableFiles({ projects, scope: projectId, forceRefresh: Boolean(forceRefresh) })]
  if (scope) {
    for (const path of scope.refs.values()) {
      if (!classifyPreviewExtension(path)) continue
      try {
        const item = await sessionItem(scope, path, true)
        items.push({ ...item, relPath: item.id })
      } catch { /* A missing or unsafe reference cannot hide the other deliveries. */ }
    }
  }
  return { files: uniquePreviewFiles(items).map(({ realPath, mtimeMs, ...pub }) => pub) }
}

/** @param {string} target @param {FileContext} context @returns {Promise<Resolution>} */
export async function resolveAgentFile(target, { manager, store, remote = false, sessionId, worktreePath, projectId, _grant, download = false }) {
  const [, root, id, given] = TARGET_RE.exec(String(target || '')) || []
  if (!root || slashes(given).split('/').includes('..') || given.includes('\0')) throw new HsocialError('USAGE', '预览目标无效')
  if (root === 'project-files') {
    if (projectId != null && projectId !== id) throw new Error('文件所属项目不符')
    // Restricted peers must supply the exact project-relative path. Never run the
    // repository-wide basename fallback or disclose ambiguous matches to them.
    if (remote && _grant !== 'full') {
      if (!sessionId || /^(?:[a-z]:|\/|~\/)/i.test(slashes(given))) throw forbidden()
      const scope = await sessionScope(manager, store, { sessionId, worktreePath, projectId: id, remote })
      const path = filePath(given, scope.base)
      if (!path || !inside(scope.base, path)) throw forbidden()
      const item = await sessionItem(scope, path, true)
      return { item, candidates: [], authorized: sessionAuthorization(manager, store, scope, item.realPath) }
    }
    const scope = await fileScope(manager, store, { sessionId, worktreePath, projectId: id })
    const { project, relPaths, targetReal, lstatInfo } = await manager.resolveProjectFile(id, given, scope?.dir)
    if (remote) {
      checkLocation(targetReal, scope, true)
      if (relPaths.some(rel => slashes(rel).split('/').some(part => part.startsWith('.')))) throw forbidden()
    }
    /** @param {string} rel */
    const canonical = rel => `project-files/${project.id}/${rel}`
    const item = await toItem({ id: canonical(relPaths[0]), relPath: relPaths[0], realPath: targetReal, stat: lstatInfo, project })
    // A full-access preview may be arbitrary source. Only a verified delivery gets
    // a session download handle, including when the incoming link used project-files.
    let authorized
    if (remote && sessionId) {
      const delivery = await sessionScope(manager, store, { sessionId, worktreePath, projectId: id, remote })
      if (delivery.refs.has(pathKey(targetReal))) {
        item.id = `session-files/${sessionId}/${sessionPath(delivery.base, targetReal)}`
        authorized = sessionAuthorization(manager, store, delivery, targetReal)
      }
    }
    return { item, authorized, candidates: relPaths.map(rel => ({ relPath: canonical(rel) })) }
  }
  if (sessionId != null && sessionId !== id) throw new Error('会话不符')
  const scope = await sessionScope(manager, store, { sessionId: id, worktreePath, projectId, remote, download })
  const path = given.startsWith('@external/')
    ? [...scope.refs.values()].find(file => sessionPath(scope.base, file) === given)
    : filePath(scope.project ? given : given.replace(/^workspace\//, ''), scope.base)
  const localRoot = path && (scope.tree || !scope.project) && inside(scope.base, path)
  const item = await sessionItem(scope, path, remote || download, remote || download || !localRoot)
  const authorized = remote || download ? sessionAuthorization(manager, store, scope, item.realPath) : undefined
  return { item, authorized, candidates: [] }
}

// The two hosts use the same callbacks. Transfer requests supply identifiers only.
/** @param {()=>FileManager} getManager @param {FileStore} store */
export function sessionFileServices(getManager, store) {
  return {
    /** @param {boolean} remote */
    previewProjects: remote => getManager().previewProjects(remote),
    /** @param {Target} params */
    scopedProjects: params => previewProjectsFor(getManager(), store, params),
    /** @param {Target} params */
    sessionExport: params => resolveAgentFile(params.target, { ...params, manager: getManager(), store, download: true }),
    /** @param {string} id @param {string} [sessionId] */
    async isSessionAttachment(id, sessionId) {
      // Older preview clients send only a transfer id. Resolve actual posted
      // attachments, never queued prompts, text mentions or a mismatched session.
      if (sessionId == null && store.referencedAttachmentIds) {
        return (await store.referencedAttachmentIds(new Set([id]), { postedOnly: true })).has(id)
      }
      if (typeof sessionId !== 'string' || !/^[\w-]{1,80}$/.test(sessionId)) return false
      const session = fileSession(store, sessionId)
      return session?.id === sessionId && session.entries?.some(entry => entry?.kind === 'user' &&
        Array.isArray(entry.attachments) && entry.attachments.some(file => file?.id === id)) === true
    },
  }
}

/** @param {Target & {known?:string, original?:boolean, stream?:boolean}} params @param {FileContext} context */
export async function readAgentFile(params, context) {
  const projectId = params.projectId ?? context.projectId
  const { item, candidates, authorized } = await resolveAgentFile(params.target, {
    ...context, projectId,
    sessionId: params.sessionId ?? context.sessionId, worktreePath: params.worktreePath ?? context.worktreePath,
  })
  if (projectId != null && item.projectId != null && item.projectId !== projectId) throw new Error('文件所属项目不符')
  try {
    // The panel polls the open file. Even an unchanged response discloses existence.
    if (params.known && params.known === `${new Date(item.mtimeMs).toISOString()}:${item.size}`) return { unchanged: true }
    const original = params.original === true
    const stream = params.stream === true && !context.remote
    const mediaUrl = stream ? context.mediaUrl : undefined
    return await readItemPayload(item, candidates, { original, stream, mediaUrl, remote: context.remote })
  } finally {
    // Supersede even a too_large error carrying a download target on revocation.
    if (authorized && !authorized()) throw forbidden()
  }
}

/** @param {string} target @param {boolean} reveal @param {FileContext} context */
export async function openAgentFile(target, reveal, context) {
  const { item } = await resolveAgentFile(target, context)
  if (!reveal && item.revealOnly) throw new HsocialError('USAGE', '此类文件只能在文件夹中定位，不直接打开')
  return openFileInOs(item, reveal)
}
