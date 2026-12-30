/** @import { Bases, Check, Context, Grant, Manifest, Options, Page, Peer, Round, State, WikiEntry, WikiPayload, WikiRow } from './types.mjs' */
import { WikiRound } from './wiki-round.mjs'
import { WikiJournal, recoverWiki } from './wiki-journal.mjs'
import { versionOf } from '../wiki/frontmatter.mjs'
import { CONFLICT_MAX } from '../wiki/io.mjs'
import { compare, nextTime, requireSync, timestamp, writable } from './values.mjs'
import { hash, incoming, key, localRow, planWikiBatch, slugIdentity } from './wiki-merge.mjs'

// Even a fully escaped JSON string must fit the 32 MiB Noise message limit.
const LIMIT = 4
/** @template T @param {T[]} rows */
function* batches(rows) {
  for (let i = 0; i < rows.length; i += LIMIT) yield rows.slice(i, i + LIMIT)
}
/** @param {WikiRow[]} rows */
function payload(rows) {
  return { pages: rows.filter(r => !r.deletedAt), tombstones: rows.filter(r => r.deletedAt) }
}
/** @param {Map<string, WikiRow>} rows @returns {WikiEntry[]} */
function entries(rows) {
  return [...rows.values()].map(({ slug, version }) => ({ slug, version })).sort((a, b) => compare(a.slug, b.slug))
}
/** @param {State} data @param {Pick<WikiRow,"slug"|"originHostId"> & Partial<WikiRow>} row */
function remember(data, row) {
  const { slug, version, updatedAt, originHostId, deletedAt, baseVersion } = row
  if (deletedAt) {
    requireSync(baseVersion)
    delete data.origins[slug]
    data.tombstones[slug] = { slug, deletedAt, baseVersion, originHostId }
  } else {
    requireSync(version && updatedAt)
    delete data.tombstones[slug]
    data.origins[slug] = { version, updatedAt, originHostId }
  }
}

/** @param {State} data @param {Pick<Peer,'hostId'|'name'>} peer @param {string} slug @param {string} conflictSlug */
function noteConflict(data, peer, slug, conflictSlug) {
  if (data.recentConflicts.some(c => c.conflictSlug === conflictSlug)) return 0
  data.recentConflicts.unshift({ slug, conflictSlug, peerHostId: peer.hostId,
    peerName: peer.name, at: new Date().toISOString() })
  data.recentConflicts.length = Math.min(data.recentConflicts.length, 30)
  return 1
}

export class WikiSyncDomain {
  id = 'wiki'
  setting = 'syncWiki'
  /** @param {Grant} grant */
  canRead = grant => grant === 'readonly' || writable(grant)
  canWrite = writable
  /** @param {Grant} grant @param {Options} options */
  canImport = (grant, { auto }) => writable(grant) || (!auto && grant === 'readonly')

  /** @param {import('../wiki-store.mjs').WikiStore} store */
  constructor(store) { this.store = store }

  get engine() { requireSync(this.attached); return this.attached }
  get state() { return this.engine.state }

  /** @param {import('./sync-engine.mjs').PeerSyncEngine} engine */
  attach(engine) {
    this.attached = engine
    const previous = this.store.onChange
    this.store.onChange = async event => {
      await previous(event)
      const { vaultId, slug, action, source, version, updatedAt, redacted } = event
      if (vaultId !== 'global' || redacted) return
      if (source === 'sync') return engine.emitEvent({ channel: 'wiki:changed', vaultId, source })
      try { key(slug) } catch { return }
      const originHostId = engine.localHostId || 'local'
      await this.state.update(data => remember(data, action === 'delete'
        ? { slug, baseVersion: version, deletedAt: nextTime(updatedAt), originHostId }
        : { slug, version, updatedAt: timestamp(updatedAt) ?? updatedAt, originHostId }))
      engine.changed(this.id)
    }
    return () => { this.store.onChange = previous }
  }

