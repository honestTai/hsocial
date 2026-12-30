// @ts-check
import { redact } from './core-io.mjs'

// Shared by memory, wiki and historical transcript import.
export const SECRET = /\b(?:(?:sk|pk|rk|gh[pousr]|glpat|xox[abps]|hrk|npm)[-_.]|github_pat_|AKIA|AIza|ya29\.|eyJ)[-_.A-Za-z0-9]{12,}/
const keys = new RegExp(SECRET.source, 'g')
/** @param {string} text */
export function cleanText(text) {
  const masked = String(redact(text)).replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/g, '***')
  return masked.replace(keys, '***')
}

/** @param {string} text */
export function publicText(text) {
  if (typeof text !== 'string' || cleanText(text) !== text) throw new Error('内容可能包含密钥或密码')
  return text
}
