import { join } from 'node:path'
import { hsocialHome } from '../../../dist/core/paths.js'
import { redact } from '../../../dist/core/log.js'

const SCHEDULE_TITLE_RE = /^(?:\[[^\]]{1,32}\]\s*)?\[定时(?:诊断)?(?:[:：\]])/

// Both trim and slice can leave a short preview backed by an entire capture.
// Only copy shortened strings, preserving every UTF-16 unit.
function detachPart(text, part) {
  if (part.length === text.length) return part
  return Buffer.from(part, 'utf16le').toString('utf16le')
}

export function retainedSlice(text, start, end) {
  return detachPart(text, text.slice(start, end))
}

export function trimmedPreview(text, max) {
  return detachPart(text, text.trim().slice(0, max))
}

export function toolOutputTail(text, previous = '') {
  if (text.length >= 12000) return retainedSlice(text, -12000)
  // For small streaming chunks the source is already bounded to 12k.
  return previous.slice(text.length - 12000) + text
}

export function isScheduledSessionMeta(session) {
  if (!session || typeof session !== 'object') return false
  if (session.origin === 'schedule') return true
  if (typeof session.scheduleId === 'string' && session.scheduleId.trim().length > 0) return true
  if (typeof session.scheduleRunId === 'string' && session.scheduleRunId.trim().length > 0) return true
  return SCHEDULE_TITLE_RE.test(String(session.title || '').trimStart())
}

export function scrubInternalToolDetails(text) {
  const clean = String(redact(text == null ? '' : String(text)))
  if (!clean.includes('inbox')) return clean
  const dir = join(hsocialHome(), 'mobile', 'inbox')
  return clean.replaceAll(dir, '[收件箱]').replaceAll(dir.replaceAll('\\', '/'), '[收件箱]')
}
