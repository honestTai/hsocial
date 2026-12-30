// @ts-check
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { withFileTransaction, hsocialHome } from '../core-io.mjs'
import { checked, ensureLocal, info, inside } from '../safe-local.mjs'
import { cleanText, publicText } from '../secret-guard.mjs'
import { PAGE_MAX, publish, textFile } from './io.mjs'
import { slugify } from './frontmatter.mjs'

/** @typedef {{id:string, name:string, path:string}} Project
 * @typedef {Project & {kind:'global'|'project'|'custom', projectId?:string}} Vault
 * @typedef {{listProjects?:()=>Promise<Project[]>|Project[], getEnrichedProjects?:()=>Promise<Project[]>}} Manager
 * @typedef {{id:string,list:()=>Promise<Vault[]>|Vault[]}} Provider
 */

export class VaultProviderRegistry {
  /** @type {Map<string,Provider>} */
  providers = new Map()
  /** @param {Provider} provider */
  register(provider) {
    if (!provider.id || this.providers.has(provider.id)) throw new Error('知识库提供者重复')
    this.providers.set(provider.id, provider)
    return this
  }
  async list() {
    return (await Promise.all([...this.providers.values()].map(p => p.list()))).flat()
  }
}

export class VaultCatalog {
  /** @param {{dir?:string,workbenchManager?:Manager}} [options] */
  constructor({ dir = join(hsocialHome(), 'wiki'), workbenchManager = {} } = {}) {
    this.dir = checked(dir)
    this.mountFile = join(this.dir, '.vaults.json')
    this.manager = workbenchManager
    this.registry = new VaultProviderRegistry()
      .register({ id: 'global', list: () => [{ id: 'global', kind: 'global', name: '全局知识库', path: this.dir }] })
      .register({ id: 'project', list: async () => (await this.projects()).map(p => ({
        id: 'project:' + p.id, projectId: p.id, kind: 'project', name: cleanText(p.name), path: join(p.path, '.hsocial', 'wiki'),
      })) })
      .register({ id: 'custom', list: () => this.mounts() })
  }

  async projects() {
    return await (this.manager.listProjects?.() ?? this.manager.getEnrichedProjects?.() ?? [])
  }

  /** @returns {Promise<Vault[]>} */
  async mounts() {
    if (!info(this.mountFile)) return []
    let rows
    try { rows = JSON.parse(await textFile(this.mountFile, PAGE_MAX)) }
    catch { throw new Error('挂载配置无法读取') }
    if (!Array.isArray(rows)) throw new Error('挂载配置格式错误')
    return rows.map(({ id, name, path }) => {
      if (typeof id !== 'string' || !id.startsWith('custom:') || !isAbsolute(path)) throw new Error('挂载配置无效')
      return { id: publicText(id), name: publicText(name), path, kind: 'custom' }
    })
  }

  vaults() { return this.registry.list() }

  /** @param {string} [id] */
  async vault(id = 'global') {
    const v = (await this.vaults()).find(x => x.id === id)
    if (v?.kind === 'project' && !info(resolve(v.path, '../..'))?.isDirectory()) throw new Error('项目目录不可用')
    if (!v || (v.kind === 'custom' && !info(v.path)?.isDirectory())) throw new Error('知识库不可用')
    checked(v.path)
    return v
  }

  // A manifest must not initialize an unused vault. If the first writer
  // creates the lock during the scan, retry under that lock.
  /** @template T @param {()=>Promise<T>} action */
  async inspect(action) {
    const lock = join(this.dir, '.wiki.lock')
    if (!info(lock)) {
      const value = await action()
      if (!info(lock)) return value
    }
    return this.transaction(action)
  }

  /** @template T @param {()=>Promise<T>} action */
  async transaction(action) {
    await ensureLocal(this.dir)
    return withFileTransaction(checked(join(this.dir, '.wiki.lock')), action)
  }

  /** @param {{path:string,name?:string}} params */
  async mount({ path, name }) {
    const root = checked(publicText(path))
    if (!info(root)?.isDirectory()) throw new Error('请选择已有目录')
    const label = publicText(name || basename(root)).trim()
    if (!label || label.length > 150) throw new Error('知识库名称无效')
    const id = await this.transaction(async () => {
      const all = await this.vaults()
      if (all.some(v => !relative(v.path, root) || inside(v.path, root) || inside(root, v.path))) throw new Error('知识库目录重叠')
      const id = 'custom:' + slugify(label)
      if (all.some(v => v.id === id)) throw new Error('知识库名称重复')
      await publish(this.mountFile, JSON.stringify([...await this.mounts(), { id, name: label, path: root }]))
      return id
    })
    return id
  }

  /** @param {{vaultId:string}} params */
  async unmount({ vaultId }) {
    await this.transaction(async () => {
      const mounts = await this.mounts()
      if (!mounts.some(v => v.id === vaultId)) throw new Error('请选择已挂载的知识库')
      await publish(this.mountFile, JSON.stringify(mounts.filter(v => v.id !== vaultId)))
    })
  }
}
