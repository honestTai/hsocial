// @ts-check
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { discover } from './importers/shared.mjs'
import { defaultRegistry } from './importers/registry.mjs'

/** @typedef {{id:string, importedExternalId?:string}} Summary
 * @typedef {{listSessions:()=>Summary[],importSessions:(rows:object[], skips:{capacity:number,duplicate:number})=>Promise<string[]>}} Store
 * @typedef {{id:string,name:string,path:string}} Project
 * @typedef {{store:Store, home?:string, appData?:string, workbenchManager?:{projects:Project[]},registry?:ReturnType<typeof defaultRegistry>}} Options
 */

export class SessionImporter {
  /** @param {Options} options */
  constructor({ store, home = homedir(), appData, workbenchManager, registry = defaultRegistry() }) {
    this.store = store
    this.manager = workbenchManager
    const roaming = appData || (home === homedir() && process.env.APPDATA) || join(home, 'AppData', 'Roaming')
    this.registry = registry
    this.roots = { home, roaming }
  }

  /** @param {string[]} [sources] */
  async *discover(sources) {
    const seen = new Set()
    for (const adapter of this.registry.list()) {
      if (sources && !sources.includes(adapter.id) && !sources.includes(adapter.countKey)) continue
      for await (const item of discover(adapter, this.roots)) {
        if (seen.has(item.preview.externalId)) continue
        seen.add(item.preview.externalId)
        yield { ...item, countKey: adapter.countKey }
      }
    }
  }

  /** @param {{sources?:string[]}} [params] */
  async scanExternal({ sources } = {}) {
    const imported = new Set(this.store.listSessions().map(s => s.importedExternalId))
    const counts = Object.fromEntries(this.registry.list().map(a => [a.countKey, 0]))
    const sessions = []
    for await (const { preview, countKey } of this.discover(sources)) {
      counts[countKey]++
      sessions.push({ ...preview, alreadyImported: imported.has(preview.externalId) })
    }
    sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { scannedAt: new Date().toISOString(), counts, sessions }
  }

  /** @param {{externalIds:string[]}} params */
  async importExternal({ externalIds }) {
    if (!Array.isArray(externalIds) || externalIds.some(v => typeof v !== 'string')) throw new Error('请选择需要导入的会话')
    const pending = new Set(externalIds)
    for (const row of this.store.listSessions()) if (row.importedExternalId) pending.delete(row.importedExternalId)
    const skippedReasons = { duplicate: externalIds.length - pending.size, capacity: 0, missing: 0 }
    const selected = []
    const sources = [...new Set([...pending].map(id => id.split(':')[0]))]
    for await (const { preview: p, turns, id, createdAt } of this.discover(sources)) {
      if (!pending.delete(p.externalId)) continue
      const project = this.manager?.projects.find(project => project.path === p.projectPath)
      selected.push({
        id, title: p.title, agentId: p.agentId, modelId: p.modelId || '', importedExternalId: p.externalId,
        ...(project && { projectId: project.id, projectPath: project.path, projectName: project.name }),
        permissionMode: 'readonly', remoteSessionId: null, sentPreamble: false, queuedPrompts: [],
        createdAt, updatedAt: p.updatedAt,
        entries: turns.map(turn => ({ ...turn, id: randomUUID() })),
      })
      if (!pending.size) break
    }
    skippedReasons.missing = pending.size
    const importedSessionIds = selected.length ? await this.store.importSessions(selected, skippedReasons) : []
    return { skippedReasons, importedCount: importedSessionIds.length, skippedCount: externalIds.length - importedSessionIds.length,
      importedSessionIds, sessions: this.store.listSessions() }
  }
}
