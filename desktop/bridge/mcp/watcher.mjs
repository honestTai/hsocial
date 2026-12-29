import fs from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { checkPath } from './discovery.mjs'

// Watch parents so atomic saves (rename over the original inode) keep working.
export class McpConfigWatcher {
  #dirs = new Map()
  #timer = null
  #disposed = false

  constructor(refresh) { this.refresh = refresh }
  get size() { return this.#dirs.size }

  async sync(files) {
    if (this.#disposed) return
    const targets = new Map()
    for (const { file, root } of files) {
      const dir = resolve(dirname(file))
      if (!targets.has(dir)) targets.set(dir, { root, names: new Set() })
      targets.get(dir).names.add(basename(file).toLowerCase())
    }
    // Also notice creation/replacement of e.g. a project's .cursor directory.
    for (const dir of targets.keys()) targets.get(dirname(dir))?.names.add(basename(dir).toLowerCase())
    for (const dir of this.#dirs.keys()) if (!targets.has(dir)) this.#close(dir)
    await Promise.all([...targets].map(async ([dir, { root, names }]) => {
      try {
        const stat = await checkPath(dir, root)
        if (this.#disposed) return
        const current = this.#dirs.get(dir)
        if (current && current.dev === stat.dev && current.ino === stat.ino && stat.isDirectory()) {
          current.names = names
          return
        }
        this.#close(dir)
        if (!stat.isDirectory()) return
        const handle = fs.watch(dir, { persistent: false }, (event, filename) => {
          const entry = this.#dirs.get(dir)
          if (entry?.handle !== handle) return
          // Some platforms cannot identify the changed file.
          if (filename && !entry.names.has(String(filename).toLowerCase())) return
          if (event === 'change' && filename && this.#dirs.has(resolve(dir, String(filename)))) return
          this.#schedule()
        })
        this.#dirs.set(dir, { handle, names, dev: stat.dev, ino: stat.ino })
        handle.on('error', () => {
          if (this.#dirs.get(dir)?.handle === handle) this.#close(dir)
        })
      } catch {
        // A missing, unsafe or unwatchable directory must not break discovery.
        this.#close(dir)
      }
    }))
  }

  #schedule() {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(async () => {
      this.#timer = null
      try { await this.refresh() } catch { /* Registry handles invalidation on read failure. */ }
    }, 400)
    this.#timer.unref?.()
  }

  #close(dir) {
    const entry = this.#dirs.get(dir)
    this.#dirs.delete(dir)
    try { entry?.handle.close() } catch { /* Already closed by the OS. */ }
  }

  dispose() {
    this.#disposed = true
    clearTimeout(this.#timer)
    this.#timer = null
    for (const dir of this.#dirs.keys()) this.#close(dir)
  }
}