  /** @type {WeakMap<Manifest,WikiRound>} */
  rounds = new WeakMap()
  /** @type {Map<string,WeakRef<WikiRound>>} */
  inbound = new Map()

  /** @param {Peer} peer @param {string} [method] @returns {Bases} */
  beginRound(peer, method) {
    // State transactions replace the whole snapshot. Incoming four-page
    // pushes can pin it directly without copying the entire vault each time.
    const bases = this.state.data.lastSynced[peer.hostId] ?? {}
    return method === 'push' ? bases : { ...bases }
  }

  recover() {
    return recoverWiki(this, (data, peer, row, disk) => {
      noteConflict(data, peer, row.slug, row.conflictSlug)
      const bases = data.lastSynced[peer.hostId] ??= {}
      if ((bases[row.slug] ?? null) !== row.expectedBase || disk.get(row.conflictSlug)?.version !== row.copyVersion) return
      const primary = disk.get(row.slug)
      if (primary?.version === row.version && !primary.redacted) remember(data, row)
      else if (row.deletedAt && !primary && !data.tombstones[row.slug]) remember(data, row)
      else return
      if (row.matched) bases[row.slug] = row.version
    })
  }

  /** @param {Peer} peer @param {Bases} [baseSnapshot] */
  async manifest(peer, baseSnapshot = this.beginRound(peer), { inbound = false } = {}) {
    const round = new WikiRound(this)
    const list = await this.store.catalog.inspect(async () => {
      const pages = await round.scan(await this.store.catalog.vault('global'))
      const data = this.state.data
      const rows = new Map()
      for (const slug of new Set([...pages.keys(), ...Object.keys(data.tombstones)])) {
        try { key(slug) } catch { continue }
        const row = localRow(pages.get(slug), slug, data, this.engine.localHostId)
        if (row) rows.set(slug, row)
      }
      return entries(rows)
    })
    const manifest = { hash: versionOf(JSON.stringify(list)), entries: list }
    // The per-peer base is a CAS precondition, never part of the content hash.
    for (const e of list) e.expectedBase = baseSnapshot[e.slug] ?? null
    this.rounds.set(manifest, round)
    if (inbound) this.inbound.set(peer.hostId, new WeakRef(round))
    return manifest
  }

  /** @param {Peer} peer @param {Manifest} manifest @param {Check} check */
  matched(peer, manifest, check) {
    return this.acknowledge(peer, manifest.entries.filter(e => e.expectedBase !== e.version), check)
  }

  /** @param {string[]} slugs @param {Context} ctx */
  async pull(slugs, { peer }) {
    requireSync(Array.isArray(slugs) && slugs.length <= LIMIT)
    const round = this.inbound.get(peer.hostId)?.deref() ?? new WikiRound(this)
    return payload(await round.targets(new Set(slugs.map(key))))
  }

  /** @param {Peer} peer @param {WikiEntry[]} matches @param {Check} [check] */
  async acknowledge(peer, matches, check = () => {}) {
    if (!matches.length) return
    const round = this.inbound.get(peer.hostId)?.deref() ?? new WikiRound(this)
    /** @type {WikiRow[]} */
    const confirmed = []
    await this.store.catalog.transaction(async () => {
      const vault = await this.store.catalog.vault('global')
      await this.state.update(async data => {
        check()
        const bases = data.lastSynced[peer.hostId] ??= {}
        for (const ack of matches) {
          const slug = key(ack.slug)
          if (!hash(ack.version) || (bases[slug] ?? null) !== ack.expectedBase) continue
          const page = await round.target(vault, slug)
          const current = localRow(page, slug, data, this.engine.localHostId)
          if (current?.version !== ack.version) continue
          confirmed.push(current)
          bases[slug] = ack.version
        }
      }, () => {
        check()
        for (const row of confirmed) round.verify(row.slug, row)
      })
    })
  }

