/**
 * Pluggable Tab completion & next-reply suggestion engine for Desktop HsocialComposer.
 *
 * Pure module (zero React imports) so it can be unit-tested directly and extended
 * with turn-derived next-reply suggestions, slash commands, or session-scoped prefix recall.
 *
 * Semantics:
 * - Empty composer Tab ONLY suggests predicted next replies for the current turn
 *   (NEVER repeats the user's own previous prompt or dumps hardcoded `/fix` presets).
 * - Slash mode (`/...`) completes and cycles workflow slash commands cleanly.
 * - Non-empty single-line prefix typing completes matching next-reply suggestions first,
 *   then session-scoped prompt history (>= 2 chars).
 *
 * Privacy default (P1-10):
 * - Prompt history is kept strictly in-memory for the active session by default
 *   (no cross-host/cross-project plaintext localStorage persistence).
 * - Optional scoped persistence is strictly opt-in and isolated by host + project.
 */

export interface TabCommandDescriptor {
  readonly id: string
  readonly trigger: string
  readonly aliases?: readonly string[]
  readonly label: string
  readonly enLabel: string
  readonly prompt: string
  readonly enPrompt: string
  readonly action?: 'compact'
}

export interface ComposerTabCandidate {
  readonly id: string
  readonly text: string
  /** Inline ghost completion suffix when `text` starts with the current input. */
  readonly suffix?: string
  readonly label: string
  readonly source: 'slash' | 'history' | 'suggestion' | 'preset'
  readonly action?: 'compact'
  readonly matchCount: number
}

export interface ResolveComposerTabInput {
  readonly input: string
  readonly isEn: boolean
  readonly commands: readonly TabCommandDescriptor[]
  readonly history?: readonly string[]
  /** Ordered predicted next-reply suggestions for the current turn (highest priority first). */
  readonly nextReplySuggestions?: readonly string[]
  /** Legacy single next-reply hint alias (merged ahead of nextReplySuggestions if provided). */
  readonly suggestionHint?: string | null
  readonly canCompact?: boolean
  readonly cycleIndex?: number
}

export interface NextReplyEntryLike {
  readonly kind: string
  readonly text?: string
  readonly streaming?: boolean
  readonly category?: string
  readonly command?: string
  readonly title?: string
  readonly status?: string
}

export interface NextReplyPlanEntryLike {
  readonly content: string
  readonly status: string
}

export interface DeriveNextReplyInput {
  readonly entries: readonly NextReplyEntryLike[]
  readonly running?: boolean
  readonly awaitingApproval?: boolean
  readonly planEntries?: readonly NextReplyPlanEntryLike[] | null
  readonly hasNewArtifact?: boolean
  readonly isEn?: boolean
  /** Optional agent- or server-provided next-reply suggestions (placed first if safe). */
  readonly externalSuggestions?: readonly string[]
  /** Maximum number of distinct suggestions to return (default 3). */
  readonly maxSuggestions?: number
}

const LEGACY_HISTORY_STORAGE_KEY = 'hsocial:composer-prompt-history:v1'
const SCOPED_HISTORY_PREFIX = 'hsocial:composer-prompt-history:v2:'
const MAX_HISTORY_ITEMS = 24
const MAX_HISTORY_TEXT_LEN = 400

