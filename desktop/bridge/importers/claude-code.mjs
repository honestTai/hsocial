// @ts-check
import { join } from 'node:path'

/** @type {import('./shared.mjs').Adapter} */
export const adapter = {
  id: 'claude-code', countKey: 'claudeCode', agentId: 'claude-code', pattern: /\.jsonl$/i,
  roots: ({ home, roaming }) => [join(home, '.claude', 'projects')],
  parse(rows, log) {
    for (const row of rows) {
      if (row.isSidechain) continue
      log.metadata(row)
      log.add(typeof row.message === 'object' ? { role: row.type, ...row.message } : row, log.updated)
    }
  },
}
