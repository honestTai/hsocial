import { paired } from './registry.mjs'
import { PromptReceipts, selectedServers } from '../execution-context.mjs'
import { fail } from '../mcp/policy-store.mjs'
import { getAgentMcpCapabilities } from '../mcp/runtime-planner.mjs'
import { remoteMcpInput, remoteMcpResult, policyFields } from '../mcp/remote.mjs'
import { peerOAuth } from '../mcp/peer-oauth.mjs'
import { exportSync, importSync, syncToPeers } from '../mcp/sync.mjs'

const receipts = new WeakMap()
const id = p => p.instanceId ?? p.id
function method(action, effect, execute) {
  return paired(effect, async (params, ctx, target, remote) => {
    const reg = ctx.mcpRegistry || ctx.workbenchManager.mcpRegistry
    const p = remote ? remoteMcpInput('mcp.' + action, params) : params
    const peer = !remote && ['oauthStart','oauthUrl','oauthCancel','oauthSignOut'].includes(action) && p.hostId && p.hostId !== 'local' && p.hostId !== reg.host
    if (p.expectedHostId != null && p.expectedHostId !== (peer ? p.hostId : reg.host)) throw fail('目标主机已变更', 'invalid_target')
    const run = async () => {
      if (peer) return peerOAuth(reg, ctx.peerMesh, action, { ...p, instanceId: id(p) })
      const result = await execute(reg, p, remote, ctx)
      return remote ? remoteMcpResult('mcp.' + action, result) : result
    }
    try {
      if (!p.clientRequestId || effect === 'read' || action.startsWith('oauth')) return await run()
      if (!receipts.has(reg)) receipts.set(reg, new PromptReceipts())
      return await receipts.get(reg).run({ ...p, action, sourceDeviceId: remote ? 'paired' : 'local' }, run)
    } catch (e) {
      if (['USAGE','NOT_FOUND','FORBIDDEN','REVISION_CONFLICT','INVALID_CONTEXT','CONFIRM_REQUIRED','MCP_OAUTH_DCR_REQUIRED','MCP_OAUTH_UNSUPPORTED','MCP_OAUTH_ERROR','MCP_OAUTH_CLEANUP_FAILED','UNSAFE_SYNC'].includes(e.code)) throw e
      throw fail('MCP 操作失败，请检查配置或私有目录权限', 'MCP_ERROR')
    }
  })
}
const read = (a, fn) => method(a, 'read', fn)
const write = (a, fn) => method(a, 'write', fn)
const changed = async (reg, promise) => {
  const item = await promise
  return { item, plugin: reg.legacy(item.id) }
}
export const mcpRpcModule = {
  id: 'mcp', methods: {
    'mcp.capabilities': read('capabilities', (r,p) => ({ schemaVersion: 2, hostId: r.host, agentCapabilities: p.agentId ?
      [getAgentMcpCapabilities(p.agentId, p.protocol || r.protocol(p.agentId))] : r.agentList().map(a => getAgentMcpCapabilities(a.id, a.protocol)) })),
    'mcp.list': read('list', (r,p) => r.getSnapshot(p)),
    'mcp.runtime': read('runtime', (r, p, remote, ctx) => r.getRuntimeSnapshot(ctx.acpHost?.mcpHub?.runtimeStats?.())),
    'mcp.get': read('get', (r,p) => r.get(id(p))),
    'mcp.sources': read('sources', (r,p) => ({ sources: id(p) ? r.get(id(p)).sources : r.getSnapshot({ includeHidden: true }).items.flatMap(v => v.sources), files: r.files, sourceErrors: r.sourceErrors })),
    'mcp.refresh': read('refresh', async (r,p) => { await r.refresh(); return r.getSnapshot(p) }),
    'mcp.catalog': read('catalog', r => { const { categories, catalog } = r.getSnapshot(); return { categories, catalog } }),
    'mcp.plan': read('plan', async (r,p) => {
      if (!p.agentId) throw fail('请选择 Agent')
      await r.refresh()
      return r.planner.plan({ agentId: p.agentId, protocol: p.protocol, projectId: p.projectId, mcpServerIds: selectedServers(p.mcpServerIds) })
    }),
    'mcp.previewAdd': read('previewAdd', (r,p,remote) => r.previewAdd({ ...p, marketItem: !remote && p.marketItem ? { ...p.marketItem, trusted: false, origin: 'community' } : null }, { remote })),
    'mcp.check': write('check', (r,p) => r.check(id(p))),
    'mcp.add': write('add', (r,p,remote) => changed(r, r.add({ ...p, marketItem: null }, { remote }))),
    'mcp.update': write('update', (r,p,remote) => changed(r, r.updatePolicy(id(p), p, { ...p, remote }))),
    'mcp.updatePolicy': write('updatePolicy', (r,p) => r.updatePolicy(id(p), Object.fromEntries(policyFields.filter(k => Object.hasOwn(p.patch || p,k)).map(k => [k,(p.patch || p)[k]])), p)),
    'mcp.setEnabled': write('setEnabled', (r,p) => r.setEnabled(id(p), p.enabled, p)),
    'mcp.setShare': write('setShare', (r,p) => r.setShare(id(p), p.shareWithOtherAgents ?? p.enabled, p)),
    'mcp.setSecret': write('setSecret', (r,p,remote) => r.setSecret(id(p), p, { ...p, remote })),
    'mcp.forget': write('forget', (r,p) => r.forget(id(p), p)),
    'mcp.unhide': write('unhide', (r,p) => r.unhide(id(p), p)),
    'mcp.remove': write('remove', (r,p) => r.remove(id(p), p)),
    'mcp.confirmMigration': write('confirmMigration', (r,p) => r.confirmMigration(p)),
    'mcp.syncToPeers': { ...write('syncToPeers', (r,p,_,ctx) => syncToPeers(r, p, ctx.peerMesh)), exposure: 'local' },
    'mcp.syncExport': write('syncExport', (r,p) => exportSync(r, p)),
    'mcp.syncImport': write('syncImport', (r,p) => importSync(r, p.payload)),
    'mcp.oauthStart': { ...write('oauthStart', (r,p) => r.oauthStart(id(p), p)), exposure: 'local' },
    'mcp.oauthUrl': { ...read('oauthUrl', (r,p) => r.oauth.url(r.require(id(p)).id, p.flowId)), exposure: 'local' },
    'mcp.oauthBegin': write('oauthBegin', (r,p,remote) => r.oauthStart(id(p), p, { remote, begin: true })),
    'mcp.oauthFinish': write('oauthFinish', (r,p) => r.oauthFinish(id(p), p)),
    'mcp.oauthCancel': write('oauthCancel', (r,p) => r.oauthCancel(id(p), p)),
    'mcp.oauthSignOut': write('oauthSignOut', (r,p) => r.oauthSignOut(id(p), p)),
  },
}
