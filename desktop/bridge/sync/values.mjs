import { cleanText } from '../secret-guard.mjs'

export const cutoff = () => Date.now() - 30 * 86400_000
/** @param {string | boolean} a @param {string | boolean} b */
export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
/** @param {unknown} value @returns {value is string} */
export const safeId = value => typeof value === 'string' && /^[\w.-]{1,128}$/.test(value) &&
  !Object.hasOwn(Object.prototype, value) && cleanText(value) === value && !/^(?=.*\d)(?=.*[a-zA-Z])[\w-]{36,}$/.test(value)
/** @param {unknown} value */
export const timestamp = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(value)) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}
/** @param {string} [previous] */
export const nextTime = previous => new Date(Math.max(Date.now(), (Date.parse(previous ?? '') || 0) + 1)).toISOString()
/** @param {unknown} grant @returns {grant is "confirm_writes" | "full"} */
export const writable = grant => grant === 'confirm_writes' || grant === 'full'
/** @param {unknown} condition @returns {asserts condition} */
export function requireSync(condition) {
  if (!condition) throw Object.assign(new Error('同步请求无效或未授权'), { code: 'restricted' })
}
