// @ts-check
import { relative } from 'node:path'

/**
 * @typedef {{id:string, projectId?:string, projectPath?:string, worktreePath?:string,
 *   worktreeBranch?:string, worktreeRemoved?:boolean}} Session
 * @typedef {{gitDirectory:(id:string,path:string)=>Promise<{dir:string, project:{path:string}}>,
 *   resolveProjectDir:(id:string)=>Promise<{dir:string}|null>,
 *   getProjectSync?:(id:string)=>{id:string,name:string,path:string}|null,
 *   switchingProjects:Set<string>, gitAction:(name:string,params:object)=>Promise<{worktreePath:string,branch:string}>}} Manager
 * @typedef {{getSession:(id:string)=>Session|undefined, listSessions:()=>Session[],
 *   upsertSession:(s:Session,opts?:object)=>void}} Store
 */

/** @param {Manager} manager @param {Session} session */
export async function boundDirectory(manager, session) {
  const { projectId, worktreePath, projectPath } = session
  if (!projectId || !worktreePath || session.worktreeRemoved) throw new Error('会话工作树已移除，请重新选择项目')
  const { dir, project } = await manager.gitDirectory(projectId, worktreePath)
  if ((projectPath && relative(project.path, projectPath)) || session.worktreeRemoved ||
      manager.switchingProjects?.has(projectId)) throw new Error('项目或工作树已变化，请刷新')
  return dir
}

/** @param {Manager} manager @param {Session} session @param {Session|undefined} parent
 * @param {boolean} fresh @param {string|undefined} branch @param {string} sessionTitle */
export async function bindWorktree(manager, session, parent, fresh, branch, sessionTitle) {
  const { projectId } = session
  if (!projectId) throw new Error('请选择 Git 项目')
  if (fresh) {
    const tree = await manager.gitAction('createWorktree', { projectId, branch, sessionTitle })
    session.worktreePath = tree.worktreePath
    session.worktreeBranch = tree.branch
  } else if (parent?.projectId === projectId) {
    session.worktreePath = await boundDirectory(manager, parent)
    session.worktreeBranch = parent.worktreeBranch
  }
}

/** @param {{store:Store,activeRuns:Map<string,unknown>,_emitSessionNow:(s:Session,running:boolean)=>void}} host */
export function removalHooks(host) {
  const { store } = host
  return {
    /** @param {string} path */
    assertIdle(path) {
      for (const id of host.activeRuns.keys()) {
        const bound = store.getSession(id)?.worktreePath
        if (bound && !relative(bound, path)) throw new Error('工作树有正在运行的任务，请先停止任务')
      }
    },
    /** @param {string} path */
    removed(path) {
      for (const summary of store.listSessions()) {
        if (!summary.worktreePath || relative(summary.worktreePath, path)) continue
        const session = store.getSession(summary.id)
        if (!session) continue
        session.worktreeRemoved = true
        store.upsertSession(session, { touchUpdatedAt: false })
        host._emitSessionNow(session, false)
      }
    },
  }
}

/** @param {Manager} manager @param {Session} session @param {string} fallback
 * @param {(message:string, options:{code:string})=>Error} publicError */
export async function sessionDirectory(manager, session, fallback, publicError) {
  if (!session?.projectId) return fallback
  const resolved = await manager?.resolveProjectDir?.(session.projectId).catch(err => {
    if (err?.code === 'PROJECT_ACCESS') {
      throw publicError('请在执行设备的「系统设置 → 隐私与安全性 → 文件与文件夹」中允许工作台访问项目文件夹', { code: 'PROJECT_ACCESS' })
    }
    return null
  })
  if (!resolved?.dir || (session.projectPath && resolved.dir !== session.projectPath)) {
    throw new Error('会话绑定的项目目录不可用，已停止执行，请检查项目')
  }
  return session.worktreePath || session.worktreeRemoved ? boundDirectory(manager, session) : resolved.dir
}

/** @param {Manager} manager @param {unknown} projectId */
export function sessionProject(manager, projectId) {
  const id = typeof projectId === 'string' ? projectId.trim().slice(0, 64) : ''
  return id ? manager?.getProjectSync?.(id) : null
}

/** @param {Session & {projectName?:string, remoteSessionId?:string|null, sentPreamble?:boolean}} session
 * @param {ReturnType<typeof sessionProject>} project */
export function resetSessionProject(session, project) {
  delete session.worktreePath
  delete session.worktreeBranch
  delete session.worktreeRemoved
  if (project) {
    session.projectId = project.id
    session.projectName = project.name
    session.projectPath = project.path
  } else {
    delete session.projectId
    delete session.projectName
    delete session.projectPath
  }
  session.remoteSessionId = null
  session.sentPreamble = false
}

/** Normal session creation stays synchronous when there is no checkout to validate.
 * @template {Session & {title:string, parentSessionId?:string|null}} T
 * @param {{store:Store,workbenchManager:Manager,_emitSessionNow:(s:T,running:boolean)=>void}} host
 * @param {T} session @param {boolean} fresh @param {string|undefined} branch */
export function saveBoundSession(host, session, fresh, branch) {
  const save = () => {
    host.store.upsertSession(session)
    host._emitSessionNow(session, false)
    return session
  }
  const parent = session.parentSessionId ? host.store.getSession(session.parentSessionId) : undefined
  if (fresh !== true && !(parent?.worktreePath && parent.projectId === session.projectId)) return save()
  return bindWorktree(host.workbenchManager, session, parent, fresh === true, branch, session.title).then(save)
}

/** @param {{store:Store,activeRuns:Map<string,unknown>,
 * deviceGrantValidator?:(id:string)=>{valid:boolean,epoch:number,grant:string}|undefined}} host
 * @param {{projectId:string,sourceDeviceId?:string,sourceGrantEpoch?:number}} params */
export function assertBranchSwitchAllowed(host, params) {
  if (params.sourceDeviceId) {
    const live = host.deviceGrantValidator?.(params.sourceDeviceId)
    if (!live?.valid || live.epoch !== params.sourceGrantEpoch || !['full', 'confirm_writes'].includes(live.grant)) {
      throw new Error('设备授权已变化，请重新连接')
    }
  }
  for (const sessionId of host.activeRuns.keys()) {
    if (host.store.getSession(sessionId)?.projectId === params.projectId) {
      throw new Error('项目有正在运行的任务，请等任务结束后再切换分支')
    }
  }
}