// Multi-layer credential/PII guard: blocks API keys, JWT/Bearer, PEM blocks, URI creds,
// quoted JSON credential fields, and Chinese/English natural-language password disclosures.
const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-[a-zA-Z0-9_-]{16,}/i,
  /gh[pousr]_[a-zA-Z0-9]{20,}/,
  /AIza[0-9A-Za-z_-]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /Bearer\s+[A-Za-z0-9._-]{16,}/i,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /[a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:[^@\s/]+@/i,
  /["']?(?:api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|token|password|passwd|pwd|cookie|authorization|session[_-]?id)["']?\s*[:=]\s*["']?[^\s"',}]{4,}/i,
  /(?:密码|口令|密钥|私钥|令牌|授权码|登录态|cookie)\s*(?:是|为|叫|[:：=])\s*["'「『]?[^\s"'」』,，。；;]{3,}/i,
]

export const DEFAULT_SLASH_COMMANDS: readonly TabCommandDescriptor[] = Object.freeze([
  {
    id: 'fix-and-test',
    trigger: '/fix',
    aliases: ['/test', '/修复'],
    label: '修复并验证',
    enLabel: 'Fix & test',
    prompt: '请先读仓库说明和当前 Git 差异，复现失败的检查，修复问题并补回归测试。重新运行相关测试，列出修改和遗留风险，不提交。',
    enPrompt: 'Read the project guide and current Git diff. Reproduce the failing check, fix it, add a regression test, and rerun the relevant tests. Summarize the changes and remaining risks without committing.',
  },
  {
    id: 'git-diff-review',
    trigger: '/diff',
    aliases: ['/git', '/审查'],
    label: '审查 Git 改动',
    enLabel: 'Review Git Diff',
    prompt: '请检查当前仓库的 `git status` 和 `git diff`，逐文件审查潜在 Bug、安全边界与测试覆盖情况，给出清晰修改建议。',
    enPrompt: 'Inspect `git status` and `git diff` in this repo, review potential bugs, edge cases, and missing tests, and suggest concrete fixes.',
  },
  {
    id: 'code-review',
    trigger: '/review',
    aliases: ['/arch', '/梳理'],
    label: '代码库结构梳理',
    enLabel: 'Explore Codebase',
    prompt: '请先阅读当前项目目录结构与核心入口文件，为我梳理架构设计、关键模块职责与后续可改进点。',
    enPrompt: 'Inspect the current project layout and entry points, then summarize architecture, module roles, and key improvement opportunities.',
  },
  {
    id: 'doc-artifact',
    trigger: '/ppt',
    aliases: ['/slides', '/演示'],
    label: '制作 PPT',
    enLabel: 'Create slides',
    prompt: '请根据当前资料制作一份可编辑的 6 页汇报 PPT，保存为 exports/brief.pptx，检查生成的文件并告诉我路径。',
    enPrompt: 'Create an editable six-slide presentation from the current materials. Save it to exports/brief.pptx, verify the file and return its path.',
  },
  {
    id: 'artifact',
    trigger: '/artifact',
    aliases: ['/art', '/设计稿'],
    label: '制作 Artifact',
    enLabel: 'Create an artifact',
    prompt: '请把下面的内容做成一个 Artifact。先读取设计规范，再写成单个自包含的网页并发布到会话预览。\n\n内容：',
    enPrompt: 'Turn the following into an artifact. Read the design guide first, then write one self-contained page and publish it to the preview.\n\nContent: ',
  },
  {
    id: 'social-recap',
    trigger: '/social',
    aliases: ['/复盘'],
    label: '自媒体账号复盘',
    enLabel: 'Review social accounts',
    prompt: '请通过当前设备已连接的自媒体 MCP 查看我近 7 天的内容表现，按账号列出互动率和表现最好的作品，再给出 3 个选题建议。只读取数据，不发布内容。',
    enPrompt: 'Use the connected social media MCP to review the last seven days by account. Compare engagement and top posts, then suggest three topics. Do not publish.',
  },
  {
    id: 'compact',
    trigger: '/compact',
    aliases: ['/压缩'],
    label: '压缩对话上下文',
    enLabel: 'Compact context',
    prompt: '/compact',
    enPrompt: '/compact',
    action: 'compact',
  },
])

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

export function composerHistoryScopeKey(hostId: string, projectName?: string | null): string {
  const host = String(hostId || 'local').trim() || 'local'
  const project = String(projectName || 'default').trim() || 'default'
  return `${SCOPED_HISTORY_PREFIX}${host}:${project}`
}

/** Remove legacy global cross-host prompt history key so previously stored prompts cannot leak across hosts. */
export function purgeLegacyComposerHistoryStorage(storage: Storage | null = safeStorage()): void {
  if (!storage) return
  try {
    storage.removeItem(LEGACY_HISTORY_STORAGE_KEY)
  } catch {
    // Ignore storage access errors.
  }
}

export function isHistorySafePrompt(raw: string): boolean {
  const trimmed = raw.trim()
  if (trimmed.length < 2 || trimmed.length > MAX_HISTORY_TEXT_LEN) return false
  if (trimmed.includes('\n')) return false
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(trimmed)) return false
  }
  return true
}

/** Append a sanitized prompt into an in-memory session history ring (default privacy-safe path). */
export function appendInMemoryPromptHistory(
  existing: readonly string[],
  prompt: string,
): string[] {
  const trimmed = prompt.trim()
  if (!isHistorySafePrompt(trimmed)) return [...existing]
  return [trimmed, ...existing.filter((item) => item !== trimmed)].slice(0, MAX_HISTORY_ITEMS)
}

/** Opt-in scoped persistence helper (only called when explicitly enabled with a host+project scope). */
export function readScopedPromptHistory(
  scopeKey: string,
  storage: Storage | null = safeStorage(),
): string[] {
  if (!storage || !scopeKey) return []
  try {
    const raw = storage.getItem(scopeKey)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is string => typeof item === 'string' && isHistorySafePrompt(item))
      .slice(0, MAX_HISTORY_ITEMS)
  } catch {
    return []
  }
}

