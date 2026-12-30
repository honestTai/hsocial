// @ts-check
import { isAbsolute } from 'node:path'
import { cleanText } from '../secret-guard.mjs'

/** @param {{importedExternalId?:string, projectId?:string, worktreePath?:string, worktreeBranch?:string, worktreeRemoved?:boolean}} s */
export function sessionMetadata(s) {
  const fields = {}
  if (typeof s.importedExternalId === 'string' && /^[a-z][a-z0-9-]{0,48}:[a-f0-9]{32}$/.test(s.importedExternalId)) {
    fields.importedExternalId = s.importedExternalId
  }
  if (s.projectId && typeof s.worktreePath === 'string' && isAbsolute(s.worktreePath) &&
      !/[\p{Cc}]/u.test(s.worktreePath) && !s.worktreePath.split(/[\\/]/).includes('..') &&
      typeof s.worktreeBranch === 'string' && !/[\p{Cc}]/u.test(s.worktreeBranch)) {
    if (s.worktreeRemoved === true) fields.worktreeRemoved = true
    fields.worktreePath = s.worktreePath
    fields.worktreeBranch = cleanText(s.worktreeBranch)
  }
  return fields
}
