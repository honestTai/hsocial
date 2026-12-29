import type { MobileDeviceSummary, MobileLinkStatus, OfficialRelayProfile, RelayServerProfile, RemotePeerSummary } from '../types'

export type RelayRouteProfile = Pick<RelayServerProfile, 'name' | 'url'> & { isOfficial?: boolean; enName?: string }
  & Pick<OfficialRelayProfile, 'maxBpsPerHost' | 'allowRemoteDesktop'>

type Text = (zh: string, en: string) => string

export interface LinkSummary {
  tone: 'ok' | 'wait' | 'bad' | 'off'
  label: string
  hint: string
  /** Show "add a server": nothing can carry the connection once the devices are on different networks. */
  needsServer: boolean
}

type Status = Pick<MobileLinkStatus, 'enabled' | 'lanListening' | 'relays' | 'relayUrl' | 'relayConnection' | 'officialEnabled'>
type Peer = Pick<RemotePeerSummary, 'online' | 'revoked' | 'transport'> & { relays?: string[] }
type Device = Pick<MobileDeviceSummary, 'online' | 'transport'>

/** One badge and one sentence for the whole page. The route is always picked by the app. */
export function summarizeLink(status: Status | null, peers: Peer[], devices: Device[], t: Text): LinkSummary {
  if (!status) return { tone: 'wait', label: t('正在读取…', 'Loading…'), hint: '', needsServer: false }
  const online = [...peers.filter((peer) => !peer.revoked), ...devices].filter((item) => item.online)
  const relays = status.relays ?? (status.relayUrl ? [{ url: status.relayUrl, connection: status.relayConnection ?? 'off', isOfficial: false }] : [])
  const customOnline = relays.some((relay) => relay.connection === 'online' && !relay.isOfficial)
  const officialOnline = relays.some((relay) => relay.connection === 'online' && relay.isOfficial)
  const officialEnabled = status.officialEnabled || relays.some((relay) => relay.isOfficial)
  const auto = t('优先局域网直连，跨网时优先使用自建中继。', 'Local connections come first. Across networks, self-hosted relays take priority.')
  const lanOnly = t('现在走局域网。出门也想用，就添加一台服务器。', 'Using the local network. Add a server to connect when you are out.')

  if (online.length) {
    const lan = online.some((item) => item.transport === 'lan')
    return {
      tone: 'ok',
      label: lan ? t('已连接 · 局域网', 'Connected · Local network') : t('已连接 · 中继', 'Connected · Relay'),
      hint: relays.length || officialEnabled || !lan ? auto : lanOnly,
      needsServer: false,
    }
  }
  if (!status.enabled) {
    return { tone: 'off', label: t('未开启', 'Off'), hint: t('添加设备时会自动开启。', 'Turns on when you add a device.'), needsServer: false }
  }
  if (customOnline || officialOnline) {
    const label = customOnline
      ? t('可随时远程 · 自建中继优先', 'Ready · Self-hosted relay preferred')
      : t('可随时远程 · 官方免费中继', 'Ready · Free official relay')
    return { tone: 'ok', label, hint: auto, needsServer: false }
  }
  if (relays.some((relay) => relay.connection === 'connecting')) {
    return { tone: 'wait', label: t('正在连接…', 'Connecting…'), hint: auto, needsServer: false }
  }
  if (officialEnabled) {
    return {
      tone: 'wait',
      label: status.lanListening ? t('局域网可用', 'Local network ready') : t('等待官方免费中继', 'Waiting for a free relay'),
      hint: t('官方免费中继已开启，可用后会自动连接。', 'Free official relays are enabled and will connect automatically when available.'),
      needsServer: false,
    }
  }
  if (relays.length) {
    return {
      tone: 'bad',
      label: t('现在不能远程', 'Remote unavailable'),
      hint: t('中继连不上，会自动重试。', 'The relay cannot be reached. Retrying automatically.'),
      needsServer: false,
    }
  }
  // The server is there but does not answer: asking for another one would be wrong.
  if (peers.some((peer) => !peer.revoked && peer.relays?.length)) {
    return {
      tone: 'bad',
      label: t('设备离线', 'Device offline'),
      hint: t('设备没有响应，恢复后会自动连上。', 'The device does not answer. It reconnects by itself once it is back.'),
      needsServer: false,
    }
  }
  if (!peers.length && !devices.length && status.lanListening) {
    return { tone: 'ok', label: t('局域网可用', 'Local network ready'), hint: lanOnly, needsServer: false }
  }
  return {
    tone: 'bad',
    label: t('现在不能远程', 'Remote unavailable'),
    hint: t('两台设备不在同一网络，也没有服务器可以中转。', 'The devices are on different networks and there is no server between them.'),
    needsServer: true,
  }
}