export function recordScopedPromptHistory(
  scopeKey: string,
  prompt: string,
  storage: Storage | null = safeStorage(),
): string[] {
  const existing = readScopedPromptHistory(scopeKey, storage)
  const next = appendInMemoryPromptHistory(existing, prompt)
  if (storage && scopeKey) {
    try {
      storage.setItem(scopeKey, JSON.stringify(next))
    } catch {
      // Ignore storage quota errors cleanly.
    }
  }
  return next
}

export function clearScopedPromptHistory(
  scopeKey: string,
  storage: Storage | null = safeStorage(),
): void {
  if (!storage || !scopeKey) return
  try {
    storage.removeItem(scopeKey)
  } catch {}
}

export function mergePromptHistory(
  sessionPrompts: readonly string[] = [],
  storedPrompts: readonly string[] = [],
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const list of [sessionPrompts, storedPrompts]) {
    for (const raw of list) {
      const trimmed = raw.trim()
      if (!isHistorySafePrompt(trimmed) || seen.has(trimmed)) continue
      seen.add(trimmed)
      out.push(trimmed)
      if (out.length >= MAX_HISTORY_ITEMS) return out
    }
  }
  return out
}

function commandPrompt(cmd: TabCommandDescriptor, isEn: boolean): string {
  return isEn ? cmd.enPrompt : cmd.prompt
}

function commandLabel(cmd: TabCommandDescriptor, isEn: boolean): string {
  return isEn ? cmd.enLabel : cmd.label
}

function pickAt<T>(items: readonly T[], cycleIndex = 0): T {
  const len = items.length
  const idx = ((cycleIndex % len) + len) % len
  return items[idx]
}

const MAX_SUGGESTION_LEN_ZH = 72
const MAX_SUGGESTION_LEN_EN = 112
const MAX_DEFAULT_SUGGESTIONS = 3

const ZH_OFFER_REJECT_RE = /(?:还是|或者|什么|哪个|哪一个|哪套|哪项|哪种|哪里|哪儿|怎么|如何|多少|为什么|为何|谁|何时|几点)/
const EN_OFFER_REJECT_RE = /\b(?:or|which|what|where|when|who|how|why)\b/i
const ZH_CAN_OBSERVE_PREFIX_RE = /^(?:看到|发现|确认到|理解|判断|看出|确定这是|推测|先解释|说明)/
const EN_CAN_OBSERVE_PREFIX_RE = /^(?:see|tell|confirm that|explain why|understand|notice|verify that)\b/i

