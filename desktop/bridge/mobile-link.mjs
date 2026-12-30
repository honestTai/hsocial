// hsocial 手机端连接（桌面端 = host）。
// 传输：局域网直连 TCP 优先（2 字节大端长度前缀 + Bonjour/mDNS 发现）+ 可选客户自建中继兜底，
// 两者共用同一套 Noise IK / IKpsk1 端到端加密通道；新手机必须扫码（PSK 绑定）并在电脑上核对 6 位确认码后才会被加入。
import { execFileSync } from 'node:child_process'
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomInt, randomUUID, sign } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, open } from 'node:fs/promises'
import net from 'node:net'
import { arch, cpus, freemem, hostname, networkInterfaces, release, totalmem, uptime } from 'node:os'
import { dirname, join } from 'node:path'
import { ensureDir, withFileTransaction, writeFileAtomic } from '../../dist/core/fsutil.js'
import { cleanText, digestPage, digestSession, prioritize } from './sessions/digest.mjs'
export { digestSession }
import { isAgentFileTarget, sessionExportTarget } from './agent-files.mjs'
import { attachmentTargetId, FileTransfers, TRANSFER_METHODS, TRANSFER_WRITES, TRANSFER_PROTOCOL } from './file-transfers.mjs'
import { startLanAdvertiser } from './mobile-mdns.mjs'
import {
  Handshake,
  LanFrameReader,
  SecureChannel,
  SHORT_CODE_ALPHABET,
  deviceIdFor,
  encodeLanFrame,
  encodePairingLink,
  generateX25519,
  normalizeLanAddress,
  pairingCode,
  relayHostId,
  relayOrigin,
  clientRelayOrigin,
  wsUrl,
  x25519FromPrivate,
} from './mobile-noise.mjs'
import { REMOTE_METHODS } from './remote-control.mjs'
import { desktopEndedPacket, JSON_PACKET as REMOTE_JSON_PACKET } from './remote-desktop.mjs'
import { liveSystemStats, liveSystemStatsDetailed } from './system-stats.mjs'
import { StreamMux } from './stream-mux.mjs'
import { probeRelay, publicRelayOrigins } from './peer-client.mjs'
import {
  desktopBlocked, desktopStatus, FREE_RELAY_DESKTOP_CODE, FREE_RELAY_DESKTOP_MESSAGE, officialRelayOptions, relayTransport,
} from './relay-policy.mjs'
import { previewTooLarge } from './file-preview-error.mjs'
import { remoteErrorFields, manageSpec, openExportParams, projectSchedulesSnapshotForGrant, runManage } from './remote-manage.mjs'
import { extractPendingApprovals, SessionEventBuffer } from './session-event-buffer.mjs'

export const PROTOCOL_VERSION = 1
// 默认留空，官方中继由本机目录同步，自建中继优先。
export const DEFAULT_RELAY = process.env.HSOCIAL_MOBILE_RELAY_URL || ''
export const DEFAULT_LAN_PORT = 18642
const PAIRING_TTL_MS = 5 * 60_000
const APPROVAL_TTL_MS = 2 * 60_000
const MAX_DEVICES = 10
const MAX_DEVICES_HARD_CAP = 32
const MAX_LAN_PEERS = 32
const MAX_LAN_WRITE_BUFFER = 4 * 1024 * 1024
const MAX_RELAY_VIDEO_BACKPRESSURE = 1_500_000
const MAX_INFLIGHT_PER_PEER = 16
const HANDSHAKE_TIMEOUT_MS = 10_000
const HELLO_TIMEOUT_MS = 10_000
const PEER_IDLE_MS = 30_000
const CONTROL_PING_INTERVAL_MS = 12_000
const CONTROL_PONG_TIMEOUT_MS = 5_000
const CONTROL_PROBE_TIMEOUT_MS = 2_500
const SUMMARY_THROTTLE_MS = 1000
const ACCESS_KEY_RE = /^hrk_[A-Za-z0-9_-]{43}$/
const HOST_ID_RE = /^[a-z2-7]{26}$/
const MAX_INBOUND_TRACE = 12
const MAX_PENDING_REV_RPC = 32

const elapsedMs = start => Math.max(1, Math.round(performance.now() - start))

let cachedFriendlyHostName = null
let cachedOsLabel = null

function looksLikeBareIp(value) {
  const s = String(value || '').trim().replace(/^\[|\]$/g, '')
  return Boolean(s && net.isIP(s) !== 0)
}

