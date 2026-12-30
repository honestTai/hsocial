// @ts-check
import { publicText } from '../secret-guard.mjs'

/** @typedef {import('../wiki-store.mjs').WikiStore} WikiStore
 * @typedef {{vault_id?:string, tag?:string, query:string, limit?:number, slug:string, name:string,
 * title:string, body:string, tags?:string[],sources?:string[],confirm?:boolean,expected_version?:string}} WikiArgs
 * @typedef {{session:{id:string,agentId:string,permissionMode:string},mode:string,ceiling?:string,live:()=>void,approve:(label:string)=>Promise<void>}} Caller
 */
const wikiString = { type: 'string' }
const wikiStrings = { type: 'array', items: wikiString }
/** @param {string} name @param {string} description @param {object} fields @param {string[]} [required] */
const wikiTool = (name, description, fields, required = []) => ({
  name, description, inputSchema: { type: 'object', properties: { vault_id: wikiString, ...fields }, required, additionalProperties: false },
})
export const wikiDefinitions = [
  wikiTool('wiki_list', 'List shared Markdown pages by tag.', { tag: wikiString }),
  wikiTool('wiki_search', 'Search shared knowledge across vaults.', { query: wikiString, limit: { type: 'integer' } }, ['query']),
  wikiTool('wiki_read_raw', 'Read an archived UTF-8 source by name.', { name: wikiString }, ['name']),
  wikiTool('wiki_read', 'Read a page and its version for the next update.', { slug: wikiString }, ['slug']),
  wikiTool('wiki_upsert', 'Create a page or update a slug using expected_version from wiki_read. Never store secrets.', {
    confirm: { type: 'boolean' }, expected_version: wikiString, title: wikiString, body: wikiString, slug: wikiString, tags: wikiStrings, sources: wikiStrings,
  }, ['title', 'body', 'confirm']),
]
export const wikiTools = new Set(wikiDefinitions.map(def => def.name))
export const wikiReadTools = [...wikiTools].filter(name => name !== 'wiki_upsert')
export const wikiClaudeTools = wikiReadTools.map(name => 'mcp__workbench_agents__' + name).join(',')
export const wikiInstructions = '- 全局 Wiki 可跨设备自动同步，勿存密钥。wiki_upsert 需 confirm: true，更新用 wiki_read 的版本作 expected_version。遇 #sync-conflict，核对副本与原页，合并后请用户确认清理副本。'

/** @param {string} command */
export function isWikiReadCommand(command) {
  return wikiReadTools.some(name => command === 'workbench_agents__' + name || command === 'mcp__workbench_agents__' + name)
}

/** @param {WikiStore} store @param {string} tool @param {WikiArgs} args @param {Caller} caller */
export async function wikiCall(store, tool, args, { session, mode, ceiling, live, approve }) {
  const vaultId = args.vault_id
  switch (tool) {
    case 'wiki_list': return store.listPages({ vaultId, tag: args.tag })
    case 'wiki_search': return store.search({ vaultId, query: args.query, limit: args.limit })
    case 'wiki_read': {
      const { page } = await store.readPage({ vaultId, slug: args.slug })
      return { page, version: page.version }
    }
    case 'wiki_read_raw': return store.readRaw({ vaultId, name: args.name })
    case 'wiki_upsert':
      live()
      if (mode === 'readonly' || session.permissionMode === 'readonly' || (ceiling && !['confirm_writes', 'full'].includes(ceiling))) throw new Error('只读任务不能写入知识库')
      if (args.confirm !== true) throw new Error('写入知识库需要明确传入 confirm: true')
      if (mode !== 'full' || ceiling === 'confirm_writes') {
        const [vault, slug, title] = [vaultId ?? 'global', args.slug ?? '(new)', args.title]
          .map(value => JSON.stringify(publicText(value)))
        await approve('wiki_upsert [vault_id=' + vault + ', slug=' + slug + ', title=' + title + ']')
      }
      live()
      const saved = await store.savePage({
        vaultId, mode: args.expected_version !== undefined ? 'update' : 'create',
        title: args.title, slug: args.slug, body: args.body, tags: args.tags,
        sources: args.sources, expectedVersion: args.expected_version, sessionId: session.id, agentId: session.agentId })
      return { ...saved, version: saved.page.version }
    default: throw new Error('未知知识库工具')
  }
}
