import { join, dirname } from 'node:path'
import { lstatSync } from 'node:fs'
import { withFileTransaction, writeFileAtomic } from '../../../dist/core/fsutil.js'
import { ensureSecurePrivateDir, readPrivateJsonStrict } from '../mobile-link.mjs'

import { fail } from './policy.mjs'
export { fail, normalizeScope, policyFor, legacyScope, allows } from './policy.mjs'

function safeTarget(file) {
  const dir = lstatSync(dirname(file))
  if (!dir.isDirectory()) return false
  const target = lstatSync(file, { throwIfNoEntry: false })
  return !target || (target.isFile() && target.nlink === 1)
}
export async function writePrivateJson(file, value) {
  if (!safeTarget(file)) throw fail('拒绝链接或无效的 MCP 文件', 'UNSAFE_PATH')
  await writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n', { shouldPublish: () => safeTarget(file) })
}
export async function writeSessionConfig(file, value) {
  if (!safeTarget(file)) throw fail('无效的会话目录')
  await ensureSecurePrivateDir(dirname(file))
  await withFileTransaction(file + '.lock', () => writePrivateJson(file, value))
}
export function rememberSources(policies, record) {
  policies.anchors[record.id] = record.key
  policies.sourceIds[record.id] = record.sources.map(s => s.id)
}
export class McpPolicyStore {
  constructor(homeDir) {
    this.home = homeDir
    this.dir = join(homeDir, 'mcp')
    this.lock = join(this.dir, '.lock')
  }
  async read() {
    const home = lstatSync(this.home, { throwIfNoEntry: false })
    if (home && !home.isDirectory()) throw fail('拒绝链接或无效的工作台目录', 'UNSAFE_PATH')
    const read = name => readPrivateJsonStrict(join(this.dir, name + '.json'), { requireObject: true })
    const policies = await read('policies') || { revision: 0, entries: {}, anchors: {} }
    policies.sourceIds ??= {}
    const managed = await read('managed') || {}
    const migration = await read('migration') || { version: 0, legacyIds: {}, pending: [] }
    return { policies, managed, migration }
  }
  async edit(fn) {
    await ensureSecurePrivateDir(this.home)
    await ensureSecurePrivateDir(this.dir)
    return withFileTransaction(this.lock, async () => {
      const state = await this.read()
      const before = Object.fromEntries(Object.entries(state).map(([k,v]) => [k, JSON.stringify(v)]))
      const result = await fn(state)
      const changed = key => before[key] !== JSON.stringify(state[key])
      if (Object.keys(state).some(changed)) {
        state.policies.revision++
        // Restrictions precede activation. The migration marker is the last commit,
        // so an interrupted migration can replay deterministic IDs safely.
        for (const key of ['policies','managed','migration']) if (changed(key)) await writePrivateJson(join(this.dir, key + '.json'), state[key])
      }
      return result
    })
  }
}
