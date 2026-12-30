// @ts-check
import { unlinkSync } from 'node:fs'
import { checked, info } from '../safe-local.mjs'
import { versionOf } from './frontmatter.mjs'
import { assertVersion, conflict, PAGE_MAX, publish, textFile } from './io.mjs'

// On Windows, unlinking the temporary hard link can leave the new file
// delete-pending and block the next atomic rename. Use the vault lock and
// the same synchronous pre-rename check as updates, including on retries.
/** @param {string} path @param {string} content @param {()=>void} [guard] */
function create(path, content, guard) {
  const windows = process.platform === 'win32'
  return publish(path, content, windows, undefined, () => {
    guard?.()
    if (info(path)) throw conflict()
  })
}

// The vault lock excludes other store writers. External editors don't use
// that lock, so both publication and rollback must compare disk revisions.
export class RevisionBatch {
  /** @type {Array<()=>Promise<void>>} */
  undo = []
  /** @type {Array<()=>void>} */
  verify = []
  /** @type {Array<()=>void>} */
  discard = []

  /** @param {string} path @param {string|undefined} version @param {number} max */
  protect(path, version, max) {
    this.verify.push(() => {
      if (version) assertVersion(checked(path), version, max)
      else if (info(path)) throw conflict()
    })
  }

  /** @param {()=>void} guard */
  constructor(guard) { this.guard = guard }

  /** @param {string} path @param {string|null} before @param {string|null} after @param {number} [max] */
  async change(path, before, after, max = PAGE_MAX) {
    const version = before === null ? undefined : versionOf(before)
    if (after === null) {
      if (before === null) return
      this.guard()
      assertVersion(checked(path), versionOf(before), max)
      unlinkSync(path)
      this.undo.push(() => create(path, before))
      return
    }
    if (before === null) await create(path, after, this.guard)
    else await publish(path, after, true, version, this.guard, max)
    const written = versionOf(after)
    if (before === null) this.discard.push(() => {
      assertVersion(checked(path), written, max)
      unlinkSync(path)
    })
    else this.undo.push(() => publish(path, before, true, written, undefined, max))
  }

  /** @param {string} path @param {string} content @param {string|null} [previous] */
  async record(path, content, previous) {
    const max = 32 * PAGE_MAX
    const prior = previous !== undefined ? previous : info(path) ? await textFile(path, max) : null
    if (Buffer.byteLength(content) > max) throw new Error('知识库索引或日志过大')
    await this.change(path, prior, content, max)
  }

  async rollback() {
    const errors = []
    for (const restore of this.undo.reverse()) {
      try { await restore() } catch (err) { errors.push(err) }
    }
    // A new file may be the sole surviving copy of a primary revision.
    // Restore everything else first and verify the originals before unlinking.
    if (!errors.length) {
      for (const verify of this.verify) verify()
      for (const discard of this.discard.reverse()) discard()
    }
    if (errors.length) throw new Error('知识库文件已在外部修改，请检查当前版本')
  }
}
