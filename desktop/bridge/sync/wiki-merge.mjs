/** @import { Bases, Page, State, WikiDelete, WikiEntry, WikiRow } from './types.mjs' */
import { publicText } from '../secret-guard.mjs'
import { mergeFrontmatter, parsePage, slugPath, versionOf } from '../wiki/frontmatter.mjs'
import { pageLimit, validSize } from '../wiki/io.mjs'
import { compare, cutoff, requireSync, safeId, timestamp } from './values.mjs'

/** @param {unknown} v */
export const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
/** @param {unknown} value */
export function key(value) {
  requireSync(typeof value === 'string' && value.length <= 2048 && !Object.hasOwn(Object.prototype, value))
  return slugPath(value)
}

/** @param {string} slug */
export const slugIdentity = slug => process.platform === 'win32' || process.platform === 'darwin' ? slug.toLowerCase() : slug

/** @param {WikiDelete} row */
export function deletion({ slug, deletedAt, baseVersion, originHostId }) {
  const row = { slug, deletedAt, baseVersion, originHostId }
  return { ...row, version: versionOf(JSON.stringify(row)) }
}

/** @param {WikiRow & {vaultId?:string,redacted?:boolean}} row @param {string} peerId @param {boolean} deleted @returns {WikiRow|null} */
export function incoming(row, peerId, deleted) {
  requireSync(row && (row.vaultId === undefined || row.vaultId === 'global') && !row.redacted)
  const slug = key(row.slug), originHostId = row.originHostId ?? peerId
  requireSync(safeId(originHostId))
  if (deleted) {
    const deletedAt = timestamp(row.deletedAt)
    requireSync(deletedAt && row.baseVersion && hash(row.baseVersion))
    if (Date.parse(deletedAt) < cutoff()) return null
    const tombstone = deletion({ slug, deletedAt, originHostId, baseVersion: row.baseVersion })
    requireSync(row.version === undefined || row.version === tombstone.version)
    return tombstone
  }
  const content = row.content
  requireSync(typeof content === 'string' && Buffer.byteLength(content) <= pageLimit(slug) && !publicText(content).includes('\0'))
  const page = parsePage('global', 'pages/' + slug + '.md', slug, content, new Date(timestamp(row.updatedAt) ?? 0))
  requireSync(validSize(page) && !page.redacted && (row.version === undefined || row.version === page.version))
  const updatedAt = timestamp(page.updatedAt) ?? timestamp(row.updatedAt)
  requireSync(updatedAt)
  return { slug, content, version: page.version, updatedAt, originHostId }
}

/** @param {Page|undefined} page @param {string} slug @param {State} data @param {string|null} hostId @returns {WikiRow|null} */
export function localRow(page, slug, data, hostId) {
  hostId ??= 'local'
  if (!page) {
    const t = data.tombstones[slug]
    return t && Date.parse(t.deletedAt) >= cutoff() ? deletion(t) : null
  }
  if (page.redacted || page.vaultId !== 'global' || page.path !== 'pages/' + slug + '.md') return null
  const known = data.origins[slug]
  const origin = known?.version === page.version ? known : null
  return { slug, version: page.version, content: page.content,
    originHostId: origin?.originHostId === 'local' ? hostId : origin?.originHostId ?? hostId,
    updatedAt: origin?.updatedAt ?? timestamp(page.updatedAt) ?? new Date(0).toISOString() }
}

/** @param {WikiRow} row */
const time = row => row.updatedAt ?? row.deletedAt ?? ''
/** @param {WikiRow} a @param {WikiRow} b */
const order = (a, b) => compare(time(a), time(b)) || compare(a.originHostId, b.originHostId) || compare(a.version, b.version)

// A missing file is never a deletion. Only explicit tombstones can remove a page.
/** @param {WikiRow|null} local @param {WikiRow} remote @param {string|null} base */
export function decide(local, remote, base) {
  if (!local || local.version === remote.version) return { winner: remote }
  // A retransmission of the deleted revision is never a re-creation, even
  // when the last acknowledged version is the tombstone itself.
  if (local.baseVersion === remote.version) return { winner: local }
  if (remote.baseVersion === local.version) return { winner: remote }
  if (local.version === base && !remote.deletedAt) return { winner: remote }
  if (remote.version === base && !local.deletedAt) return { winner: local }
  const [winner, loser] = order(local, remote) > 0 ? [local, remote] : [remote, local]
  return { winner, loser: local.deletedAt && remote.deletedAt ? null : loser }
}