  /** @param {WikiPayload} input @param {Context} context */
  async apply({ pages = [], tombstones = [], acks = [], expected = {} }, { peer, check, baseSnapshot = this.beginRound(peer), round, retry, inboundPush }) {
    requireSync(expected && typeof expected === 'object' && !Array.isArray(expected))
    requireSync([pages, tombstones, acks].every(Array.isArray) && pages.length + tombstones.length <= LIMIT && acks.length <= LIMIT)
    const slugs = [...pages, ...tombstones, ...acks].map(row => key(row?.slug))
    requireSync(new Set(slugs.map(slugIdentity)).size === slugs.length)
    /** @type {{count:number, conflicts:number, matches:WikiEntry[], stale:string[]}} */
    const result = { count: 0, conflicts: 0, matches: [], stale: [] }
    if (!slugs.length) return result
    const stale = new Error('Wiki batch requires a fresh manifest')
    const journal = new WikiJournal(this.state.dir, peer)
    round ??= this.inbound.get(peer.hostId)?.deref() ?? new WikiRound(this)
    const revision = this.store.revision
    /** @type {Array<WikiRow|Page>} */
    const verify = []
    try {
      await this.store.applySync((disk, apply, record, protect) => this.state.update(async data => {
        check()
        const rows = [...pages.map(p => incoming(p, peer.hostId, false)), ...tombstones.map(t => incoming(t, peer.hostId, true))]
          .filter(row => row !== null)
        if (inboundPush && rows.length !== pages.length + tombstones.length) throw stale
        requireSync(rows.reduce((n, r) => n + Buffer.byteLength(r.content || ''), 0) <= LIMIT * CONFLICT_MAX)
        const plan = planWikiBatch({ rows, acks, expected: inboundPush ? expected : undefined,
          peerId: peer.hostId, hostId: this.engine.localHostId, baseSnapshot, data, disk })
        if (!plan) throw stale
        for (const { copy } of plan.changes) {
          if (copy?.exists) {
            const saved = disk.get(copy.slug)
            requireSync(saved)
            round.verify(copy.slug, saved)
          } else if (copy) round.verifyAbsent(copy.slug)
        }
        const bases = data.lastSynced[peer.hostId] ??= {}
        for (const ack of plan.confirmations) {
          verify.push(ack)
          bases[ack.slug] = ack.version
        }
        for (const { remote, base, prior, winner, copy } of plan.changes) {
          const { slug } = remote
          if (copy) {
            if (!copy.exists) {
              check()
              protect(slug)
              await journal.prepare(copy, winner, base, winner.version === remote.version, check)
              await apply(copy.slug, copy.content)
              remember(data, copy)
            }
            // A cached conflict file may have been moved by an external editor.
            const savedCopy = disk.get(copy.slug)
            requireSync(savedCopy)
            round.verify(copy.slug, savedCopy)
            verify.push(savedCopy)
            result.conflicts += noteConflict(data, peer, slug, copy.slug)
          }
          if (!plan.copies.has(slugIdentity(slug)) && winner.version !== prior?.version) {
            check()
            const content = winner.deletedAt ? null : winner.content
            requireSync(content !== undefined)
            await apply(slug, content)
            remember(data, winner)
            const saved = disk.get(slug)
            if (saved?.tags.includes('sync-conflict') && slug.includes('--conflict-')) {
              const original = saved.links.at(-1)?.slug
              if (original && slug.startsWith(original + '--conflict-')) result.conflicts += noteConflict(data, peer, original, slug)
            }
            result.count++
          }
          if (winner.version === remote.version) {
            verify.push(winner)
            bases[slug] = winner.version
            result.matches.push({ slug, version: winner.version })
          }
        }
        await record()
      }, () => {
        check()
        for (const row of verify) round.verify(row.slug, row)
      }), check, {
        snapshot: vault => round.forWrite(vault, slugs),
        settled: () => journal.settled(),
      })
      if (this.store.revision === revision + 1) round.revision = revision + 1
    } catch (err) {
      round.revision = -1
      if (err !== stale) throw err
      result.stale = slugs
    }
    if (result.stale.length && !retry) this.engine.schedule(peer.hostId, [this.id])
    return result
  }

