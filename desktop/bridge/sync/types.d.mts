import type { PeerSyncEngine } from './sync-engine.mjs'
import type { WikiRound } from './wiki-round.mjs'
import type { parsePage } from '../wiki/frontmatter.mjs'
export type Grant = 'full' | 'confirm_writes' | 'readonly'
export type Pairing = { deviceId: string, epoch?: number, pairedAt?: string }
export type Peer = { hostId: string, deviceId: string, pairedAt?: string, name: string, grant: Grant, online: boolean, revoked: boolean }
export type Check = () => void
export type Boundary = { verify?: Check }
export type Options = { auto?: boolean, hint?: boolean }
export type Settings = { enabled: boolean, autoSync: boolean, syncWiki: boolean, syncMemory: boolean,
  peerModes: Record<string, 'off' | 'auto' | 'manual'> }
export type Counts = ReturnType<typeof import('./exchange.mjs').counts>
export type Bases = Record<string, string>
export type DomainIssues = Record<string, { stale?: boolean, error?: boolean }>
export type State = {
  v: 1, settings: Settings, lastSyncAt: string | null, memoryProgress?: Record<string, string>,
  peers: Record<string, Counts & Partial<Pairing> & { issues?: DomainIssues, lastError: string | null, lastSyncAt: string | null }>,
  lastSynced: Record<string, Bases>, origins: Record<string, { version: string, updatedAt: string, originHostId: string }>,
  tombstones: Record<string, WikiDelete>,
  recentConflicts: Array<{ slug: string, conflictSlug: string, peerHostId: string, peerName: string, at: string }>
}
export type MeshStatus = { localHost?: { hostId: string }, peers: Peer[] }
// Each registered domain validates its own heterogeneous wire payload at the boundary.
export type Payload = Record<string, any>
export interface Mesh {
  status(): MeshStatus
  matchesSavedPeerIdentity(hostId: string, deviceId: string): boolean
  callPeer(id: string, method: string, params: object, timeout: number, deviceId?: string): Promise<Payload>
  saved: Map<string, { headless?: boolean, syncGrant?: Grant }>
  disposed?: boolean
}
export interface Link {
  devices: Array<Pick<Peer, 'hostId' | 'deviceId' | 'grant' | 'name' | 'pairedAt'> & { role: string }>
  settings: { enabled: boolean }
  identity?: { hostId: string }
  disposed?: boolean
  headless?: boolean
  dispatch(method: string, params: object): Promise<unknown>
  getDeviceGrantState(id: string): { valid: boolean, epoch: number, grant: Grant }
  getOpenInboundPeer(host: string, device: string): unknown
  handleExternalPeerRpc(args: object): Promise<unknown>
  callInboundPeer(id: string, method: string, params: object, timeout: number, deviceId: string): Promise<Payload>
}
export type Transport = ReturnType<typeof import('./transport.mjs').syncTransport>
export type EngineOptions = { dir?: string, debounceMs?: number, intervalMs?: number, emitEvent?: (event: object) => void }
export type Context = { peer: Peer, check: Check, baseSnapshot?: Bases, round?: WikiRound, retry?: Check, inboundPush?: boolean }
export type Round = Context & { grant: Grant, stats: Counts, hint?: boolean, baseSnapshot: Bases, checkImport: Check,
  exportAllowed: () => boolean, markStale?: Check, retry: Check, notify: () => Promise<unknown>,
  pull: (value: unknown) => Promise<Payload>, push: (value: unknown) => Promise<Payload> }
export interface Adapter {
  id: string
  setting: string
  canRead(grant: Grant): boolean
  canWrite(grant: Grant): boolean
  canImport?(grant: Grant, options: Options): boolean
  attach?(engine: PeerSyncEngine): Check | void
  recover?(): Promise<void>
  identify?(id?: string): void
  beginRound?(peer: Peer, method?: string): Bases
  manifest(peer: Peer, bases?: Bases, options?: { inbound: boolean }): Promise<Payload>
  matched?(peer: Peer, manifest: any, check: Check): Promise<void>
  pull(request: any, context: Context): Promise<unknown>
  apply(request: any, context: Context): Promise<unknown>
  reconcile(remote: any, ctx: Round, local: any): Promise<void | { stale: boolean }>
}
export type Page = ReturnType<typeof parsePage>
export type WikiDelete = { slug: string, baseVersion: string, deletedAt: string, originHostId: string }
export type WikiRow = { slug: string, version: string, originHostId: string, updatedAt?: string,
  content?: string, deletedAt?: string, baseVersion?: string }
export type WikiEntry = { slug: string, version: string, expectedBase?: string | null }
export type Manifest = { hash: string, entries: WikiEntry[] }
export type WikiPayload = { pages?: WikiRow[], tombstones?: WikiRow[], acks?: WikiEntry[], expected?: Record<string, string | null> }
export type JournalRow = WikiRow & { conflictSlug: string, copyVersion: string, expectedBase: string | null, matched: boolean }
export type Tomb = { id: string, deletedAt: string, recordedAt?: string, originHostId: string, projectId?: null }
export type Memory = { id: string, text: string, projectId: string | null, at: string, updatedAt?: string, agentId?: string | null, originHostId?: string }
export type MemoryData = { items: Memory[], tombstones: Tomb[], retired?: Record<string, string>, tombstoneFloorAt?: string }
export type Snapshot = Omit<MemoryData, 'retired'> & { retired?: {id: string, deletedAt: string}[] }
export interface MemoryStore {
  hostId: string
  onChange(memory: unknown, meta?: { source: string }): void
  syncSnapshot(ids?: string[]): Promise<Snapshot>
  applySyncSnapshot(items: Memory[], tombstones: Tomb[], options: {remoteHostId: string, check: Check, history: Snapshot}): Promise<{count: number, overflow: boolean}>
}