/** @param {WikiRow} loser @param {Map<string,Page>} pages */
export function conflictCopy(loser, pages) {
  const { slug, originHostId } = loser
  const stamp = time(loser).slice(0, 16).replace(/[-:]/g, '').replace('T', '-')
  const short = originHostId.replace(/\W/g, '').slice(0, 8) || 'peer'
  const suffix = '--conflict-' + short + '-' + stamp
  const link = '\n\n#sync-conflict · [[' + slug + ']]\n'
  const raw = loser.content ?? ('删除请求与另一台设备的编辑冲突。原版本 ' + loser.baseVersion)
  // Wrap the exact source, including unknown YAML, BOM and mixed newlines.
  const content = mergeFrontmatter('', { tags: ['sync-conflict'], updated: time(loser) }, '') + raw + link
  const version = versionOf(content)
  const dir = slug.slice(0, slug.lastIndexOf('/') + 1)
  for (const existing of pages.values()) {
    if (!existing.redacted && existing.version === version && existing.tags.includes('sync-conflict')) {
      return { slug: existing.slug, exists: /** @type {const} */ (true) }
    }
  }
  let name = slug.slice(dir.length)
  while (name.length > 185 || Buffer.byteLength(name) > 185) name = name.slice(0, -1)
  const prefix = (dir.length + name.length + suffix.length + 11 <= 2048 ? dir + name : version.slice(0, 20)) + suffix
  let candidate = key(prefix)
  if (pages.has(candidate)) candidate = key(prefix + '-' + version.slice(0, 10))
  requireSync(!pages.has(candidate))
  return { slug: candidate, content, version, updatedAt: time(loser), originHostId }
}

// Read-only planning under both the vault and sync state locks. No acknowledgement,
// journal entry or page publication is allowed until every precondition holds.
/** @param {{rows:WikiRow[],acks:WikiEntry[],expected?:Record<string,string|null>,peerId:string,
 * hostId:string|null,baseSnapshot:Bases,data:State,disk:Map<string,Page>}} input */
export function planWikiBatch({ rows, acks, expected, peerId, hostId, baseSnapshot, data, disk }) {
  const bases = data.lastSynced[peerId] ?? {}
  /** @param {string} slug */
  const current = slug => localRow(disk.get(slug), slug, data, hostId)
  const confirmations = []
  for (const ack of acks) {
    const slug = key(ack.slug), prior = current(slug)
    if (!prior || prior.version !== ack.version || (bases[slug] ?? null) !== ack.expectedBase ||
        (baseSnapshot[slug] ?? null) !== ack.expectedBase) return null
    confirmations.push(prior)
  }
  const changes = []
  for (const remote of rows) {
    const { slug } = remote
    const prior = current(slug), base = bases[slug] ?? null
    if (!prior && disk.has(slug)) {
      // A protected local page is absent from manifests. Skip it on pulls,
      // but never accept the rest of a push that targets it.
      if (expected) return null
      continue
    }
    if (base !== (baseSnapshot[slug] ?? null)) return null
    if (expected && (!Object.hasOwn(expected, slug) || expected[slug] !== (prior?.version ?? null))) return null
    const { winner, loser } = decide(prior, remote, base)
    const copy = loser && conflictCopy(loser, disk)
    changes.push({ remote, base, prior, winner, copy })
  }
  // A peer resolving the same conflict can send the identical copy in this
  // batch. Coalesce it, but never let another target replace the recovery copy.
  const copies = new Set()
  for (const { copy } of changes) {
    if (!copy) continue
    const version = copy.exists ? disk.get(copy.slug)?.version : copy.version
    const identity = slugIdentity(copy.slug)
    const target = changes.find(c => slugIdentity(c.remote.slug) === identity)
    requireSync(!copies.has(identity) && (!target || (target.remote.slug === copy.slug && target.winner.version === version)))
    if (!copy.exists) requireSync(incoming(copy, peerId, false))
    copies.add(identity)
  }
  return { changes, confirmations, copies }
}
