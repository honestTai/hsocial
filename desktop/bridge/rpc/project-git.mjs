// @ts-check
import { paired } from './registry.mjs'
import { GIT_ACTIONS } from '../project-git.mjs'

/** @typedef {{workbenchManager:{gitAction:(action:string,params:object)=>Promise<unknown>}}} Context */
export const projectGitRpc = {
  id: 'project-git',
  methods: Object.fromEntries(Object.entries(GIT_ACTIONS).map(([action, spec]) => [
    'projects.' + action,
    paired(spec.access, /** @param {object} params @param {Context} context */ (params, context) =>
      context.workbenchManager.gitAction(action, params)),
  ])),
}
