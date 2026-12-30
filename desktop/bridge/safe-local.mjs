// @ts-check
import { constants, lstatSync } from 'node:fs'
import { mkdir, open, readdir } from 'node:fs/promises'
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path'

/** @param {string} name */
export function segment(name) {
  if (typeof name !== 'string' || !name || name.length > 240 ||
      /[\\/:*?"<>|\p{Cc}]|[. ]$/u.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) {
    throw new Error('文件名或路径无效')
  }
  return name
}

/** @param {string} root @param {string} file */
export function inside(root, file) {
  const rel = relative(root, file)
  return !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

// Inspect every existing component, including junctions on Windows. Also usable
// in writeFileAtomic's synchronous pre-publication callback.
/** @param {string} file */
export function checked(file) {
  if (typeof file !== 'string' || !isAbsolute(file) || /^[\\/]{2}/.test(file) ||
      file.split(/[\\/]/).includes('..')) throw new Error('需要安全的本地绝对路径')
  if (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(file)) throw new Error('需要完整盘符路径')
  const path = resolve(file)
  let cursor = parse(path).root
  if (cursor === path) throw new Error('不能使用磁盘根目录')
  for (const part of path.slice(cursor.length).split(sep)) {
    cursor = join(cursor, segment(part))
    const st = lstatSync(cursor, { throwIfNoEntry: false })
    if (st && (st.isSymbolicLink() || (!st.isDirectory() && (!st.isFile() || st.nlink !== 1)))) {
      throw new Error('拒绝链接或特殊文件')
    }
  }
  return path
}

/** @param {string} path */
export function info(path) {
  return lstatSync(checked(path), { throwIfNoEntry: false })
}

/** @param {string} dir */
export async function ensureLocal(dir) {
  await mkdir(checked(dir), { recursive: true, mode: 0o700 })
  if (!info(dir)?.isDirectory()) throw new Error('目录无效')
}

/** @param {string} file @param {number} max */
export async function readLocal(file, max) {
  const before = info(file)
  if (!before?.isFile() || before.size > max) throw new Error('文件不存在或过大')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const st = await handle.stat()
    if (st.ino !== before.ino || st.dev !== before.dev || !st.isFile() || st.size > max) throw new Error('文件已改变')
    const buf = Buffer.alloc(st.size)
    let n = 0
    while (n < st.size) {
      const { bytesRead } = await handle.read(buf, n, st.size - n, n)
      if (!bytesRead) throw new Error('文件已改变')
      n += bytesRead
    }
    return buf
  } finally { await handle.close() }
}

/** @param {string} root @param {RegExp} pattern @param {string[]} [skip] @param {number} [depth] @param {(dir:string)=>void} [visit] @returns {AsyncGenerator<string>} */
export async function* walkLocal(root, pattern, skip = [], depth = 0, visit) {
  if (depth > 16) return
  const directory = info(root)
  visit?.(root)
  if (!directory?.isDirectory()) return
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink() || skip.includes(entry.name.toLowerCase())) continue
    const file = join(root, entry.name)
    if (entry.isDirectory()) yield* walkLocal(file, pattern, skip, depth + 1, visit)
    else if (entry.isFile() && pattern.test(entry.name)) yield file
  }
}
