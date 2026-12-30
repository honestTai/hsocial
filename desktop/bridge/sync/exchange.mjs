/** @import { Boundary, Counts, Grant, Options, Payload, Peer } from './types.mjs' */
/** @typedef {import('./sync-engine.mjs').PeerSyncEngine} Engine */
import { requireSync, writable } from './values.mjs'

export const counts = () => ({ wikiPulled: 0, wikiPushed: 0, memoryPulled: 0, memoryPushed: 0, conflicts: 0 })
/** @param {unknown} grant @returns {grant is Grant} */
const valid = grant => grant === 'readonly' || writable(grant)
const failed = '该类别同步未完成'

// Keep a stable display order independent of adapter registration or completion.
// Filter by actual outcomes, never by the local settings or requested categories.
/** @param {Record<string,string>} domainErrors @param {Set<string>} succeeded @param {Set<string>} stale */
export function participation(domainErrors = {}, succeeded = new Set(), stale = new Set()) {
  const errors = Object.entries(domainErrors).map(([domain, message]) => ({ domain, message }))
  const order = new Set(['wiki', 'memory', ...succeeded, ...Object.keys(domainErrors), ...stale])
  const attemptedDomains = [...order].filter(id => succeeded.has(id) || stale.has(id) || Object.hasOwn(domainErrors, id))
  const succeededDomains = attemptedDomains.filter(id => succeeded.has(id) && !stale.has(id) && !Object.hasOwn(domainErrors, id))
  const staleDomains = attemptedDomains.filter(id => stale.has(id))
  return { attemptedDomains, succeededDomains, staleDomains, errors }
}

// One guard per request. The caller's outbound grant never substitutes for
// our live authorization of the authenticated reverse device.
/** @param {Engine} engine @param {Peer} peer @param {boolean} [auto] @returns {(id?:string)=>Grant} */
function guard(engine, peer, auto) {
  const { hostId } = peer
  const pairing = engine.pairingGuard(peer)
  const mode = () => engine.settings.peerModes[hostId] ?? 'auto'
  const initialMode = mode()
  const initial = engine.grantFor(peer)
  return id => {
    const current = pairing()
    requireSync(mode() === initialMode && engine.allowed(hostId, auto) &&
      valid(initial) && engine.grantFor(current) === initial && (!id || engine.select([id]).length))
    return initial
  }
}

/** @param {Engine} engine @param {string} method @param {Payload} params @param {Boundary} [boundary] */
export async function receive(engine, method, params, boundary = {}) {
  const { _grant: grant, _deviceId: deviceId, _peerHostId, _check } = params
  const peer = engine.peers().find(p => p.deviceId === deviceId && (!_peerHostId || p.hostId === _peerHostId))
  requireSync(peer && deviceId && valid(grant))
  const unsolicited = method === 'notify' || method === 'push'
  const active = guard(engine, peer, unsolicited)
  /** @param {string} [id] */
  const check = id => {
    _check?.()
    const local = active(id)
    requireSync(grant === 'readonly' || local === 'full' || local === grant)
  }
  check()
  const names = engine.select(params.domains)
  if (method === 'notify') {
    requireSync(peer.hostId === params.sourceHostId)
    engine.hint(peer.hostId, names.filter(id => engine.domains.get(id)?.canRead(grant)))
    return { ok: true }
  }
  if (method === 'push') requireSync(writable(grant))
  /** @type {Payload} */
  const result = method === 'manifest' ? { grant } : {}
  // This closure belongs to the authenticated local request, never the wire.
  // Check again after the engine's promise settles at the RPC boundary.
  boundary.verify = () => {
    check()
    for (const id of names) if (Object.hasOwn(result, id)) check(id)
  }
  const snapshots = new Map()
  if (method !== 'pull') for (const id of names) {
    const domain = engine.domains.get(id)
    requireSync(domain)
    if (domain.canRead(grant)) snapshots.set(id, domain.beginRound?.(peer, method))
  }
  for (const id of names) {
    const domain = engine.domains.get(id)
    requireSync(domain)
    if (!domain.canRead(grant)) continue
    const verify = () => check(id)
    verify()
    if (method === 'manifest') {
      let value
      try { value = await domain.manifest(peer, snapshots.get(id), { inbound: true }) }
      catch {
        verify()
        result.domainErrors ??= {}
        result.domainErrors[id] = failed
        continue
      }
      verify()
      const equal = value.hash && params.known?.[id] === value.hash
      if (equal && domain.canWrite(grant) && engine.allowed(peer.hostId, true)) {
        await domain.matched?.(peer, value, () => { verify(); requireSync(engine.allowed(peer.hostId, true)) })
      }
      result[id] = equal ? { hash: value.hash } : value
    } else {
      const input = params.data?.[id] ?? (id === 'memory' || id === 'wiki' ? params[id] : undefined)
      if (input == null) continue
      if (method === 'pull') result[id] = await domain.pull(input, { peer, check: verify })
      if (method === 'push' && domain.canWrite(grant)) {
        result[id] = await domain.apply(input, { peer, check: verify, baseSnapshot: snapshots.get(id), inboundPush: true })
        engine.publish()
      }
    }
    verify()
  }
  boundary.verify()
  return result
}