/** "香港中继 · 38 ms", "局域网 · 2 ms" or "离线". */
export function routeText(
  item: { online: boolean; transport?: 'lan' | 'relay' | null; routeLabel?: string | null; latencyMs?: number | null },
  relays: readonly RelayRouteProfile[],
  t: Text,
): string {
  if (!item.online) return t('离线', 'Offline')
  let route = t('在线', 'Online')
  if (item.transport === 'lan') route = t('局域网', 'Local network')
  if (item.transport === 'relay') {
    const matches = relays.filter((entry) => entry.url === item.routeLabel)
    const relay = matches.find((entry) => !entry.isOfficial) ?? matches[0]
    route = relay?.isOfficial
      ? `${t('官方免费', 'Free official relay')} · ${t(relay.name, relay.enName || relay.name)}`
      : relay?.name || t('中继', 'Relay')
  }
  return item.latencyMs != null ? `${route} · ${Math.round(item.latencyMs)} ms` : route
}

/** Never expose raw domains for official free relays when showing route labels. */
export function formatRouteLabel(
  routeLabel: string | null | undefined,
  relays: readonly RelayRouteProfile[],
  t: Text,
  fallback = '—',
): string {
  const raw = typeof routeLabel === 'string' ? routeLabel.trim() : ''
  if (!raw) return fallback
  const matches = relays.filter((entry) => entry.url === raw)
  const official = matches.find((entry) => entry.isOfficial)
  if (official) {
    return `${t('官方免费', 'Free official relay')} · ${t(official.name, official.enName || official.name)}`
  }
  const custom = matches.find((entry) => !entry.isOfficial)
  if (custom) return custom.name || raw
  return raw
}

/** Return the active self-hosted relay URL for manual input prefill, never an official relay URL. */
export function defaultCustomRelayUrl(
  status: Pick<MobileLinkStatus, 'relayUrl' | 'relays'> | null | undefined,
): string {
  if (!status) return ''
  const relays = status.relays ?? []
  const activeCustom = relays.find((entry) => !entry.isOfficial && entry.url && entry.url === status.relayUrl)
    ?? relays.find((entry) => !entry.isOfficial && entry.connection === 'online' && entry.url)
    ?? relays.find((entry) => !entry.isOfficial && entry.url)
  if (activeCustom?.url) return activeCustom.url
  const activeUrl = (status.relayUrl || '').trim()
  if (!activeUrl) return ''
  if (relays.some((entry) => entry.url === activeUrl && entry.isOfficial)) return ''
  return activeUrl
}

/** Accepts `1.2.3.4`, `root@1.2.3.4:2222` and a pasted `ssh -p 2222 root@1.2.3.4`. */
export function parseServerAddress(raw: string): { host: string; port?: number; username?: string } {
  let text = raw.trim()
  let port: number | undefined
  if (/^ssh\s/i.test(text)) {
    const flag = /\s-p\s*(\d+)/.exec(text)
    if (flag) port = Number(flag[1])
    text = text.replace(/\s-[pi]\s*\S+/g, '').split(/\s+/).filter((part) => !part.startsWith('-'))[1] ?? ''
  }
  const match = /^(?:([a-zA-Z0-9._-]+)@)?([a-zA-Z0-9.-]+|\[?[0-9a-fA-F:]*:[0-9a-fA-F:]+\]?)(?::(\d+))?$/.exec(text)
  if (!match) return { host: raw.trim() }
  if (match[3] && !(match[2].includes(':') && !match[2].startsWith('['))) port = Number(match[3])
  return { host: match[2], ...(port && { port }), ...(match[1] && { username: match[1] }) }
}
