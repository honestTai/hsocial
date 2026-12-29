import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fail } from './policy.mjs'

export const filesystemId = 'io.github.modelcontextprotocol/filesystem'
const inside = (base, path) => {
  const part = relative(base, path)
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`)
}

export function allowedDirectory(path, { homeDir, agentHome } = {}) {
  const invalid = fail('请选择真实存在的绝对目录，不能选择根目录、用户主目录、工作台私有目录或链接')
  if (typeof path !== 'string' || !isAbsolute(path) || /\$\{|^[/\\]{2}|(?:^|[/\\])\.\.(?:[/\\]|$)/.test(path)) throw invalid
  if (process.platform === 'win32' && !/^[a-z]:[/\\]/i.test(path)) throw invalid
  try {
    const absolute = process.platform === 'darwin' ? resolve(path).replace(/^\/(var|tmp)(?=\/|$)/, '/private/$1') : resolve(path)
    for (let dir = absolute; dirname(dir) !== dir; dir = dirname(dir)) {
      const stat = lstatSync(dir)
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw invalid
    }
    const actual = realpathSync.native(absolute)
    if (dirname(actual) === actual || relative(absolute, actual) || /(^|[/\\])\.hsocial([/\\]|$)/i.test(actual)) throw invalid
    for (const home of [homedir(), agentHome].filter(Boolean)) {
      if (inside(actual, home) || inside(join(home, '.hsocial'), actual)) throw invalid
    }
    if (homeDir && (inside(homeDir, actual) || inside(actual, homeDir))) throw invalid
    return actual
  } catch { throw invalid }
}