  /** @param {Manifest} remote @param {Round} ctx @param {Manifest} manifest */
  async reconcile(remote, ctx, manifest) {
    const { peer, stats, baseSnapshot: bases } = ctx
    const round = this.rounds.get(manifest)
    requireSync(round)
    requireSync(Array.isArray(remote.entries))
    const theirs = new Map(remote.entries.map(e => {
      requireSync(hash(e.version))
      return [key(e.slug), e.version]
    }))
    const remoteBases = new Map(remote.entries.map(e => [e.slug, e.expectedBase ?? null]))
    const ours = new Map(manifest.entries.map(e => [e.slug, e.version]))
    const equal = manifest.entries.filter(e => theirs.get(e.slug) === e.version && bases[e.slug] !== e.version)
    await this.acknowledge(peer, equal, ctx.check)
    const needed = [...theirs.keys()].filter(k => theirs.get(k) !== ours.get(k) &&
      (!ours.has(k) || theirs.get(k) !== bases[k]))
    const ack = manifest.entries.filter(e => theirs.get(e.slug) === e.version && remoteBases.get(e.slug) !== e.version)
      .map(({ slug, version }) => ({ slug, version, expectedBase: remoteBases.get(slug) }))
    const stale = new Set()
    // Report immediately: a later page or acknowledgement batch may throw.
    const retry = () => {
      ctx.markStale?.()
      ctx.retry()
      return { stale: true }
    }
    /** @type {{stale:boolean}|undefined} */
    let outcome
    for (const slugs of batches(needed)) {
      const batch = await ctx.pull(slugs)
      /** @type {WikiRow[]} */
      const rows = [...(batch.pages || []), ...(batch.tombstones || [])]
      requireSync(rows.every(row => slugs.includes(row.slug)) && !batch.acks)
      for (const slug of slugs) if (!rows.some(r => r.slug === slug && r.version === theirs.get(slug))) stale.add(slug)
      if (stale.size) outcome ??= retry()
      const result = await this.apply(payload(rows.filter(row => !stale.has(row.slug))), { ...ctx, round })
      stats.wikiPulled += result.count
      stats.conflicts += result.conflicts
      if (result.stale.length) outcome ??= retry()
      for (const slug of result.stale) stale.add(slug)
      for (const row of result.matches) {
        theirs.set(row.slug, row.version)
        ack.push({ ...row, expectedBase: remoteBases.get(row.slug) })
      }
    }
    if (!this.canWrite(ctx.grant) || !ctx.exportAllowed()) return outcome
    /** @type {WikiEntry[]} */
    const confirmed = []
    const data = this.state.data
    const candidates = new Set([...round.disk.keys(), ...Object.keys(data.tombstones)])
    const send = []
    for (const slug of candidates) {
      try { key(slug) } catch { continue }
      const row = localRow(round.disk.get(slug), slug, data, this.engine.localHostId)
      if (row && !stale.has(slug) && theirs.get(slug) !== row.version) send.push(slug)
    }
    for (const slugs of batches(send)) {
      const chunk = await round.targets(slugs)
      // Bind even a first creation to what the receiver advertised. A missing
      // page (null) and an omitted precondition have different meanings.
      const expected = Object.fromEntries(slugs.map(k => [k, theirs.get(k) ?? null]))
      const result = await ctx.push({ ...payload(chunk), expected })
      stats.wikiPushed += result.count
      if (result.stale?.length) outcome ??= retry()
      for (const row of result.matches) {
        if (chunk.some(x => x.slug === row.slug && x.version === row.version)) {
          confirmed.push({ slug: row.slug, version: row.version, expectedBase: bases[row.slug] ?? null })
        }
      }
    }
    for (const acks of batches(ack)) {
      const result = await ctx.push({ acks })
      if (result.stale?.length) outcome ??= retry()
    }
    await this.acknowledge(peer, confirmed, ctx.check)
    return outcome
  }
}
