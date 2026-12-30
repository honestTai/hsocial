// @ts-check
import { closeSync, constants, openSync, readFileSync, fstatSync } from 'node:fs'
import { writeFileAtomic } from '../core-io.mjs'
import { checked, readLocal } from '../safe-local.mjs'
import { versionOf } from './frontmatter.mjs'

export const PAGE_MAX = 1024 * 1024
export const CONFLICT_MAX = PAGE_MAX + 16 * 1024
/** @param {string} slug */
export function pageLimit(slug) {
  return /--conflict-\w{1,8}-\d{8}-\d{4}(?:-[a-f0-9]{10})?$/.test(slug) ? CONFLICT_MAX : PAGE_MAX
}
/** @param {{slug:string,content:string,tags:string[]}} page */
export function validSize(page) {
  const bytes = Buffer.byteLength(page.content)
  return bytes <= PAGE_MAX || (bytes <= pageLimit(page.slug) && page.tags.includes('sync-conflict') &&
    page.content.includes('#sync-conflict · [['))
}
export const RAW_MAX = 8 * PAGE_MAX
export const conflict = () => new Error('页面版本已变化，请重新读取后再保存')

/** @param {string} path @param {string} version @param {number} [max] */
export function assertVersion(path, version, max = PAGE_MAX) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    if (fstatSync(fd).size > max || versionOf(readFileSync(fd, 'utf8')) !== version) throw conflict()
  } finally { closeSync(fd) }
}

/** @param {string} path @param {string|Buffer} data @param {boolean} [overwrite] @param {string} [version] @param {()=>void} [guard] @param {number} [max] */
export async function publish(path, data, overwrite = true, version, guard, max = PAGE_MAX) {
  const shouldPublish = () => {
    guard?.()
    checked(path)
    if (version) assertVersion(path, version, max)
    return true
  }
  await writeFileAtomic(checked(path), data, { overwrite, shouldPublish })
}

/** @param {string} path @param {number} max */
export async function textFile(path, max) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readLocal(path, max))
  if (text.includes('\0')) throw new Error('需要 UTF-8 文本文件')
  return text
}
