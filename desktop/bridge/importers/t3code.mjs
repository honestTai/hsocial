// @ts-check
import { join } from 'node:path'

/** @type {import('./shared.mjs').Adapter} */
export const adapter = {
  id: 't3code', countKey: 't3code', agentId: 'codex', pattern: /\.jsonl?$/i,
  roots: ({ home, roaming }) => [join(home, '.t3code'), join(roaming, 't3code'), join(home, 'Library', 'Application Support', 't3code')],
  parse(rows, log) {
    for (const row of rows) {
      log.metadata(row)
      const messages = row.messages || row.turns
      if (Array.isArray(messages)) {
        log.id ||= row.id || ''
        for (const message of messages) log.add(message)
      } else log.add(row.message && typeof row.message === 'object' ? row.message : row, log.updated)
    }
  },
}
