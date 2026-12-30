// @ts-check
import { join } from 'node:path'

/** @type {import('./shared.mjs').Adapter} */
export const adapter = {
  id: 'codex', countKey: 'codex', agentId: 'codex', pattern: /\.jsonl$/i,
  roots: ({ home, roaming }) => [join(home, '.codex', 'sessions')],
  parse(rows, log) {
    const seen = new Map()
    for (const row of rows) {
      const payload = row.payload || {}
      const meta = row.type === 'session_meta' || row.type === 'turn_context'
      log.metadata(meta ? { ...payload, timestamp: payload.timestamp || row.timestamp } : row)
      if (row.type === 'session_meta') log.id ||= payload.id || ''
      const size = log.turns.length
      if (row.type === 'event_msg') {
        if (['user_message', 'agent_message'].includes(payload.type)) {
          log.add({ role: payload.type === 'user_message' ? 'user' : 'assistant', text: payload.message }, log.updated)
        }
      } else if (row.type === 'response_item') {
        if (payload.type === 'message') log.add(payload, log.updated)
      } else if (!meta) log.add(row)
      const turn = log.turns.at(-1)
      if (!turn || size === log.turns.length) continue
      // A single message may appear on both channels. Keep genuine repetitions.
      const key = turn.kind + ':' + turn.text
      const prev = seen.get(key)
      if (prev && prev.channel !== row.type && (turn.at === prev.at ||
          Math.abs(Date.parse(turn.at) - Date.parse(prev.at)) <= 1000)) {
        log.turns.pop()
        seen.delete(key)
      } else seen.set(key, { channel: row.type, at: turn.at })
    }
    log.turns.sort((a, b) => a.at.localeCompare(b.at))
  },
}