/** 解析本机人类可读的友好设备名（macOS 优先读取 ComputerName，拒绝将 DHCP 反向解析的裸 IP 当成设备名）。 */
export function resolveFriendlyHostName(explicit = '') {
  const manual = cleanText(explicit, 64)
  if (manual && !looksLikeBareIp(manual)) return manual
  if (cachedFriendlyHostName) return cachedFriendlyHostName
  const candidates = []
  if (process.platform === 'darwin') {
    for (const key of ['ComputerName', 'LocalHostName']) {
      try {
        const out = execFileSync('/usr/sbin/scutil', ['--get', key], { timeout: 1000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        const cleaned = cleanText(out, 64)
        if (cleaned) candidates.push(cleaned)
      } catch {}
    }
  } else if (process.platform === 'win32' && process.env.COMPUTERNAME) {
    candidates.push(cleanText(process.env.COMPUTERNAME, 64))
  }
  const rawHost = cleanText(hostname().replace(/\.local$/i, ''), 64)
  if (rawHost) candidates.push(rawHost)
  for (const c of candidates) {
    if (c && !looksLikeBareIp(c)) {
      cachedFriendlyHostName = c
      return c
    }
  }
  const fallback =
    process.platform === 'darwin'
      ? `Mac (${arch()})`
      : process.platform === 'win32'
        ? 'Windows PC'
        : 'Linux Node'
  cachedFriendlyHostName = fallback
  return fallback
}

export function resolveFriendlyOsLabel() {
  if (cachedOsLabel) return cachedOsLabel
  if (process.platform === 'darwin') {
    try {
      const ver = cleanText(
        execFileSync('/usr/bin/sw_vers', ['-productVersion'], { timeout: 1000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }),
        32,
      )
      if (ver) {
        cachedOsLabel = `macOS ${ver}`
        return cachedOsLabel
      }
    } catch {}
    cachedOsLabel = `macOS (Darwin ${release()})`
    return cachedOsLabel
  }
  if (process.platform === 'win32') {
    const rel = release()
    const build = Number(rel.split('.')[2] || 0)
    cachedOsLabel = build >= 22000 ? `Windows 11 (${rel})` : `Windows (${rel})`
    return cachedOsLabel
  }
  cachedOsLabel = `Linux ${release()}`
  return cachedOsLabel
}

export function collectSystemTelemetry(startedAt = Date.now()) {
  const live = liveSystemStats()
  return {
    osLabel: resolveFriendlyOsLabel(),
    platform: process.platform,
    arch: arch(),
    osRelease: cleanText(release(), 48),
    ...live,
    osUptimeSec: Math.max(0, Math.floor(uptime())),
    appUptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
  }
}

export async function collectSystemTelemetryDetailed(
  startedAt = Date.now(),
  { runtimeMetrics = null, includeTopProcesses = false } = {},
) {
  const live = await liveSystemStatsDetailed({ runtimeMetrics, includeTopProcesses })
  return {
    osLabel: resolveFriendlyOsLabel(),
    platform: process.platform,
    arch: arch(),
    osRelease: cleanText(release(), 48),
    ...live,
    osUptimeSec: Math.max(0, Math.floor(uptime())),
    appUptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
  }
}

const MOBILE_PASSTHROUGH = new Set([
  ...TRANSFER_METHODS,
  'acp.answerQuestion',
  'acp.compactSession',
  'usage.quotas',
  'projects.gitBranches',
  'projects.gitReview',
  'projects.gitSwitch',
  'acp.agents',
  'acp.workspace',
  'acp.getSession',
  'acp.createSession',
  'acp.updateSession',
  'acp.archiveSessions',
  'acp.deleteSession',
  'acp.prompt',
  'acp.queueAction',
  'acp.cancel',
  'acp.dequeue',
  'acp.permission',
  'dashboard.dataset',
  'files.list',
  'files.read',
  'bots.list',
  'bots.templates',
  'bots.save',
  'bots.delete',
  'bots.toggle',
  'bots.resetBreaker',
  'bots.run',
  'bots.chat',
  'bots.ensureMainSession',
  'bots.newChat',
  'bots.clearNotice',
  'bots.handoff',
  'bots.memory.add',
  'bots.memory.delete',
  'bots.routine.toggle',
  'bots.routine.delete',
  'bots.draft.create',
  'bots.draft.resolve',
])
const PEER_PROXY_ALLOWLIST = new Set([
  ...TRANSFER_METHODS,
  ...REMOTE_METHODS,
  'acp.answerQuestion',
  'acp.compactSession',
  'usage.quotas',
  'projects.gitBranches',
  'projects.gitReview',
  'projects.gitSwitch',
  'bots.targets',
  'mobile.sessions',
  'mobile.resume',
  'mobile.dashboard',
  'mobile.files.list',
  'mobile.files.read',
  'files.list',
  'files.read',
  'acp.agents',
  'acp.workspace',
  'acp.getSession',
  'acp.createSession',
  'acp.updateSession',
  'acp.archiveSessions',
  'acp.deleteSession',
  'acp.prompt',
  'acp.queueAction',
  'acp.cancel',
  'acp.dequeue',
  'acp.permission',
  'dashboard.dataset',
  'bots.list',
  'bots.templates',
  'bots.save',
  'bots.delete',
  'bots.toggle',
  'bots.resetBreaker',
  'bots.run',
  'bots.chat',
  'bots.ensureMainSession',
  'bots.newChat',
  'bots.clearNotice',
  'bots.handoff',
  'bots.memory.add',
  'bots.memory.delete',
  'bots.routine.toggle',
  'bots.routine.delete',
  'bots.draft.create',
  'bots.draft.resolve',
  'peer.info',
  'system.stats',
])
const READONLY_FORBIDDEN_METHODS = new Set([
  ...TRANSFER_WRITES,
  'acp.answerQuestion',
  'acp.compactSession',
  'projects.gitSwitch',
  'projects.gitReview',
  'acp.updateSession',
  'acp.archiveSessions',
  'acp.deleteSession',
  'acp.queueAction',
  'acp.cancel',
  'acp.dequeue',
  'bots.save',
  'bots.delete',
  'bots.toggle',
  'bots.resetBreaker',
  'bots.run',
  'bots.chat',
  'bots.ensureMainSession',
  'bots.newChat',
  'bots.clearNotice',
  'bots.handoff',
  'bots.memory.add',
  'bots.memory.delete',
  'bots.routine.toggle',
  'bots.routine.delete',
  'bots.draft.create',
  'bots.draft.resolve',
  'system.stats',
])
const MAX_MOBILE_FILE_BYTES = 8 * 1024 * 1024
const READONLY_FORBIDDEN_COLLAB_TOOLS = new Set(['stop_session', 'archive_session'])
const PEER_GRANT_MODES = new Set(['readonly', 'confirm_writes', 'full'])
const PERMISSION_RANK = { readonly: 0, confirm_writes: 1, full: 2 }

function normalizePeerGrant(value) {
  const raw = String(value || '').trim()
  return PEER_GRANT_MODES.has(raw) ? raw : 'confirm_writes'
}

function tighterGrant(requested, ceiling) {
  const r = PEER_GRANT_MODES.has(requested) ? requested : ceiling
  const c = PEER_GRANT_MODES.has(ceiling) ? ceiling : 'readonly'
  return PERMISSION_RANK[r] <= PERMISSION_RANK[c] ? r : c
}

const b64u = (buf) => Buffer.from(buf).toString('base64url')

// ================================================================ safe persistence

export async function ensureSecurePrivateDir(dir) {
  await ensureDir(dir)
  const st = await lstat(dir)
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw new Error('非法的私有配置目录类型')
  }
  if (process.platform !== 'win32') {
    await chmod(dir, 0o700).catch(() => {})
  }
}

export async function readPrivateJsonStrict(file, { requireObject = false } = {}) {
  const parent = dirname(file)
  try {
    const pst = await lstat(parent)
    if (!pst.isDirectory() || pst.isSymbolicLink()) throw new Error('非法的配置父目录类型')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  try {
    const st = await lstat(file)
    if (!st.isFile() || st.isSymbolicLink()) throw new Error('非法的手机端配置文件类型')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const fst = await handle.stat()
    if (!fst.isFile()) throw new Error('非法的手机端配置文件类型')
    if (process.platform !== 'win32') {
      if (typeof fst.nlink === 'number' && fst.nlink > 1) throw new Error('拒绝读取硬链接私有配置文件')
      if (typeof process.getuid === 'function' && fst.uid !== process.getuid()) {
        throw new Error('拒绝读取非当前用户拥有的私有配置文件')
      }
      if ((fst.mode & 0o077) !== 0) {
        throw new Error('私有配置文件权限过宽（需要 0600）')
      }
    }
    const data = JSON.parse(await handle.readFile('utf8'))
    if (requireObject && (!data || typeof data !== 'object' || Array.isArray(data))) throw new Error('私有配置文件格式无效')
    return data
  } catch (error) {
    if (error instanceof SyntaxError) {
      if (requireObject) throw new Error('私有配置文件 JSON 损坏')
      return null
    }
    throw error
  } finally {
    await handle.close()
  }
}

function normalizeDeviceRecords(raw) {
  if (!Array.isArray(raw?.devices)) return []
  return raw.devices
    .filter((x) => x && /^[0-9a-f]{32}$/.test(x.deviceId) && Buffer.from(String(x.staticKey || ''), 'base64url').length === 32)
    .map((x) => {
      const role = x.role === 'peer' ? 'peer' : 'mobile'
      return {
        ...x,
        role,
        platform: cleanText(x.platform || '', 24) || (role === 'mobile' ? 'ios' : 'unknown'),
        grant: normalizePeerGrant(x.grant),
        remoteControl: x.remoteControl === true,
        remoteOff: x.remoteOff === true,
      }
    })
}

function mobileError(code, message) {
  return Object.assign(new Error(message), { code })
}

// Both a result and a downloadable preview error can carry file metadata.
// Recheck the live grant before either leaves this hop. Writes retain their
// actual outcome even if the caller lost permission while waiting.
async function checkedRead(check, request) {
  try { return await request() }
  finally { if (check) check() }
}

function serializeError(error) {
  return {
    code: typeof error?.code === 'string' ? error.code : 'ERROR',
    message: cleanText(error?.message || '请求失败', 500),
    ...remoteErrorFields(error),
  }
}

/** 解析中继配置：`https://relay.example.com#key=hrk_...` 或纯 origin。 */
export function parseRelaySetting(input) {
  const raw = String(input || '').trim()
  if (!raw) return null
  const [base, frag = ''] = raw.split('#')
  let origin
  try {
    origin = clientRelayOrigin(base)
  } catch (error) {
    if (error.code === 'USAGE') throw error
    throw mobileError('USAGE', '中继地址格式无效')
  }
  const key = new URLSearchParams(frag).get('key')
  if (key && !ACCESS_KEY_RE.test(key)) throw mobileError('USAGE', '中继访问密钥格式无效')
  return { origin, accessKey: key || null }
}

function relaySettings(list, tolerateInvalid = false) {
  if (!Array.isArray(list)) throw mobileError('USAGE', '中继列表无效')
  const relays = []
  for (const item of list) {
    try {
      const relay = parseRelaySetting(typeof item === 'string' ? item : item?.origin)
      if (!relay) continue
      const existing = relays.findIndex(entry => entry.origin === relay.origin)
      if (existing >= 0 && (relays[existing].isOfficial || item.isOfficial !== true)) continue
      if (item.isOfficial === true) {
        if (typeof item.relayId !== 'string' || !/^[\w-]{1,128}$/.test(item.relayId)) throw mobileError('USAGE', '官方中继 ID 无效')
        Object.assign(relay, { accessKey: null, isOfficial: true, relayId: item.relayId, authMode: item.authMode === 'open' ? 'open' : 'ticket', ...officialRelayOptions(item) })
      } else if (item.accessKey) {
        if (typeof item.accessKey !== 'string' || !ACCESS_KEY_RE.test(item.accessKey)) throw mobileError('USAGE', '中继访问密钥格式无效')
        relay.accessKey = item.accessKey
      }
      if (existing >= 0) relays[existing] = relay
      else if (relays.length < 4) relays.push(relay)
    } catch (error) {
      if (!tolerateInvalid) throw error
    }
  }
  return { relays, relay: relays[0]?.origin || '', accessKey: relays[0]?.accessKey || null }
}

function readSettings(data) {
  const legacy = { origin: data.relay ?? data.relayUrl, accessKey: ACCESS_KEY_RE.test(data.accessKey) ? data.accessKey : null }
  return {
    enabled: data.enabled === true,
    knownOfficialOrigins: Array.isArray(data.knownOfficialOrigins)
      ? data.knownOfficialOrigins.flatMap(url => publicRelayOrigins([url])) : [],
    ...relaySettings(Array.isArray(data.relays) ? data.relays : [legacy], true),
    hostName: typeof data.hostName === 'string' ? cleanText(data.hostName, 64) : '',
    // Introduced devices the user removed on this computer. They are not let in again.
    notIntroduced: Array.isArray(data.notIntroduced) ? data.notIntroduced.filter((id) => /^[0-9a-f]{32}$/.test(id)).slice(-100) : [],
  }
}

// ================================================================ session digest（手机首页 / 收件箱用）

// Never forward the local workbench snapshot. Peers re-read only their
// permitted view of the project after receiving this invalidation.
export function projectChangeNotice(event) {
  const id = event.changedProjectId
  return event.channel === 'workbench:updated' && typeof id === 'string' && /^[\w-]{1,64}$/.test(id)
    ? { channel: 'projects:changed', projectId: id } : null
}

export function pendingApprovalKey(session) {
  const entries = Array.isArray(session?.entries) ? session.entries : []
  return JSON.stringify(entries.filter(e => e?.status === 'pending' && (e.kind === 'permission' || e.kind === 'question'))
    .map(e => [e.kind, e.id]))
}

// A local approval can contain a terminal command or the title of a private
// window. Keep only its state on paired clients, both on fetch and on push.
export function remoteSessionResult(result) {
  const session = result?.session
  const secret = (e) => e?.kind === 'question' && e.answers && e.questions?.some((q) => q?.isSecret)
  if (!Array.isArray(session?.entries) || !session.entries.some((e) => e?.localOnly || secret(e))) return result
  const entries = session.entries.map((entry) => {
    if (secret(entry)) {
      const answers = { ...entry.answers }
      for (const q of entry.questions) if (q?.isSecret && q.id in answers) answers[q.id] = '••••••'
      return { ...entry, answers }
    }
    if (!entry?.localOnly) return entry
    const { id, kind, status, at } = entry
    return { id, kind, status, at, localOnly: true, command: '请在执行设备上查看此操作',
      ...(kind === 'permission' && { detailsAvailable: false, commandTruncated: entry.commandTruncated === true }) }
  })
  return { ...result, session: { ...session, entries } }
}

function slimHotSnapshots(raw) {
  const out = {}
  for (const [k, snap] of Object.entries(raw || {})) {
    if (!snap || typeof snap !== 'object') continue
    out[k] = {
      ...snap,
      keywords: Array.isArray(snap.keywords)
        ? snap.keywords.map((kw) => ({
            ...kw,
            tag: kw?.tag == null ? null : String(kw.tag),
          }))
        : [],
    }
  }
  return out
}

function slimDashboard(snapshot) {
  const datasets = Array.isArray(snapshot?.datasets) ? snapshot.datasets : []
  return {
    stats: snapshot?.stats ?? null,
    hotSnapshots: slimHotSnapshots(snapshot?.hotSnapshots),
    datasets: datasets.slice(0, 200).map(({ items, ...rest }) => ({ ...rest, itemCount: rest.count ?? (Array.isArray(items) ? items.length : 0) })),
    operations: Array.isArray(snapshot?.operations) ? snapshot.operations.slice(0, 50) : [],
  }
}

function shortCode() {
  let s = ''
  for (let i = 0; i < 8; i++) s += SHORT_CODE_ALPHABET[randomInt(SHORT_CODE_ALPHABET.length)]
  return s
}

const PHYSICAL_IFACE_RE = /^(en0|en1|eth\d*|wlan\d*|wi-fi|wifi|ethernet|以太网|无线|本地连接)/i
const VIRTUAL_IFACE_RE =
  /(^lo\d*$|vmware|vmnet|virtualbox|vbox|vethernet|hyper-v|wsl|docker|clash|mihomo|meta|sing-tun|singbox|wintun|tap-windows|openvpn|zerotier|bridge|loopback|virbr|br-|veth|awdl|llw|anpi)/i

function isIgnoredLanIpv4(ip) {
  return (
    !ip ||
    ip === '0.0.0.0' ||
    ip.startsWith('0.') ||
    ip.startsWith('127.') ||
    ip.startsWith('169.254.') ||
    /^198\.1[89]\./.test(ip)
  )
}

function isPrivateLanIpv4(ip) {
  return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
}

function isTailscaleIpv4(ip) {
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
}

/** 采集本机可用于手机局域网直连的 IPv4 地址（优先物理 Wi-Fi/以太网，其次 Tailscale/WireGuard 虚拟局域网）。 */
export function collectLanIpv4s(ifaces = networkInterfaces()) {
  const ranked = []
  for (const [name, entries] of Object.entries(ifaces || {})) {
    if (!Array.isArray(entries)) continue
    const isVirtual = VIRTUAL_IFACE_RE.test(name)
    const isTunnel = /^utun/i.test(name)
    const isPhysicalName = !isVirtual && PHYSICAL_IFACE_RE.test(name)
    for (const info of entries) {
      if (!info || info.internal || (info.family !== 'IPv4' && info.family !== 4)) continue
      const ip = String(info.address || '').trim()
      if (isIgnoredLanIpv4(ip)) continue
      const isPrivate = isPrivateLanIpv4(ip)
      const isTailscale = isTailscaleIpv4(ip)
      const isPhysicalLan = !isVirtual && !isTunnel && isPrivate
      let score = 50
      if (isPhysicalName) score -= 20
      if (isVirtual) score += 40
      if (isPrivate) score -= 15
      else if (isTailscale) score -= 5
      else if (isTunnel) score += 30
      if (isTunnel && isPrivate) score += 30
      ranked.push({ ip, score, isVirtual, isTailscale, isPhysicalLan })
    }
  }
  const hasPhysicalLan = ranked.some((item) => item.isPhysicalLan)
  const candidates = hasPhysicalLan ? ranked.filter((item) => !item.isVirtual || item.isTailscale) : ranked
  candidates.sort((a, b) => a.score - b.score || a.ip.localeCompare(b.ip))
  const seen = new Set()
  const out = []
  for (const item of candidates) {
    if (seen.has(item.ip)) continue
    seen.add(item.ip)
    out.push(item.ip)
    if (out.length >= 6) break
  }
  return out
}

// ================================================================ MobileLink

export class MobileLink {
  /**
   * @param {object} o
   * @param {(method: string, params: object) => Promise<any>} o.dispatch 已含授权门禁的桌面端 RPC
   * @param {() => Promise<any[] | {sessions: any[], totalCount: number, truncated: boolean}>} [o.readSessionDigests]
   * @param {() => Promise<{sessions: any[], activeSessionIds: string[]}>} [o.readSessionsSnapshot] 免 N+1 的会话快照读取
   * @param {(sink: (event: object) => void) => () => void} o.subscribeEvents
   * @param {(args: {url: string, platform: string}) => Promise<{contentType: string, buffer: Buffer}>} [o.fetchImage]
   * @param {(status: object) => void} [o.onStatus]
   */
  constructor({
    dispatch,
    readSessionDigests,
    readSessionsSnapshot,
    subscribeEvents,
    fetchImage,
    getPeerInfo,
    previewProjects, scopedProjects, sessionExport, isSessionAttachment,
    onInboxChange,
    handlePeerCollab,
    listMeshPeers,
    callMeshPeer,
    openMeshStream,
    meshDesktopBlocked,
    getRelayPolicy,
    subscribeMeshPeer,
    getEntitlements,
    getRelayTicket,
    onDevicePaired,
    onDeviceGrantChanged,
    onInboundDeviceRevoked,
    onDisabled,
    onReciprocalPeerReady,
    onInboundPeerChange,
    onReversePeerEvent,
    onStatus,
    homeDir,
    hostName,
    appVersion,
    headless = false,
    WebSocketImpl,
    lanHost = '0.0.0.0',
    lanPort = DEFAULT_LAN_PORT,
    lanAdvertiseHost = process.env.HSOCIAL_LAN_ADVERTISE_HOST || '',
    lanAdvertisePort = process.env.HSOCIAL_LAN_ADVERTISE_PORT ? Number(process.env.HSOCIAL_LAN_ADVERTISE_PORT) : null,
    relayPublicOrigin = '',
    defaultRelay = DEFAULT_RELAY,
    advertiseLan = true,
    peerIdleMs = PEER_IDLE_MS,
    approvalTtlMs = APPROVAL_TTL_MS,
    summaryThrottleMs = SUMMARY_THROTTLE_MS,
    log,
  }) {
    this.dispatch = dispatch
    this.readSessionDigests = readSessionDigests || null
    this.readSessionsSnapshot = readSessionsSnapshot || null
    this.subscribeEvents = subscribeEvents
    this.fetchImage = fetchImage
    this.getPeerInfo = getPeerInfo || null
    this.handlePeerCollab = handlePeerCollab || null
    this.listMeshPeers = typeof listMeshPeers === 'function' ? listMeshPeers : null
    this.callMeshPeer = typeof callMeshPeer === 'function' ? callMeshPeer : null
    this.openMeshStream = typeof openMeshStream === 'function' ? openMeshStream : null
    this.meshDesktopBlocked = meshDesktopBlocked
    this.getRelayPolicy = getRelayPolicy
    this.officialHistory = new Map()
    this.subscribeMeshPeer = typeof subscribeMeshPeer === 'function' ? subscribeMeshPeer : null
    this.getEntitlements = typeof getEntitlements === 'function' ? getEntitlements : null
    this.getRelayTicket = getRelayTicket
    this.onDevicePaired = onDevicePaired
    this.onDeviceGrantChanged = onDeviceGrantChanged || null
    this.onInboundDeviceRevoked = typeof onInboundDeviceRevoked === 'function' ? onInboundDeviceRevoked : null
    this.onDisabled = typeof onDisabled === 'function' ? onDisabled : null
    /** Set by computers: remembers a host another computer of the user introduced. */
    this.onHostIntroduced = null
    this.onReciprocalPeerReady = typeof onReciprocalPeerReady === 'function' ? onReciprocalPeerReady : null
    this.onInboundPeerChange = typeof onInboundPeerChange === 'function' ? onInboundPeerChange : null
    this.onReversePeerEvent = typeof onReversePeerEvent === 'function' ? onReversePeerEvent : null
    this.onStatus = onStatus || (() => {})
    /** RemoteControl, attached once the host's workbench tools exist. */
    this.remote = null
    /** Introductions, on computers that introduce their devices to each other. */
    this.introductions = null
    /** Set by computers with a window: shows the screen a phone shares. */
    this.onScreenShare = null
    /** Optional callback returning live hsocial runtime counts & child PIDs for detailed telemetry. */
    this.getRuntimeMetrics = null
    this.dir = homeDir
    this.transfers = homeDir ? new FileTransfers(join(homeDir, 'inbox'), {
      validate: (id) => this.getDeviceGrantState(id), projects: previewProjects, scopedProjects, sessionExport, isSessionAttachment,
      recipients: () => this.devices.filter((d) => d.role !== 'peer').map(({ deviceId, name }) => ({ deviceId, name })),
      onChange: ({ recipient, added, incoming }) => {
        if (recipient && this.getDeviceGrantState(recipient).valid) {
          for (const peer of this.peers) {
            if (peer.stage === 'open' && peer.role === 'mobile' && peer.deviceId === recipient) {
              this.sendSecure(peer, { type: 'event', event: { channel: 'transfers:changed', added } })
            }
          }
        }
        onInboxChange?.({ channel: 'transfers:changed', added, incoming })
      },
    }) : null
    this.explicitHostName = cleanText(hostName || '', 64)
    this.hostName = resolveFriendlyHostName(this.explicitHostName)
    this.appVersion = appVersion || '0.0.0'
    this.headless = Boolean(headless)
    this.startedAt = Date.now()
    this.WebSocketImpl = WebSocketImpl || globalThis.WebSocket
    this.lanHost = lanHost
    this.lanPort = lanPort
    this.lanAdvertiseHost = String(lanAdvertiseHost || '').trim()
    this.lanAdvertisePort = Number.isInteger(lanAdvertisePort) && lanAdvertisePort > 0 && lanAdvertisePort <= 65535 ? lanAdvertisePort : null
    this.relayPublicOrigin = relayPublicOrigin ? relayOrigin(relayPublicOrigin) : ''
    this.advertiseLan = advertiseLan !== false && lanHost !== '127.0.0.1'
    this.peerIdleMs = peerIdleMs
    this.approvalTtlMs = approvalTtlMs
    this.summaryThrottleMs = summaryThrottleMs
    this.log = log || (() => {})

    // P1-09: Normalize environment-provided DEFAULT_RELAY immediately so #key= NEVER leaks into public relay fields.
    const defaults = relaySettings(String(defaultRelay || '').split(','), true)
    this.defaultRelayOrigin = defaults.relay
    this.settings = { enabled: false, ...defaults, hostName: '' }
    this.identity = null
    this.identityPromise = null
    this.devices = []
    this.deviceGrantEpochs = new Map()
    this._ineligibleDeviceIds = new Set()
    this.pairing = null
    /** requestId -> { requestId, pairingId, peer, device, code, expiresAt, timer, peerHostInfo } */
    this.requests = new Map()
    this.controls = new Map()
    this.servicesStarted = false
    this.lanServer = null
    this.lanAdvertiser = null
    this.lanListening = false
    this.lanActualPort = null
    this.lanError = null
    this.relayConnection = 'off'
    this.connection = 'off'
    this.lastError = null
    this.peers = new Set()
    this.peerGenerationSeq = 0
    this.acceptedGenerations = new Map()
    this.controlPingIntervalMs = CONTROL_PING_INTERVAL_MS
    this.controlPongTimeoutMs = CONTROL_PONG_TIMEOUT_MS
    this.nextRevRpcId = 1
    this.recentInboundEvents = []
    this.streamEpoch = randomUUID().slice(0, 12)
    this.eventSeq = 0
    this.eventSequences = new WeakMap()
    this.eventBuffer = new SessionEventBuffer({ epoch: this.streamEpoch })
    this.summaryAt = new Map()
    this.lastDigestState = new Map()
    this.summaryTimers = new Map()
    this.pendingDigests = new Map()
    this.unsubscribe = null
    this.disposed = false
    this.saveChain = Promise.resolve()
  }

  get files() {
    return {
      lock: join(this.dir, '.lock'),
      identity: join(this.dir, 'identity.json'),
      devices: join(this.dir, 'devices.json'),
      settings: join(this.dir, 'settings.json'),
    }
  }

  async init({ autoStart = true } = {}) {
    await ensureSecurePrivateDir(this.dir)
    const s = await readPrivateJsonStrict(this.files.settings)
    if (s && typeof s === 'object') {
      this.settings = readSettings(s)
      if (!Array.isArray(s.relays) && this.settings.relay) await this.updateSettings(() => ({}))
      if (!this.explicitHostName && this.settings.hostName) this.hostName = this.settings.hostName
    }
    const d = await readPrivateJsonStrict(this.files.devices)
    this.devices = normalizeDeviceRecords(d)
    if (this.settings.enabled) await this.ensureIdentity()
    if (!this.unsubscribe) {
      this.unsubscribe = this.subscribeEvents((event) => this.forwardEvent(event))
    }
    if (autoStart && this.settings.enabled) await this.startServices()
    return this.status()
  }

  async loadIdentity() {
    return this.ensureIdentity()
  }

  async ensureIdentity() {
    if (this.identity) return this.identity
    if (this.identityPromise) return this.identityPromise
    this.identityPromise = (async () => {
      await ensureSecurePrivateDir(this.dir)
      const op = this.saveChain.then(() =>
        withFileTransaction(this.files.lock, async () => {
          const saved = await readPrivateJsonStrict(this.files.identity, { requireObject: true })
          if (saved !== null) {
            try {
              const keys = [saved.ed25519.x, saved.ed25519.d, saved.x25519.d]
              if (!keys.every(k => typeof k === 'string' && /^[\w-]{43}$/.test(k) && Buffer.from(k, 'base64url').toString('base64url') === k)) throw new Error()
              const signKey = createPrivateKey({
                key: { kty: 'OKP', crv: 'Ed25519', x: saved.ed25519.x, d: saved.ed25519.d },
                format: 'jwk',
              })
              const identity = this.buildIdentity(signKey, x25519FromPrivate(Buffer.from(saved.x25519.d, 'base64url')))
              if (b64u(identity.signPub) !== saved.ed25519.x) throw new Error()
              return identity
            } catch { throw new Error('设备身份文件损坏，已保留原文件') }
          }
          const ed = generateKeyPairSync('ed25519')
          const x = generateX25519()
          const edJwk = ed.privateKey.export({ format: 'jwk' })
          await writeFileAtomic(
            this.files.identity,
            `${JSON.stringify(
              {
                v: 2,
                createdAt: new Date().toISOString(),
                ed25519: { x: edJwk.x, d: edJwk.d },
                x25519: { d: b64u(x.raw) },
              },
              null,
              2,
            )}\n`,
          )
          return this.buildIdentity(ed.privateKey, x)
        }),
      )
      this.saveChain = op.catch((error) => {
        this.log('mobile identity persist failed', error?.message)
      })
      this.identity = await op
      return this.identity
    })().finally(() => {
      this.identityPromise = null
    })
    return this.identityPromise
  }

  buildIdentity(signKey, staticKey) {
    const signPub = Buffer.from(createPublicKey(signKey).export({ format: 'jwk' }).x, 'base64url')
    return { signKey, signPub, staticKey, hostId: relayHostId(signPub) }
  }

  // ---------------------------------------------------------------- status & settings

  advertisedRelays() {
    const urls = this.relayStatuses()
      .sort((left, right) => Number(left.isOfficial) - Number(right.isOfficial) ||
        Number(right.connection === 'online') - Number(left.connection === 'online'))
      .map((entry) => entry.url)
    return [...new Set(urls)]
  }

  get officialEnabled() { return this._officialEnabled }

  set officialEnabled(enabled) {
    this._officialEnabled = enabled
    if (enabled !== false) return
    for (const control of this.controls.values()) {
      if (control.isOfficial || this.relayPolicy(control.origin)?.isOfficial) this.stopControl(control)
    }
    for (const peer of [...this.peers]) {
      if (peer.transport.kind === 'relay' && peer.transport.isOfficial) this.closePeer(peer, null)
    }
    this.syncConnectionState()
  }

  relayPolicy(origin) {
    try { origin = relayOrigin(origin) } catch { return null }
    const entry = this.settings.relays.find(r => r.origin === origin)
    const catalog = this.getRelayPolicy?.(origin)
    const control = this.controls.get(origin)
    const official = catalog?.isOfficial ? catalog : entry?.isOfficial ? entry : control?.isOfficial ? control : null
    if (official) this.officialHistory.set(origin, { isOfficial: true, ...officialRelayOptions(official) })
    const known = this.officialHistory.get(origin)
    if (known) return known
    if (this.settings.knownOfficialOrigins?.includes(origin)) return { isOfficial: true, allowRemoteDesktop: false, maxBpsPerHost: 0 }
    return entry || origin === this.relayPublicOrigin ? { isOfficial: false } : catalog
  }

  // Do not persist private credentials for a known official route, even via the legacy single-relay setter.
  checkedRelaySettings(list) {
    const { relays } = relaySettings(list)
    return relaySettings(relays.map(entry => {
      const policy = this.relayPolicy(entry.origin)
      if (entry.isOfficial || !policy?.isOfficial) return entry
      const prior = this.settings.relays.find(r => r.origin === entry.origin && r.isOfficial)
      if (!prior) throw mobileError('USAGE', '官方免费中继不能作为自建私有中继启用')
      return prior
    }))
  }

  relayStatuses() {
    return this.settings.relays.map((entry, index) => {
      const { origin, relayId = null } = entry
      const policy = this.relayPolicy(origin)
      const isOfficial = policy?.isOfficial === true
      const control = this.controls.get(origin)
      return {
        url: !isOfficial && index === 0 && this.relayPublicOrigin ? this.relayPublicOrigin : origin,
        isOfficial, relayId,
        ...(isOfficial && officialRelayOptions(policy)),
        connection: control?.connection ?? 'off',
        error: control?.error ?? null,
        latencyMs: control?.latencyMs ?? null,
      }
    })
  }

  currentLanAddresses() {
    if (!this.lanListening || !this.lanActualPort) return []
    const port = this.lanAdvertisePort || this.lanActualPort
    if (this.lanAdvertiseHost) {
      const h = this.lanAdvertiseHost.includes(':') && !this.lanAdvertiseHost.startsWith('[')
        ? `[${this.lanAdvertiseHost}]`
        : this.lanAdvertiseHost
      return [`${h}:${port}`]
    }
    if (this.lanHost === '127.0.0.1') return [`127.0.0.1:${port}`]
    const ips = collectLanIpv4s()
    if (ips.length === 0) return [`127.0.0.1:${port}`]
    return ips.map((ip) => `${ip}:${port}`)
  }

  status() {
    const onlineTransport = new Map()
    for (const p of this.peers) {
      if (p.stage !== 'open') continue
      const cur = onlineTransport.get(p.deviceId)
      // 同一设备同时有局域网与中继连接时，优先标注 lan
      if (!cur || p.transport.kind === 'lan') onlineTransport.set(p.deviceId, p.transport)
    }
    const relays = this.relayStatuses()
    const best = relays.filter((entry) => entry.connection === 'online')
      .sort((left, right) => Number(left.isOfficial) - Number(right.isOfficial) ||
        Number(right.relayId === this.preferredOfficialId) - Number(left.relayId === this.preferredOfficialId) ||
        (left.latencyMs ?? Infinity) - (right.latencyMs ?? Infinity))[0] ?? relays[0]
    return {
      enabled: this.settings.enabled,
      officialEnabled: this.officialEnabled ?? relays.some((relay) => relay.isOfficial),
      relayUrl: best?.url || '',
      relays,
      defaultRelayUrl: this.defaultRelayOrigin || '',
      relayHasKey: Boolean(this.settings.relays[relays.indexOf(best)]?.accessKey),
      connection: this.connection,
      relayConnection: this.relayConnection,
      lanListening: this.lanListening,
      lanPort: this.lanActualPort,
      lanAddresses: this.currentLanAddresses(),
      hostId: this.identity?.hostId ?? null,
      hostName: this.hostName,
      osLabel: resolveFriendlyOsLabel(),
      platform: process.platform,
      arch: arch(),
      headless: this.headless,
      error: this.lastError,
      recentInboundEvents: [...this.recentInboundEvents],
      devices: this.devices.map((d) => ({
        deviceId: d.deviceId,
        hostId: d.hostId ?? null,
        name: d.name,
        model: d.model,
        role: d.role === 'peer' ? 'peer' : 'mobile',
        platform: d.platform || (d.role === 'peer' ? 'unknown' : 'ios'),
        grant: normalizePeerGrant(d.grant),
        remoteControl: this._mayRemote(d),
        pairedAt: d.pairedAt,
        lastSeenAt: d.lastSeenAt ?? null,
        ...(d.introducedBy ? { introducedBy: this.devices.find((x) => x.deviceId === d.introducedBy)?.name ?? '' } : {}),
        online: onlineTransport.has(d.deviceId),
        transport: onlineTransport.get(d.deviceId)?.kind ?? null,
        routeLabel: onlineTransport.get(d.deviceId)?.routeLabel ?? null,
        latencyMs: onlineTransport.get(d.deviceId)?.latencyMs ?? null,
      })),
      // P0-08: 通用 status 与状态事件绝不暴露包含 PSK 的完整配对链接或可兑换短码，仅暴露活跃状态与截止时间
      pairing:
        this.pairing && !this.pairing.consumed && this.pairing.expiresAt > Date.now()
          ? { active: true, pairingId: this.pairing.pairingId, expiresAt: this.pairing.expiresAt, hasShortCode: Boolean(this.pairing.shortCode) }
          : null,
      requests: [...this.requests.values()].map((r) => ({
        requestId: r.requestId,
        deviceName: r.device.name,
        model: r.device.model,
        role: r.device.role === 'peer' ? 'peer' : 'mobile',
        platform: r.device.platform || (r.device.role === 'peer' ? 'unknown' : 'ios'),
        code: r.code,
        expiresAt: r.expiresAt,
        canReciprocate: Boolean(r.peerHostInfo?.hostId && r.peerHostInfo?.wantBidirectional !== false),
      })),
      ...(this.getEntitlements
        ? (() => {
            const lim = this._effectiveLimits()
            return {
              limits: {
                maxMobileDevices: lim.maxMobileDevices,
                maxPeers: lim.maxPeers,
                allowPeerMesh: lim.allowPeerMesh,
              },
            }
          })()
        : {}),
    }
  }

  emitStatus() {
    try {
      this.onStatus(this.status())
    } catch {}
  }

  /**
   * 跨进程事务 + 原子 0600 落盘；错误向调用方传播（不静默吞掉），队列自身保持可恢复。
   */
  persistAtomically(file, snapshot) {
    const text = `${JSON.stringify(snapshot, null, 2)}\n`
    const op = this.saveChain.then(() =>
      withFileTransaction(this.files.lock, () => writeFileAtomic(file, text)),
    )
    this.saveChain = op.catch((error) => {
      this.log('mobile persist failed', error?.message)
    })
    return op
  }

  /**
   * 跨进程事务内完成读取 → 变更 → 原子落盘（含重命名前同步 shouldCommit 门禁） → 内存提交，
   * 彻底消除并发撤销/取消/重命名/授权的丢失更新与发布竞态（P0-02 / P0-04 / P1-02）。
   */
  mutateDevices(mutator, { shouldCommit = null } = {}) {
    const op = this.saveChain.then(() =>
      withFileTransaction(this.files.lock, async () => {
        const disk = await readPrivateJsonStrict(this.files.devices)
        const current = disk ? normalizeDeviceRecords(disk) : this.devices.map((d) => ({ ...d }))
        const prevSnapshot = current.map((d) => ({ ...d }))
        const outcome = await mutator(current)
        if (!outcome || !outcome.changed) {
          this.devices = prevSnapshot
          return { ...(outcome || {}), changed: false, devices: prevSnapshot }
        }
        if (shouldCommit && !shouldCommit(prevSnapshot)) {
          this.devices = prevSnapshot
          throw mobileError('CANCELLED', '操作已取消或状态已变更')
        }
        const next = (outcome.devices ?? current).map((d) => ({ ...d }))
        try {
          await writeFileAtomic(this.files.devices, `${JSON.stringify({ v: 2, devices: next }, null, 2)}\n`, {
            shouldPublish: shouldCommit ? () => Boolean(shouldCommit(prevSnapshot)) : undefined,
          })
        } catch (err) {
          if (err?.code === 'PUBLISH_ABORTED') {
            this.devices = prevSnapshot
            throw mobileError('CANCELLED', '操作已取消或状态已变更')
          }
          throw err
        }
        this.devices = next
        return { ...outcome, changed: true, devices: next }
      }),
    )
    this.saveChain = op.catch((error) => {
      this.log('mobile mutateDevices failed', error?.message)
    })
    return op
  }

  saveDevices(devicesSnapshot = this.devices) {
    return this.persistAtomically(this.files.devices, { v: 2, devices: devicesSnapshot.map((d) => ({ ...d })) })
  }

  updateSettings(change) {
    const op = this.saveChain.then(() => withFileTransaction(this.files.lock, async () => {
      const saved = await readPrivateJsonStrict(this.files.settings)
      const current = saved ? readSettings(saved) : this.settings
      const next = { ...current, ...change(current) }
      next.knownOfficialOrigins = [...new Set([...(current.knownOfficialOrigins ?? []),
        ...current.relays.filter(r => r.isOfficial).map(r => r.origin), ...next.relays.filter(r => r.isOfficial).map(r => r.origin)])]
      await writeFileAtomic(this.files.settings, `${JSON.stringify(next, null, 2)}\n`)
      this.settings = next
    }))
    this.saveChain = op.catch(() => {})
    return op
  }

  async setEnabled({ enabled, relayUrl } = {}) {
    const parsed = relayUrl === undefined ? undefined : parseRelaySetting(relayUrl)
    if (enabled === true && !this.identity) await this.ensureIdentity()
    await this.updateSettings(({ relays }) => {
      if (parsed) parsed.accessKey ||= relays.find((entry) => entry.origin === parsed.origin)?.accessKey || null
      return { enabled: enabled === true, ...(parsed !== undefined && this.checkedRelaySettings(parsed ? [parsed] : [])) }
    })
    if (this.settings.enabled) {
      await this.startServices()
    } else {
      this.disconnect()
      this.eventBuffer.clear()
      this.lastDigestState.clear()
      this.streamEpoch = this.eventBuffer.epoch = randomUUID().slice(0, 12)
      try {
        this.onInboundDeviceRevoked?.(null)
      } catch {}
      try {
        this.onDisabled?.()
      } catch {}
    }
    this.emitStatus()
    return this.status()
  }

  async setRelays(list) {
    const targets = this.checkedRelaySettings(list)
    await this.updateSettings(() => targets)
    if (this.servicesStarted && this.settings.enabled) this.reconcileRelays()
    else this.emitStatus()
    return this.status()
  }

  _effectiveLimits() {
    if (!this.getEntitlements) {
      return { maxMobileDevices: MAX_DEVICES, maxPeers: MAX_DEVICES, maxCombinedDevices: MAX_DEVICES_HARD_CAP, allowPeerMesh: true, enforceTotalCap: true }
    }
    const ent = this.getEntitlements()
    if (!ent || typeof ent !== 'object') {
      return { maxMobileDevices: 0, maxPeers: 0, maxCombinedDevices: 0, allowPeerMesh: false, enforceTotalCap: false }
    }
    const allowPeerMesh = Boolean(ent.allowPeerMesh)
    const maxPeers = allowPeerMesh
      ? Math.max(0, Math.min(MAX_DEVICES_HARD_CAP, Number.isFinite(Number(ent.maxPeers)) ? Number(ent.maxPeers) : 0))
      : 0
    // Both device classes share the total cap. A peer allowance is not a reservation:
    // the open-source defaults permit either class to occupy all remaining slots.
    const maxMobileDevices = Math.max(0, Math.min(MAX_DEVICES_HARD_CAP, Number.isFinite(Number(ent.maxMobileDevices)) ? Number(ent.maxMobileDevices) : 2))
    return {
      maxMobileDevices,
      maxPeers,
      maxCombinedDevices: Math.min(MAX_DEVICES_HARD_CAP, maxMobileDevices + maxPeers),
      allowPeerMesh,
      enforceTotalCap: false,
    }
  }

  _eligibleDeviceIds(devicesList = this.devices, limits = this._effectiveLimits()) {
    if (limits.enforceTotalCap) {
      return new Set(devicesList.slice(0, MAX_DEVICES).map((d) => d.deviceId))
    }
    const byPairedAt = (a, b) => String(a.pairedAt || '').localeCompare(String(b.pairedAt || '')) || String(a.deviceId).localeCompare(String(b.deviceId))
    const allowed = new Set()
    const mobiles = devicesList.filter((d) => d.role !== 'peer').sort(byPairedAt)
    for (const d of mobiles.slice(0, limits.maxMobileDevices)) {
      if (allowed.size < limits.maxCombinedDevices) allowed.add(d.deviceId)
    }
    if (limits.allowPeerMesh) {
      const peers = devicesList.filter((d) => d.role === 'peer').sort(byPairedAt)
      for (const d of peers.slice(0, limits.maxPeers)) {
        if (allowed.size < limits.maxCombinedDevices) allowed.add(d.deviceId)
      }
    }
    return allowed
  }

  _checkPeerEligibility(peer) {
    if (!this.getEntitlements) return { ok: true }
    const ent = this.getEntitlements()
    if (!ent) return { ok: false, code: 'LICENSE_REQUIRED', reason: 'restricted', message: '主机授权已失效，请重新激活' }
    const limits = this._effectiveLimits()
    const role = peer.role === 'peer' ? 'peer' : 'mobile'
    if (role === 'peer' && !limits.allowPeerMesh) {
      return { ok: false, code: 'LICENSE_TIER_REQUIRED', reason: 'restricted', message: '当前授权套餐不支持跨电脑 / Linux 服务器互联，请升级专业多端版或团队版' }
    }
    const allowed = this._eligibleDeviceIds(this.devices, limits)
    if (!peer.deviceId || !allowed.has(peer.deviceId)) {
      return role === 'peer'
        ? { ok: false, code: 'PEER_LIMIT_REACHED', reason: 'limit', message: `当前套餐最多接入 ${limits.maxPeers} 台电脑 / Linux 节点，该节点超出当前配额` }
        : { ok: false, code: 'DEVICE_LIMIT_REACHED', reason: 'limit', message: `当前套餐最多配对 ${limits.maxMobileDevices} 台手机设备，该设备超出当前配额` }
    }
    return { ok: true }
  }

  /** 授权档位、配额或设备列表变更时：同步资格集合，立即断开超出新配额的在线设备，推进其授权代际并撤销 ACP 运行中/排队/待审批任务（P1-07）。 */
  reconcileEntitlements({ silent = false } = {}) {
    if (!this.getEntitlements) return
    const limits = this._effectiveLimits()
    const allowed = this._eligibleDeviceIds(this.devices, limits)
    const presentIds = new Set(this.devices.map((d) => d.deviceId))
    let changed = false
    for (const staleId of [...this._ineligibleDeviceIds]) {
      if (!presentIds.has(staleId)) {
        this._ineligibleDeviceIds.delete(staleId)
        changed = true
      }
    }
    for (const dev of this.devices) {
      if (!allowed.has(dev.deviceId)) {
        if (!this._ineligibleDeviceIds.has(dev.deviceId)) {
          this._ineligibleDeviceIds.add(dev.deviceId)
          const nextEpoch = (this.deviceGrantEpochs.get(dev.deviceId) || 1) + 1
          this.deviceGrantEpochs.set(dev.deviceId, nextEpoch)
          try {
            this.onDeviceGrantChanged?.(dev.deviceId, null, nextEpoch)
          } catch {}
          try {
            this.onInboundDeviceRevoked?.(dev.deviceId)
          } catch {}
          changed = true
        }
      } else if (this._ineligibleDeviceIds.has(dev.deviceId)) {
        this._ineligibleDeviceIds.delete(dev.deviceId)
        changed = true
      }
    }
    for (const peer of [...this.peers]) {
      if (peer.stage !== 'open') continue
      const check = this._checkPeerEligibility(peer)
      if (!check.ok) {
        this.closePeer(peer, check.reason || 'restricted')
        changed = true
      }
    }
    for (const req of [...this.requests.values()]) {
      const role = req.device.role === 'peer' ? 'peer' : 'mobile'
      if ((role === 'peer' && (!limits.allowPeerMesh || limits.maxPeers <= 0)) || (role === 'mobile' && limits.maxMobileDevices <= 0)) {
        clearTimeout(req.timer)
        this.requests.delete(req.requestId)
        this.closePeer(req.peer, 'restricted')
        changed = true
      }
    }
    if (changed && !silent) this.emitStatus()
  }

  createPairing() {
    if (!this.settings.enabled || !this.identity) throw mobileError('USAGE', '请先开启手机端连接')
    if (!this.lanListening && this.relayConnection !== 'online') {
      throw mobileError('USAGE', '局域网监听与中继均未就绪，请检查网络设置')
    }
    const limits = this._effectiveLimits()
    if (limits.enforceTotalCap) {
      if (this.devices.length >= MAX_DEVICES) throw mobileError('USAGE', `最多配对 ${MAX_DEVICES} 台设备，请先移除不用的设备`)
    } else {
      const mobileCount = this.devices.filter((d) => d.role !== 'peer').length
      const peerCount = this.devices.filter((d) => d.role === 'peer').length
      const canAddMobile = mobileCount < limits.maxMobileDevices
      const canAddPeer = limits.allowPeerMesh && peerCount < limits.maxPeers
      if (this.devices.length >= limits.maxCombinedDevices || (!canAddMobile && !canAddPeer)) {
        throw mobileError(
          'DEVICE_LIMIT_REACHED',
          limits.allowPeerMesh
            ? `已达当前套餐设备配对上限（手机 ${mobileCount}/${limits.maxMobileDevices}，节点 ${peerCount}/${limits.maxPeers}），请先移除不用的设备或升级套餐`
            : `已达当前套餐手机配对上限（${mobileCount}/${limits.maxMobileDevices}），请先移除不用的设备或升级套餐`,
        )
      }
    }
    const addresses = this.currentLanAddresses()
    const relays = this.advertisedRelays()
    if (addresses.length + relays.length === 0) {
      throw mobileError('USAGE', '当前未检测到可用局域网地址和中继')
    }
    const pairingId = randomUUID()
    const psk = randomBytes(32)
    const expiresAt = Date.now() + PAIRING_TTL_MS
    const link = encodePairingLink({
      hostStatic: this.identity.staticKey.publicKey,
      psk,
      hostId: this.identity.hostId,
      expiresAt,
      relays,
      addresses,
      name: this.hostName,
    })
    if (this.pairing) this.cancelPairing(false)
    const selected = [...this.controls.values()]
      .filter(c => c.connection === 'online' && c.ws?.readyState === 1)
      .sort((a, b) => Number(!!this.relayPolicy(a.origin)?.isOfficial) - Number(!!this.relayPolicy(b.origin)?.isOfficial) ||
        Number(!!b.relayId && b.relayId === this.preferredOfficialId) - Number(!!a.relayId && a.relayId === this.preferredOfficialId) ||
        (a.latencyMs ?? Infinity) - (b.latencyMs ?? Infinity))[0]
    const code = selected ? shortCode() : null
    const formattedCode = code ? `${code.slice(0, 4)}-${code.slice(4)}` : null
    this.pairing = { pairingId, psk, expiresAt, link, shortCode: formattedCode, origin: selected?.origin, consumed: false }
    this.pairing.timer = setTimeout(() => {
      if (this.pairing?.pairingId === pairingId) this.cancelPairing()
    }, PAIRING_TTL_MS)
    this.pairing.timer.unref?.()
    if (code) this.registerPairCode(selected)
    this.emitStatus()
    return { pairingId, link, shortCode: this.pairing.shortCode, expiresAt }
  }

  getDeviceGrantState(deviceId) {
    const id = String(deviceId || '').trim()
    if (!id) return { valid: false, grant: null, epoch: 0 }
    const dev = this.devices.find((d) => d.deviceId === id)
    const epoch = this.deviceGrantEpochs.get(id) || 1
    if (!dev) return { valid: false, grant: null, epoch }
    const role = dev.role === 'peer' ? 'peer' : 'mobile'
    // P1-07: Live entitlement eligibility must be checked on every ACP grant validation too!
    const elig = this._checkPeerEligibility({ deviceId: id, role })
    if (!elig.ok) return { valid: false, grant: null, epoch, reason: elig.code }
    return { valid: true, grant: normalizePeerGrant(dev.grant), epoch }
  }

  registerPairCode(control) {
    const p = this.pairing
    if (!p?.shortCode || p.origin !== control.origin || p.consumed || p.expiresAt <= Date.now()) return
    try {
      control.ws.send(JSON.stringify({ type: 'pair-code', code: p.shortCode.replace('-', ''), link: p.link,
        expiresAt: p.expiresAt, pairingId: p.pairingId }))
    } catch { p.shortCode = null }
  }

  cancelPairing(emit = true) {
    clearTimeout(this.pairing?.timer)
    if (this.pairing) this.pairing.consumed = true
    this.pairing = null
    this.sendControl({ type: 'pair-code-clear' })
    if (emit) this.emitStatus()
    return this.status()
  }

  async setHostName(name) {
    const cleaned = cleanText(name, 64)
    if (!cleaned || looksLikeBareIp(cleaned)) {
      throw mobileError('USAGE', '请输入有效的电脑名称（不能是空白或纯 IP 地址）')
    }
    await this.updateSettings(() => ({ hostName: cleaned }))
    this.hostName = cleaned
    if (this.lanListening && this.lanActualPort && this.advertiseLan && this.identity) {
      this.lanAdvertiser?.stop()
      this.lanAdvertiser = startLanAdvertiser({
        hostId: this.identity.hostId,
        hostName: this.hostName,
        port: this.lanActualPort,
        getIpv4s: collectLanIpv4s,
        log: this.log,
      })
    }
    for (const peer of this.peers) {
      if (peer.stage === 'open') {
        this.sendSecure(peer, { type: 'event', event: { channel: 'host:updated', hostName: this.hostName } })
      }
    }
    this.emitStatus()
    return this.status()
  }

  /** 实时检查本机是否开启连入服务，且远端静态公钥仍具备有效的入站 peer 授权与当前套餐资格（供反向事件推送门禁复用，P0-01）。 */
  isInboundPeerAuthorized(remoteStaticKey) {
    if (this.disposed || !this.settings?.enabled) return false
    if (this.getEntitlements && !this.getEntitlements()) return false
    let pubBuf
    try {
      pubBuf = Buffer.isBuffer(remoteStaticKey) ? remoteStaticKey : Buffer.from(String(remoteStaticKey || ''), 'base64url')
    } catch {
      return false
    }
    if (pubBuf.length !== 32) return false
    const devId = deviceIdFor(pubBuf)
    const dev = this.devices.find((d) => d.deviceId === devId && d.role === 'peer')
    if (!dev) return false
    return this._checkPeerEligibility({ deviceId: devId, role: 'peer' }).ok
  }

  /** 非变更预检：判断当前套餐配额是否允许新增/更新该入站 peer 授权（供事务性审批前预检，P0-03）。 */
  canAuthorizePeerDevice(staticKey) {
    const pubBuf = Buffer.isBuffer(staticKey) ? staticKey : Buffer.from(String(staticKey || ''), 'base64url')
    if (pubBuf.length !== 32) throw mobileError('USAGE', '无效的节点静态公钥')
    const devId = deviceIdFor(pubBuf)
    const limits = this._effectiveLimits()
    if (!limits.allowPeerMesh) {
      throw mobileError('LICENSE_TIER_REQUIRED', '当前授权套餐不支持跨电脑 / Linux 服务器互联，请升级专业多端版或团队版')
    }
    const remaining = this.devices.filter((d) => d.deviceId !== devId)
    if (limits.enforceTotalCap) {
      if (remaining.length >= MAX_DEVICES) throw mobileError('USAGE', `最多配对 ${MAX_DEVICES} 台设备`)
    } else {
      if (remaining.length >= limits.maxCombinedDevices) throw mobileError('USAGE', `最多配对 ${MAX_DEVICES} 台设备`)
      const peerCount = remaining.filter((d) => d.role === 'peer').length
      if (peerCount >= limits.maxPeers) {
        throw mobileError('PEER_LIMIT_REACHED', `当前套餐最多接入 ${limits.maxPeers} 台电脑 / Linux 节点，请先移除不用的节点或升级套餐`)
      }
    }
    return { ok: true, deviceId: devId }
  }

  getDeviceByStaticKey(staticKey) {
    try {
      const pubBuf = Buffer.isBuffer(staticKey) ? staticKey : Buffer.from(String(staticKey || ''), 'base64url')
      if (pubBuf.length !== 32) return null
      const devId = deviceIdFor(pubBuf)
      const found = this.devices.find((d) => d.deviceId === devId)
      return found ? { ...found, grantEpoch: this.deviceGrantEpochs.get(devId) || 1 } : null
    } catch {
      return null
    }
  }

  /** 安全补偿回滚：仅在记录未被管理员并发修改（grantEpoch 与所写字段均未漂移）时移除新增设备或完整恢复锁内捕获的先前记录（P0-03）。 */
  async rollbackPeerDeviceAuthorization(deviceId, prevRecord, applied = null) {
    const id = String(deviceId || '')
    if (!id) return { ok: false, changed: false }
    const appliedPairedAt = typeof applied === 'string' ? applied : applied?.pairedAt || null
    const appliedGrant = typeof applied === 'object' && applied ? applied.grant || null : null
    const appliedEpoch = typeof applied === 'object' && applied && Number.isInteger(applied.grantEpoch) ? applied.grantEpoch : null
    const appliedRecord = typeof applied === 'object' && applied && applied.appliedRecord ? applied.appliedRecord : null
    const res = await this.mutateDevices((current) => {
      const idx = current.findIndex((d) => d.deviceId === id)
      if (idx < 0) return { changed: false }
      const cur = current[idx]
      const curEpoch = this.deviceGrantEpochs.get(id) || 1
      if (appliedEpoch !== null && curEpoch !== appliedEpoch) return { changed: false, skipped: true }
      if (appliedGrant && cur.grant !== appliedGrant) return { changed: false, skipped: true }
      if (appliedRecord) {
        if (
          cur.name !== appliedRecord.name ||
          cur.role !== appliedRecord.role ||
          cur.hostId !== appliedRecord.hostId ||
          cur.platform !== appliedRecord.platform ||
          cur.model !== appliedRecord.model
        ) {
          return { changed: false, skipped: true }
        }
      }
      if (!prevRecord) {
        if (appliedPairedAt && cur.pairedAt !== appliedPairedAt) return { changed: false, skipped: true }
        return { changed: true, removed: true, devices: current.filter((d) => d.deviceId !== id) }
      }
      const restored = {
        deviceId: id,
        staticKey: prevRecord.staticKey || cur.staticKey,
        hostId: prevRecord.hostId ?? null,
        name: prevRecord.name || cur.name,
        model: prevRecord.model ?? '',
        role: prevRecord.role === 'peer' ? 'peer' : 'mobile',
        platform: prevRecord.platform || 'unknown',
        grant: normalizePeerGrant(prevRecord.grant),
        remoteControl: prevRecord.remoteControl === true,
        pairedAt: prevRecord.pairedAt || cur.pairedAt,
        lastSeenAt: prevRecord.lastSeenAt || cur.lastSeenAt,
      }
      const identical =
        cur.grant === restored.grant &&
        (cur.remoteControl === true) === restored.remoteControl &&
        cur.role === restored.role &&
        cur.hostId === restored.hostId &&
        cur.name === restored.name &&
        cur.model === restored.model &&
        cur.platform === restored.platform &&
        cur.pairedAt === restored.pairedAt &&
        cur.lastSeenAt === restored.lastSeenAt
      if (identical) return { changed: false }
      const next = current.map((d, i) => (i === idx ? restored : d))
      return {
        changed: true,
        restoredRecord: true,
        restoredGrant: cur.grant !== restored.grant ? restored.grant : null,
        devices: next,
      }
    })
    if (res.removed) {
      const nextEpoch = (this.deviceGrantEpochs.get(id) || 1) + 1
      this.deviceGrantEpochs.set(id, nextEpoch)
      for (const peer of [...this.peers]) if (peer.deviceId === id) this.closePeer(peer, 'removed')
      try { this.onDeviceGrantChanged?.(id, null, nextEpoch) } catch {}
      try { this.onInboundDeviceRevoked?.(id) } catch {}
      this.emitStatus()
    } else if (res.restoredGrant) {
      this._applyLiveGrantChange(id, res.restoredGrant)
      this.emitStatus()
    } else if (res.restoredRecord) {
      this.emitStatus()
    }
    return {
      ok: true,
      changed: Boolean(res.changed),
      removed: Boolean(res.removed),
      restored: Boolean(res.restoredRecord || res.restoredGrant),
      skipped: Boolean(res.skipped),
    }
  }

  _applyLiveGrantChange(deviceId, nextGrant) {
    const nextEpoch = (this.deviceGrantEpochs.get(deviceId) || 1) + 1
    this.deviceGrantEpochs.set(deviceId, nextEpoch)
    if (nextGrant === 'readonly') this.remote?.release(deviceId)
    for (const peer of this.peers) {
      if (peer.deviceId === deviceId) {
        peer.grant = nextGrant
        this.sendSecure(peer, { type: 'event', event: { channel: 'peer:grant:updated', grant: nextGrant } })
      }
    }
    try {
      this.onDeviceGrantChanged?.(deviceId, nextGrant, nextEpoch)
    } catch {}
    return nextEpoch
  }

  /**
   * 原子授权一个已通过加密认证的电脑 / Linux 节点（用于 Noise 通道内双向互认），
   * 锁内严格核验 allowPeerMesh 与 maxPeers 配额，支持同步 shouldCommit 门禁，并在锁内捕获完整先前记录用于精确补偿回滚（P0-02 / P0-03 / P1-02 / P1-07）。
   */
  async authorizePeerDevice({
    staticKey,
    name,
    model = '',
    platform = 'unknown',
    grant = 'confirm_writes',
    hostId = null,
    preserveExistingGrant = false,
    shouldCommit = null,
  }) {
    const pubBuf = Buffer.isBuffer(staticKey) ? staticKey : Buffer.from(String(staticKey || ''), 'base64url')
    if (pubBuf.length !== 32) throw mobileError('USAGE', '无效的节点静态公钥')
    const staticKeyB64 = b64u(pubBuf)
    const devId = deviceIdFor(pubBuf)
    const requestedGrant = normalizePeerGrant(grant)
    const cleanHostId = typeof hostId === 'string' && HOST_ID_RE.test(hostId.trim().toLowerCase()) ? hostId.trim().toLowerCase() : null
    const cleanName = cleanText(name, 40) || '远程主机'
    const cleanModel = cleanText(model, 40)
    const cleanPlatform = cleanText(platform, 24) || 'unknown'
    const nowIso = new Date().toISOString()
    const result = await this.mutateDevices(
      (current) => {
        if (shouldCommit && !shouldCommit(current)) {
          return { changed: false, cancelled: true }
        }
        const limits = this._effectiveLimits()
        if (!limits.allowPeerMesh) {
          return { changed: false, tierRestricted: true, limits }
        }
        const existing = current.find((d) => d.deviceId === devId)
        const prevRecord = existing ? { ...existing } : null
        const remaining = current.filter((d) => d.deviceId !== devId)
        if (limits.enforceTotalCap) {
          if (remaining.length >= MAX_DEVICES) return { changed: false, limitExceeded: 'total', limits }
        } else {
          if (remaining.length >= limits.maxCombinedDevices) return { changed: false, limitExceeded: 'total', limits }
          const peerCount = remaining.filter((d) => d.role === 'peer').length
          if (peerCount >= limits.maxPeers) return { changed: false, limitExceeded: 'peer', limits }
        }
        const prevGrant = existing ? normalizePeerGrant(existing.grant) : null
        const effectiveGrant = preserveExistingGrant && prevGrant ? prevGrant : requestedGrant
        const pairedAt = existing?.pairedAt || nowIso
        const nextRecord = {
          deviceId: devId,
          staticKey: staticKeyB64,
          hostId: cleanHostId || existing?.hostId || null,
          name: cleanName,
          model: cleanModel || existing?.model || '',
          role: 'peer',
          platform: cleanPlatform,
          grant: effectiveGrant,
          // Pairing again never grants remote control; only an automatic reconnect keeps it.
          remoteControl: preserveExistingGrant && existing?.remoteControl === true,
          remoteOff: existing?.remoteOff === true,
          pairedAt,
          lastSeenAt: existing?.lastSeenAt || nowIso,
        }
        remaining.push(nextRecord)
        return {
          changed: true,
          devices: remaining,
          limits,
          created: !existing,
          pairedAt,
          prevGrant,
          prevRecord,
          appliedRecord: nextRecord,
          effectiveGrant,
        }
      },
      { shouldCommit },
    )
    if (result.cancelled) {
      throw mobileError('CANCELLED', '操作已取消或状态已变更')
    }
    if (result.tierRestricted) {
      throw mobileError('LICENSE_TIER_REQUIRED', '当前授权套餐不支持跨电脑 / Linux 服务器互联，请升级专业多端版或团队版')
    }
    if (result.limitExceeded) {
      const lim = result.limits || this._effectiveLimits()
      if (result.limitExceeded === 'peer') {
        throw mobileError('PEER_LIMIT_REACHED', `当前套餐最多接入 ${lim.maxPeers} 台电脑 / Linux 节点，请先移除不用的节点或升级套餐`)
      }
      throw mobileError('USAGE', `最多配对 ${MAX_DEVICES} 台设备`)
    }
    if (result.prevGrant && result.prevGrant !== result.effectiveGrant) {
      this._applyLiveGrantChange(devId, result.effectiveGrant)
    }
    if (result.created) this.onDevicePaired?.()
    this.reconcileEntitlements({ silent: true })
    this.emitStatus()
    return {
      ok: true,
      deviceId: devId,
      grant: result.effectiveGrant,
      grantEpoch: this.deviceGrantEpochs.get(devId) || 1,
      created: Boolean(result.created),
      pairedAt: result.pairedAt,
      prevRecord: result.prevRecord || null,
      appliedRecord: result.appliedRecord || null,
    }
  }

  /**
   * 原子授权一台已通过配对认证接入的手机端（iOS），不占电脑席位，锁内严格核验 maxMobileDevices 配额。
   */
  async authorizeMobileDevice({
    deviceId,
    staticKey,
    name,
    model = '',
    platform = 'ios',
    grant = 'confirm_writes',
  }) {
    const pubBuf = Buffer.isBuffer(staticKey) ? staticKey : Buffer.from(String(staticKey || ''), 'base64url')
    if (pubBuf.length !== 32) throw mobileError('USAGE', '无效的手机静态公钥')
    const staticKeyB64 = pubBuf.toString('base64url')
    const derivedId = deviceIdFor(pubBuf)
    if (deviceId && String(deviceId).trim().toLowerCase() !== derivedId) {
      throw mobileError('USAGE', '手机设备指纹与公钥不匹配')
    }
    const requestedGrant = normalizePeerGrant(grant)
    const cleanName = cleanText(name, 40) || 'iPhone'
    const cleanModel = cleanText(model, 40)
    const cleanPlatform = cleanText(platform, 24) || 'ios'
    const nowIso = new Date().toISOString()
    const result = await this.mutateDevices((current) => {
      const limits = this._effectiveLimits()
      const existing = current.find((d) => d.deviceId === derivedId)
      const remaining = current.filter((d) => d.deviceId !== derivedId)
      if (limits.enforceTotalCap) {
        if (remaining.length >= MAX_DEVICES) return { changed: false, limitExceeded: 'total', limits }
      } else {
        if (remaining.length >= limits.maxCombinedDevices) return { changed: false, limitExceeded: 'total', limits }
        const mobileCount = remaining.filter((d) => d.role !== 'peer').length
        if (mobileCount >= limits.maxMobileDevices) return { changed: false, limitExceeded: 'mobile', limits }
      }
      remaining.push({
        deviceId: derivedId,
        staticKey: staticKeyB64,
        name: cleanName,
        model: cleanModel || existing?.model || '',
        role: 'mobile',
        platform: cleanPlatform,
        grant: requestedGrant,
        pairedAt: existing?.pairedAt || nowIso,
        lastSeenAt: existing?.lastSeenAt || nowIso,
      })
      return { changed: true, devices: remaining, limits, prevGrant: existing?.grant || null }
    })
    if (result.limitExceeded) {
      const lim = result.limits || this._effectiveLimits()
      if (result.limitExceeded === 'mobile') {
        throw mobileError('DEVICE_LIMIT_REACHED', `当前套餐最多配对 ${lim.maxMobileDevices} 台手机设备，请先移除不用的设备或升级套餐`)
      }
      throw mobileError('USAGE', `最多配对 ${MAX_DEVICES} 台设备`)
    }
    if (result.prevGrant && result.prevGrant !== requestedGrant) {
      this._applyLiveGrantChange(derivedId, requestedGrant)
    }
    if (!result.prevGrant) this.onDevicePaired?.()
    this.emitStatus()
    return { ok: true, deviceId: derivedId, grant: requestedGrant }
  }

  async approvePairing({ requestId, approve, grant, bidirectional = true }) {
    const key = String(requestId || '').trim()
    let req = this.requests.get(key)
    if (!req && /^\d{6}$/.test(key)) {
      const matches = [...this.requests.values()].filter((candidate) => candidate.code === key)
      if (matches.length > 1) {
        throw mobileError('USAGE', '当前存在多个相同 6 位确认码的待审批请求，请使用唯一 requestId 指定目标')
      }
      req = matches[0]
    }
    if (!req) throw mobileError('NOT_FOUND', '这个配对请求已经处理或过期')
    clearTimeout(req.timer)
    this.requests.delete(req.requestId)
    const peer = req.peer
    if (req.expiresAt <= Date.now() || peer.stage !== 'approval' || peer.pairingId !== req.pairingId) {
      this.closePeer(peer, 'expired')
      this.emitStatus()
      throw mobileError('NOT_FOUND', '这个配对请求已经过期或失效')
    }
    if (!approve || !this.peers.has(peer)) {
      this.closePeer(peer, 'rejected')
      this.emitStatus()
      return { ok: true, added: false }
    }
    const role = req.device.role === 'peer' ? 'peer' : 'mobile'
    const resolvedGrant = normalizePeerGrant(grant)
    const nowIso = new Date().toISOString()
    const result = await this.mutateDevices((current) => {
      // Re-evaluate live entitlements inside the locked mutation & exclude replaced identity BEFORE counting proposed role (P1-07)
      const limits = this._effectiveLimits()
      if (role === 'peer' && !limits.allowPeerMesh) {
        return { changed: false, tierRestricted: true, limits }
      }
      const existing = current.find((d) => d.deviceId === req.device.deviceId)
      const prevGrant = existing ? normalizePeerGrant(existing.grant) : null
      const remaining = current.filter((d) => d.deviceId !== req.device.deviceId)
      if (limits.enforceTotalCap) {
        if (remaining.length >= MAX_DEVICES) return { changed: false, limitExceeded: 'total', limits }
      } else {
        if (remaining.length >= limits.maxCombinedDevices) return { changed: false, limitExceeded: 'total', limits }
        if (role === 'peer') {
          const peerCount = remaining.filter((d) => d.role === 'peer').length
          if (peerCount >= limits.maxPeers) return { changed: false, limitExceeded: 'peer', limits }
        } else {
          const mobileCount = remaining.filter((d) => d.role !== 'peer').length
          if (mobileCount >= limits.maxMobileDevices) return { changed: false, limitExceeded: 'mobile', limits }
        }
      }
      remaining.push({
        ...req.device,
        role,
        grant: resolvedGrant,
        pairedAt: nowIso,
        lastSeenAt: nowIso,
      })
      return { changed: true, devices: remaining, limits, prevGrant }
    })
    if (result.tierRestricted) {
      this.closePeer(peer, 'restricted')
      this.emitStatus()
      throw mobileError('LICENSE_TIER_REQUIRED', '当前授权套餐不支持跨电脑 / Linux 服务器互联，请升级专业多端版或团队版')
    }
    if (result.limitExceeded) {
      this.closePeer(peer, 'limit')
      this.emitStatus()
      const lim = result.limits || this._effectiveLimits()
      if (result.limitExceeded === 'peer') {
        throw mobileError('PEER_LIMIT_REACHED', `当前套餐最多接入 ${lim.maxPeers} 台电脑 / Linux 节点，请先移除不用的节点或升级套餐`)
      }
      if (result.limitExceeded === 'mobile') {
        throw mobileError('DEVICE_LIMIT_REACHED', `当前套餐最多配对 ${lim.maxMobileDevices} 台手机设备，请先移除不用的设备或升级套餐`)
      }
      throw mobileError('USAGE', `最多配对 ${MAX_DEVICES} 台设备`)
    }
    peer.role = role
    peer.grant = resolvedGrant
    peer.wantReciprocal = Boolean(
      bidirectional !== false &&
      role === 'peer' &&
      req.peerHostInfo?.hostId &&
      req.peerHostInfo?.wantBidirectional !== false,
    )
    peer.peerHostInfo = req.peerHostInfo || null
    if (req.peerHostInfo?.hostId) peer.remoteHostId = req.peerHostInfo.hostId
    if (result.prevGrant && result.prevGrant !== resolvedGrant) {
      this._applyLiveGrantChange(req.device.deviceId, resolvedGrant)
    }
    this.reconcileEntitlements({ silent: true })
    await this.openPeer(peer)
    if (!result.prevGrant) this.onDevicePaired?.()
    return { ok: true, added: true, role, grant: resolvedGrant, reciprocalRequested: peer.wantReciprocal }
  }

  async setDeviceGrant(deviceId, grant) {
    const id = String(deviceId || '')
    if (!PEER_GRANT_MODES.has(String(grant || ''))) {
      throw mobileError('USAGE', '无效的权限等级（支持 readonly / confirm_writes / full）')
    }
    const result = await this.mutateDevices((current) => {
      const idx = current.findIndex((d) => d.deviceId === id)
      if (idx < 0) return { changed: false, found: false }
      const nextGrant = normalizePeerGrant(grant)
      const next = current.map((d, i) => (i === idx ? { ...d, grant: nextGrant, ...(d.introducedBy && { grantSetHere: true }) } : d))
      return { changed: true, found: true, grant: nextGrant, devices: next }
    })
    if (!result.found) return { ok: false }
    this._applyLiveGrantChange(id, result.grant)
    // Remote control follows the grant, so a connected device has to hear about both.
    const remoteControl = this._mayRemote(this.devices.find((d) => d.deviceId === id))
    if (!remoteControl) this.remote?.release(id)
    for (const peer of this.peers) if (peer.deviceId === id) this.sendSecure(peer, { type: 'event', event: { channel: 'peer:remote:updated', remoteControl } })
    this.emitStatus()
    return { ok: true, grant: result.grant }
  }

  /**
   * A linked device with full access may use the desktop, terminals and browser: it can run any command
   * here anyway. The user can switch that off per device, or on for one with less access. A server never may.
   */
  _mayRemote(device) {
    const grant = normalizePeerGrant(device.grant)
    if (grant === 'readonly' || device.remoteOff === true) return false
    return device.remoteControl === true || (grant === 'full' && (this.headless || device.platform !== 'linux'))
  }

  /** Only this computer can change it. */
  async setDeviceRemote(deviceId, enabled) {
    const id = String(deviceId || '')
    const on = enabled === true
    const result = await this.mutateDevices((current) => {
      if (!current.some((d) => d.deviceId === id)) return { changed: false, found: false }
      return { changed: true, found: true, devices: current.map((d) => (d.deviceId === id ? { ...d, remoteControl: on, remoteOff: !on } : d)) }
    })
    if (!result.found) return { ok: false }
    if (!on) this.remote?.release(id)
    for (const peer of this.peers) {
      if (peer.deviceId === id) this.sendSecure(peer, { type: 'event', event: { channel: 'peer:remote:updated', remoteControl: on } })
    }
    this.emitStatus()
    return { ok: true, remoteControl: on }
  }

  /** A device the user removed here stays away until it is paired by hand. */
  async declineIntroduced(id) {
    if (id) await this.updateSettings((s) => ({ notIntroduced: [...(s.notIntroduced ?? []).filter((x) => x !== id), id].slice(-100) }))
  }

  async revokeDevice(deviceId, { withdrawn = false } = {}) {
    const id = String(deviceId || '')
    // Removing a computer also removes the devices it introduced.
    const gone = this.devices.filter((d) => d.introducedBy === id).map((d) => d.deviceId)
    const result = await this.mutateDevices((current) => {
      const next = current.filter((d) => d.deviceId !== id)
      if (next.length === current.length) return { changed: false, removed: false }
      return { changed: true, removed: true, introduced: Boolean(current.find((d) => d.deviceId === id).introducedBy), devices: next }
    })
    if (!result.removed) return { ok: false }
    if (result.introduced && !withdrawn) await this.declineIntroduced(id)
    for (const other of gone) await this.revokeDevice(other, { withdrawn: true })
    this.remote?.release(id)
    const nextEpoch = (this.deviceGrantEpochs.get(id) || 1) + 1
    this.deviceGrantEpochs.set(id, nextEpoch)
    for (const peer of [...this.peers]) if (peer.deviceId === id) this.closePeer(peer, 'removed')
    try {
      this.onInboundDeviceRevoked?.(id)
    } catch {}
    try {
      this.onDeviceGrantChanged?.(id, null, nextEpoch)
    } catch {}
    this.reconcileEntitlements({ silent: true })
    this.emitStatus()
    return { ok: true }
  }

  /**
   * A computer the user paired with full access lists the user's other devices, which may then connect
   * here directly. The list is complete: devices it no longer names lose the access it gave them.
   * Devices paired here by hand are never touched, and nobody gets more than the introducer has.
   */
  async _introduce(peer, { devices = [], hosts = [] }) {
    const by = this.devices.find((d) => d.deviceId === peer.deviceId)
    if (!by || by.role !== 'peer' || by.introducedBy || normalizePeerGrant(by.grant) !== 'full') throw mobileError('restricted', '只有直接配对并有完全访问权限的电脑可以介绍设备')
    // Servers are controlled, they do not decide who controls this computer.
    if (!this.headless && by.platform === 'linux') throw mobileError('restricted', '服务器不能为这台电脑介绍设备')
    const wanted = new Map()
    for (const raw of (Array.isArray(devices) ? devices : []).slice(0, MAX_DEVICES_HARD_CAP)) {
      const key = Buffer.from(String(raw?.staticKey || ''), 'base64url')
      if (key.length !== 32 || raw.platform === 'linux') continue
      const deviceId = deviceIdFor(key), role = raw.role === 'peer' ? 'peer' : 'mobile'
      if (deviceId === by.deviceId || deviceId === deviceIdFor(this.identity.staticKey.publicKey) || this.settings.notIntroduced?.includes(deviceId)) continue
      const hostId = String(raw.hostId || '').toLowerCase()
      wanted.set(deviceId, {
        deviceId, staticKey: b64u(key), hostId: role === 'peer' && HOST_ID_RE.test(hostId) ? hostId : null, role,
        name: cleanText(raw.name, 40) || (role === 'peer' ? '远程主机' : 'iPhone'), model: cleanText(raw.model, 40),
        platform: cleanText(raw.platform, 24) || (role === 'peer' ? 'unknown' : 'ios'), grant: normalizePeerGrant(raw.grant),
        remoteOff: raw.remote === false,
      })
    }
    const lowered = [], removed = []
    const result = await this.mutateDevices((current) => {
      const at = new Date().toISOString(), before = JSON.stringify(current), limits = this._effectiveLimits()
      const next = current.filter((d) => {
        const keep = d.introducedBy !== by.deviceId || wanted.has(d.deviceId)
        if (!keep) removed.push(d.deviceId)
        return keep
      })
      for (const want of wanted.values()) {
        const old = next.find((d) => d.deviceId === want.deviceId)
        if (old && old.introducedBy !== by.deviceId) continue
        if (old) {
          // A lower grant chosen on this computer stays.
          const grant = old.grantSetHere ? tighterGrant(old.grant, want.grant) : want.grant
          if (grant !== old.grant) lowered.push([old.deviceId, grant])
          Object.assign(old, { name: want.name, model: want.model, hostId: want.hostId ?? old.hostId ?? null, grant, remoteOff: want.remoteOff || old.remoteOff === true })
        } else if (next.length < (limits.enforceTotalCap ? MAX_DEVICES : limits.maxCombinedDevices)) {
          next.push({ ...want, remoteControl: false, introducedBy: by.deviceId, pairedAt: at, lastSeenAt: null })
        }
      }
      return JSON.stringify(next) === before ? { changed: false } : { changed: true, devices: next }
    })
    for (const [id, grant] of lowered) this._applyLiveGrantChange(id, grant)
    for (const id of removed) {
      this.remote?.release(id)
      this.deviceGrantEpochs.set(id, (this.deviceGrantEpochs.get(id) || 1) + 1)
      for (const open of [...this.peers]) if (open.deviceId === id) this.closePeer(open, 'removed')
      try { this.onInboundDeviceRevoked?.(id) } catch {}
      try { this.onDeviceGrantChanged?.(id, null, this.deviceGrantEpochs.get(id)) } catch {}
    }
    // Only outbound: knowing a host lets this computer call it, not the other way round.
    if (!this.headless) for (const host of (Array.isArray(hosts) ? hosts : []).slice(0, MAX_DEVICES_HARD_CAP)) {
      const key = Buffer.from(String(host?.hostStatic || ''), 'base64url')
      if (key.length === 32 && HOST_ID_RE.test(String(host.hostId)) && !this.settings.notIntroduced?.includes(deviceIdFor(key))) this.onHostIntroduced?.(host)
    }
    if (result.changed) {
      this.reconcileEntitlements({ silent: true })
      this.emitStatus()
    }
    return { accepted: result.devices.filter((d) => wanted.has(d.deviceId)).map((d) => d.deviceId) }
  }

  /** Tells connected phones about paired hosts again, e.g. after one can be reached directly. */
  async emitPeers() {
    if (this.listMeshPeers) this.forwardEvent({ channel: 'peers:status', status: { peers: await this.listMeshPeers() } })
  }

  async renameDevice(deviceId, name) {
    const id = String(deviceId || '')
    const result = await this.mutateDevices((current) => {
      const idx = current.findIndex((d) => d.deviceId === id)
      if (idx < 0) return { changed: false, found: false }
      const nextName = cleanText(name, 40) || current[idx].name
      const next = current.map((d, i) => (i === idx ? { ...d, name: nextName } : d))
      return { changed: true, found: true, name: nextName, devices: next }
    })
    if (!result.found) return { ok: false }
    for (const peer of this.peers) if (peer.deviceId === id) this.sendSecure(peer, { type: 'renamed', name: result.name })
    this.emitStatus()
    return { ok: true }
  }

  // ---------------------------------------------------------------- LAN direct TCP + optional self-hosted relay

  syncConnectionState() {
    const controls = [...this.controls.values()]
    this.relayConnection = controls.some((entry) => entry.connection === 'online') ? 'online'
      : controls.some((entry) => entry.connection === 'connecting') ? 'connecting'
        : controls.length ? 'error' : 'off'
    this.lastError = this.relayConnection === 'error' ? controls[0].error : null
    if (!this.settings.enabled || this.disposed) {
      this.connection = 'off'
      this.lastError = null
    } else if (this.settings.relay) {
      this.connection = this.relayConnection
    } else {
      this.connection = this.lanListening ? 'online' : 'error'
      if (!this.lanListening && this.lanError) this.lastError = this.lanError
    }
    this.emitStatus()
  }

  async startServices() {
    if (this.disposed || !this.settings.enabled) return
    this.startingLan ??= this.startLanServer().finally(() => { this.startingLan = null })
    await this.startingLan
    if (this.disposed || !this.settings.enabled) return
    this.servicesStarted = true
    this.reconcileRelays()
  }

  startLanServer() {
    if (this.lanServer || this.disposed || !this.settings.enabled) return Promise.resolve()
    const bindOnce = (port) =>
      new Promise((resolve, reject) => {
        const srv = net.createServer((socket) => this.acceptLanSocket(socket))
        const onErr = (err) => {
          srv.removeListener('listening', onListen)
          reject(err)
        }
        const onListen = () => {
          srv.removeListener('error', onErr)
          resolve(srv)
        }
        srv.once('error', onErr)
        srv.once('listening', onListen)
        srv.listen(port, this.lanHost)
      })
    return (async () => {
      try {
        let srv
        try {
          srv = await bindOnce(this.lanPort)
        } catch (err) {
          if (err?.code === 'EADDRINUSE' && this.lanPort !== 0) srv = await bindOnce(0)
          else throw err
        }
        if (this.disposed || !this.settings.enabled) {
          try {
            srv.close()
          } catch {}
          return
        }
        const addr = srv.address()
        const actualPort = typeof addr === 'object' && addr ? addr.port : null
        this.lanServer = srv
        this.lanListening = Boolean(actualPort)
        this.lanActualPort = actualPort
        this.lanError = null
        srv.on('error', (err) => this.log('lan server error', err?.message))
        srv.unref?.()
        if (this.advertiseLan && actualPort && this.identity) {
          this.lanAdvertiser = startLanAdvertiser({
            hostId: this.identity.hostId,
            hostName: this.hostName,
            port: actualPort,
            getIpv4s: collectLanIpv4s,
            log: this.log,
          })
        }
      } catch (err) {
        this.lanListening = false
        this.lanActualPort = null
        this.lanError = cleanText(err?.message || '局域网直连端口监听失败', 200)
        this.log('lan listen failed', this.lanError)
      }
    })()
  }

  stopLanServer() {
    this.lanAdvertiser?.stop()
    this.lanAdvertiser = null
    const srv = this.lanServer
    this.lanServer = null
    this.lanListening = false
    this.lanActualPort = null
    this.lanError = null
    if (srv) {
      try {
        srv.close()
      } catch {}
    }
  }

  reconcileRelays() {
    for (const control of this.controls.values()) {
      if (!this.settings.relays.some((entry) => entry.origin === control.origin && entry.accessKey === control.accessKey &&
        entry.relayId === control.relayId && entry.authMode === control.authMode && entry.isOfficial === control.isOfficial)) {
        this.stopControl(control)
      }
    }
    for (const relay of this.settings.relays) {
      if (this.relayPolicy(relay.origin)?.isOfficial && (this.officialEnabled === false || !relay.isOfficial)) continue
      if (this.controls.has(relay.origin)) continue
      const control = { ...relay, connection: 'connecting', error: null, retryDelay: 1000, ws: null }
      this.controls.set(relay.origin, control)
    }
    for (const control of this.controls.values()) {
      if (!control.ws && !control.retryTimer) this.connect(control)
    }
    this.syncConnectionState()
    const relays = this.advertisedRelays()
    for (const peer of this.peers) {
      if (peer.stage === 'open') this.sendSecure(peer, { type: 'event', event: { channel: 'host:updated', hostName: this.hostName, relays } })
    }
  }

  stopControl(control) {
    this.controls.delete(control.origin)
    control.probe?.finish(null)
    clearTimeout(control.retryTimer)
    clearTimeout(control.readyTimer)
    clearTimeout(control.renewalTimer)
    clearInterval(control.pingTimer)
    clearInterval(control.keepaliveTimer)
    control.pingTimer = null
    control.keepaliveTimer = null
    control.pingPendingAt = null
    const ws = control.ws
    control.ws = null
    try { ws?.close(1000) } catch {}
  }

  updateControlLatency(control, latencyMs) {
    if (control.latencyMs === latencyMs) return
    control.latencyMs = latencyMs
    this.emitStatus()
  }

  async probeConnectedRelay(origin) {
    const control = this.controls.get(origin)
    const ws = control?.ws
    if (control?.connection !== 'online' || ws?.readyState !== 1) return null
    // Share an in-flight measurement between the periodic probe, settings and diagnostics.
    if (control.probe) return control.probe.promise
    const seq = (control.probeSeq ?? 0) + 1
    control.probeSeq = seq
    const started = performance.now()
    const { promise, resolve } = Promise.withResolvers()
    const finish = ms => {
      clearTimeout(timer)
      control.probe = null
      resolve(ms)
      if (ms != null) this.updateControlLatency(control, ms)
    }
    const timer = setTimeout(() => finish(null), CONTROL_PROBE_TIMEOUT_MS)
    timer.unref?.()
    control.probe = { seq, started, promise, finish }
    try { ws.send(JSON.stringify({ type: 'ping', ts: seq })) } catch { finish(null) }
    return promise
  }

  connect(control) {
    const { origin } = control
    if (this.disposed || !this.settings.enabled || this.controls.get(origin) !== control || control.ws) return
    control.connection = 'connecting'
    control.error = null
    control.pingPendingAt = null
    control.lastActivityAt = performance.now()
    this.syncConnectionState()
    const id = this.identity.hostId
    let ws
    try {
      ws = new this.WebSocketImpl(wsUrl(origin, `/v1/hosts/${id}`))
    } catch {
      return this.scheduleReconnect(control, control.isOfficial ? '无法连接官方免费中继' : '无法连接自建中继')
    }
    control.ws = ws
    const disconnect = (event, ticketError) => {
      if (control.ws !== ws) return
      control.probe?.finish(null)
      control.ws = null
      clearTimeout(control.renewalTimer)
      clearTimeout(control.readyTimer)
      control.readyTimer = null
      clearInterval(control.pingTimer)
      clearInterval(control.keepaliveTimer)
      control.pingTimer = null
      control.keepaliveTimer = null
      control.pingPendingAt = null
      const reasons = {
        4401: '自建中继拒绝登录：访问密钥不对或已重置',
        4403: '自建中继拒绝了这台电脑',
        4409: '同一台电脑在另一处登录了中继',
        4429: '连接过于频繁，稍后重试',
      }
      if (control.isOfficial && (event?.reason === 'host_blocked' || ticketError?.retryAfterMs)) {
        const blocked = event?.reason === 'host_blocked' || ticketError?.code === 'host_blocked'
        const message = blocked ? '此主机已被官方中继封禁，已暂停自动重试' : ticketError.message
        return this.scheduleReconnect(control, message, ticketError?.retryAfterMs ?? 3600_000)
      }
      const error = control.isOfficial ? '官方免费中继连接已断开，正在重连' : reasons[event?.code] || control.error || '自建中继连接已断开，正在重连'
      this.scheduleReconnect(control, error, event?.code === 4409 ? 30_000 : 0)
    }
    const abort = (error) => {
      disconnect(null, error)
      try { ws.close() } catch {}
    }
    control.readyTimer = setTimeout(() => {
      if (control.ws !== ws) return
      abort()
    }, 12_000)
    control.readyTimer.unref?.()
    const needsTicket = control.isOfficial && control.authMode === 'ticket' && this.getRelayTicket
    const requestTicket = async () => this.getRelayTicket({ origin, relayId: control.relayId, hostId: id })
    const live = () => control.ws === ws && ws.readyState === 1
    let retryIndex = 0
    let awaitingRefresh = false
    const scheduleRenewal = (expiresAt, minDelay = 0) => {
      if (!needsTicket || !live() || control.connection !== 'online') return
      clearTimeout(control.renewalTimer)
      awaitingRefresh = false
      const valid = Number.isFinite(expiresAt) && expiresAt > 0
      if (valid) retryIndex = 0
      const delay = valid ? Math.max(60_000, expiresAt - Date.now() - 6 * 3600_000)
        : [5, 15, 30][Math.min(retryIndex++, 2)] * 60_000
      control.renewalTimer = setTimeout(async () => {
        if (!live()) return
        try {
          const fresh = await requestTicket()
          if (!live()) return
          if (!fresh?.ticket) return scheduleRenewal()
          // A missing acknowledgement is transient too. Never reconnect to renew.
          awaitingRefresh = true
          control.renewalTimer = setTimeout(() => scheduleRenewal(), 15_000)
          control.renewalTimer.unref?.()
          ws.send(JSON.stringify({ type: 'refresh-ticket', ticket: fresh.ticket }))
        } catch (error) {
          if (error?.code === 'host_blocked') return abort(error)
          scheduleRenewal(null, error?.retryAfterMs)
        }
      }, Math.min(Math.max(delay, minDelay), 2_147_483_647))
      control.renewalTimer.unref?.()
    }
    let challenged = false
    const measure = async () => {
      if (!live()) return
      const lastActivity = control.lastActivityAt
      const rtt = await this.probeConnectedRelay(origin)
      if (rtt != null || !live()) return
      // Older relays may only acknowledge text keepalives. Prefer any newer WS sample.
      const latency = await probeRelay(origin)
      if (live() && control.lastActivityAt === lastActivity && latency != null) this.updateControlLatency(control, latency)
    }
    const startControlKeepalive = () => {
      clearInterval(control.keepaliveTimer)
      const intervalMs = Math.max(100, Number(this.controlPingIntervalMs) || CONTROL_PING_INTERVAL_MS)
      const timeoutMs = Math.max(80, Number(this.controlPongTimeoutMs) || CONTROL_PONG_TIMEOUT_MS)
      const tickMs = Math.max(50, Math.min(3_000, Math.floor(Math.min(intervalMs, timeoutMs) / 2)))
      control.keepaliveTimer = setInterval(() => {
        if (control.ws !== ws || control.connection !== 'online') return
        if (ws.readyState !== 1) {
          abort()
          return
        }
        const now = performance.now()
        if (control.pingPendingAt != null) {
          if (now - control.pingPendingAt >= timeoutMs) {
            this.log('mobile relay control pong timeout', { origin })
            abort()
          }
          return
        }
        if (now - control.lastActivityAt >= intervalMs) {
          control.pingPendingAt = now
          try {
            ws.send('ping')
          } catch {
            abort()
          }
        }
      }, tickMs)
      control.keepaliveTimer.unref?.()
    }
    ws.addEventListener('message', (event) => {
      if (control.ws !== ws || typeof event.data !== 'string') return
      if (event.data === 'pong') {
        control.lastActivityAt = performance.now()
        const started = control.pingPendingAt
        control.pingPendingAt = null
        if (started != null) this.updateControlLatency(control, elapsedMs(started))
        return
      }
      if (event.data === 'ping') {
        try {
          if (ws.readyState === 1) ws.send('pong')
        } catch {}
        return
      }
      let msg
      try {
        msg = JSON.parse(event.data)
      } catch {
        return
      }
      switch (msg?.type) {
        case 'pong':
          if (control.probe && msg.ts === control.probe.seq) {
            control.lastActivityAt = performance.now()
            control.probe.finish(elapsedMs(control.probe.started))
          }
          break
        case 'challenge': {
          if (challenged) break
          challenged = true
          const signOrigin = !control.isOfficial && origin === this.settings.relay && this.relayPublicOrigin ? this.relayPublicOrigin : origin
          const text = `hsocial-relay/1\n${signOrigin}\n${id}\n${String(msg.nonce || '')}`
          const sendSignIn = (grant) => {
            if (!live()) return
            if (needsTicket && !grant?.ticket && grant?.ticketEnabled !== false) return abort()
            ws.send(
              JSON.stringify({
                type: 'sign-in',
                publicKey: b64u(this.identity.signPub),
                signature: b64u(sign(null, Buffer.from(text), this.identity.signKey)),
                token: control.accessKey || '',
                ...(grant?.ticket && { ticket: grant.ticket }),
              }),
            )
          }
          if (needsTicket) void requestTicket().then(sendSignIn).catch(abort)
          else sendSignIn()
          break
        }
        case 'ticket-refreshed':
          if (awaitingRefresh) scheduleRenewal(msg.ticketExpiresAt)
          break
        case 'ticket-refresh-error':
          if (awaitingRefresh) scheduleRenewal()
          break
        case 'ready':
          if (control.connection === 'online' || ws.readyState !== 1) break
          clearTimeout(control.readyTimer)
          control.retryDelay = 1000
          control.connection = 'online'
          if (msg.ticketExpiresAt) scheduleRenewal(msg.ticketExpiresAt)
          control.lastActivityAt = performance.now()
          control.pingPendingAt = null
          this.syncConnectionState()
          void measure()
          control.pingTimer = setInterval(measure, 300_000)
          control.pingTimer.unref?.()
          startControlKeepalive()
          if (!control.isOfficial) ws.send(JSON.stringify({ type: 'profile', profile: { key: b64u(this.identity.staticKey.publicKey), name: this.hostName, platform: process.platform } }))
          // Re-register only on the original recipient. Never move the PSK to another relay.
          this.registerPairCode(control)
          break
        case 'pair-code-ack': {
          const p = this.pairing
          if (p?.origin === origin && p.shortCode && msg.ok === false && msg.pairingId === p.pairingId &&
              msg.code === p.shortCode.replace('-', '')) {
            p.shortCode = null
            this.lastError = '配对短码注册失败或发生冲突，请重新生成配对码'
            this.emitStatus()
          }
          break
        }
        case 'incoming':
          if (control.connection === 'online' && typeof msg.token === 'string') this.acceptDevice(origin, id, msg.token)
          break
        case 'drain':
          control.error = '中继正在维护，稍后自动重连'
          try {
            ws.close(1000)
          } catch {}
          break
        default:
          break
      }
    })
    ws.addEventListener('close', disconnect)
    ws.addEventListener('error', () => {
      if (control.ws !== ws) return
      this.log('mobile relay control socket error', { origin })
      abort()
    })
  }

  scheduleReconnect(control, error, min = 0) {
    if (control.retryTimer || this.disposed || this.controls.get(control.origin) !== control) return
    control.connection = 'error'
    control.error = error
    control.latencyMs = null
    control.retryTimer = setTimeout(() => {
      control.retryTimer = null
      this.connect(control)
    }, Math.max(min, control.retryDelay))
    control.retryDelay = Math.min(30_000, control.retryDelay * 2)
    control.retryTimer.unref?.()
    this.syncConnectionState()
  }

  clearSummaryTimers() {
    for (const t of this.summaryTimers.values()) clearTimeout(t)
    this.summaryTimers.clear()
    this.pendingDigests.clear()
  }

  disconnect() {
    if (this.pairing) this.cancelPairing(false)
    this.servicesStarted = false
    for (const control of this.controls.values()) this.stopControl(control)
    this.clearSummaryTimers()
    this.stopLanServer()
    for (const peer of [...this.peers]) this.closePeer(peer, null)
    for (const r of this.requests.values()) clearTimeout(r.timer)
    this.requests.clear()
    this.relayConnection = 'off'
    this.connection = 'off'
    this.lastError = null
    this.emitStatus()
  }

  sendControl(obj) {
    for (const control of this.controls.values()) {
      try {
        if (control.connection === 'online' && control.ws?.readyState === 1) control.ws.send(JSON.stringify(obj))
      } catch {}
    }
  }

  // ---------------------------------------------------------------- per-device transport (LAN TCP / Relay WS) + Noise responder

  recordInboundEvent(remote, stage, detail, transport = 'lan') {
    const cleanRemote = cleanText(String(remote || 'unknown').replace(/^::ffff:/i, ''), 64)
    this.recentInboundEvents.unshift({
      at: new Date().toISOString(),
      transport: cleanText(transport, 16) || 'lan',
      remote: cleanRemote,
      stage: cleanText(stage, 32),
      detail: cleanText(detail, 120),
    })
    if (this.recentInboundEvents.length > MAX_INBOUND_TRACE) {
      this.recentInboundEvents.length = MAX_INBOUND_TRACE
    }
    if (this.settings.enabled && !this.disposed) {
      const now = Date.now()
      if (!this._lastTraceEmitAt || now - this._lastTraceEmitAt >= 250 || stage === 'handshake' || stage === 'approval' || stage === 'open') {
        this._lastTraceEmitAt = now
        this.emitStatus()
      }
    }
  }

  attachPeer(transport) {
    const peer = {
      generation: ++this.peerGenerationSeq,
      transport,
      stage: 'handshake',
      inflight: 0,
      subscribed: null,
      lastSeen: Date.now(),
      pingSentAt: null,
      remoteHostId: null,
      reverseReady: false,
      wantReciprocal: false,
      peerHostInfo: null,
      pendingRevRpc: new Map(),
    }
    peer.mux = new StreamMux((id, data) => {
      if (peer.stage !== 'open' || !peer.channel || !this.peers.has(peer)) return
      try { peer.channel.sendBytes(id, data) } catch { this.closePeer(peer, null) }
    })
    this.peers.add(peer)
    peer.timer = setTimeout(() => {
      if (peer.stage !== 'open' && peer.stage !== 'approval') {
        if (peer.transport.kind === 'lan') {
          this.recordInboundEvent(peer.transport.remote, peer.stage, 'handshake_or_hello_timeout')
        }
        this.closePeer(peer, null)
      }
    }, HANDSHAKE_TIMEOUT_MS + HELLO_TIMEOUT_MS)
    peer.timer.unref?.()
    const idlePollMs = Math.max(40, Math.min(3_000, Math.floor(this.peerIdleMs / 4)))
    const probeAfterMs = Math.max(60, Math.floor(this.peerIdleMs * 0.5))
    const pongDeadlineMs = Math.max(80, Math.min(5_000, Math.floor(this.peerIdleMs * 0.45)))
    peer.idle = setInterval(() => {
      // 配对审批阶段使用独立的 120s 审批超时，不受 30s 空闲断连限制（P1-01）
      if (peer.stage === 'approval') return
      const now = Date.now()
      if (peer.stage === 'open') {
        if (peer.pingSentAt) {
          if (now - peer.pingSentAt >= pongDeadlineMs) {
            this.closePeer(peer, null)
            return
          }
        } else if (now - peer.lastSeen >= probeAfterMs) {
          peer.pingSentAt = now
          this.sendSecure(peer, { type: 'ping' }, true)
        }
      }
      if (now - peer.lastSeen > this.peerIdleMs) this.closePeer(peer, null)
    }, idlePollMs)
    peer.idle.unref?.()
    return peer
  }

  acceptLanSocket(socket) {
    const remote = `${socket.remoteAddress || 'unknown'}:${socket.remotePort || 0}`
    let lanCount = 0
    for (const p of this.peers) if (p.transport.kind === 'lan') lanCount++
    if (this.disposed || !this.settings.enabled || lanCount >= MAX_LAN_PEERS) {
      this.recordInboundEvent(remote, 'accept', 'rejected_capacity_or_disabled')
      this.log('mobile lan rejected', { remote, disposed: this.disposed, enabled: this.settings.enabled, lanCount })
      socket.destroy()
      return
    }
    this.recordInboundEvent(remote, 'connect', 'tcp_accepted')
    this.log('mobile lan connected', { remote })
    socket.setNoDelay(true)
    socket.setKeepAlive(true, 15_000)
    const transport = {
      kind: 'lan',
      isOfficial: false, allowRemoteDesktop: true,
      remote,
      isOpen: () => !socket.destroyed && socket.writable,
      isCongested: () => socket.writableLength > MAX_RELAY_VIDEO_BACKPRESSURE,
      send: (buf) => {
        if (socket.destroyed || !socket.writable) return
        if (socket.writableLength > MAX_LAN_WRITE_BUFFER) {
          socket.destroy()
          return
        }
        try {
          socket.write(encodeLanFrame(buf))
        } catch {
          socket.destroy()
        }
      },
      close: () => {
        try {
          socket.end()
        } catch {}
        setTimeout(() => {
          try {
            if (!socket.destroyed) {
              if (typeof socket.resetAndDestroy === 'function') socket.resetAndDestroy()
              else socket.destroy()
            }
          } catch {}
        }, 200).unref?.()
      },
    }
    const peer = this.attachPeer(transport)
    const reader = new LanFrameReader((frame) => {
      if (!this.peers.has(peer)) return
      peer.lastSeen = Date.now()
      this.onPeerMessage(peer, frame)
    })
    socket.on('data', (chunk) => {
      try {
        reader.push(chunk)
      } catch {
        this.recordInboundEvent(remote, peer.stage, 'frame_decode_error')
        this.log('mobile lan frame error', { remote, stage: peer.stage })
        socket.destroy()
        this.dropPeer(peer)
      }
    })
    socket.on('close', () => {
      this.log('mobile lan closed', { remote, stage: peer.stage })
      this.dropPeer(peer)
    })
    socket.on('error', (err) => {
      this.recordInboundEvent(remote, peer.stage, `socket_error:${err?.code || 'unknown'}`)
      this.log('mobile lan socket error', { remote, stage: peer.stage, code: err?.code || null })
      socket.destroy()
      this.dropPeer(peer)
    })
  }

  acceptDevice(origin, id, token) {
    const control = this.controls.get(origin)
    let ws
    try {
      ws = new this.WebSocketImpl(wsUrl(origin, `/v1/hosts/${id}/accept/${token}`))
    } catch {
      return
    }
    ws.binaryType = 'arraybuffer'
    const transport = Object.assign(relayTransport(origin, url => this.relayPolicy(url)), {
      routeLabel: !control?.isOfficial && origin === this.settings.relay && this.relayPublicOrigin ? this.relayPublicOrigin : origin,
      isOpen: () => ws.readyState === 1,
      bufferedBytes: () => (typeof ws.bufferedAmount === 'number' ? ws.bufferedAmount : 0),
      isCongested: () => typeof ws.bufferedAmount === 'number' && ws.bufferedAmount > MAX_RELAY_VIDEO_BACKPRESSURE,
      send: (buf) => {
        if (ws.readyState === 1) ws.send(buf)
      },
      close: () => {
        try {
          ws.close(1000)
        } catch {}
      },
    })
    Object.defineProperty(transport, 'latencyMs', { enumerable: true, get: () => control?.latencyMs ?? null })
    const peer = this.attachPeer(transport)
    ws.addEventListener('message', (event) => {
      if (typeof event.data === 'string') return
      peer.lastSeen = Date.now()
      peer.pingSentAt = null
      this.onPeerMessage(peer, Buffer.from(event.data))
    })
    ws.addEventListener('close', () => this.dropPeer(peer))
    ws.addEventListener('error', () => {
      try { ws.close() } catch {}
      this.dropPeer(peer)
    })
  }

  dropPeer(peer) {
    if (!this.peers.delete(peer)) return
    for (const hostId of peer.meshSubscriptions?.keys() ?? []) {
      void this._subscribeMesh(peer, hostId, null).catch(() => {})
    }
    const wasReversePeer = Boolean(peer.stage === 'open' && peer.role === 'peer' && peer.remoteHostId)
    const prevRemoteHostId = peer.remoteHostId
    if (peer.pendingRevRpc && peer.pendingRevRpc.size > 0) {
      for (const pending of peer.pendingRevRpc.values()) {
        clearTimeout(pending.timer)
        pending.reject(mobileError('OFFLINE', '远端反向隧道已断开'))
      }
      peer.pendingRevRpc.clear()
    }
    peer.mux.close()
    peer.channel?.close?.()
    clearTimeout(peer.timer)
    clearInterval(peer.idle)
    for (const r of this.requests.values()) {
      if (r.peer === peer) {
        clearTimeout(r.timer)
        this.requests.delete(r.requestId)
      }
    }
    this.emitStatus()
    if (wasReversePeer && prevRemoteHostId) {
      try {
        this.onInboundPeerChange?.(prevRemoteHostId, false, peer.deviceId)
      } catch {}
    }
  }

  /** reason 非空时先发 closing 再断开。 */
  closePeer(peer, reason) {
    if (reason && peer.channel) this.sendSecure(peer, { type: 'closing', reason }, true)
    peer.transport.close()
    this.dropPeer(peer)
  }

  onPeerMessage(peer, data) {
    peer.lastSeen = Date.now()
    peer.pingSentAt = null
    if (peer.stage === 'handshake') return this.onHandshake(peer, data)
    let msg
    try {
      msg = peer.channel.receive(data)
    } catch {
      return this.closePeer(peer, null) // fail closed
    }
    if (msg?.kind === 'bytes' && peer.stage === 'open') return peer.mux.receive(msg.streamId, msg.data)
    if (!msg || msg.kind !== 'json') return
    const m = msg.value
    if (m?.type === 'ping') return this.sendSecure(peer, { type: 'pong' }, true)
    if (m?.type === 'pong') return
    if (peer.stage === 'hello') return this.onHello(peer, m)
    if (peer.stage !== 'open') return
    if (m?.type === 'request') void this.onRequest(peer, m)
    else if (m?.type === 'rename') void this.renameDevice(peer.deviceId, m.name).catch(() => {})
    else if (m?.type === 'peer.reciprocal.ready') this.onReciprocalReady(peer, m)
    else if (m?.type === 'rev_response') this.onReverseResponse(peer, m)
    else if (m?.type === 'rev_error') this.onReverseError(peer, m)
    else if (m?.type === 'rev_event') {
      if (peer.role === 'peer' && peer.remoteHostId && peer.reverseReady && m.event && typeof m.event === 'object') {
        try {
          this.onReversePeerEvent?.(m.event, peer.remoteHostId, peer.deviceId)
        } catch {}
      }
    }
  }

  onReciprocalReady(peer, m) {
    if (peer.role !== 'peer' || !peer.wantReciprocal) return
    const expectedHostId = peer.peerHostInfo?.hostId || peer.remoteHostId || ''
    if (!expectedHostId || !HOST_ID_RE.test(expectedHostId)) return
    const hostId = typeof m.hostId === 'string' && HOST_ID_RE.test(m.hostId.trim().toLowerCase()) ? m.hostId.trim().toLowerCase() : ''
    const hostStatic = typeof m.hostStatic === 'string' ? m.hostStatic.trim() : ''
    let staticBuf
    try {
      staticBuf = Buffer.from(hostStatic, 'base64url')
    } catch {
      return
    }
    if (!hostId || staticBuf.length !== 32) return
    // 密码学绑定：回传的 hostId 必须与当前配对握手声明的远端 hostId 一致，且 hostStatic 必须与已认证 Noise 远端静态公钥完全一致
    if (hostId !== expectedHostId) return
    if (peer.remoteHostId && hostId !== peer.remoteHostId) return
    if (deviceIdFor(staticBuf) !== peer.deviceId) return
    peer.wantReciprocal = false
    peer.remoteHostId = hostId
    peer.reverseReady = Boolean(m.reverseReady !== false)
    const addresses = Array.isArray(m.addresses)
      ? m.addresses.slice(0, 8).map((a) => { try { return normalizeLanAddress(a) } catch { return null } }).filter(Boolean)
      : peer.peerHostInfo?.addresses || []
    const relays = Array.isArray(m.relays)
      ? m.relays.slice(0, 4).map((r) => { try { return clientRelayOrigin(r) } catch { return null } }).filter(Boolean)
      : peer.peerHostInfo?.relays || []
    const grant = PEER_GRANT_MODES.has(m.grant) ? m.grant : 'confirm_writes'
    try {
      this.onReciprocalPeerReady?.({
        hostId,
        hostStatic: b64u(staticBuf),
        name: cleanText(m.name || peer.peerHostInfo?.name, 64) || hostId,
        platform: cleanText(m.platform || peer.peerHostInfo?.platform, 24) || 'unknown',
        arch: cleanText(m.arch || peer.peerHostInfo?.arch, 24),
        version: cleanText(m.version || peer.peerHostInfo?.version, 32),
        headless: Boolean(m.headless ?? peer.peerHostInfo?.headless),
        grant,
        addresses,
        relays,
      })
    } catch {}
  }

  onReverseResponse(peer, m) {
    const pending = peer.pendingRevRpc?.get(m.id)
    if (!pending) return
    peer.pendingRevRpc.delete(m.id)
    clearTimeout(pending.timer)
    pending.resolve(m.result)
  }

  onReverseError(peer, m) {
    const pending = peer.pendingRevRpc?.get(m.id)
    if (!pending) return
    peer.pendingRevRpc.delete(m.id)
    clearTimeout(pending.timer)
    const error = mobileError(cleanText(m.error?.code, 64) || 'REMOTE_ERROR', cleanText(m.error?.message, 500) || '远端请求失败')
    pending.reject(Object.assign(error, remoteErrorFields(m.error)))
  }

  /** 查找当前已建立的入站双向 Noise 隧道，并严格按静态公钥派生的 expectedDeviceId 校验身份一致性（P1-06）。 */
  getOpenInboundPeer(hostId, expectedDeviceId = null) {
    const id = String(hostId || '').trim().toLowerCase()
    if (!id) return null
    const expectedDev = typeof expectedDeviceId === 'string' && expectedDeviceId.trim() ? expectedDeviceId.trim() : null
    let fallback = null
    for (const p of this.peers) {
      if (p.stage !== 'open' || p.role !== 'peer' || !p.reverseReady || p.mux?.closed || p.transport.isOpen?.() === false) continue
      if (p.remoteHostId !== id) continue
      if (expectedDev && p.deviceId !== expectedDev) continue
      if (p.transport.kind === 'lan') return p
      if (!fallback || !desktopBlocked(p.transport)) fallback = p
    }
    return fallback
  }

  /** 通过已建立的入站 Noise 隧道反向发起 RPC（对称双向通道，绕过单向防火墙/NAT，严格绑定 expectedDeviceId）。 */
  callInboundPeer(hostId, method, params = {}, timeoutMs = 45_000, expectedDeviceId = null, expectedPeer = null) {
    const peer = this.getOpenInboundPeer(hostId, expectedDeviceId)
    if (!peer || !peer.channel || (expectedPeer && peer !== expectedPeer)) {
      return Promise.reject(mobileError('OFFLINE', '远端节点未建立双向隧道'))
    }
    if (peer.pendingRevRpc.size >= MAX_PENDING_REV_RPC) {
      return Promise.reject(mobileError('BUSY', '远端反向隧道请求过多，请稍后再试'))
    }
    const id = this.nextRevRpcId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (peer.pendingRevRpc.delete(id)) {
          reject(mobileError('TIMEOUT', `远端调用 ${method} 超时`))
        }
      }, timeoutMs)
      timer.unref?.()
      peer.pendingRevRpc.set(id, { resolve, reject, timer })
      this.sendSecure(peer, { type: 'rev_request', id, method, params })
    })
  }

  /**
   * 当本机作为 Outbound PeerConnection 收到已配对远端发来的 `rev_request` 时，
   * 复用与入站完全一致的 `devices.json` 授权、grant 上限与 entitlement 校验！
   */
  async handleExternalPeerRpc({ remoteStaticKey, hostStatic, method, params = {}, onSubscribed, mux = null, relay = false, origin, isCongested }) {
    if (this.disposed || !this.settings?.enabled) {
      throw mobileError('OFFLINE', '本机已关闭多设备连入服务')
    }
    const rawKey = remoteStaticKey ?? hostStatic
    const pubBuf = Buffer.isBuffer(rawKey) ? rawKey : Buffer.from(String(rawKey || ''), 'base64url')
    if (pubBuf.length !== 32) throw mobileError('restricted', '无效的远端节点公钥')
    const devId = deviceIdFor(pubBuf)
    const dev = this.devices.find((d) => d.deviceId === devId && d.role === 'peer')
    if (!dev) {
      throw mobileError('restricted', '该远端主机尚未获得本机入站授权，请先完成双向互联')
    }
    const virtualPeer = {
      deviceId: devId,
      role: 'peer',
      grant: normalizePeerGrant(dev.grant),
      subscribed: null,
      mux,
      transport: relay
        ? Object.assign(relayTransport(origin, url => this.relayPolicy(url)), { isCongested })
        : { kind: 'lan', isOfficial: false, allowRemoteDesktop: true, isCongested },
      onSubscribed,
    }
    return this.handleMethod(virtualPeer, String(method || ''), params && typeof params === 'object' ? params : {})
  }

  onHandshake(peer, msg1) {
    const known = (rs) => this.devices.some((d) => d.deviceId === deviceIdFor(rs))
    let hs = null
    let pairing = false
    let pairingId = null
    try {
      const ik = new Handshake({ initiator: false, s: this.identity.staticKey })
      ik.readMessage1(msg1, known)
      hs = ik
    } catch {
      const p = this.pairing
      if (p && !p.consumed && p.expiresAt > Date.now()) {
        try {
          const psk = new Handshake({ initiator: false, s: this.identity.staticKey, psk: p.psk })
          psk.readMessage1(msg1)
          hs = psk
          pairing = true
          pairingId = p.pairingId
        } catch {}
      }
    }
    if (!hs) {
      if (peer.transport.kind === 'lan') {
        const hasPairing = Boolean(this.pairing && !this.pairing.consumed && this.pairing.expiresAt > Date.now())
        this.recordInboundEvent(
          peer.transport.remote,
          'handshake',
          hasPairing ? 'failed_psk_or_key_mismatch' : 'failed_no_active_pairing',
        )
        this.log('mobile lan handshake failed', {
          remote: peer.transport.remote || 'unknown',
          bytes: msg1?.length ?? 0,
          hasPairing,
        })
      }
      return this.closePeer(peer, null)
    }
    if (peer.transport.kind === 'lan') {
      this.recordInboundEvent(peer.transport.remote, 'handshake', pairing ? 'ok_pairing' : 'ok_known_device')
      this.log('mobile lan handshake ok', { remote: peer.transport.remote || 'unknown', pairing })
    }
    const { message, send, recv } = hs.writeMessage2()
    peer.channel = new SecureChannel({
      send,
      recv,
      sendRaw: (buf) => peer.transport.send(buf),
      onTimeout: () => this.closePeer(peer, null),
    })
    peer.deviceId = deviceIdFor(hs.rs)
    peer.staticKey = b64u(hs.rs)
    peer.pairing = pairing
    peer.pairingId = pairingId
    peer.code = pairing ? pairingCode(hs.handshakeHash) : null
    peer.stage = 'hello'
    peer.transport.send(message)
  }

  onHello(peer, m) {
    if (m?.type !== 'hello') return this.closePeer(peer, null)
    // A phone sharing its screen connects a second time, only for that.
    if (m.purpose === 'screen') {
      if (peer.pairing) return this.closePeer(peer, null)
      peer.screenOnly = true
    }
    const role = m.role === 'peer' ? 'peer' : 'mobile'
    const name = cleanText(m.device?.name, 40) || (role === 'peer' ? '远程主机' : 'iPhone')
    const model = cleanText(m.device?.model, 40)
    const platform = cleanText(m.device?.platform || m.device?.os, 24) || (role === 'peer' ? 'unknown' : 'ios')
    const remoteHostId =
      role === 'peer' && typeof m.device?.hostId === 'string' && HOST_ID_RE.test(m.device.hostId.trim().toLowerCase())
        ? m.device.hostId.trim().toLowerCase()
        : null
    const remoteAddresses =
      role === 'peer' && Array.isArray(m.device?.addresses)
        ? m.device.addresses.slice(0, 8).map((a) => { try { return normalizeLanAddress(a) } catch { return null } }).filter(Boolean)
        : []
    const remoteRelays =
      role === 'peer' && Array.isArray(m.device?.relays)
        ? m.device.relays.slice(0, 4).map((r) => { try { return clientRelayOrigin(r) } catch { return null } }).filter(Boolean)
        : []
    const peerHostInfo = remoteHostId
      ? {
          hostId: remoteHostId,
          name,
          platform,
          arch: cleanText(m.device?.arch, 24),
          version: cleanText(m.device?.version, 32),
          headless: Boolean(m.device?.headless),
          addresses: remoteAddresses,
          relays: remoteRelays,
          wantBidirectional: m.device?.wantBidirectional !== false,
        }
      : null
    if (remoteHostId) peer.remoteHostId = remoteHostId
    if (role === 'peer' && m.device?.reverseReady === true) peer.reverseReady = true
    if (!peer.pairing) {
      const device = this.devices.find((d) => d.deviceId === peer.deviceId)
      if (!device) return this.closePeer(peer, 'removed')
      peer.role = device.role === 'peer' ? 'peer' : 'mobile'
      peer.grant = normalizePeerGrant(device.grant)
      // P1-06: Preserve authoritative stored hostId on reconnect; never let conflicting hello hostId hijack routing!
      if (device.hostId && HOST_ID_RE.test(device.hostId)) {
        if (remoteHostId && remoteHostId !== device.hostId) {
          peer.reverseReady = false
        }
        peer.remoteHostId = device.hostId
      } else if (remoteHostId) {
        peer.remoteHostId = remoteHostId
      }
      const elig = this._checkPeerEligibility(peer)
      if (!elig.ok) return this.closePeer(peer, elig.reason || 'restricted')
      void this.openPeer(peer)
      return
    }
    // 校验同一配对代际与截止时间：每个配对码只能用于一台设备，用掉即原子作废（P1-05）
    if (!this.pairing || this.pairing.consumed || this.pairing.pairingId !== peer.pairingId || this.pairing.expiresAt <= Date.now()) {
      if (peer.transport.kind === 'lan') {
        this.recordInboundEvent(peer.transport.remote, 'hello', 'pairing_expired_or_consumed')
      }
      return this.closePeer(peer, 'expired')
    }
    const pairingDeadline = this.pairing.expiresAt
    this.cancelPairing(false)
    clearTimeout(peer.timer)
    peer.stage = 'approval'
    peer.role = role
    const requestId = randomUUID()
    const effectiveExpiresAt = Math.min(Date.now() + this.approvalTtlMs, pairingDeadline)
    const remainingApprovalMs = Math.max(1_000, effectiveExpiresAt - Date.now())
    const req = {
      requestId,
      pairingId: peer.pairingId,
      peer,
      code: peer.code,
      expiresAt: effectiveExpiresAt,
      peerHostInfo,
      device: { deviceId: peer.deviceId, staticKey: peer.staticKey, hostId: remoteHostId, name, model, role, platform },
    }
    req.timer = setTimeout(() => {
      this.requests.delete(requestId)
      this.closePeer(peer, 'expired')
      this.emitStatus()
    }, remainingApprovalMs)
    req.timer.unref?.()
    this.requests.set(requestId, req)
    if (peer.transport.kind === 'lan') {
      this.recordInboundEvent(peer.transport.remote, 'approval', `awaiting_user_confirm:${name}`)
      this.log('mobile lan awaiting approval', { remote: peer.transport.remote || 'unknown' })
    }
    this.sendSecure(peer, { type: 'confirming', expiresAt: req.expiresAt }, true)
    this.emitStatus()
  }

  async openPeer(peer) {
    clearTimeout(peer.timer)
    if (!this.peers.has(peer) || peer.stage === 'open' || peer.stage === 'opening') return
    if (peer.deviceId) {
      const key = `${peer.deviceId}:${Boolean(peer.screenOnly)}`
      const others = [...this.peers].filter(other => other !== peer && (other.stage === 'open' || other.stage === 'opening') &&
        other.deviceId === peer.deviceId && Boolean(other.screenOnly) === Boolean(peer.screenOnly))
      if (peer.generation <= (this.acceptedGenerations.get(key) ?? 0) || others.some(p => p.generation >= peer.generation)) {
        return this.closePeer(peer, 'superseded')
      }
      this.acceptedGenerations.set(key, peer.generation)
      for (const other of others) this.closePeer(other, 'superseded')
    }
    const device = this.devices.find((d) => d.deviceId === peer.deviceId)
    const role = device?.role === 'peer' ? 'peer' : 'mobile'
    let inbox
    if (this.transfers && role === 'mobile' && peer.deviceId && device) {
      // Keep events and RPCs behind welcome, even when the spool queue is busy.
      peer.stage = 'opening'
      const grantEpoch = this.deviceGrantEpochs.get(peer.deviceId) || 1
      let timer
      try {
        inbox = await Promise.race([
          this.transfers.summary({ sourceDeviceId: peer.deviceId, sourceGrantEpoch: grantEpoch }),
          new Promise((resolve) => { timer = setTimeout(resolve, 200) }),
        ])
      } catch { /* Optional hint. The client can always refresh via transfers.list. */ }
      finally { clearTimeout(timer) }
      if (!this.peers.has(peer)) return
      const live = this.getDeviceGrantState(peer.deviceId)
      if (!live.valid || live.epoch !== grantEpoch) return this.closePeer(peer, 'restricted')
    }
    peer.stage = 'open'
    peer.lastSeen = Date.now()
    peer.pingSentAt = null
    if (peer.transport.kind === 'lan') {
      this.recordInboundEvent(peer.transport.remote, 'open', 'session_established')
      this.log('mobile lan open', { remote: peer.transport.remote || 'unknown' })
    }
    const grant = normalizePeerGrant(device?.grant)
    peer.role = role
    peer.grant = grant
    if (!peer.remoteHostId && device?.hostId && HOST_ID_RE.test(device.hostId)) {
      peer.remoteHostId = device.hostId
    }
    if (device) {
      const seenIso = new Date().toISOString()
      const discoveredHostId = peer.remoteHostId || device.hostId || null
      void this.mutateDevices((current) => {
        const curIdx = current.findIndex((d) => d.deviceId === peer.deviceId)
        if (curIdx < 0) return { changed: false }
        const next = current.map((d, i) => (i === curIdx ? { ...d, lastSeenAt: seenIso, ...(discoveredHostId ? { hostId: discoveredHostId } : {}) } : d))
        return { changed: true, devices: next }
      }).catch(() => {})
    }
    this.sendSecure(peer, {
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      ...(this.transfers && { transfers: TRANSFER_PROTOCOL }),
      ...(inbox ? { inbox } : {}),
      host: {
        name: this.hostName,
        platform: process.platform,
        arch: process.arch,
        version: this.appVersion,
        hostId: this.identity.hostId,
        hostStatic: b64u(this.identity.staticKey.publicKey),
        headless: this.headless,
      },
      device: device ? { deviceId: device.deviceId, name: device.name, role, grant, remoteControl: this._mayRemote(device) } : null,
      ...(this.onScreenShare && role === 'mobile' ? { screenShare: true } : {}),
      addresses: this.currentLanAddresses(),
      relays: this.advertisedRelays(),
      ...(peer.wantReciprocal ? { reciprocal: { requested: true, grant } } : {}),
    })
    this.emitStatus()
    if (peer.role === 'peer' && peer.remoteHostId && peer.reverseReady) {
      try {
        this.onInboundPeerChange?.(peer.remoteHostId, true, peer.deviceId)
      } catch {}
    }
  }

  sendSecure(peer, obj, force = false) {
    if (!peer.channel || (!force && peer.stage !== 'open') || !this.peers.has(peer)) return
    try {
      peer.channel.sendJson(obj)
    } catch {
      this.closePeer(peer, null)
    }
  }

  // ---------------------------------------------------------------- RPC

  async onRequest(peer, msg) {
    const id = Number.isInteger(msg.id) || typeof msg.id === 'string' ? msg.id : null
    if (id === null) return
    if (peer.inflight >= MAX_INFLIGHT_PER_PEER) {
      return this.sendSecure(peer, { type: 'error', id, error: { code: 'busy', message: '请求过多，请稍后再试' } })
    }
    peer.inflight++
    try {
      const result = await this.handleMethod(peer, String(msg.method || ''), msg.params && typeof msg.params === 'object' ? msg.params : {})
      this.sendSecure(peer, { type: 'response', id, result })
    } catch (error) {
      this.sendSecure(peer, { type: 'error', id, error: serializeError(error) })
    } finally {
      peer.inflight--
    }
  }

  async _withReviewGrant(peer, read) {
    const { deviceId } = peer
    const epoch = this.deviceGrantEpochs.get(deviceId) || 1
    const check = () => {
      const live = this.getDeviceGrantState(deviceId)
      if (!live.valid || live.epoch !== epoch || live.grant === 'readonly') {
        throw mobileError('restricted', '设备授权已变更')
      }
    }
    check()
    const result = await read()
    check()
    return result
  }

  /** Why this device may not remote-control right now, or null when it may. */
  _remoteBlock(peer, ceiling) {
    const device = this.devices.find((d) => d.deviceId === peer.deviceId)
    if (!device || !this._checkPeerEligibility(peer).ok) return 'unpaired'
    const grant = normalizePeerGrant(device.grant)
    if (tighterGrant(ceiling, grant) === 'readonly') return 'readonly'
    return this._mayRemote(device) ? null : 'switch'
  }

  async _handleRemote(peer, method, params) {
    const checkDesktop = () => {
      if (method === 'remote.desktop' && desktopBlocked(peer.transport)) {
        throw mobileError(FREE_RELAY_DESKTOP_CODE, FREE_RELAY_DESKTOP_MESSAGE)
      }
    }
    checkDesktop()
    if (!this.remote) return this._remoteDenied(method, 'unsupported')
    if (!params.expectedHostId) throw mobileError('invalid_target', '请确认要遥控的设备')
    const epoch = this.deviceGrantEpochs.get(peer.deviceId) || 1
    const blocked = () => this._remoteBlock(peer, params.permissionCeiling) ||
      ((this.deviceGrantEpochs.get(peer.deviceId) || 1) === epoch ? null : 'changed')
    const reason = blocked()
    if (reason) return this._remoteDenied(method, reason)
    const check = () => {
      checkDesktop()
      if (blocked()) throw mobileError('remote_disabled', '遥控权限已关闭')
    }
    const scopedViewerKey =
      peer.role === 'peer' && typeof params.viewerDeviceId === 'string' && params.viewerDeviceId.trim()
        ? `${peer.deviceId}:${cleanText(params.viewerDeviceId, 64)}`
        : peer.deviceId
    const scopedName =
      peer.role === 'peer' && typeof params.viewerName === 'string' && params.viewerName.trim()
        ? cleanText(params.viewerName, 40)
        : this.devices.find((d) => d.deviceId === peer.deviceId)?.name
    const link = {
      mux: peer.mux,
      isCongested: peer.transport?.isCongested,
      relay: params.relay === true || peer.transport?.kind === 'relay',
      name: scopedName,
      viewerKey: scopedViewerKey,
    }
    const result = await this.remote.handle(method, params, { deviceId: peer.deviceId, check, link })
    check()
    return method === 'remote.status' ? desktopStatus(result, desktopBlocked(peer.transport)) : result
  }

  _meshDesktopBlocked(hostId, stream) {
    // Once open, follow the exact mux (which may be an allowed reverse tunnel).
    const blocked = stream?.remoteDesktopBlockedByFreeRelay
    if (blocked != null) return blocked
    if (this.meshDesktopBlocked) return this.meshDesktopBlocked(hostId)
    const peers = this.listMeshPeers?.()
    return Array.isArray(peers) && peers.some(p => p.hostId === hostId && p.remoteDesktopBlockedByFreeRelay === true)
  }

  /** Carries a remote desktop between a phone and a computer only this one can reach. */
  async _relayStream(peer, targetHostId, params) {
    let out = null
    const blocked = () => desktopBlocked(peer.transport) || this._meshDesktopBlocked(targetHostId, out)
    if (blocked()) {
      if (peer.mux && !peer.mux.closed && Number.isInteger(params.streamId) && params.streamId > 0 && params.streamId < 0x80000000) {
        const refused = peer.mux.accept(params.streamId, {})
        try { refused.send(desktopEndedPacket(FREE_RELAY_DESKTOP_CODE, FREE_RELAY_DESKTOP_MESSAGE)) }
        finally { refused.close() }
      }
      throw mobileError(FREE_RELAY_DESKTOP_CODE, FREE_RELAY_DESKTOP_MESSAGE)
    }
    if (!this.openMeshStream || !peer.mux) throw mobileError('unsupported', '当前连接不支持远程桌面')
    const { streamId, ...rest } = params
    const viewerName = this.devices.find((d) => d.deviceId === peer.deviceId)?.name
    let reason = null
    let ready = false
    const stop = () => {
      const stream = out
      out = null
      if (!stream) return
      try { stream.send(Buffer.from('{"op":"stop"}')) } finally { stream.close() }
    }
    const finish = (cause, packet) => {
      if (reason) return
      reason = cause
      clearInterval(watch)
      if (cause === 'freeRelay') {
        down.send(desktopEndedPacket(FREE_RELAY_DESKTOP_CODE, FREE_RELAY_DESKTOP_MESSAGE))
      } else if (ready && cause !== 'clientClosed') {
        const revoked = cause === 'revoked'
        down.send(packet ?? desktopEndedPacket(
          revoked ? 'remote_disabled' : 'transport_lost',
          revoked ? '遥控权限已关闭' : '目标电脑连接中断，正在恢复',
        ))
      }
      down.close()
      stop()
    }
    const check = () => {
      if (!reason && blocked()) finish('freeRelay')
      if (!reason && this._remoteBlock(peer)) finish('revoked')
      return !reason
    }
    const down = peer.mux.accept(streamId, {
      onData: data => {
        if (!check()) return
        if (out) return out.send(data)
        // A viewer can leave while the target's open RPC is still in flight.
        try {
          if (JSON.parse(data.toString('utf8')).op === 'stop') finish('clientClosed')
        } catch {}
      },
      onClose: () => finish('clientClosed'),
    })
    const watch = setInterval(check, 1000)
    watch.unref?.()
    let ended = null
    try {
      out = await this.openMeshStream(targetHostId, {
        ...rest, relay: peer.transport?.kind === 'relay', viewerDeviceId: peer.deviceId,
        ...(viewerName ? { viewerName } : {}),
      }, {
        onData: data => {
          if (!check()) return
          if (data[0] === REMOTE_JSON_PACKET) {
            try {
              const msg = JSON.parse(data.subarray(1).toString('utf8'))
              if (msg.type === 'ended') {
                ended = mobileError(msg.code || 'transport_lost', msg.message || '目标电脑连接中断')
                return finish('upstreamLost', data)
              }
            } catch {}
          }
          down.send(data)
        },
        onClose: () => finish('upstreamLost'),
      })
    } catch (err) {
      if (err?.code === FREE_RELAY_DESKTOP_CODE) finish('freeRelay')
      if (!reason) { finish('clientClosed'); throw err }
    }
    if (!check()) {
      stop()
      if (reason === 'freeRelay') throw mobileError(FREE_RELAY_DESKTOP_CODE, FREE_RELAY_DESKTOP_MESSAGE)
      if (reason === 'revoked') throw mobileError('remote_disabled', '遥控权限已关闭')
      throw ended ?? mobileError('transport_lost', '目标电脑连接中断，正在恢复')
    }
    ready = true
    return { ok: true }
  }

  // Sync is bound to the authenticated device, never to a forwarding hub.
  _meshManageSpec(method) { return method.startsWith('sync.') ? null : manageSpec(method) }

  /** Requires the live grant of this device (and the ceiling of the hops before it) to cover a management call. */
  _manageCheck(peer, spec, ceiling) {
    const epoch = this.deviceGrantEpochs.get(peer.deviceId) || 1
    const check = () => {
      const live = this.getDeviceGrantState(peer.deviceId)
      if (!live.valid || live.epoch !== epoch) throw mobileError('restricted', '设备授权已变更')
      if (PERMISSION_RANK[tighterGrant(ceiling, live.grant)] < PERMISSION_RANK[spec.grant]) {
        throw mobileError('grant_required', spec.grant === 'full'
          ? '此操作需要「完全访问」权限，请在电脑的设备页为这台设备开启'
          : '此操作需要「写入确认」或更高权限，请在电脑的设备页调整')
      }
    }
    check()
    return check
  }

  _remoteDenied(method, reason, hop = 'target') {
    if (method === 'remote.status') return { allowed: false, reason, hop }
    throw mobileError('remote_disabled', '这台电脑没有允许此设备遥控，请在电脑的设备页开启')
  }

  _subscribe(peer, params) {
    peer.subscribed = params.sessionId ? String(params.sessionId) : null
    const ids = peer.role === 'peer' && Array.isArray(params.sessionIds) ? params.sessionIds : []
    peer.subscriptions = new Set(ids.filter(id => typeof id === 'string' && id))
    if (peer.subscribed) peer.subscriptions.add(peer.subscribed)
    peer.onSubscribed?.(peer.subscribed, peer.subscriptions)
  }

  async _subscribeMesh(peer, hostId, sid, defer = false) {
    peer.meshSubscriptions ??= new Map()
    if (sid) peer.meshSubscriptions.set(hostId, sid)
    else peer.meshSubscriptions.delete(hostId)
    return this.subscribeMeshPeer?.(hostId, sid, `${peer.deviceId}:${peer.generation}`, defer)
  }

  async handleMethod(peer, method, params) {
    const elig = this._checkPeerEligibility(peer)
    if (!elig.ok) {
      throw mobileError(elig.code || 'restricted', elig.message || '当前设备超出授权配额或不受支持')
    }
    if (params.expectedHostId != null && params.expectedHostId !== this.identity?.hostId) {
      throw mobileError('invalid_target', '执行设备已变化，请重新选择设备')
    }
    if (peer.screenOnly || method === 'screen.share') {
      if (method !== 'screen.share' || peer.role === 'peer') throw mobileError('restricted', '此连接只用于投屏')
      if (!this.onScreenShare) throw mobileError('unsupported', '这台设备没有屏幕，不能接收投屏')
      return this.onScreenShare({ deviceId: peer.deviceId, name: this.devices.find((d) => d.deviceId === peer.deviceId)?.name, mux: peer.mux, streamId: params.streamId })
    }
    if (['acp.prompt', 'bots.chat', 'bots.run'].includes(method) && params.attachments?.length) {
      throw mobileError('restricted', '请先传输文件，再引用执行设备上的附件编号')
    }
    if (REMOTE_METHODS.includes(method)) return this._handleRemote(peer, method, params)
    const manage = manageSpec(method)
    if (manage) {
      const check = this._manageCheck(peer, manage, params.permissionCeiling)
      const effectiveGrant = tighterGrant(params.permissionCeiling, normalizePeerGrant(peer.grant))
      return checkedRead(!manage.write && check, () => runManage(manage, method, params, this.dispatch, {
        grant: tighterGrant(effectiveGrant, this.getDeviceGrantState(peer.deviceId).grant),
        deviceId: peer.role === 'peer' ? peer.deviceId : null, check,
      }))
    }
    switch (method) {
      case 'system.stats':
        if (params?.detailed === true) {
          // Never expose unrelated host desktop process names to remote phones or paired peers.
          return {
            hostId: this.identity?.hostId ?? null,
            hostName: this.hostName,
            ...(await collectSystemTelemetryDetailed(this.startedAt, {
              runtimeMetrics: this.getRuntimeMetrics,
              includeTopProcesses: false,
            })),
          }
        }
        return { hostId: this.identity?.hostId ?? null, hostName: this.hostName, ...collectSystemTelemetry(this.startedAt) }
      case 'mobile.subscribe':
        this._subscribe(peer, params)
        return { ok: true, epoch: this.streamEpoch, latestSeq: this.eventSeq }
      case 'mobile.resume': {
        const sid = params.sessionId ? String(params.sessionId) : null
        if (params.subscribe === true && sid) {
          // Atomically register subscription before reading the ring watermark so live pushes have zero gap.
          this._subscribe(peer, params)
        }
        const limit = Math.max(1, Math.min(500, Number.isSafeInteger(params.limit) ? params.limit : 200))
        const res = this.eventBuffer.resume({
          sessionId: sid,
          epoch: typeof params.epoch === 'string' ? params.epoch : '',
          afterSeq: Number.isSafeInteger(params.afterSeq) ? params.afterSeq : 0,
          limit,
        })
        let pendingPermissions = []
        let pendingQuestions = []
        let snapshotSession = null
        let running = null
        if (sid && !res.deleted) {
          let full
          try { full = await this.dispatch('acp.getSession', { sessionId: sid }) } catch {}
          if (!full || full.error || full.ok === false || full.success === false || (full.session !== null && full.session?.id !== sid) ||
              !this.eventBuffer.isCurrent(sid, res)) {
            return { ...res, events: [], hasMore: false, requiresSnapshot: true, throughSeq: 0, nextCursor: null }
          }
          if (full.session) {
            const safe = remoteSessionResult(full)
            const approvals = extractPendingApprovals(safe.session)
            pendingPermissions = approvals.pendingPermissions
            pendingQuestions = approvals.pendingQuestions
            running = Boolean(safe.running)
            if (res.requiresSnapshot) {
              snapshotSession = safe.session
            }
          } else {
            return {
              ...res,
              deleted: true, hasMore: false, events: [], throughSeq: res.latestSeq, nextCursor: res.latestSeq,
              requiresSnapshot: false,
              pendingPermissions: [],
              pendingQuestions: [],
            }
          }
        }
        return {
          ...res,
          ...(sid && !res.hasMore && !res.deleted ? { pendingPermissions, pendingQuestions, approvalsSeq: res.latestSeq } : {}),
          ...(snapshotSession ? { session: snapshotSession, throughSeq: res.latestSeq, nextCursor: res.latestSeq } : {}),
          ...(running !== null ? { running } : {}),
        }
      }
      case 'mobile.sessions': {
        const seq = this.eventSeq
        const epoch = this.streamEpoch
        if (this.readSessionDigests) {
          const page = await this.readSessionDigests()
          return { epoch, seq, ...(Array.isArray(page) ? digestPage(page) : page) }
        }
        if (this.readSessionsSnapshot) {
          const snap = await this.readSessionsSnapshot()
          const active = new Set(snap?.activeSessionIds || [])
          const sessions = prioritize(snap?.sessions || []).map((s) => digestSession(s, active.has(s.id)))
          return { epoch, seq, ...digestPage(sessions, snap?.sessions?.length) }
        }
        const list = await this.dispatch('acp.sessions', {})
        const active = new Set(list?.activeSessionIds || [])
        const sessions = []
        for (const s of prioritize(list?.sessions || [])) {
          const full = await this.dispatch('acp.getSession', { sessionId: s.id }).catch(() => null)
          sessions.push(digestSession(full?.session || { ...s, entries: [] }, active.has(s.id)))
        }
        return { epoch, seq, ...digestPage(sessions, list?.sessions?.length) }
      }
      case 'mobile.dashboard':
        return slimDashboard(await this.dispatch('dashboard.snapshot', {}))
      case 'mobile.files.list':
      case 'files.list': {
        const check = this._manageCheck(peer, { grant: 'readonly' }, params.permissionCeiling)
        const result = await this.dispatch('files.list', {
          remote: true, sessionId: params.sessionId, worktreePath: params.worktreePath, forceRefresh: Boolean(params.forceRefresh),
          ...(params.projectId !== undefined && { projectId: params.projectId ? String(params.projectId) : null }),
        })
        check()
        return result
      }
      case 'mobile.files.read':
      case 'files.read': {
        const target = String(params.target || '')
        // Reuse the authenticated management and transfer paths, including relay ceilings,
        // owner selection, epoch checks and preview limits. Never forward a supplied grant.
        if (isAgentFileTarget(target)) return this.handleMethod(peer, 'files.readAgent', params)
        if (params.sessionId && target.startsWith('project-exports/')) {
          const scoped = sessionExportTarget(params, this.transfers?.projects?.(true) || [])
          if (scoped) return this.handleMethod(peer, 'files.readAgent', { ...params, ...scoped })
        }
        const id = attachmentTargetId(target)
        if (id) return this.handleMethod(peer, 'transfers.preview', {
          expectedHostId: params.expectedHostId || this.identity?.hostId, viaDeviceId: params.viaDeviceId,
          permissionCeiling: params.permissionCeiling, sessionId: params.sessionId, id,
        })
        const check = this._manageCheck(peer, { grant: 'readonly' }, params.permissionCeiling)
        const res = await checkedRead(check, () => this.dispatch('files.read', {
          remote: true, sessionId: params.sessionId, worktreePath: params.worktreePath,
          projectId: params.projectId, target: String(params.target || ''),
          original: params.original === true,
          forceRefresh: Boolean(params.forceRefresh),
        }))
        const size = Number(res?.file?.size || 0)
        if (size > MAX_MOBILE_FILE_BYTES) {
          throw previewTooLarge(res.file)
        }
        return res
      }
      case 'bots.targets': {
        // A phone controlling a bot via a hub can only route to a device it
        // already knows. Don't disclose other peers or connection metadata.
        const known = new Set(Array.isArray(params.hostIds) ? params.hostIds.slice(0, 128) : [])
        const peers = this._effectiveLimits().allowPeerMesh && this.listMeshPeers ? await this.listMeshPeers() : []
        return { peers: (peers || []).filter((p) => !p.revoked && known.has(p.hostId))
          .map(({ hostId, name, online }) => ({ hostId, name, online: Boolean(online) })) }
      }
      case 'mobile.peers.list': {
        if (!this._effectiveLimits().allowPeerMesh || !this.listMeshPeers) {
          return { peers: [], allowPeerMesh: false }
        }
        const list = await this.listMeshPeers()
        return { peers: (Array.isArray(list) ? list : []).map((p) => ({ ...p, direct: this.introductions?.route(p.hostId, peer.deviceId) ?? null })), allowPeerMesh: true }
      }
      case 'mobile.peers.subscribe': {
        if (!this._effectiveLimits().allowPeerMesh || !this.subscribeMeshPeer) {
          return { ok: false }
        }
        const targetHostId = String(params.hostId || '').trim().toLowerCase()
        const sessionId = params.sessionId ? String(params.sessionId) : null
        if (!HOST_ID_RE.test(targetHostId)) throw mobileError('invalid_params', '无效的目标设备标识')
        return this._subscribeMesh(peer, targetHostId, sessionId)
      }
      case 'mobile.peers.call': {
        if (!this._effectiveLimits().allowPeerMesh || !this.callMeshPeer) {
          throw mobileError('LICENSE_TIER_REQUIRED', '当前授权套餐不支持跨机多控，请升级专业多端版或团队版')
        }
        const targetHostId = String(params.hostId || '').trim().toLowerCase()
        const targetMethod = String(params.method || '').trim()
        const targetParams = params.params && typeof params.params === 'object' ? { ...params.params } : {}
        if (!HOST_ID_RE.test(targetHostId)) throw mobileError('invalid_params', '无效的目标设备标识')
        const manage = this._meshManageSpec(targetMethod, targetParams)
        if (!manage && !PEER_PROXY_ALLOWLIST.has(targetMethod)) {
          throw mobileError('restricted', `不支持跨机代理调用该方法：${targetMethod}`)
        }
        if (targetParams.expectedHostId != null && targetParams.expectedHostId !== targetHostId) {
          throw mobileError('invalid_target', '目标设备与请求不一致')
        }
        targetParams.expectedHostId = targetHostId
        const promptWrite = targetMethod === 'acp.prompt' || targetMethod === 'acp.queueAction'
        const fileRead = ['files.read', 'mobile.files.read', 'files.readAgent', 'files.list', 'mobile.files.list'].includes(targetMethod)
        const checkFile = fileRead && this._manageCheck(peer, { grant: 'readonly' }, params.permissionCeiling)
        const liveGrant = (promptWrite || fileRead) && this.getDeviceGrantState(peer.deviceId)
        if ((promptWrite || fileRead) && !liveGrant.valid) throw mobileError('restricted', '设备授权已变更')
        const callerGrant = liveGrant ? tighterGrant(liveGrant.grant, normalizePeerGrant(peer.grant)) : normalizePeerGrant(peer.grant)
        if (callerGrant === 'readonly' && READONLY_FORBIDDEN_METHODS.has(targetMethod)) {
          throw mobileError('restricted', `当前设备为只读授权，不允许在目标电脑上执行 ${targetMethod}`)
        }
        if (manage) {
          const check = this._manageCheck(peer, manage, targetParams.permissionCeiling)
          targetParams.permissionCeiling = tighterGrant(targetParams.permissionCeiling, callerGrant)
          const mcp = targetMethod.startsWith('mcp.')
          const input = mcp ? { ...manage.params(targetParams), permissionCeiling: targetParams.permissionCeiling } : manage.input
            ? { ...manage.input, expectedHostId: targetHostId, permissionCeiling: targetParams.permissionCeiling }
            : targetParams
          const result = await checkedRead(!manage.write && check, () =>
            this.callMeshPeer(targetHostId, targetMethod, input, manage.timeoutMs || 30_000))
          return mcp ? manage.result(result) : result
        }
        // Only the authenticated first hop may select the originating handset.
        // Keep two phones behind one hub in different inboxes, remote-desktop viewer scopes, and receipt scopes.
        delete targetParams.sessionIds
        if (targetMethod === 'mobile.resume' && targetParams.subscribe === true && targetParams.sessionId) {
          await this._subscribeMesh(peer, targetHostId, String(targetParams.sessionId), true)
          if (peer.meshSubscriptions.get(targetHostId) !== targetParams.sessionId) throw mobileError('offline', '订阅已变更')
        }
        delete targetParams.viaDeviceId
        delete targetParams.viewerDeviceId
        delete targetParams.viewerName
        if (TRANSFER_METHODS.includes(targetMethod) || fileRead || promptWrite || targetMethod === 'bots.chat') {
          if (!peer.deviceId) throw mobileError('restricted', '设备未配对')
          targetParams.viaDeviceId = peer.deviceId
          targetParams.permissionCeiling = tighterGrant(targetParams.permissionCeiling, callerGrant)
          if (promptWrite) {
            targetParams.sourceDeviceId = peer.deviceId
            targetParams.sourceGrantEpoch = liveGrant.epoch
            if (targetMethod !== 'acp.prompt' || !['steer', 'queue'].includes(targetParams.followUpMode)) delete targetParams.followUpMode
          }
        }
        if (REMOTE_METHODS.includes(targetMethod)) {
          // Both computers must allow it: this one for the phone, the target for this computer.
          const reason = this._remoteBlock(peer, targetParams.permissionCeiling)
          if (reason) return this._remoteDenied(targetMethod, reason, 'hub')
          targetParams.permissionCeiling = tighterGrant(targetParams.permissionCeiling, callerGrant)
          if (targetMethod === 'remote.desktop') return this._relayStream(peer, targetHostId, targetParams)
          const result = await this.callMeshPeer(targetHostId, targetMethod, targetParams, 30_000)
          if (this._remoteBlock(peer)) throw mobileError('remote_disabled', '遥控权限已关闭')
          if (targetMethod === 'remote.status') {
            return desktopStatus(result, desktopBlocked(peer.transport) || this._meshDesktopBlocked(targetHostId))
          }
          return result
        }
        if (targetMethod === 'projects.gitSwitch' || targetMethod === 'projects.gitReview') {
          targetParams.permissionCeiling = tighterGrant(targetParams.permissionCeiling, callerGrant)
        }
        if (targetMethod === 'acp.permission' && callerGrant === 'readonly' && targetParams.decision !== 'reject') {
          throw mobileError('restricted', '当前设备为只读授权，不能批准目标电脑的写入操作')
        }
        if (targetMethod === 'acp.createSession' || targetMethod === 'acp.updateSession' || targetMethod === 'acp.prompt') {
          if (targetParams.useWorktree === true && callerGrant !== 'full') throw mobileError('restricted', '创建工作树需要完全访问权限')
          if (targetParams.permissionMode !== undefined) {
            targetParams.permissionMode = tighterGrant(targetParams.permissionMode, callerGrant)
          } else if (targetMethod === 'acp.createSession') {
            targetParams.permissionMode = tighterGrant('confirm_writes', callerGrant)
          }
        }
        if (['bots.ensureMainSession', 'bots.newChat', 'bots.chat'].includes(targetMethod)) {
          targetParams.permissionMode = tighterGrant(targetParams.permissionMode || 'confirm_writes', callerGrant)
        }
        if (['bots.run', 'bots.handoff', 'bots.chat'].includes(targetMethod)) {
          targetParams.permissionCeiling = tighterGrant(targetParams.permissionCeiling || callerGrant, callerGrant)
        }
        if (targetMethod === 'bots.save') {
          targetParams.maxPermissionCeiling = callerGrant
          if (targetParams.permissionCeiling !== undefined) {
            targetParams.permissionCeiling = tighterGrant(targetParams.permissionCeiling, callerGrant)
          }
        }
        const timeoutMs = Math.max(5_000, Math.min(60_000, Number(params.timeoutMs) || 30_000))
        if (targetMethod === 'projects.gitReview') {
          return this._withReviewGrant(peer, () => this.callMeshPeer(targetHostId, targetMethod, targetParams, timeoutMs))
        }
        return checkedRead(checkFile, () => this.callMeshPeer(targetHostId, targetMethod, targetParams, timeoutMs))
      }
      case 'mobile.image': {
        if (!this.fetchImage) throw mobileError('unsupported', '当前桌面端不支持图片代理')
        const { contentType, buffer } = await this.fetchImage({ url: String(params.url || ''), platform: String(params.platform || '') })
        if (buffer.length > 2 * 1024 * 1024) throw mobileError('too_large', '图片过大')
        return { contentType, base64: buffer.toString('base64') }
      }
      case 'peer.info': {
        if (peer.role !== 'peer') throw mobileError('restricted', '仅配对电脑或 Linux 节点可查询主机能力')
        if (!this._effectiveLimits().allowPeerMesh) {
          throw mobileError('LICENSE_TIER_REQUIRED', '当前授权套餐不支持跨机节点互联，请升级专业多端版或团队版')
        }
        let extra = {}
        if (this.getPeerInfo) {
          try {
            extra = (await this.getPeerInfo()) || {}
          } catch (err) {
            if (err?.code === 'LICENSE_REQUIRED' || err?.code === 'FORBIDDEN' || err?.code === 'UNAUTHORIZED') {
              throw err
            }
            extra = {}
          }
        }
        return {
          hostId: this.identity?.hostId ?? null,
          hostName: this.hostName,
          platform: process.platform,
          arch: process.arch,
          version: this.appVersion,
          headless: this.headless,
          uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
          ...(this.transfers && { transfers: TRANSFER_PROTOCOL }),
          system: collectSystemTelemetry(this.startedAt),
          grant: peer.grant || 'confirm_writes',
          lanAddresses: this.currentLanAddresses(),
          relays: this.advertisedRelays(),
          ...extra,
        }
      }
      case 'mesh.introduce':
        return this._introduce(peer, params)
      case 'peer.collab': {
        if (peer.role !== 'peer') throw mobileError('restricted', '仅配对电脑或 Linux 节点可发起跨机 Agent 协作')
        if (!this._effectiveLimits().allowPeerMesh) {
          throw mobileError('LICENSE_TIER_REQUIRED', '当前授权套餐不支持跨机 Agent 协作，请升级专业多端版或团队版')
        }
        if (!this.handlePeerCollab) throw mobileError('unsupported', '当前主机未启用跨机 Agent 协作能力')
        const tool = String(params.tool || '').trim()
        const rawArgs = params.args && typeof params.args === 'object' ? { ...params.args } : {}
        const grant = normalizePeerGrant(peer.grant)
        if (grant === 'readonly' && READONLY_FORBIDDEN_COLLAB_TOOLS.has(tool)) {
          throw mobileError('restricted', `当前节点为只读授权，不允许执行 ${tool}`)
        }
        if (rawArgs.caller_permission_mode !== undefined) {
          rawArgs.caller_permission_mode = tighterGrant(rawArgs.caller_permission_mode, grant)
        }
        if (tool === 'start_session') {
          rawArgs.permission_mode = tighterGrant(rawArgs.permission_mode || grant, grant)
        }
        const peerGrantEpoch = peer.deviceId ? this.deviceGrantEpochs.get(peer.deviceId) || 1 : 1
        const device = this.devices.find((d) => d.deviceId === peer.deviceId)
        // Reverse tunnels and direct connections share the authenticated device id.
        // Never resolve an origin by name or by an id supplied in the RPC body.
        let meshPeer
        try {
          const peers = await this.listMeshPeers?.()
          meshPeer = peers?.find((p) => !p.revoked && p.deviceId === peer.deviceId)
        } catch { /* the paired device remains authoritative without mesh status */ }
        const peerMeta = peer.deviceId ? {
          hostId: meshPeer?.hostId || peer.deviceId, deviceId: peer.deviceId,
          name: meshPeer?.name || device?.name || peer.name || '配对设备',
          platform: meshPeer?.platform || peer.platform || null, headless: Boolean(meshPeer?.headless ?? peer.headless),
        } : null
        return this.handlePeerCollab({ tool, args: rawArgs, grant, peerDeviceId: peer.deviceId, peerGrantEpoch, peerMeta })
      }
      default:
        break
    }
    if (!MOBILE_PASSTHROUGH.has(method)) throw mobileError('restricted', '远程设备无权调用该功能，请在主机本地操作')
    const next = method === 'transfers.openExport'
      ? { ...openExportParams(params), viaDeviceId: params.viaDeviceId, permissionCeiling: params.permissionCeiling }
      : { ...params }
    const deviceGrant = normalizePeerGrant(peer.grant)
    // Keep the phone's stricter grant when the forwarding computer has more access.
    const effectiveGrant = tighterGrant(next.permissionCeiling, deviceGrant)
    const maxAllowedRank = PERMISSION_RANK[effectiveGrant] ?? 1
    if (effectiveGrant === 'readonly' && READONLY_FORBIDDEN_METHODS.has(method)) {
      throw mobileError('restricted', `当前节点为只读授权，不允许执行 ${method}`)
    }
    if (TRANSFER_METHODS.includes(method) || ['acp.prompt', 'acp.queueAction', 'bots.chat'].includes(method)) {
      if (!peer.deviceId) throw mobileError('restricted', '设备未配对')
      if (peer.role !== 'peer') delete next.viaDeviceId
      if (next.viaDeviceId != null && (typeof next.viaDeviceId !== 'string' || !/^[\w-]{1,64}$/.test(next.viaDeviceId))) {
        throw mobileError('restricted', '无效的中转来源')
      }
      next.sourceDeviceId = peer.deviceId
      next.sourceGrantEpoch = this.deviceGrantEpochs.get(peer.deviceId) || 1
      if (method === 'acp.queueAction') {
        return this.dispatch(method, {
          sessionId: next.sessionId, queueId: next.queueId, action: next.action, expectedHostId: next.expectedHostId,
          sourceDeviceId: next.sourceDeviceId, sourceGrantEpoch: next.sourceGrantEpoch,
          viaDeviceId: next.viaDeviceId, permissionCeiling: effectiveGrant,
        })
      }
      if (TRANSFER_METHODS.includes(method) || next.attachmentIds != null) {
        if (!peer.deviceId || !params.expectedHostId || !this.transfers) throw mobileError('restricted', '请确认配对设备和传输目标')
        next.permissionCeiling = effectiveGrant
        if (TRANSFER_METHODS.includes(method)) {
          next.sourceLabel = this.devices.find((d) => d.deviceId === peer.deviceId)?.name
          return this.transfers.dispatch(method, next)
        }
      }
    }
    if (method === 'projects.gitReview') {
      if (!params.expectedHostId || !peer.deviceId || effectiveGrant === 'readonly') throw mobileError('restricted', '请确认设备身份和写入确认授权')
      return this._withReviewGrant(peer, () => this.dispatch(method, {
        projectId: params.projectId, relPath: params.relPath, staged: params.staged,
      }))
    }
    if (['projects.gitBranches', 'projects.gitSwitch'].includes(method) && next.worktreePath != null && effectiveGrant !== 'full') {
      throw mobileError('restricted', '访问工作树需要完全访问权限')
    }
    if (method === 'projects.gitSwitch') {
      if (!peer.deviceId || !params.expectedHostId || params.confirmed !== true) {
        throw mobileError('restricted', '请确认目标设备和 Git 分支后再切换')
      }
      next.sourceDeviceId = peer.deviceId
      next.sourceGrantEpoch = this.deviceGrantEpochs.get(peer.deviceId) || 1
    }
    if (method === 'acp.createSession' || method === 'acp.updateSession' || method === 'acp.prompt') {
      if (next.useWorktree === true && effectiveGrant !== 'full') throw mobileError('restricted', '创建工作树需要完全访问权限')
      delete next.agentPermissionMode
      if (method === 'acp.updateSession') next.remote = true
      delete next.attachments
      if (method === 'acp.prompt' && next.sessionId) delete next.projectId
      if (next.permissionMode !== undefined) {
        if (!PEER_GRANT_MODES.has(next.permissionMode) || PERMISSION_RANK[next.permissionMode] > maxAllowedRank) {
          throw mobileError(
            'restricted',
            peer.role === 'peer'
              ? `当前节点权限上限为「${effectiveGrant}」，如需更高权限请在目标主机上调高节点授权`
              : `这台手机的权限上限为「${effectiveGrant}」，请在电脑的设备页调高`,
          )
        }
      }
      if (method === 'acp.prompt') {
        if (!['steer', 'queue'].includes(next.followUpMode)) delete next.followUpMode
        // P0-01 / R4-01: 通过独立的 permissionCeiling 固定远端授权上限，不注入伪造 permissionMode，防止省略权限的远端 prompt 意外提升已有只读会话
        next.permissionCeiling = effectiveGrant
        if (next.permissionMode !== undefined) {
          next.permissionMode = tighterGrant(next.permissionMode, effectiveGrant)
        }
        // P0-03: 只读设备向已有会话发送 prompt 时，禁止修改任何持久化会话配置（Agent/模型/思考/权限）
        if (effectiveGrant === 'readonly' && next.sessionId) {
          delete next.agentId
          delete next.modelId
          delete next.effort
          delete next.fastMode
          next.disallowConfigMutation = true
        }
      }
      if (method === 'acp.createSession' && next.permissionMode === undefined) {
        next.permissionMode = tighterGrant('confirm_writes', effectiveGrant)
      }
    }
    if (['bots.ensureMainSession', 'bots.newChat', 'bots.chat'].includes(method)) {
      delete next.attachments
      next.permissionMode = tighterGrant(next.permissionMode || 'confirm_writes', effectiveGrant)
    }
    if (['bots.run', 'bots.handoff', 'bots.chat'].includes(method)) {
      next.permissionCeiling = tighterGrant(next.permissionCeiling || effectiveGrant, effectiveGrant)
    }
    if (method === 'bots.save') {
      next.maxPermissionCeiling = effectiveGrant
      if (next.permissionCeiling !== undefined) {
        next.permissionCeiling = tighterGrant(next.permissionCeiling, effectiveGrant)
      }
    }
    if (method === 'acp.permission') {
      if (effectiveGrant === 'readonly' && next.decision !== 'reject') {
        throw mobileError('restricted', '当前节点为只读授权，不能批准写入操作')
      }
      if (!['allow_once', 'allow_always', 'reject'].includes(next.decision)) {
        throw mobileError('invalid_params', '无效的审批决定')
      }
      const res = await this.dispatch(method, next)
      if (!res?.ok) throw mobileError('not_found', '该审批请求已被处理或已过期')
      return { ok: true }
    }
    if (method === 'acp.answerQuestion') {
      const { sessionId, questionId, action, answers } = next
      if (!sessionId || !questionId || !['accept', 'decline'].includes(action)) throw mobileError('invalid_params', '无效的回答')
      if (JSON.stringify(answers ?? {}).length > 16_384) throw mobileError('too_large', '回答过长')
      const res = await this.dispatch(method, { sessionId, questionId, action, answers })
      if (!res?.ok) throw mobileError('not_found', '这个问题已被回答或已过期')
      return { ok: true }
    }
    if (method === 'acp.compactSession') return remoteSessionResult(await this.dispatch(method, { sessionId: next.sessionId }))
    if (method === 'usage.quotas') {
      const { providers = [], checkedAt } = (await this.dispatch(method, { forceRefresh: Boolean(next.forceRefresh) })) || {}
      return {
        providers: providers.map(({ agentId, name, enName, authMode, status, planLabel, note, enNote, activeRelay, windows }) => ({
          agentId,
          name,
          ...(enName ? { enName } : {}),
          ...(authMode ? { authMode } : {}),
          status,
          ...(planLabel ? { planLabel } : {}),
          ...(note ? { note } : {}),
          ...(enNote ? { enNote } : {}),
          ...(activeRelay?.host ? { activeRelay: { host: String(activeRelay.host).slice(0, 120) } } : {}),
          windows: (windows || []).map(({ id, label, enLabel, group, window, usedPercent, remainingPercent, resetsAt, resetInSeconds, used, limit, unit, status: wStatus }) => ({
            id,
            label,
            ...(enLabel ? { enLabel } : {}),
            ...(group ? { group } : {}),
            ...(window ? { window } : {}),
            usedPercent,
            ...(remainingPercent !== undefined ? { remainingPercent } : {}),
            resetsAt,
            ...(resetInSeconds !== undefined ? { resetInSeconds } : {}),
            ...(used !== undefined ? { used } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(unit !== undefined ? { unit } : {}),
            ...(wStatus ? { status: wStatus } : {}),
          })),
        })),
        ...(checkedAt ? { checkedAt } : {}),
      }
    }
    if (method === 'acp.getSession') return remoteSessionResult(await this.dispatch(method, next))
    if (method === 'acp.updateSession') {
      const res = await this.dispatch(method, next)
      if (res && typeof res.running === 'boolean') return remoteSessionResult(res)
      const sid = String(next.sessionId || res?.session?.id || '')
      const full = sid ? await this.dispatch('acp.getSession', { sessionId: sid }).catch(() => null) : null
      return remoteSessionResult({ session: res?.session ?? full?.session ?? null, running: Boolean(full?.running) })
    }
    return this.dispatch(method, next)
  }

  getStreamEpoch() {
    return this.streamEpoch
  }

  nextEventSeq(event, reverse = false) {
    // Both event sinks consume the same emission synchronously, in either registration order.
    if (!event) return ++this.eventSeq
    const existing = this.eventSequences.get(event)
    if (existing && existing.reverse !== reverse) {
      this.eventSequences.delete(event)
      return existing.seq
    }
    const seq = ++this.eventSeq
    this.eventSequences.set(event, { seq, reverse })
    queueMicrotask(() => this.eventSequences.delete(event))
    return seq
  }

  _sendDigestToOpenPeers(digest, seq) {
    if (this.getEntitlements && !this.getEntitlements()) return
    const open = [...this.peers].filter((p) => p.stage === 'open' && !p.screenOnly && this._checkPeerEligibility(p).ok)
    if (open.length === 0) return
    const event = { channel: 'acp:session:digest', epoch: this.streamEpoch, seq, session: digest }
    for (const peer of open) this.sendSecure(peer, { type: 'event', event })
  }

  _rememberDigest(sid, state) {
    const now = Date.now()
    this.lastDigestState.delete(sid)
    this.lastDigestState.set(sid, { ...state, at: now })
    for (const [id, prev] of this.lastDigestState) {
      if (this.lastDigestState.size <= this.eventBuffer.maxSessions * 2 && now - prev.at <= this.eventBuffer.ttlMs) break
      this.lastDigestState.delete(id)
      this.summaryAt.delete(id)
    }
  }

  forwardEvent(event) {
    if (!event || typeof event !== 'object') return
    if (this.settings?.enabled === false && event.channel?.startsWith('acp:session')) return
    if (event.channel === 'acp:session:deleted') {
      const delSid = event.sessionId
      const timer = this.summaryTimers.get(delSid)
      if (timer) {
        clearTimeout(timer)
        this.summaryTimers.delete(delSid)
      }
      this.pendingDigests.delete(delSid)
      this.summaryAt.delete(delSid)
      this.lastDigestState.delete(delSid)
      const seq = this.nextEventSeq(event)
      this.eventBuffer.recordDeleted({ sessionId: delSid, seq })
      if (this.getEntitlements && !this.getEntitlements()) return
      const open = [...this.peers].filter((p) => p.stage === 'open' && !p.screenOnly && this._checkPeerEligibility(p).ok)
      for (const peer of open) {
        peer.subscriptions?.delete(delSid)
        if (peer.subscribed === delSid) peer.subscribed = null
        this.sendSecure(peer, { type: 'event', event: { channel: 'acp:session:deleted', epoch: this.streamEpoch, seq, sessionId: delSid } })
      }
      return
    }
    if (event.channel === 'acp:session') {
      const sid = event.sessionId
      const seq = this.nextEventSeq(event)
      const digest = digestSession(event.session || { id: sid }, event.running)
      // A short collaboration can start and finish inside one digest throttle interval.
      const pendingKey = JSON.stringify([pendingApprovalKey(event.session), digest.activeCollab, digest.remoteOrigin])
      const prev = this.lastDigestState.get(sid)
      const stateChanged =
        !event.running ||
        !prev ||
        prev.tone !== digest.tone ||
        prev.pendingKey !== pendingKey ||
        prev.running !== digest.running

      // Always record redacted session events in the Ring Buffer BEFORE checking connected peers,
      // so mobile clients resuming after an offline/background gap receive every missed delta & approval.
      const fullEvent = { ...remoteSessionResult(event), epoch: this.streamEpoch, seq }
      this.eventBuffer.recordSession({ sessionId: sid, seq, digest, fullEvent, stateChanged })

      if (this.getEntitlements && !this.getEntitlements()) return
      const open = [...this.peers].filter((p) => p.stage === 'open' && !p.screenOnly && this._checkPeerEligibility(p).ok)
      if (open.length === 0) {
        this._rememberDigest(sid, { tone: digest.tone, pendingKey, running: digest.running })
        return
      }

      // 已订阅详情的手机始终实时收到完整流
      for (const peer of open) {
        if (peer.subscribed === sid || peer.subscriptions?.has(sid)) this.sendSecure(peer, { type: 'event', event: fullEvent })
      }

      // 审批变化、状态切换、结束事件立刻广播摘要，绝不被节流吞掉（P1-03）
      const now = Date.now()
      const elapsed = now - (this.summaryAt.get(sid) || 0)
      if (stateChanged || elapsed >= this.summaryThrottleMs) {
        const timer = this.summaryTimers.get(sid)
        if (timer) {
          clearTimeout(timer)
          this.summaryTimers.delete(sid)
        }
        this.pendingDigests.delete(sid)
        this._rememberDigest(sid, { tone: digest.tone, pendingKey, running: digest.running })
        if (event.running) this.summaryAt.set(sid, now)
        else this.summaryAt.delete(sid)
        this._sendDigestToOpenPeers(digest, seq)
      } else {
        // 普通流式更新：保留最新摘要，在节流窗口结束时补发最后一次更新
        this.pendingDigests.set(sid, { digest, seq, pendingKey })
        if (!this.summaryTimers.has(sid)) {
          const wait = Math.max(10, this.summaryThrottleMs - elapsed)
          const t = setTimeout(() => {
            this.summaryTimers.delete(sid)
            const queued = this.pendingDigests.get(sid)
            this.pendingDigests.delete(sid)
            if (!queued) return
            this._rememberDigest(sid, { tone: queued.digest.tone, pendingKey: queued.pendingKey, running: queued.digest.running })
            this.summaryAt.set(sid, Date.now())
            this._sendDigestToOpenPeers(queued.digest, queued.seq)
          }, wait)
          t.unref?.()
          this.summaryTimers.set(sid, t)
        }
      }
      return
    }
    if (this.getEntitlements && !this.getEntitlements()) return
    const open = [...this.peers].filter((p) => p.stage === 'open' && !p.screenOnly && this._checkPeerEligibility(p).ok)
    if (open.length === 0) return
    switch (event.channel) {
      case 'mcp:changed':
        for (const peer of open) this.sendSecure(peer, { type: 'event', event: { channel: event.channel, hostId: event.hostId, revision: event.revision } })
        break
      case 'workbench:updated': {
        const notice = projectChangeNotice(event)
        if (notice) for (const peer of open) this.sendSecure(peer, { type: 'event', event: notice })
        break
      }
      case 'dashboard:updated':
        for (const peer of open) this.sendSecure(peer, { type: 'event', event: { channel: 'dashboard:updated', reason: event.reason ?? null } })
        break
      case 'schedules:updated':
        for (const peer of open) {
          const projected = projectSchedulesSnapshotForGrant(event, normalizePeerGrant(peer.grant))
          this.sendSecure(peer, { type: 'event', event: projected })
        }
        break
      case 'routines:updated':
      case 'schedule:attention':
      case 'schedule:runFinished':
        for (const peer of open) this.sendSecure(peer, { type: 'event', event })
        break
      case 'agent:lifecycle':
        // The list of agents belongs to this computer: tell devices to read it again.
        if (event.reason !== 'job_progress') {
          for (const peer of open) this.sendSecure(peer, { type: 'event', event: { channel: 'agents:changed' } })
        }
        break
      case 'bots:updated':
        for (const peer of open) this.sendSecure(peer, { type: 'event', event })
        break
      case 'peers:status':
        if (this._effectiveLimits().allowPeerMesh) {
          const compactPeers = Array.isArray(event.status?.peers)
            ? event.status.peers.map((p) => ({
                hostId: p.hostId,
                name: p.name,
                platform: p.platform,
                arch: p.arch,
                version: p.version,
                headless: Boolean(p.headless),
                online: Boolean(p.online),
                revoked: Boolean(p.revoked),
                viaReverseTunnel: Boolean(p.viaReverseTunnel),
                transport: p.transport ?? null,
                latencyMs: p.latencyMs ?? null,
                grant: p.grant,
                system: p.system ?? null,
                agents: Array.isArray(p.agents) ? p.agents : [],
                accounts: p.accounts ?? null,
                dashboard: p.dashboard ?? null,
                sessionCount: p.sessionCount ?? null,
                activeSessionCount: p.activeSessionCount ?? null,
                routineCount: p.routineCount ?? null,
              }))
            : []
          for (const peer of open) {
            if (peer.role === 'mobile') {
              this.sendSecure(peer, { type: 'event', event: { channel: 'peers:status', peers: compactPeers.map((p) => ({ ...p, direct: this.introductions?.route(p.hostId, peer.deviceId) ?? null })) } })
            }
          }
        }
        break
      case 'peer:event':
        if (this._effectiveLimits().allowPeerMesh && event.hostId && event.event) {
          for (const peer of open) {
            if (peer.role === 'mobile') {
              const sid = peer.meshSubscriptions?.get(event.hostId)
              if (event.event.channel === 'acp:session' && (!sid || sid !== event.event.session?.id || sid !== event.event.sessionId)) continue
              if (event.event.channel === 'acp:session:deleted' && sid && sid === event.event.sessionId) {
                void this._subscribeMesh(peer, event.hostId, null).catch(() => {})
              }
              const inner = event.event.channel === 'mcp:changed'
                ? { channel: 'mcp:changed', hostId: event.hostId, revision: Number(event.event.revision) || 0 }
                : event.event.channel === 'schedules:updated'
                ? projectSchedulesSnapshotForGrant(event.event, normalizePeerGrant(peer.grant))
                : event.event
              this.sendSecure(peer, { type: 'event', event: { channel: 'peer:event', hostId: event.hostId, event: inner } })
            }
          }
        }
        break
      default:
        break
    }
  }

  dispose() {
    this.disposed = true
    this.transfers?.dispose()
    this.eventBuffer?.clear()
    for (const t of this.summaryTimers.values()) clearTimeout(t)
    this.summaryTimers.clear()
    this.pendingDigests.clear()
    this.summaryAt.clear()
    this.lastDigestState.clear()
    this.unsubscribe?.()
    this.disconnect()
    return this.saveChain
  }
}
