/** @typedef {{kind:string, text?:string, summary?:string, status?:string, title?:string, datasetIds?:string[]}} Entry
 * @typedef {{getDataset?:(id:string)=>{title:string,count:number}|undefined}} Store */
import { cleanText } from '../secret-guard.mjs'
import { wikiSection } from './wiki-references.mjs'

const MAX_TOTAL_CHARS = 14000
const header = [
  '<hsocial_session_history>',
  '以下是当前会话的前序对话、已执行工具与结果记录（用户可能在中途从其他 Agent 切换至你，或重连恢复了当前会话）：',
  '- 请直接无缝继承以下全部上下文理解用户意图；',
  '- 若用户最新输入为「继续」「重试」「接着做」等简短指令，请立即承接上面尚未完成的用户目标继续执行，切勿回答“这是全新会话/暂无上下文”！',
  '- 前序已成功采集入库的数据集无需重复执行相同抓取命令。',
  '',
].join('\n') + '\n'
const footer = '\n</hsocial_session_history>'
/** @param {unknown} value */
const safe = value => cleanText(String(value || '')).replace(/<\/?hsocial_session_history>/gi, '')

/** @param {Entry} entry @param {Store|null} store */
function render(entry, store) {
  if (entry.kind === 'tool') {
    const step = safe(entry.title || '数据整理与分析').trim().slice(0, 120)
    const status = safe(entry.status || 'done').slice(0, 80)
    const labels = []
    if (store && Array.isArray(entry.datasetIds)) {
      for (const id of entry.datasetIds.slice(0, 32)) {
        const ds = store.getDataset?.(id)
        labels.push(safe(ds ? `${ds.title} (${ds.count} 条)` : id).slice(0, 240))
      }
    }
    return `[前序步骤 (${status})]: ${step}${labels.length ? ' → 已入库数据集：' + labels.join('、') : ''}`.slice(0, 2600)
  }
  const text = safe(entry.text).trim()
  if (!text) return ''
  if (entry.kind === 'error') return `[前序代理异常中断（用户已切换或重试，请由你接手完成前序目标）]: ${text.slice(0, 600)}`
  const body = text.length > 2600 ? text.slice(0, 1300) + '…' + text.slice(-1299) : text
  return (entry.kind === 'user' ? '[历史用户输入]:\n' : '[前序助手回复]:\n') + body
}

/** @param {Entry[]} priorEntries @param {Store|null} [store] */
export function buildSessionContextHandoff(priorEntries, store = null) {
  if (!Array.isArray(priorEntries) || !priorEntries.length) return ''
  const boundary = priorEntries.findLastIndex(e => e?.kind === 'compaction')
  const summary = safe(priorEntries[boundary]?.summary).trim().slice(0, 3200)
  const history = priorEntries.slice(boundary + 1).filter(e => ['user', 'assistant', 'tool', 'error'].includes(e?.kind))
  const first = history.findIndex(e => e.kind === 'user')
  const latest = history.findLastIndex(e => e.kind === 'user' && safe(e.text).trim())
  const tail = Math.max(0, history.length - 18)
  // Reserve in priority order, emit in transcript order. Truncate only after masking.
  const chunks = new Map()
  let left = MAX_TOTAL_CHARS - header.length - footer.length
  /** @param {number} index @param {string} chunk */
  const reserve = (index, chunk) => {
    if (chunks.has(index) || !chunk || left < 32) return
    const value = chunk.slice(0, left)
    chunks.set(index, value)
    left -= value.length + 2
  }
  /** @param {number} i */
  const take = i => {
    if (i >= 0 && left >= 32 && !chunks.has(i)) reserve(i, render(history[i], store))
  }
  if (latest < 0 && boundary >= 0) {
    const prior = priorEntries.findLast(e => e?.kind === 'user' && safe(e.text).trim())
    if (prior) {
      const instruction = safe(prior.text).trim().replaceAll('\r\n', '\n')
      const lines = summary.replaceAll('\r\n', '\n')
      if (lines !== instruction && !lines.split('\n').some(line => line.trim() === instruction)) reserve(-3, render(prior, store))
    }
  }
  take(latest)
  const last = history.length - 1
  if (last > latest) take(last)
  const reply = history.findLastIndex(e => e.kind === 'assistant' || e.kind === 'error')
  if (reply > latest) take(reply)
  if (summary) reserve(-2, `[已压缩前序上下文摘要]:\n${summary}`)
  const wiki = wikiSection(priorEntries)
  if (wiki) reserve(-1, wiki.split('\n').reduce((out, line) => {
    const next = out ? out + '\n' + line : line
    return next.length <= left ? next : out
  }, ''))
  take(first)
  if (first >= 0 && first < tail) reserve(first + 0.5, '...（中间较早的历史对话轮次已省略）...')
  for (let i = last; i >= tail; i--) take(i)
  const lines = [...chunks].sort(([a], [b]) => a - b).map(([, value]) => value)
  return lines.length ? header + lines.join('\n\n').toWellFormed() + footer : ''
}
