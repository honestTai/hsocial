/** @import { Boundary, EngineOptions, Link, MemoryStore, Mesh, Payload } from '../sync/types.mjs' */
/** @typedef {{syncEngine:PeerSyncEngine}} Context */
import { desktop, paired } from './registry.mjs'
import { PeerSyncEngine } from '../sync/sync-engine.mjs'
import { MemorySyncDomain } from '../sync/memory-domain.mjs'
import { WikiSyncDomain } from '../sync/wiki-domain.mjs'
import { syncTransport } from '../sync/transport.mjs'
export { reversePeerRpc } from '../sync/transport.mjs'

/** @param {'read'|'write'} effect @param {(params:Payload, ctx:Context)=>unknown} handler */
const local = (effect, handler) => ({ ...desktop(effect, handler), targets: ['desktop', 'daemon'] })
/** @param {string} method @param {'read'|'write'} [effect] */
const remote = (method, effect = 'read') => paired(effect, async (/** @type {Payload} */ params, /** @type {Context} */ { syncEngine }, _target, isRemote) => {
  if (!isRemote || !syncEngine) throw new Error('仅限已配对设备同步')
  try {
    /** @type {Boundary} */
    const boundary = {}
    const result = await syncEngine.receive(method, params, boundary)
    boundary.verify?.()
    return result
  } catch { throw Object.assign(new Error('同步请求无效或未授权'), { code: 'restricted' }) }
})

export const syncRpc = {
  id: 'sync',
  methods: {
    'sync.status': local('read', (_, { syncEngine }) => syncEngine.status()),
    'sync.configure': local('write', (params, { syncEngine }) => syncEngine.configure(params)),
    'sync.now': local('write', (params, { syncEngine }) => syncEngine.run(params)),
    'sync.manifest': remote('manifest'),
    'sync.pull': remote('pull'),
    'sync.push': remote('push', 'write'),
    'sync.notify': remote('notify'),
  },
}

/** @param {EngineOptions & {peerMesh:Mesh, mobileLink:Link, memoryStore:MemoryStore, wikiStore:import('../wiki-store.mjs').WikiStore}} options */
export function startPeerSync({ peerMesh, mobileLink, memoryStore, wikiStore, emitEvent, ...options }) {
  // PeerMesh.grant is the permission *we* have there. The reverse permission
  // determines what may leave this machine, even on an unsolicited push.
  const transport = syncTransport(peerMesh, mobileLink)
  return new PeerSyncEngine({ peerMesh: transport, emitEvent, grantFor: transport.grantFor, ...options })
    .registerDomain(new MemorySyncDomain(memoryStore))
    .registerDomain(new WikiSyncDomain(wikiStore))
    .init()
}
