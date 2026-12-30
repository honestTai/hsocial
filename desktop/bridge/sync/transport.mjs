/** @import { Link, Mesh, Peer, Grant, Payload } from './types.mjs' */
import { deviceIdFor } from '../mobile-noise.mjs'
import { manageSpec, runManage } from '../remote-manage.mjs'
import { requireSync, writable } from './values.mjs'

// Headless servers deliberately have no desktop management login. A mutually
// approved pairing can grant just these four RPCs on the existing Noise tunnel.
// Reconnects and introductions cannot manufacture a new reciprocal grant.
/** @param {Mesh} mesh @param {Link} link @param {{hostId:string,remoteStaticKey:string,method:string,params?:Payload}} args */
export async function reversePeerRpc(mesh, link, args) {
  const { hostId, remoteStaticKey, method, params = {} } = args
  const saved = mesh.saved.get(hostId)
  if (!method.startsWith('sync.') || !saved?.headless || !saved.syncGrant) return link.handleExternalPeerRpc(args)
  const deviceId = deviceIdFor(Buffer.from(remoteStaticKey, 'base64url'))
  const spec = manageSpec(method)
  requireSync(spec)
  const ceiling = saved.syncGrant
  const grant = params.permissionCeiling === 'readonly' ? 'readonly'
    : params.permissionCeiling === 'confirm_writes' && writable(ceiling) ? 'confirm_writes' : ceiling
  const check = () => {
    const live = mesh.saved.get(hostId)
    requireSync(link.settings.enabled && !link.disposed && live?.headless && live.syncGrant === ceiling &&
      mesh.matchesSavedPeerIdentity(hostId, deviceId) && params.expectedHostId === link.identity?.hostId &&
      (!spec.write || writable(grant)))
  }
  check()
  const result = await runManage(spec, method, params, link.dispatch, { grant, peerHostId: hostId, deviceId, check })
  check()
  return result
}

// A daemon stores incoming desktops in devices.json, not peers.json. Route
// only sync traffic via that exact authenticated tunnel, never a name lookup.
/** @param {Mesh} mesh @param {Link} link */
export function syncTransport(mesh, link) {
  const inbound = () => (link.devices || []).filter(d => d.role === 'peer' && d.hostId &&
    /^[a-z2-7]{26}$/.test(d.hostId) && !mesh.saved?.has(d.hostId) && link.getDeviceGrantState(d.deviceId).valid)
  const status = () => {
    const snapshot = mesh.status()
    if (!link.headless) return snapshot
    const peers = [...snapshot.peers]
    const devices = inbound()
    for (const d of devices) {
      if (devices.some(other => other !== d && other.hostId === d.hostId)) continue
      peers.push({ hostId: d.hostId, deviceId: d.deviceId, pairedAt: d.pairedAt, name: d.name, grant: d.grant, revoked: false,
        online: !!link.getOpenInboundPeer(d.hostId, d.deviceId) })
    }
    return { ...snapshot, peers }
  }
  return {
    status,
    // MobileLink's grant counter fences live requests, but starts over on process restart.
    volatileGrantEpoch: true,
    /** @param {Peer} peer */
    epochFor(peer) { return link.getDeviceGrantState(peer.deviceId).epoch },
    /** @param {Peer} peer @returns {Grant|null} */
    grantFor(peer) {
      if (link.disposed || !link.settings.enabled || mesh.disposed) return null
      const state = link.getDeviceGrantState(peer.deviceId)
      const saved = mesh.saved?.get(peer.hostId)
      if (saved?.headless) return saved.syncGrant || null
      const device = link.devices.find(d => d.deviceId === peer.deviceId)
      return state.valid && device?.role === 'peer' && device.hostId === peer.hostId &&
        device.grant === state.grant ? state.grant : null
    },
    /** @param {string} id @param {string} deviceId */
    matchesSavedPeerIdentity(id, deviceId) {
      if (!link.headless || mesh.saved?.has(id)) return mesh.matchesSavedPeerIdentity(id, deviceId)
      const matches = inbound().filter(d => d.hostId === id)
      return matches.length === 1 && matches[0].deviceId === deviceId && !mesh.disposed && !link.disposed
    },
    /** @param {string} id @param {string} method @param {object} params @param {number} timeout @param {string} deviceId */
    callPeer(id, method, params, timeout, deviceId) {
      if (!link.headless || mesh.saved?.has(id)) return mesh.callPeer(id, method, params, timeout)
      requireSync(method.startsWith('sync.') && this.matchesSavedPeerIdentity(id, deviceId))
      return link.callInboundPeer(id, method, params, timeout, deviceId)
    },
  }
}
