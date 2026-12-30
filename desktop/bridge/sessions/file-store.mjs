import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** @param {string} dir */
export function ensureSecureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory()) throw new Error('本地数据目录无效')
  chmodSync(dir, 0o700)
}

/** @param {string} path */
export function readPrivateText(path) {
  if (!lstatSync(path).isFile()) throw new Error('本地数据文件无效')
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

/** @param {string} filePath @param {unknown} data */
export function writeJsonAtomic(filePath, data) {
  writeTextAtomic(filePath, JSON.stringify(data))
}

/** @param {string} filePath @param {string} text */
export function writeTextAtomic(filePath, text) {
  if (lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('本地数据文件无效')
  const tmp = filePath + '.' + randomUUID() + '.tmp'
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600)
  try {
    try {
      writeFileSync(fd, text, 'utf8')
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, filePath)
  } catch (err) {
    try { unlinkSync(tmp) } catch {}
    throw err
  }
}

/** @param {string} filePath */
function backupCorruptFile(filePath) {
  try {
    const st = lstatSync(filePath, { throwIfNoEntry: false })
    if (!st || !st.isFile() || st.isSymbolicLink()) return null
    const backupPath = `${filePath}.corrupt.${Date.now()}.${randomUUID().slice(0, 6)}`
    renameSync(filePath, backupPath)
    return backupPath
  } catch {
    return null
  }
}

/** @param {string} filePath */
export function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return { exists: false, ok: true, data: null, backupPath: null }
  try {
    const data = JSON.parse(readPrivateText(filePath))
    if (!data || typeof data !== 'object') throw new Error('invalid json root')
    return { exists: true, ok: true, data, backupPath: null }
  } catch {
    const backupPath = backupCorruptFile(filePath)
    return { exists: true, ok: false, data: null, backupPath }
  }
}

/** @param {string} str */
export function digestJson(str) {
  return createHash('sha256').update(str).digest('hex').slice(0, 24)
}

/** @param {unknown} id */
export const validSessionId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id) && id.toLowerCase() !== 'index'

export class SessionFiles {
  /** @param {string} dir */
  constructor(dir) {
    this.dir = dir
    this.indexPath = join(dir, 'index.json')
  }

  /** @param {string} id */
  path(id) {
    if (!validSessionId(id)) throw new Error('非法的会话 ID')
    if (!lstatSync(dirname(this.dir)).isDirectory() || !lstatSync(this.dir).isDirectory()) throw new Error('本地数据目录无效')
    return join(this.dir, `${id}.json`)
  }

  /** @param {string} id */
  stamp(id) {
    const st = lstatSync(this.path(id), { bigint: true })
    if (!st.isFile()) throw new Error('本地数据文件无效')
    return `${st.size}:${st.mtimeNs}:${st.ctimeNs}`
  }

  /** @param {string} id @param {string} stamp */
  read(id, stamp) {
    if (this.stamp(id) !== stamp) throw new Error('会话文件已变更')
    const raw = JSON.parse(readPrivateText(this.path(id)))
    if (raw?.id !== id) throw new Error('会话文件无效')
    return raw
  }

  /** @param {string} id @param {string} text @param {{digest:string,stamp:string,bytes:number}} [previous] */
  write(id, text, previous) {
    const digest = digestJson(text)
    if (previous?.digest === digest && this.stamp(id) === previous.stamp) return previous
    writeTextAtomic(this.path(id), text)
    return { digest, stamp: this.stamp(id), bytes: Buffer.byteLength(text) }
  }

  /** @param {string} id */
  remove(id) {
    const path = this.path(id)
    const st = lstatSync(path, { throwIfNoEntry: false })
    if (!st) return
    if (!st.isFile()) throw new Error('本地数据文件无效')
    unlinkSync(path)
  }
}
