export const FREE_RELAY_DESKTOP_CODE = 'free_relay_desktop_disabled'
export const FREE_RELAY_DESKTOP_MESSAGE = '官方免费中继不支持远程桌面（仅支持对话、审批、终端与文件传输），请在局域网下使用或配置自建私有中继。'

export function officialRelayOptions(row) {
  return {
    maxBpsPerHost: Number.isSafeInteger(row.maxBpsPerHost) && row.maxBpsPerHost > 0 ? row.maxBpsPerHost : 0,
    allowRemoteDesktop: row.allowRemoteDesktop === true,
  }
}

// The origin is supplied by the local socket, never by an RPC or peer profile.
// Re-read the local catalog even for tunnels that outlive their control socket.
export function relayTransport(origin, lookup) {
  let lastKnown
  const policy = () => {
    const next = lookup(origin)
    if (next?.isOfficial === true) lastKnown = { isOfficial: true, ...officialRelayOptions(next) }
    else if (!lastKnown?.isOfficial && next) lastKnown = { isOfficial: false }
    return lastKnown
  }
  policy()
  return {
    kind: 'relay', origin,
    get isOfficial() { return policy()?.isOfficial === true },
    get maxBpsPerHost() { return policy()?.maxBpsPerHost ?? 0 },
    get allowRemoteDesktop() {
      const row = policy()
      return !row?.isOfficial || row.allowRemoteDesktop === true
    },
  }
}

export function desktopBlocked(transport) {
  return transport?.kind === 'relay' && transport.isOfficial === true && transport.allowRemoteDesktop !== true
}

export function desktopStatus(result, blocked) {
  if (!result?.allowed && !result?.desktop) return result
  const desktop = { ...result.desktop, blockedByFreeRelay: Boolean(blocked) }
  if (blocked) desktop.blockedReason = FREE_RELAY_DESKTOP_MESSAGE
  else if (result.desktop?.blockedByFreeRelay || desktop.blockedReason === FREE_RELAY_DESKTOP_MESSAGE) delete desktop.blockedReason
  return { ...result, desktop }
}
