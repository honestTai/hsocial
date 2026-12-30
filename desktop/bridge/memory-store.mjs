import { clean, MAX_ITEMS, MAX_TEXT, mergeMemory, sensitive, snapshot } from './sync/memory-merge.mjs'
import { compact } from './sync/memory-history.mjs'
import { nextTime } from './sync/values.mjs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { withFileTransaction, writeFileAtomic } from './core-io.mjs'
import { checked, ensureLocal, info, readLocal } from './safe-local.mjs'
import { hsocialHome } from '../../dist/core/paths.js'

// What every agent on this computer knows about the user. One list, shared by all of them, so a
// preference told to one agent does not have to be repeated to the next. Projects stay local.
const MAX_PROMPT = 5000
const fail = (message) => { throw Object.assign(new Error(message), { code: 'MEMORY' }) }

export class MemoryStore {
  constructor({ dir = join(hsocialHome(), 'memory'), onChange = () => {}, hostId = 'local' } = {}) {
    Object.assign(this, { dir, onChange, hostId, file: join(dir, 'memory.json'), enabled: true, items: [], tombstones: [] })
  }

  async init() {
    try { this._take(await this._read()) } catch { /* unreadable: starts empty, and saving reports the problem */ }
    return this
  }

  async _read() {
    const text = info(this.file) && (await readLocal(this.file, 8 * 1024 * 1024)).toString('utf8')
    const data = text ? JSON.parse(text) : {}
    return compact({
      enabled: data.enabled !== false,
      ...(data.tombstoneFloorAt && { tombstoneFloorAt: data.tombstoneFloorAt }),
      ...(data.retired && { retired: data.retired }),
      items: (Array.isArray(data.items) ? data.items : []).filter((x) => x?.id && typeof x.text === 'string').slice(0, MAX_ITEMS),
    }, Array.isArray(data.tombstones) ? data.tombstones : [])
  }

  _take({ enabled, items, tombstones }) { Object.assign(this, { enabled, items, tombstones }) }

  async _tx(work, source = 'local', check = () => {}) {
    await ensureLocal(this.dir)
    return withFileTransaction(checked(join(this.dir, '.lock')), async () => {
      const next = await this._read()
      const before = JSON.stringify(next)
      const result = work(next)
      const changed = before !== JSON.stringify(next)
      const json = changed && JSON.stringify({ v: 1, ...next }, null, 2) + '\n'
      if (json && Buffer.byteLength(json) > 8 * 1024 * 1024) fail('记忆文件过大，请检查存储空间')
      if (json) await writeFileAtomic(checked(this.file), json, {
        shouldPublish: () => { check(); return !!checked(this.file) },
      })
      this._take(next)
      if (changed) this.onChange(this.list(), { source })
      return source === 'sync' ? { ...result, changed } : this.list()
    })
  }

  list() { return { enabled: this.enabled, items: this.items.map((x) => ({ ...x })) } }

  save({ id = null, text, projectId = null, agentId = null } = {}) {
    const value = clean(text)
    if (!value) fail('请写下要记住的内容')
    if (value.length > MAX_TEXT) fail(`一条记忆最多 ${MAX_TEXT} 字，请写得简短一些`)
    if (sensitive(value, String(text))) fail('这里面像是有密钥或密码，不能存进记忆')
    return this._tx((data) => {
      const old = id ? data.items.find((x) => x.id === id) ?? fail('这条记忆已经被删除') : data.items.find((x) => x.text === value && (x.projectId || null) === (projectId || null))
      const key = old?.id ?? randomUUID().slice(0, 8)
      const at = nextTime(old?.updatedAt ?? old?.at)
      const patch = { text: value, at, updatedAt: at, originHostId: this.hostId }
      if ((old ? old.projectId : projectId) == null) data.tombstones = data.tombstones.filter(t => t.id !== key)
      if (old) { Object.assign(old, patch); return }
      if (data.items.length >= MAX_ITEMS) fail(`最多 ${MAX_ITEMS} 条记忆，请先删掉不用的`)
      data.items.unshift({ id: key, ...patch, projectId: projectId || null, agentId: agentId || null })
    })
  }

  remove(id) {
    return this._tx(data => {
      const old = data.items.find(x => x.id === id)
      if (old?.projectId === null) compact(data, [
        { id, deletedAt: nextTime(old.updatedAt ?? old.at), originHostId: this.hostId },
        ...data.tombstones.filter(t => t.id !== id),
      ])
      data.items = data.items.filter(x => x.id !== id)
    })
  }

  async syncSnapshot(ids) { return snapshot(await this._read(), this.hostId, ids) }

  applySyncSnapshot(remoteItems, remoteTombstones, { remoteHostId, check = () => {}, history }) {
    if (!Array.isArray(remoteItems) || remoteItems.length > MAX_ITEMS ||
        !Array.isArray(remoteTombstones) || remoteTombstones.length > 400) fail('记忆快照无效')
    return this._tx(data => {
      check()
      return mergeMemory(data, remoteItems, remoteTombstones, this.hostId, remoteHostId, history)
    }, 'sync', check)
  }

  enable(on) { return this._tx((data) => { data.enabled = on === true }) }

  /** The part a new session starts with: what is always true first, then what belongs to its project. */
  forPrompt(projectId = null) {
    if (!this.enabled) return ''
    let left = MAX_PROMPT
    const lines = []
    for (const x of [...this.items.filter((x) => !x.projectId), ...this.items.filter((x) => projectId && x.projectId === projectId)]) {
      if ((left -= x.text.length + 14) < 0) break
      lines.push(`- [${x.id}] ${x.text}`)
    }
    return lines.join('\n')
  }
}

const RPC = {
  'memory.list': (s) => s.list(),
  'memory.save': (s, p) => s.save({ id: p.id ? String(p.id) : null, text: p.text, projectId: p.projectId ? String(p.projectId) : null }),
  'memory.remove': (s, p) => s.remove(String(p.id || '')),
  'memory.enable': (s, p) => s.enable(p.enabled === true),
}
export const MEMORY_METHODS = Object.keys(RPC)
export const memoryRpc = (store, method, params = {}) => RPC[method](store, params)
