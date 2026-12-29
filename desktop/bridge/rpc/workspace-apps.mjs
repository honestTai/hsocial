import { HsocialError } from '../../../dist/core/errors.js'
import { READ_ACTIONS } from '../../../dist/core/vocab.js'
import { MobileLink } from '../mobile-link.mjs'
import { desktop, paired } from './registry.mjs'

// The registry forwards the input object unchanged but only exposes a boolean
// remote flag. Bind authority to this freshly constructed, in-process object.
const callerContexts = new WeakMap()
function callerContext(input) {
  const caller = callerContexts.get(input)
  // A cold-start dispatch can have waited for plugin discovery.
  caller?.check()
  return caller?.ctx
}
const grants = ['readonly', 'confirm_writes', 'full']
function tighterGrant(grant, requested = grant) {
  return grants[Math.min(grants.indexOf(grant), grants.indexOf(requested))] ?? 'readonly'
}
function assetPath(p) {
  if (p.path !== undefined && typeof p.path !== 'string') throw new HsocialError('invalid_params', '资源路径必须是字符串')
  return p.path
}
const id = (params) => params.pluginId ?? params.id
export const WORKSPACE_CALL_TIMEOUT_MS = 90_000

export const workspaceAppsRpc = {
  id: 'workspaceApps',
  methods: {
    'workspaceApps.list': paired('read', (p, { workspaceAppManager }, _target, remote) =>
      workspaceAppManager.list({ remote, ...callerContext(p) })),
    'workspaceApps.getUiUrl': desktop('read', (p, { workspaceAppManager }) => workspaceAppManager.getUiUrl(id(p))),
    'workspaceApps.readAsset': paired('read', (p, { workspaceAppManager }) => workspaceAppManager.readUiAsset(id(p), assetPath(p))),
    'workspaceApps.call': paired('write', (p, { workspaceAppManager }, target, remote) =>
      workspaceAppManager.callPluginMethod(id(p), p.method, p.params, { target, remote, ...callerContext(p) })),
    'workspaceApps.setEnabled': paired('write', (p, { workspaceAppManager }) => {
      callerContext(p)
      return workspaceAppManager.setEnabled(id(p), p.enabled)
    }),
    'workspaceApps.sync': paired('write', (p, { workspaceAppManager }) => {
      callerContext(p)
      return workspaceAppManager.sync()
    }),
  },
}

const reads = new Set([
  'plugin.getRuntime', 'platforms.list', 'platforms.health', 'schedules.list', 'datasets.query', 'datasets.score', 'storage.get',
])
const writes = new Set([
  'schedules.upsert', 'schedules.toggle', 'schedules.runNow', 'datasets.append', 'storage.set', 'storage.delete',
  'service.call', 'media.grantStreamUrl',
])

// Apply the same allowlist at the handset's first hop and at the executing host.
function workspaceRequest(method, p) {
  switch (method) {
    case 'workspaceApps.list': return { grant: 'readonly', input: {} }
    case 'workspaceApps.readAsset':
      return { grant: 'readonly', input: { pluginId: id(p), ...(assetPath(p) === undefined ? {} : { path: p.path }) } }
    case 'workspaceApps.setEnabled': return { grant: 'full', input: { pluginId: id(p), enabled: p.enabled } }
    case 'workspaceApps.sync': return { grant: 'full', input: {} }
    case 'workspaceApps.call': {
      const params = p.params && typeof p.params === 'object' && !Array.isArray(p.params) ? p.params : {}
      const read = p.method === 'platforms.invoke' ? READ_ACTIONS.has(params.action) : reads.has(p.method)
      if (!read && p.method !== 'platforms.invoke' && !writes.has(p.method)) break
      return {
        grant: read ? 'readonly' : 'confirm_writes', timeoutMs: WORKSPACE_CALL_TIMEOUT_MS,
        input: { pluginId: id(p), method: p.method, params },
      }
    }
  }
  throw new HsocialError('FORBIDDEN', '不支持远程调用此插件方法')
}

export class WorkspaceMobileLink extends MobileLink {
  _meshManageSpec(method, params) {
    if (!method.startsWith('workspaceApps.')) return super._meshManageSpec(method, params)
    const spec = workspaceRequest(method, params)
    return { ...spec, write: spec.grant !== 'readonly' }
  }

  async handleMethod(peer, method, params = {}) {
    if (!method.startsWith('workspaceApps.')) return super.handleMethod(peer, method, params)
    if (!peer.deviceId || peer.screenOnly || !this._checkPeerEligibility(peer).ok) throw new HsocialError('FORBIDDEN', '设备未获授权')
    if (params.expectedHostId != null && params.expectedHostId !== this.identity?.hostId) throw new HsocialError('invalid_target', '目标设备与请求不一致')
    const { grant, input } = workspaceRequest(method, params)
    const live = this.getDeviceGrantState(peer.deviceId)
    const effectiveCeiling = tighterGrant(tighterGrant(peer.grant, params.permissionCeiling), live.grant)
    const check = this._manageCheck(peer, { grant }, effectiveCeiling)
    const ctx = Object.freeze({ remote: true, permissionCeiling: effectiveCeiling, deviceId: peer.deviceId, grantEpoch: live.epoch })
    callerContexts.set(input, { ctx, check })
    const result = await this.dispatch(method, input, ctx)
    if (grant === 'readonly') check()
    return result
  }
}
