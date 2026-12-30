export type QuoteSourceKind = 'assistant' | 'user' | 'artifact' | 'image' | 'file' | 'code' | 'diff' | 'tool'

export type QuoteDeliveryStatus = 'delivered' | 'queued' | 'no_target'

export interface ComposerQuote {
  id: string
  text: string
  sourceLabel: string
  sourceKind: QuoteSourceKind
  sourcePath?: string
  /** Target composer scope (e.g. draftId) so queued quotes never leak into another host or unrelated session. */
  targetScope?: string
  deliveryStatus?: QuoteDeliveryStatus
}

type QuoteListener = (quote: ComposerQuote) => void

interface ScopedListener {
  fn: QuoteListener
  scope: string | null
}

const listeners = new Set<ScopedListener>()
const pendingQueue: ComposerQuote[] = []
let activeQuoteTargetScope: string | null = null

/** Updates the active host/session quote target scope whenever the user navigates sessions or devices. */
export function setActiveQuoteTargetScope(scope: string | null): void {
  activeQuoteTargetScope = scope || null
}

export function getActiveQuoteTargetScope(): string | null {
  return activeQuoteTargetScope
}

function scopeMatches(quoteScope: string | undefined, subscriberScope: string | null): boolean {
  if (!quoteScope) return subscriberScope === null || activeQuoteTargetScope === subscriberScope
  if (!subscriberScope) return false
  return quoteScope === subscriberScope
}

export function pushSelectionQuote(input: Omit<ComposerQuote, 'id'>): ComposerQuote {
  const cleanedText = input.text.replace(/\r\n/g, '\n').trim().slice(0, 4000)
  const resolvedScope = input.targetScope ?? activeQuoteTargetScope ?? undefined
  const quote: ComposerQuote = {
    id: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    text: cleanedText,
    sourceLabel: (input.sourceLabel || 'AI 内容').trim().slice(0, 96),
    sourceKind: input.sourceKind || 'assistant',
    ...(input.sourcePath ? { sourcePath: input.sourcePath.slice(0, 320) } : {}),
    ...(resolvedScope ? { targetScope: resolvedScope } : {}),
  }

  let delivered = false
  for (const sub of listeners) {
    if (!scopeMatches(quote.targetScope, sub.scope)) continue
    delivered = true
    try {
      sub.fn(quote)
    } catch {}
  }

  // Only queue when bound to an explicit target scope; never allow unbound quotes to jump across hosts/sessions.
  if (delivered) {
    quote.deliveryStatus = 'delivered'
  } else if (quote.targetScope) {
    quote.deliveryStatus = 'queued'
    pendingQueue.push(quote)
    while (pendingQueue.length > 6) pendingQueue.shift()
  } else {
    quote.deliveryStatus = 'no_target'
  }
  return quote
}

export function subscribeSelectionQuotes(fn: QuoteListener, scope?: string | null): () => void {
  const normalizedScope = scope ?? null
  const entry: ScopedListener = { fn, scope: normalizedScope }
  listeners.add(entry)
  if (normalizedScope) {
    activeQuoteTargetScope = normalizedScope
  }
  if (pendingQueue.length > 0 && normalizedScope) {
    const matched: ComposerQuote[] = []
    for (let i = pendingQueue.length - 1; i >= 0; i--) {
      if (pendingQueue[i].targetScope === normalizedScope) {
        matched.unshift(pendingQueue[i])
        pendingQueue.splice(i, 1)
      }
    }
    for (const q of matched) {
      try {
        fn(q)
      } catch {}
    }
  }
  return () => {
    listeners.delete(entry)
  }
}

export function formatQuotedPrompt(quotes: ComposerQuote[], userText: string): string {
  const cleanUser = userText.trim()
  if (!quotes || quotes.length === 0) return cleanUser
  const blocks = quotes.map((q) => {
    const header =
      q.sourcePath && q.sourcePath !== q.sourceLabel
        ? `> [引用 · ${q.sourceLabel} (${q.sourcePath})]`
        : `> [引用 · ${q.sourceLabel}]`
    const bodyLines = q.text
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
    return `${header}\n${bodyLines}`
  })
  const quotedSection = blocks.join('\n\n')
  return cleanUser ? `${quotedSection}\n\n${cleanUser}` : `${quotedSection}\n\n请针对以上引用内容进一步说明或修改。`
}

export interface ParsedUserMessageWithQuotes {
  quotes: Array<{ sourceLabel: string; text: string }>
  body: string
}

/**
 * Parses our structured `> [引用 · ...]` quote blocks at the top of a sent user message
 * so chat bubbles can render them as clean quote cards above the user's reply.
 */
export function parseQuotedUserMessage(raw: string): ParsedUserMessageWithQuotes {
  if (!raw || !raw.startsWith('> [引用 · ')) {
    return { quotes: [], body: raw }
  }
  const lines = raw.split('\n')
  const quotes: Array<{ sourceLabel: string; text: string }> = []
  let i = 0
  while (i < lines.length) {
    const headerMatch = /^> \[引用 · ([^\]]+)\]$/.exec(lines[i])
    if (!headerMatch) break
    const sourceLabel = headerMatch[1].trim()
    i += 1
    const bodyLines: string[] = []
    while (i < lines.length && lines[i].startsWith('>')) {
      bodyLines.push(lines[i].replace(/^> ?/, ''))
      i += 1
    }
    quotes.push({ sourceLabel, text: bodyLines.join('\n').trim() })
    while (i < lines.length && lines[i].trim() === '') i += 1
  }
  if (quotes.length === 0) return { quotes: [], body: raw }
  return { quotes, body: lines.slice(i).join('\n').trim() }
}
