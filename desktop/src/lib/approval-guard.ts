import type { AcpEntry } from '../types'

export type PermissionEntry = Extract<AcpEntry, { kind: 'permission' }>

export interface PermissionDetailLike {
  command?: string
  detailsAvailable?: boolean
  commandTruncated?: boolean
}

const LEADING_PREFIX_RE = /^(?:(?:请求执行|request(?:\s+to)?\s+execute|execute)\s*[：:]\s*)+/i
const TRAILING_NOTE_RE =
  /[（(]\s*(?:需(?:要)?您确认后继续|需确认后继续|requires?\s+confirmation|confirm\s+to\s+continue|approval\s+required)\s*[）)]$/i
const TRAILING_PUNCT_RE = /[？?。！!.,:：\s]+$/

const GENERIC_CHINESE_RE =
  /^(?:(?:请|是否)?(?:请求|确认|允许)?(?:执行)?(?:写入或敏感|写入|敏感)?操作|请在执行设备上查看此操作|允许写入知识库(?:页面)?|写入知识库页面|确认执行|需要您确认后才能继续执行写入或互动操作|确认后继续执行)$/

const GENERIC_ENGLISH_RE =
  /^(?:approval required(?: to continue(?: this write action)?)?|approve to continue|action approval|confirm (?:sensitive|write) action|permission request|(?:allow writing|write) to wiki(?: page)?|allow|confirm|write|approve)$/i

const LEGACY_TRUNCATION_RE =
  /\[truncated\]|(?:\.\.\.|…)\s*[（(]已截断[）)]|已截断\s*[）)]$|后面的内容没有显示）$/i

export interface PermissionInspection {
  verifiable: boolean
  truncated: boolean
  missingDetails: boolean
  text: string
}

function normalizeApprovalText(raw: string): string {
  let text = raw.trim().replace(LEADING_PREFIX_RE, '').replace(/\s+/g, ' ')
  do {
    text = text.replace(TRAILING_PUNCT_RE, '').replace(TRAILING_NOTE_RE, '').replace(TRAILING_PUNCT_RE, '')
  } while (TRAILING_NOTE_RE.test(text))
  return text.trim()
}

function isGenericPlaceholder(text: string): boolean {
  return GENERIC_CHINESE_RE.test(text) || GENERIC_ENGLISH_RE.test(text)
}

const PERMISSION_LIMIT = 4000

/**
 * Unified permission-detail verifier shared across every approval UI surface
 * (SplitMonitorView, SessionView/PermissionCard, WorkflowNodeInspector, BotsView,
 * MobileView, and Dynamic Island).
 * Keep aligned 1:1 with desktop/bridge/sessions/projection.mjs.
 */
export function inspectPermissionDetails(entry: PermissionDetailLike): PermissionInspection {
  const original = String(entry.command ?? '').replace(/^请求执行：/, '')
  const text = String(entry.command || '').trim()
  const details = text.replace(/^请求执行：/, '').trim()
  const normalized = normalizeApprovalText(text)
  const truncated =
    entry.commandTruncated === true ||
    LEGACY_TRUNCATION_RE.test(text) ||
    original.length > PERMISSION_LIMIT ||
    details.length > PERMISSION_LIMIT ||
    (entry.detailsAvailable === undefined && text.length >= 3990)
  const missingDetails =
    entry.detailsAvailable === false ||
    !text ||
    !normalized ||
    isGenericPlaceholder(text) ||
    isGenericPlaceholder(normalized)
  return {
    verifiable: !missingDetails && !truncated,
    truncated,
    missingDetails,
    text,
  }
}
