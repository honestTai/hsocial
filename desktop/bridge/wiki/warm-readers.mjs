// @ts-check
import { hash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'

// Windows open/close dominates type-ahead search. Keep a bounded pool during
// a burst only. IndexStamps checks the path and file identity on every lookup.
/** @type {Map<string,number>} */
const readers = new Map()
/** @type {NodeJS.Timeout|undefined} */
let idle
const scratch = Buffer.alloc(64 * 1024)

export function releaseReaders() {
  clearTimeout(idle)
  idle = undefined
  for (const fd of readers.values()) closeSync(fd)
  readers.clear()
}

/** @param {string} path @param {string} version @param {number} max @param {string} stamp */
export function warmVersion(path, version, max, stamp) {
  let fd = readers.get(path)
  try {
    fd ??= openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    const st = fstatSync(fd)
    if (!st.isFile() || st.nlink !== 1 || st.size > max || !stamp.startsWith(`${st.dev}/${st.ino}/`)) return false
    if (process.platform === 'win32' && readers.size < 192 && st.size <= scratch.length) {
      readers.set(path, fd)
      idle ??= setTimeout(releaseReaders, 200).unref()
    }
    const bytes = st.size <= scratch.length ? scratch.subarray(0, st.size) : Buffer.allocUnsafe(st.size)
    return readSync(fd, bytes, 0, bytes.length, 0) === st.size && hash('sha256', bytes) === version
  } catch { return false }
  finally { if (fd !== undefined && !readers.has(path)) closeSync(fd) }
}
