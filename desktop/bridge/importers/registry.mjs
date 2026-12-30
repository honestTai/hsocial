// @ts-check
import { adapter as claude } from './claude-code.mjs'
import { adapter as codex } from './codex.mjs'
import { adapter as t3 } from './t3code.mjs'

/** @typedef {import('./shared.mjs').Adapter} Adapter */
export class SessionImporterRegistry {
  /** @type {Map<string,Adapter>} */
  adapters = new Map()
  /** @param {Adapter} adapter */
  register(adapter) {
    if (!/^[a-z][a-z0-9-]*$/.test(adapter.id) || this.adapters.has(adapter.id) ||
        !adapter.countKey || this.list().some(a => a.countKey === adapter.countKey)) throw new Error('会话来源无效或重复')
    this.adapters.set(adapter.id, adapter)
    return this
  }
  list() { return [...this.adapters.values()] }
  /** @param {string} id */
  get(id) { return this.adapters.get(id) }
}

export const defaultRegistry = () => new SessionImporterRegistry().register(claude).register(codex).register(t3)