/** @param {Engine} engine @param {Peer} peer @param {string[]} names @param {Counts} stats @param {Options} options */
export async function exchange(engine, peer, names, stats, { auto, hint }) {
  const { hostId, deviceId } = peer
  const active = guard(engine, peer, auto)
  /** @type {Record<string,string>} */
  const domainErrors = {}
  /** @type {Record<string,Payload>} */
  const local = {}
  /** @type {Record<string,string>} */
  const known = {}
  const snapshots = new Map(names.map(id => [id, engine.domains.get(id)?.beginRound?.(peer)]))
  /** @param {string} method @param {object} params */
  const call = async (method, params) => {
    active()
    const value = await engine.peerMesh.callPeer(hostId, 'sync.' + method, { ...params, expectedHostId: hostId }, 30_000, deviceId)
    active()
    return value
  }
  for (const id of names) {
    const domain = engine.domains.get(id)
    requireSync(domain)
    try {
      const localGrant = active(id)
      if (!domain.canRead(localGrant) || (domain.canImport && !domain.canImport(localGrant, { auto }))) continue
      const value = await domain.manifest(peer, snapshots.get(id))
      active(id)
      local[id] = value
      known[id] = value.hash
    } catch { domainErrors[id] = failed }
  }
  const requested = Object.keys(local).filter(id => {
    try { active(id); return true } catch { delete known[id]; domainErrors[id] = failed; return false }
  })
  /** @type {Payload} */
  const remote = requested.length ? await call('manifest', { domains: requested, known }) : {}
  const grant = remote.grant
  if (requested.length) requireSync(valid(grant))
  /** @type {Set<string>} */
  const succeeded = new Set()
  /** @type {Set<string>} */
  const stale = new Set()
  let changed = false
  for (const id of requested) {
    const domain = engine.domains.get(id)
    requireSync(domain)
    if (!domain.canRead(grant)) continue
    if (remote.domainErrors?.[id]) { domainErrors[id] = failed; continue }
    if (!remote[id]) continue
    const check = () => active(id)
    const exportAllowed = () => domain.canRead(check())
    const checkImport = () => {
      const localGrant = check()
      requireSync(domain.canImport ? domain.canImport(localGrant, { auto }) : domain.canRead(localGrant))
    }
    /** @param {string} method @param {unknown} value */
    const transfer = async (method, value) => {
      checkImport()
      if (method === 'push') requireSync(domain.canWrite(grant) && exportAllowed())
      const result = await call(method, { data: { [id]: value } })
      checkImport()
      requireSync(result?.[id])
      return result[id]
    }
    try {
      checkImport()
      if (local[id].hash && remote[id].hash === local[id].hash) {
        await domain.matched?.(peer, local[id], checkImport)
      } else {
        changed = true
        const outcome = await domain.reconcile(remote[id], {
          peer, grant, check: checkImport, checkImport, stats, hint, exportAllowed, baseSnapshot: snapshots.get(id) ?? {},
          markStale: () => stale.add(id), retry: () => { checkImport(); engine.schedule(hostId, [id]) },
          pull: request => transfer('pull', request), push: value => transfer('push', value),
          notify: () => { requireSync(exportAllowed()); return call('notify', { sourceHostId: engine.localHostId, domains: [id] }) },
        }, local[id])
        if (outcome?.stale) stale.add(id)
      }
      checkImport()
      if (!stale.has(id)) succeeded.add(id)
    } catch { domainErrors[id] = failed }
  }
  const report = participation(domainErrors, succeeded, stale)
  if (report.staleDomains.length) return { ...report, ...(report.errors.length ? { domainErrors } : {}), needsResync: true }
  if (report.errors.length) return { ...report, domainErrors }
  return succeeded.size ? { ...report, unchanged: !changed } : { ...report, skipped: 'no-shared-domains' }
}
