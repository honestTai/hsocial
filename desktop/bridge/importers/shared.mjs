// @ts-check
import { createHash } from 'node:crypto'
import { basename, posix } from 'node:path'
import { cleanText } from '../secret-guard.mjs'
import { info, readLocal, walkLocal } from '../safe-local.mjs'

/** @typedef {{kind:'user'|'assistant',at:string,text:string}} Turn
 * @typedef {Record<string,any>} RecordRow
 * @typedef {{home:string,roaming:string}} DataRoots
 * @typedef {{id:string,countKey:string,agentId:string,roots:(roots:DataRoots)=>string[], pattern:RegExp,
 * parse:(rows:RecordRow[],log:Transcript)=>void}} Adapter
 */
const MAX_FILE = 32 * 1024 * 1024

/** @param {unknown} value @param {string} fallback */
function timestamp(value, fallback) {
  const date = new Date(typeof value === 'number' ? value : String(value))
  return Number.isFinite(date.valueOf()) ? date.toISOString() : fallback
}

/** @param {unknown} value */
function messageText(value) {
  if (typeof value === 'string') return cleanText(value).trim()
  if (!Array.isArray(value)) return ''
  return cleanText(value.map(part => typeof part === 'string' ? part :
    ['text', 'input_text', 'output_text', undefined].includes(part?.type) && typeof part?.text === 'string' ? part.text : '')
    .filter(Boolean).join('\n')).trim()
}

/** @param {string} data @param {boolean} json @returns {RecordRow[][]} */
function records(data, json) {
  if (!json) {
    const rows = []
    for (const line of data.split(/\r?\n/)) {
      if (!line.trim()) continue
      try { rows.push(JSON.parse(line)) } catch { /* partial line in a live session */ }
    }
    return rows.some(r => Array.isArray(r?.messages)) ? rows.map(row => [row]) : [rows]
  }
  const value = JSON.parse(data)
  const rows = value?.sessions ?? value?.threads ?? value
  if (!Array.isArray(rows)) return [[rows]]
  return rows.some(r => Array.isArray(r?.messages) || Array.isArray(r?.turns)) ? rows.map(row => [row]) : [rows]
}

export class Transcript {
  id = ''
  cwd = ''
  model = ''
  title = ''
  created = ''
  updated = ''
  /** @type {Turn[]} */
  turns = []

  /** @param {RecordRow} row */
  metadata(row) {
    this.id ||= row.sessionId || row.threadId || ''
    this.cwd ||= row.cwd || row.projectPath || row.project?.path || ''
    this.model = row.model || row.modelId || row.message?.model || this.model
    this.title ||= row.title || ''
    this.created ||= timestamp(row.createdAt || row.timestamp, '')
    this.updated = timestamp(row.updatedAt || row.timestamp, this.updated)
  }

  /** @param {RecordRow} row @param {string} [at] */
  add(row, at = '') {
    if (!row || typeof row !== 'object') return
    const kind = row.role || row.author?.role || row.kind || row.type
    if (!['user', 'assistant'].includes(kind)) return
    const text = messageText(row.content ?? row.text ?? row.message ?? row.parts)
    if (text) this.turns.push({ kind, text, at: timestamp(row.timestamp || row.createdAt || row.at, at || this.created) })
  }

  /** @param {Adapter} adapter @param {string} fallback */
  finish({ id: source, agentId }, fallback) {
    const turns = this.turns
    if (!turns.length) return null
    const projectPath = typeof this.cwd === 'string' && this.cwd ? cleanText(this.cwd) : null
    const normalized = posix.normalize((projectPath || '').replace(/\\/g, '/')).normalize('NFC').replace(/\/$/, '')
    const first = turns[0]
    // Hash before applying file timestamps or the retention limit. Moving a
    // transcript cannot change its identity, even when it has no timestamps.
    const digest = createHash('sha256').update(source + '\0')
    if (this.id) digest.update(String(this.id))
    else {
      digest.update(JSON.stringify(normalized))
      for (const { kind, at, text } of turns) {
        digest.update(JSON.stringify([kind, at, text.replace(/\r\n?/g, '\n').normalize('NFC')]))
      }
    }
    const hash = digest.digest('hex').slice(0, 32)
    for (const turn of turns) turn.at ||= fallback
    const preview = {
      externalId: source + ':' + hash, source, agentId,
      title: (typeof this.title === 'string' && this.title ? cleanText(this.title) : (turns.find(t => t.kind === 'user') || first).text)
        .replace(/\s+/g, ' ').slice(0, 100),
      projectPath, projectName: projectPath ? basename(projectPath) : null,
      modelId: typeof this.model === 'string' && this.model ? cleanText(this.model).slice(0, 160) : null,
      updatedAt: [this.updated, turns[turns.length - 1].at].sort().at(-1) || fallback,
      messageCount: turns.length, truncated: turns.length > 1000, retainedCount: Math.min(1000, turns.length),
    }
    return { preview, turns: turns.slice(-1000), createdAt: this.created || first.at, id: 'acp_import_' + hash.slice(0, 24) }
  }
}

/** @param {Adapter} adapter @param {DataRoots} roots */
export async function* discover(adapter, roots) {
  for (const dir of adapter.roots(roots)) {
    try {
      for await (const file of walkLocal(dir, adapter.pattern, ['node_modules', 'cache', 'cacheddata', 'logs'])) {
        try {
          const st = info(file)
          if (!st?.isFile() || st.size > MAX_FILE) continue
          const data = (await readLocal(file, MAX_FILE)).toString('utf8').replace(/^\uFEFF/, '')
          for (const group of records(data, /\.json$/i.test(file))) {
            const log = new Transcript()
            adapter.parse(group.filter(row => row && typeof row === 'object'), log)
            const item = log.finish(adapter, st.mtime.toISOString())
            if (item) yield item
          }
        } catch { /* Leave unreadable and partial files untouched. */ }
      }
    } catch { /* Optional source is not accessible. */ }
  }
}