const NEXT_STEP_LEADIN_ZH_RE = /(?:下一步|接下来|后续(?:可以|建议)?|你可以(?:选择)?|还可以|建议(?:先|接下来|后续|按以下|方案)?|可选(?:方案|操作|方向)?|方案(?:选择|对比)?|我可以(?:帮你|为你|继续)?|可以继续|你想先|优先顺序|待办)/
const NEXT_STEP_LEADIN_EN_RE = /\b(?:next steps?|follow[- ]?ups?|options?|recommended next|you can(?: also)?|i can(?: also)?|suggested actions?|where to go next|what(?:'s| is) next)\b/i
const COMPLETED_LEADIN_RE = /(?:已完成|已修改|已修复|已更新|改动如下|修改如下|主要变更|本次修改|本次改动|总结如下|问题原因|根因如下|排查结果|修改的文件|涉及文件|changes made|what (?:i|was) (?:changed|fixed|done|updated)|completed|summary of changes|root cause|files modified|modified files)/i
const COMPLETED_ITEM_PREFIX_RE = /^(?:已|已经|完成了|修复了|修改了|更新了|新增了|删除了|Added|Fixed|Updated|Changed|Removed|Implemented|Refactored|Created|Resolved)\b/
const RECOMMENDED_TAG_RE = /(?:[（(]\s*(?:推荐|首选|建议优先|recommended)\s*[）)]|\s+(?:推荐|recommended)\s*$)/i
const VERIFY_TOOL_RE = /\b(?:test|vitest|jest|pytest|typecheck|tsc|build|lint|cargo\s+(?:test|check)|go\s+test|swift\s+test)\b/i
const ACTIONABLE_ANALYSIS_RE = /(?:根因|问题在|建议修改|可以修复|需要修改|原因在|漏洞|缺陷|bug|root cause|recommend(?:ed)? fix|should fix|issue is in)/i

function stripFencedCodeBlocks(raw: string): string {
  return raw.replace(/```[\s\S]*?```/g, '\n')
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[，。,.!?;:：]|$)/g, '$1$2')
    .replace(/[\r\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function normalizeCompareKey(raw: string): string {
  return stripInlineMarkdown(raw)
    .replace(/[？?！!。.,，、：:;；"'`「」『』()（）]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function detectReplyIsEn(prose: string, fallbackIsEn: boolean): boolean {
  const cjkMatches = prose.match(/[\u4e00-\u9fff]/g)
  if (cjkMatches && cjkMatches.length >= 2) return false
  const latinMatches = prose.match(/[A-Za-z]/g)
  if (latinMatches && latinMatches.length >= 12) return true
  return fallbackIsEn
}

function trimToMaxClause(text: string, maxLen: number): string | null {
  const clean = text.trim()
  if (clean.length <= maxLen) return clean
  const splitters = [' — ', ' - ', '：', '；', '; ', '。', '. ']
  for (const sep of splitters) {
    const idx = clean.indexOf(sep)
    if (idx >= 6 && idx <= maxLen) {
      return clean.slice(0, idx).trim()
    }
  }
  return null
}

function cleanZhOfferAction(raw: string): string | null {
  let action = stripInlineMarkdown(raw)
    .replace(/^[，,、\s]+/, '')
    .replace(/(?:吗|呢|么|吧|啦|呀)?[？?。！!.,，\s]+$/g, '')
    .replace(/(?:吗|呢|么|吧)$/, '')
    .trim()
  if (!action) return null
  if (ZH_OFFER_REJECT_RE.test(action)) return null
  // Remove assistant-perspective "for you" pronouns so the user's reply sounds natural.
  action = action
    .replace(/^我(?:来)?/, '')
    .replace(/(?:^|(?<=直接|顺便|顺手|先|再|继续|一起|马上|现在|也|就|再顺便|再顺手))(?:帮你|为你|替你|给你)/, '')
    .replace(/^帮我/, '')
    .trim()
  if (action.length < 2 || action.length > MAX_SUGGESTION_LEN_ZH - 4) return null
  return action
}

function cleanEnOfferAction(raw: string): string | null {
  let action = stripInlineMarkdown(raw)
    .replace(/^[,;\s]+/, '')
    .replace(/[?.!,\s]+$/, '')
    .replace(/\s+(?:for you|if you(?:'d| would) like|if needed|right now)$/i, '')
    .replace(/^to\s+/i, '')
    .trim()
  if (!action) return null
  if (EN_OFFER_REJECT_RE.test(action)) return null
  if (action.length < 3 || action.length > MAX_SUGGESTION_LEN_EN - 8) return null
  return action
}

function extractTailOfferReplies(prose: string, replyIsEn: boolean): string[] {
  const paragraphs = prose
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (paragraphs.length === 0) return []
  const tailParagraphs = paragraphs.slice(-3)
  const tailText = tailParagraphs.join('\n').slice(-700)
  const sentences = tailText
    .split(/\n+|(?<=[。！？!?])\s*|(?<=\.)(?:\s+|$)/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-6)

  const results: string[] = []
  // Scan from the closing sentence backward so the final offer wins.
  for (let i = sentences.length - 1; i >= 0; i--) {
    const rawSentence = sentences[i]
    if (!rawSentence || /[：:]$/.test(rawSentence)) continue
    const sentence = stripInlineMarkdown(rawSentence)
    if (!sentence) continue

    if (!replyIsEn) {
      // Bare confirmation / continuation offers (e.g. "是否继续？", "要开始修改吗？")
      const bareMatch = sentence.match(
        /(?:^|[，,])\s*(?:请问|那|那么)?(?:是否|要不要|需要我?|可以)?(?:现在|直接|先)?(继续|开始(?:实施|修改|执行|处理|重构|修复)?|推进|往下做)(?:了)?(?:吗|呢)?[？?]?$/,
      )
      if (bareMatch?.[1]) {
        results.push(`好，${bareMatch[1]}`)
        continue
      }

      // Direct assistant offer questions (e.g. "需要我直接帮你修复并补上单元测试吗？")
      const directOffer = sentence.match(
        /(?:^|[，,])\s*(?:请问|另外|顺便问一下)?(?:需要我|要我|要不要我?|是否(?:需要|要)我?|需不需要我?|想让我|要帮你|需要帮你)\s*(.+?)(?:吗|呢|么)?[？?]?$/,
      )
      if (directOffer?.[1]) {
        const cleaned = cleanZhOfferAction(directOffer[1])
        if (cleaned) {
          results.push(`好，${cleaned}`)
          continue
        }
      }

      // Explicit confirmation prompts (e.g. "请确认是否按这个方案开始重构。")
      const confirmOffer = sentence.match(/(?:^|[，,])\s*(?:请确认是否|确认(?:是否|要))\s*(.+?)(?:吗)?[？?。]?$/)
      if (confirmOffer?.[1]) {
        const cleaned = cleanZhOfferAction(confirmOffer[1])
        if (cleaned) {
          results.push(`确认，${cleaned}`)
          continue
        }
      }

      // Conditional capability offer near the very end (e.g. "如果你愿意，我可以顺手补一个回归测试。")
      if (i >= sentences.length - 2) {
        const condOffer = sentence.match(
          /(?:^|[，,])\s*(?:如果你?(?:需要|愿意|想|确认|同意)[^，。\n]{0,12}[，,]\s*)?(?:接下来|下一步)?我可以(?:帮你|为你|替你)?\s*([^？?\n]+?)[。！!]?$/,
        )
        if (condOffer?.[1] && !ZH_CAN_OBSERVE_PREFIX_RE.test(condOffer[1].trim())) {
          const cleaned = cleanZhOfferAction(condOffer[1])
          if (cleaned) {
            results.push(`好，${cleaned}`)
            continue
          }
        }
      }
    } else {
      const bareEn = sentence.match(
        /(?:^|,\s*)(?:(?:should|shall)\s+i\s+(?:go ahead and\s+)?|(?:would you like|do you want|want)\s+me\s+to\s+|(?:ready to|shall we)\s+)?(continue|proceed)\??$/i,
      )
      if (bareEn?.[1]) {
        results.push(`Yes, please ${bareEn[1].toLowerCase()}`)
        continue
      }

      const directEn =
        sentence.match(/(?:would you like|do you want|want)\s+me\s+to\s+([^?.!\n]+?)\??$/i) ??
        sentence.match(/(?:shall|should)\s+i\s+(?:go ahead and\s+)?([^?.!\n]+?)\??$/i) ??
        sentence.match(/let me know if you(?:'d| would)?\s+(?:like|want)\s+me\s+to\s+([^?.!\n]+?)\.?$/i)
      if (directEn?.[1]) {
        const cleaned = cleanEnOfferAction(directEn[1])
        if (cleaned) {
          results.push(`Yes, ${cleaned}`)
          continue
        }
      }

      if (i >= sentences.length - 2) {
        const condEn = sentence.match(
          /(?:if you(?:'d| would)\s+like,?\s+|next,?\s+)?i\s+can\s+(?:also\s+|now\s+|go ahead and\s+)?([^?.!\n]+?)\.?$/i,
        )
        if (condEn?.[1] && !EN_CAN_OBSERVE_PREFIX_RE.test(condEn[1].trim())) {
          const cleaned = cleanEnOfferAction(condEn[1])
          if (cleaned) {
            results.push(`Yes, ${cleaned}`)
            continue
          }
        }
      }
    }
  }

  return results
}

function extractTailOptionReplies(prose: string, replyIsEn: boolean): string[] {
  const lines = prose
    .slice(-1800)
    .split('\n')
    .map((line) => line.trim())
  if (lines.length < 2) return []

  const tailLines = lines.slice(-32)
  let bestListStart = -1

  for (let i = 0; i < tailLines.length; i++) {
    const line = stripInlineMarkdown(tailLines[i])
    if (!line || /^(\d+[.\)、]|[-*•])\s+/.test(line)) continue
    const clauses = line
      .split(/(?:[。！？!]|(?<=\.)(?:\s+|$)|[，,])/)
      .map((part) => part.trim())
      .filter(Boolean)
    const leadClause = clauses[clauses.length - 1] ?? line
    if (COMPLETED_LEADIN_RE.test(leadClause)) continue
    const isCue = NEXT_STEP_LEADIN_ZH_RE.test(leadClause) || NEXT_STEP_LEADIN_EN_RE.test(leadClause)
    if (!isCue) continue

    // Check if a list immediately follows (allowing at most 1 blank line).
    let nextIdx = i + 1
    if (nextIdx < tailLines.length && tailLines[nextIdx] === '') nextIdx++
    if (nextIdx < tailLines.length && /^(\d+[.\)、]|[-*•])\s+/.test(tailLines[nextIdx])) {
      bestListStart = nextIdx
    }
  }

  if (bestListStart < 0) return []

  const parsed: Array<{ text: string; recommended: boolean }> = []
  let blankRun = 0
  for (let i = bestListStart; i < tailLines.length && parsed.length < 5; i++) {
    const line = tailLines[i]
    if (!line) {
      blankRun++
      if (blankRun > 1) break
      continue
    }
    blankRun = 0
    const m = line.match(/^(?:(\d+)[.\)、]|[-*•])\s+(.+)$/)
    if (!m) break
    const rawItem = m[2].trim()
    if (!rawItem || /[?？]/.test(rawItem)) continue

    const recommended = RECOMMENDED_TAG_RE.test(rawItem)
    let cleaned = stripInlineMarkdown(rawItem.replace(RECOMMENDED_TAG_RE, '')).replace(/[。.;；]+$/, '').trim()
    if (!cleaned || COMPLETED_ITEM_PREFIX_RE.test(cleaned)) continue

    const maxLen = replyIsEn ? MAX_SUGGESTION_LEN_EN : MAX_SUGGESTION_LEN_ZH
    const zhOptionMatch = cleaned.match(/^(方案\s*[A-Za-z0-9一二三四五]+|选项\s*[A-Za-z0-9一二三四五]+)\s*[：:]\s*(.+)$/)
    const enOptionMatch = cleaned.match(/^(Option\s+[A-Za-z0-9]+|Plan\s+[A-Za-z0-9]+)\s*[:：]\s*(.+)$/i)
    if (zhOptionMatch) {
      const label = zhOptionMatch[1].replace(/\s+/g, ' ').trim()
      const sep = /[A-Za-z0-9]$/.test(label) ? ' ' : ''
      const body = trimToMaxClause(zhOptionMatch[2], Math.max(16, maxLen - label.length - 6))
      cleaned = body ? `按${label}${sep}继续：${body}` : `按${label}${sep}继续`
    } else if (enOptionMatch) {
      const label = enOptionMatch[1].replace(/\s+/g, ' ').trim()
      const body = trimToMaxClause(enOptionMatch[2], Math.max(20, maxLen - label.length - 10))
      cleaned = body ? `Go with ${label}: ${body}` : `Go with ${label}`
    } else {
      const trimmed = trimToMaxClause(cleaned, maxLen)
      if (!trimmed) continue
      cleaned = trimmed
    }

    if (cleaned.length >= 2) {
      parsed.push({ text: cleaned, recommended })
    }
  }

  // Prioritize explicitly recommended option(s) first while preserving relative order.
  parsed.sort((a, b) => Number(b.recommended) - Number(a.recommended))
  return parsed.map((item) => item.text)
}

/**
 * Derive contextual next-reply suggestions from the latest completed turn.
 *
 * Returns an empty array when the turn is still running, awaiting approval/question input,
 * has no assistant/error output yet, or is casual small talk with no clear next action.
 */
export function deriveNextReplySuggestions({
  entries,
  running = false,
  awaitingApproval = false,
  planEntries = null,
  hasNewArtifact = false,
  isEn = false,
  externalSuggestions = [],
  maxSuggestions = MAX_DEFAULT_SUGGESTIONS,
}: DeriveNextReplyInput): string[] {
  if (running || awaitingApproval || !entries.length || maxSuggestions <= 0) return []

  // Respect compaction boundary if full session entries were passed.
  let activeStart = 0
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.kind === 'compaction') {
      activeStart = i + 1
      break
    }
  }
  const active = activeStart > 0 ? entries.slice(activeStart) : entries
  if (active.length === 0) return []

  // Never suggest a next reply while a permission or structured question card is still pending.
  for (let i = active.length - 1; i >= 0; i--) {
    const e = active[i]
    if ((e?.kind === 'permission' || e?.kind === 'question') && e.status === 'pending') {
      return []
    }
  }

  // Locate the latest turn (everything after the last user message).
  let lastUserIdx = -1
  let lastUserText = ''
  for (let i = active.length - 1; i >= 0; i--) {
    if (active[i]?.kind === 'user') {
      lastUserIdx = i
      lastUserText = String(active[i]?.text ?? '').trim()
      break
    }
  }
  const turnEntries = lastUserIdx >= 0 ? active.slice(lastUserIdx + 1) : active
  if (turnEntries.length === 0) return []

  // If the turn is still streaming or executing a tool, wait until it settles.
  for (const e of turnEntries) {
    if (!e) continue
    if (e.streaming === true) return []
    if (e.kind === 'tool' && e.status === 'running') return []
  }

  const assistantParts: string[] = []
  const errorParts: string[] = []
  const tools: NextReplyEntryLike[] = []
  for (const e of turnEntries) {
    if (!e) continue
    if (e.kind === 'assistant' && e.text?.trim()) assistantParts.push(e.text.trim())
    else if (e.kind === 'error' && e.text?.trim()) errorParts.push(e.text.trim())
    else if (e.kind === 'tool') tools.push(e)
  }

  const combinedAssistant = assistantParts.join('\n\n').trim()
  if (!combinedAssistant && errorParts.length === 0 && tools.length === 0) return []

  const prose = stripFencedCodeBlocks(combinedAssistant)
  const replyIsEn = detectReplyIsEn(prose, isEn)
  const lastUserKey = normalizeCompareKey(lastUserText)

  const out: string[] = []
  const seen = new Set<string>()
  const pushCandidate = (raw: string | null | undefined): void => {
    if (!raw || out.length >= maxSuggestions) return
    const clean = stripInlineMarkdown(raw).trim()
    if (!isHistorySafePrompt(clean)) return
    const key = normalizeCompareKey(clean)
    if (!key || seen.has(key)) return
    // Never suggest repeating the user's own previous prompt.
    if (lastUserKey && key === lastUserKey) return
    seen.add(key)
    out.push(clean)
  }

  // 0. Agent / bridge provided suggestions (highest priority when available)
  for (const ext of externalSuggestions) pushCandidate(ext)

  // 1. Explicit closing offer / confirmation question from the assistant
  if (prose) {
    for (const offer of extractTailOfferReplies(prose, replyIsEn)) {
      pushCandidate(offer)
    }
  }

  // 2. Explicit next-step / option list at the end of the assistant's reply
  if (prose && out.length < maxSuggestions) {
    for (const option of extractTailOptionReplies(prose, replyIsEn)) {
      pushCandidate(option)
    }
  }

  // 3. Remaining unfinished plan steps from the agent's current plan
  if (out.length < maxSuggestions && planEntries && planEntries.length > 0) {
    const nextStep =
      planEntries.find((step) => step.status === 'in_progress' && step.content.trim()) ??
      planEntries.find((step) => step.status === 'pending' && step.content.trim())
    if (nextStep) {
      const maxStepLen = replyIsEn ? MAX_SUGGESTION_LEN_EN - 28 : MAX_SUGGESTION_LEN_ZH - 8
      const stepText = trimToMaxClause(stripInlineMarkdown(nextStep.content), maxStepLen)
      if (stepText) {
        pushCandidate(replyIsEn ? `Continue with the next step: ${stepText}` : `继续下一步：${stepText}`)
      }
    }
  }

  // 4. Error / cancelled turn recovery (only when no explicit assistant offer/options already exist)
  if (out.length === 0) {
    const hasVerifyFailed = tools.some(
      (t) => t.status === 'error' && (t.category === 'verify' || VERIFY_TOOL_RE.test(`${t.title ?? ''} ${t.command ?? ''}`)),
    )
    const hasError = errorParts.length > 0 || tools.some((t) => t.status === 'error')
    const hasCancelled = tools.some((t) => t.status === 'cancelled')

    if (hasVerifyFailed) {
      pushCandidate(replyIsEn ? 'Fix the failing checks and re-verify' : '修复失败的检查并重新验证')
    } else if (hasError) {
      pushCandidate(replyIsEn ? 'Diagnose this error and fix it' : '排查这个报错原因并直接修复')
    } else if (hasCancelled) {
      pushCandidate(replyIsEn ? 'Continue where we left off' : '继续刚才中断的任务')
    }
  }

  // 5. High-signal turn-outcome fallback (when assistant finished work cleanly without an explicit prompt)
  if (out.length === 0) {
    const hasWriteOrEdit = tools.some((t) => t.category === 'write' || t.category === 'edit')
    const hasVerify = tools.some(
      (t) => t.category === 'verify' || VERIFY_TOOL_RE.test(`${t.title ?? ''} ${t.command ?? ''}`),
    )
    const hasCollect = tools.some((t) => t.category === 'collect')

    if (hasWriteOrEdit && !hasVerify) {
      pushCandidate(replyIsEn ? 'Run the relevant tests and check git diff' : '运行相关测试并检查 git diff')
    } else if (hasWriteOrEdit && hasVerify) {
      pushCandidate(replyIsEn ? 'Review these changes for edge cases or gaps' : '检查这次改动有没有边界问题或遗漏')
    } else if (hasNewArtifact) {
      pushCandidate(replyIsEn ? 'Refine the details and layout of this artifact' : '继续优化这份成果的细节和排版')
    } else if (hasCollect) {
      pushCandidate(replyIsEn ? 'Summarize these findings and suggest next actions' : '汇总这批结果并给出下一步行动建议')
    } else if (tools.length > 0 && ACTIONABLE_ANALYSIS_RE.test(prose)) {
      pushCandidate(replyIsEn ? 'Apply the fix based on your analysis and verify it' : '按你的分析开始修复并补上验证')
    }
  }

  return out
}

function collectSafeSuggestions(
  suggestionHint: string | null | undefined,
  nextReplySuggestions: readonly string[] | undefined,
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const sources: Array<string | null | undefined> = [suggestionHint, ...(nextReplySuggestions ?? [])]
  for (const raw of sources) {
    const clean = raw?.trim()
    if (!clean || !isHistorySafePrompt(clean)) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

/**
 * Resolve the single best Tab completion candidate for the current composer input.
 * - Pure draft completion ONLY: accepting a candidate fills text into the composer
 *   and NEVER executes side effects (e.g., `/compact` requires explicit submit).
 * - Empty composer strictly suggests predicted next replies (never past user history or `/fix`).
 */
export function resolveComposerTabCompletion({
  input,
  isEn,
  commands,
  history = [],
  nextReplySuggestions = [],
  suggestionHint = null,
  canCompact = false,
  cycleIndex = 0,
}: ResolveComposerTabInput): ComposerTabCandidate | null {
  if (input.includes('\n')) return null

  const activeCommands = commands.filter((cmd) => cmd.action !== 'compact' || canCompact)
  const trimmedStart = input.trimStart()

  // 1. Slash command mode (`/` or `/fix`...)
  if (trimmedStart.startsWith('/')) {
    const query = trimmedStart.toLowerCase()
    const matches = activeCommands.filter((cmd) => {
      if (query === '/') return true
      if (cmd.trigger.toLowerCase().startsWith(query)) return true
      if (cmd.aliases?.some((a) => a.toLowerCase().startsWith(query))) return true
      const stripped = query.slice(1)
      if (!stripped) return true
      return (
        cmd.id.toLowerCase().includes(stripped) ||
        cmd.label.toLowerCase().includes(stripped) ||
        cmd.enLabel.toLowerCase().includes(stripped)
      )
    })
    if (matches.length === 0) return null
    const chosen = pickAt(matches, cycleIndex)
    const text = commandPrompt(chosen, isEn)
    const triggerSuffix =
      chosen.trigger.toLowerCase().startsWith(query) && chosen.trigger.length > query.length
        ? chosen.trigger.slice(query.length)
        : undefined
    return {
      id: `slash:${chosen.id}`,
      text,
      suffix: triggerSuffix,
      label: `${chosen.trigger} · ${commandLabel(chosen, isEn)}`,
      source: 'slash',
      action: chosen.action,
      matchCount: matches.length,
    }
  }

  const safeSuggestions = collectSafeSuggestions(suggestionHint, nextReplySuggestions)

  // 2. Empty composer: ONLY offer predicted next-reply suggestions (never repeat past prompts or dump `/fix`)
  if (input.length === 0) {
    if (safeSuggestions.length === 0) return null
    const chosenText = pickAt(safeSuggestions, cycleIndex)
    return {
      id: `suggestion:${chosenText.slice(0, 32)}`,
      text: chosenText,
      label: chosenText,
      source: 'suggestion',
      matchCount: safeSuggestions.length,
    }
  }

  // 3. Non-empty single-line prefix completion (matching next-reply suggestions first, then session history >= 2 chars)
  const lower = input.toLowerCase()
  const prefixPool: ComposerTabCandidate[] = []
  const seen = new Set<string>()

  for (const suggestion of safeSuggestions) {
    if (suggestion.length <= input.length) continue
    if (!suggestion.toLowerCase().startsWith(lower)) continue
    if (seen.has(suggestion)) continue
    seen.add(suggestion)
    prefixPool.push({
      id: `suggestion:prefix:${suggestion.slice(0, 24)}`,
      text: suggestion,
      suffix: suggestion.slice(input.length),
      label: suggestion,
      source: 'suggestion',
      matchCount: 1,
    })
  }

  if (input.trim().length >= 2) {
    for (const item of history) {
      if (!isHistorySafePrompt(item)) continue
      if (item.length <= input.length) continue
      if (!item.toLowerCase().startsWith(lower)) continue
      if (seen.has(item)) continue
      seen.add(item)
      prefixPool.push({
        id: `history:${item.slice(0, 32)}`,
        text: item,
        suffix: item.slice(input.length),
        label: item,
        source: 'history',
        matchCount: 1,
      })
    }
  }

  if (prefixPool.length === 0) return null
  const chosen = pickAt(prefixPool, cycleIndex)
  return { ...chosen, matchCount: prefixPool.length }
}
