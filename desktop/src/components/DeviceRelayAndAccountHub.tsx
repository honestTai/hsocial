import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Laptop,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  Star,
  Terminal,
  Trash2,
  X,
} from 'lucide-react'
import { useState } from 'react'
import { rpc } from '../lib/api'
import { useDesktopI18n } from '../lib/i18n'
import type {
  MobileLinkStatus,
  OfficialRelayProfile,
  RelayListResponse,
  RelayServerProfile,
  RelayTestResponse,
} from '../types'

interface RelayManagerPanelProps {
  status: MobileLinkStatus | null
  relayData: RelayListResponse | null
  onRefreshAll: () => Promise<void>
  onRelayDataUpdated?: (next: RelayListResponse) => void
  onOpenLinuxWizard: () => void
  onOpenSshDeploy?: (role: 'relay' | 'both' | 'node' | 'agents') => void
  onToast: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

export function RelayManagerPanel({
  status,
  relayData,
  onRefreshAll,
  onRelayDataUpdated,
  onOpenLinuxWizard,
  onOpenSshDeploy,
  onToast,
}: RelayManagerPanelProps) {
  const { t, isEn } = useDesktopI18n()
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [urlDraft, setUrlDraft] = useState('')
  const [keyDraft, setKeyDraft] = useState('')
  const [regionDraft, setRegionDraft] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testingKey, setTestingKey] = useState<string | null>(null)
  const [draftProbe, setDraftProbe] = useState<RelayTestResponse | null>(null)
  const [togglingOfficial, setTogglingOfficial] = useState(false)
  const [refreshingCatalog, setRefreshingCatalog] = useState(false)
  const [probingAll, setProbingAll] = useState(false)
  const [preferringId, setPreferringId] = useState<string | null>(null)

  const customRelays = relayData?.relays ?? []
  const officialRelays = relayData?.officialRelays ?? []
  const officialEnabled = relayData?.officialEnabled ?? status?.officialEnabled ?? true
  const preferredOfficialId = relayData?.preferredOfficialId ?? null
  const hasCustomRelay = customRelays.length > 0

  const applyRelayResponse = async (next: RelayListResponse | null | undefined) => {
    if (next && onRelayDataUpdated) onRelayDataUpdated(next)
    await onRefreshAll()
  }

  const openNewForm = () => {
    setEditingId(null)
    setNameDraft('')
    setUrlDraft('')
    setKeyDraft('')
    setRegionDraft('')
    setClearKey(false)
    setDraftProbe(null)
    setShowForm(true)
  }

  const openEditForm = (r: RelayServerProfile) => {
    setEditingId(r.id)
    setNameDraft(r.name)
    setUrlDraft(r.url)
    setKeyDraft('')
    setRegionDraft(r.region || '')
    setClearKey(false)
    setDraftProbe(null)
    setShowForm(true)
  }

  const handleToggleOfficial = async () => {
    const nextEnabled = !officialEnabled
    setTogglingOfficial(true)
    try {
      const next = await rpc<RelayListResponse>('relay.setOfficialEnabled', { enabled: nextEnabled })
      await applyRelayResponse(next)
      onToast(
        'info',
        nextEnabled ? t('已启用官方免费中继', 'Free official relays enabled') : t('已关闭官方免费中继', 'Free official relays disabled'),
        nextEnabled
          ? t('跨网时自动择优连接；配置自建中继后仍以自建优先', 'Used automatically across networks; self-hosted relays always take priority')
          : t('当前仅使用局域网直连或你的自建私有中继', 'Only local network and your self-hosted relays will be used'),
      )
    } catch (err) {
      onToast('error', t('切换失败', 'Failed to toggle'), err instanceof Error ? err.message : String(err))
    } finally {
      setTogglingOfficial(false)
    }
  }

  const handleRefreshCatalog = async () => {
    setRefreshingCatalog(true)
    try {
      const next = await rpc<RelayListResponse>('relay.refreshCatalog')
      await applyRelayResponse(next)
      onToast(
        'success',
        t('已同步官方中继目录', 'Official relay catalog synced'),
        t(`当前可用 ${next.officialRelays?.length ?? 0} 个节点`, `${next.officialRelays?.length ?? 0} nodes available`),
      )
    } catch (err) {
      onToast('error', t('同步目录失败', 'Failed to sync catalog'), err instanceof Error ? err.message : String(err))
    } finally {
      setRefreshingCatalog(false)
    }
  }

  const handleProbeAll = async () => {
    setProbingAll(true)
    try {
      const next = await rpc<RelayListResponse>('relay.probeAll')
      await applyRelayResponse(next)
      onToast('success', t('已完成全部中继测速', 'All relays probed'))
    } catch (err) {
      onToast('error', t('批量测速失败', 'Probe failed'), err instanceof Error ? err.message : String(err))
    } finally {
      setProbingAll(false)
    }
  }

  const handleSetPreferred = async (relay: OfficialRelayProfile) => {
    const nextId = preferredOfficialId === relay.id ? null : relay.id
    setPreferringId(relay.id)
    try {
      const next = await rpc<RelayListResponse>('relay.setOfficialPreferred', { id: nextId })
      await applyRelayResponse(next)
      const label = isEn ? relay.enName || relay.name : relay.name
      onToast(
        'success',
        nextId ? t(`已设为偏好官方节点：${label}`, `Preferred official relay: ${label}`) : t('已恢复自动择优', 'Automatic fastest selection restored'),
      )
    } catch (err) {
      onToast('error', t('更新偏好失败', 'Failed to update preference'), err instanceof Error ? err.message : String(err))
    } finally {
      setPreferringId(null)
    }
  }

  const handleTest = async (opts: { id?: string; url?: string; key: string }) => {
    setTestingKey(opts.key)
    try {
      const res = await rpc<RelayTestResponse>('relay.test', { id: opts.id, url: opts.url })
      if (opts.key === 'draft') setDraftProbe(res)
      else await onRefreshAll()
      if (res.reachable) {
        onToast('success', t('中继服务器可达', 'Relay server reachable'), `${res.latencyMs ?? 0} ms`)
      } else {
        onToast('error', t('中继探测失败', 'Relay unreachable'), res.error || undefined)
      }
    } catch (err) {
      onToast('error', t('测速失败', 'Probe failed'), err instanceof Error ? err.message : String(err))
    } finally {
      setTestingKey(null)
    }
  }

  const handleSave = async () => {
    if (!urlDraft.trim()) {
      onToast('error', t('请填写中继服务器 URL', 'Please enter a relay server URL'))
      return
    }
    setSaving(true)
    try {
      const saved = await rpc<RelayServerProfile>('relay.save', {
        id: editingId || undefined,
        name: nameDraft.trim(),
        url: urlDraft.trim(),
        accessKey: keyDraft.trim(),
        clearAccessKey: clearKey,
        region: regionDraft.trim(),
      })
      await onRefreshAll()
      setShowForm(false)
      onToast('success', t('已保存自建中继', 'Self-hosted relay saved'), saved.url)
    } catch (err) {
      onToast('error', t('保存中继失败', 'Failed to save relay'), err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (r: RelayServerProfile) => {
    try {
      await rpc('relay.delete', { id: r.id })
      await onRefreshAll()
      onToast('info', t('已移除中继服务器', 'Relay server removed'), r.name)
    } catch (err) {
      onToast('error', t('删除失败', 'Delete failed'), err instanceof Error ? err.message : String(err))
    }
  }

  const selfHostCmd = 'docker compose -f deploy/linux-node/docker-compose.yml up -d'

  const loadLabel = (level: OfficialRelayProfile['loadLevel']) => {
    if (level === 'high') return t('高负载', 'High load')
    if (level === 'medium') return t('中负载', 'Medium load')
    if (level === 'low') return t('低负载', 'Low load')
    return t('负载未知', 'Load unknown')
  }

  const rateLimitLabel = (bps?: number) => {
    const value = Number(bps || 0)
    if (!Number.isFinite(value) || value <= 0) return null
    const mb = value / (1024 * 1024)
    const formatted = Number.isInteger(mb) ? String(mb) : mb.toFixed(1)
    return t(`限速 ${formatted} MB/s`, `Cap ${formatted} MB/s`)
  }

  return (
    <div className="space-y-5">
      {/* Route Priority & Official Free Relay Toggle Banner */}
      <div
        className="flex flex-wrap items-center justify-between gap-3.5 rounded-[14px] border p-4"
        style={{ background: 'var(--bg-card-soft)', borderColor: 'var(--border-default)' }}
      >
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold">
            <span
              className="rounded-[7px] border px-2 py-0.5"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
            >
              {t('① 局域网直连', '1. LAN Direct')}
            </span>
            <span style={{ color: 'var(--text-disabled)' }}>→</span>
            <span
              className={`rounded-[7px] border px-2 py-0.5 ${hasCustomRelay ? '' : 'opacity-55'}`}
              style={{
                background: 'var(--bg-surface)',
                borderColor: hasCustomRelay ? 'var(--fox-border)' : 'var(--border-subtle)',
                color: hasCustomRelay ? 'var(--fox-ink)' : 'var(--text-secondary)',
              }}
            >
              {t('② 自建私有中继（优先）', '2. Self-hosted (Priority)')}
            </span>
            <span style={{ color: 'var(--text-disabled)' }}>→</span>
            <span
              className={`rounded-[7px] border px-2 py-0.5 ${officialEnabled ? '' : 'line-through opacity-50'}`}
              style={{
                background: 'var(--bg-surface)',
                borderColor: officialEnabled ? 'var(--border-default)' : 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {t('③ 官方免费中继（兜底）', '3. Free Official Relays')}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
            <ShieldCheck size={13} className="shrink-0" style={{ color: 'var(--success)' }} />
            <span>
              {t(
                '全程 Noise IK 端到端加密，中继仅盲转密文帧；24h 接入票据后台无感续期不断线。官方免费中继支持对话、审批、终端与文件传输（不含远程桌面，远程桌面需局域网直连或自建私有中继）。',
                'Noise IK E2E encrypted across every route with silent 24h ticket renewal. Free official relays cover chat, approvals, terminal, and files (Remote Desktop requires LAN or a self-hosted relay).',
              )}
            </span>
          </div>
        </div>

        <label className="flex shrink-0 cursor-pointer items-center gap-2.5 text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
          <span>{t('启用官方免费中继', 'Use free official relays')}</span>
          <button
            type="button"
            role="switch"
            aria-checked={officialEnabled}
            disabled={togglingOfficial}
            onClick={() => void handleToggleOfficial()}
            className="relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full border transition disabled:opacity-50"
            style={{
              background: officialEnabled ? 'var(--fox)' : 'var(--bg-subtle)',
              borderColor: officialEnabled ? 'var(--fox)' : 'var(--border-strong)',
            }}
          >
            <span
              className="inline-block h-[16px] w-[16px] rounded-full bg-white shadow transition-transform"
              style={{ transform: officialEnabled ? 'translateX(18px)' : 'translateX(2px)' }}
            />
          </button>
        </label>
      </div>

      {/* Section A: Official Managed Free Relays */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe size={14.5} style={{ color: 'var(--fox)' }} />
            <h4 className="text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('官方免费中继', 'Free Official Relays')}
              <span className="ml-1.5 font-mono-code text-[12px] font-normal" style={{ color: 'var(--text-tertiary)' }}>
                ({officialRelays.length})
              </span>
            </h4>
            {relayData?.catalogFetchedAt && (
              <span className="hidden text-[11px] sm:inline" style={{ color: 'var(--text-tertiary)' }}>
                · {t('总后台实时同步', 'Synced from official catalog')}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={probingAll || (officialRelays.length === 0 && customRelays.length === 0)}
              onClick={() => void handleProbeAll()}
              className="hs-btn-surface flex h-7.5 items-center gap-1.5 px-2.5 text-[11.5px] disabled:opacity-45"
            >
              {probingAll ? <Loader2 size={12} className="animate-spin" /> : <Activity size={12} />}
              <span>{t('全部测速', 'Ping all')}</span>
            </button>
            <button
              type="button"
              disabled={refreshingCatalog}
              onClick={() => void handleRefreshCatalog()}
              className="hs-btn-surface flex h-7.5 items-center gap-1.5 px-2.5 text-[11.5px] disabled:opacity-45"
            >
              <RefreshCw size={12} className={refreshingCatalog ? 'animate-spin' : ''} />
              <span>{t('刷新目录', 'Sync catalog')}</span>
            </button>
          </div>
        </div>

        {officialRelays.length === 0 ? (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-dashed px-4 py-5"
            style={{ background: 'var(--bg-card-soft)', borderColor: 'var(--border-default)' }}
          >
            <div>
              <div className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('暂未拉取到已上架的官方免费中继', 'No official free relays available right now')}
              </div>
              <p className="mt-0.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                {t(
                  '官方节点上架后点击「刷新目录」即可立即自动接入；不影响局域网直连和下方自建私有中继。',
                  'Click Sync catalog once official relays are published. Local network and self-hosted relays remain unaffected.',
                )}
              </p>
            </div>
            <button
              type="button"
              disabled={refreshingCatalog}
              onClick={() => void handleRefreshCatalog()}
              className="hs-btn-surface flex h-8 items-center gap-1.5 px-3 text-[12px]"
            >
              <RefreshCw size={12} className={refreshingCatalog ? 'animate-spin' : ''} />
              <span>{t('重新同步', 'Retry sync')}</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {officialRelays.map((r) => {
              const displayName = isEn ? r.enName || r.name : r.name
              const displayNote = isEn ? r.enNote || r.note : r.note
              const isOnline = r.connection === 'online'
              const isConnecting = r.connection === 'connecting'
              const isDraining = r.status === 'draining'
              const isOfflineHealth = r.healthStatus === 'offline'
              const isPreferred = preferredOfficialId === r.id
              const loadPct = Math.min(100, Math.max(0, Number(r.loadPercent || 0)))
              const rateLimit = rateLimitLabel(r.maxBpsPerHost)
              const desktopAllowed = r.allowRemoteDesktop === true
              const dimmed = !officialEnabled || isOfflineHealth

              return (
                <div
                  key={r.id}
                  className={`flex flex-col justify-between gap-3 rounded-[14px] border p-4 transition ${dimmed ? 'opacity-60' : ''}`}
                  style={{
                    background: 'var(--bg-surface)',
                    borderColor: isOnline
                      ? 'var(--success)'
                      : isDraining
                        ? 'var(--warning)'
                        : r.connection === 'error'
                          ? 'var(--danger-border)'
                          : 'var(--border-default)',
                    boxShadow: isOnline ? '0 0 0 1px var(--success)' : undefined,
                  }}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {displayName}
                          </span>
                          {r.region && (
                            <span className="rounded px-1.5 py-0.5 text-[10px]" style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
                              {r.region}
                            </span>
                          )}
                          {isDraining ? (
                            <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ background: 'var(--warning-tint)', color: 'var(--warning)' }}>
                              {t('维护中', 'Draining')}
                            </span>
                          ) : isOnline ? (
                            <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ background: 'var(--success-tint)', color: 'var(--success)' }}>
                              {isPreferred ? t('已连接 · 偏好', 'Connected · Preferred') : t('已连接 · 自动最快', 'Connected · Fastest')}
                            </span>
                          ) : isConnecting ? (
                            <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ background: 'var(--warning-tint)', color: 'var(--warning)' }}>
                              {t('连接中…', 'Connecting…')}
                            </span>
                          ) : !officialEnabled ? (
                            <span className="rounded-full px-2 py-0.5 text-[10px] font-medium" style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}>
                              {t('已停用', 'Off')}
                            </span>
                          ) : isOfflineHealth ? (
                            <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ background: 'var(--danger-tint)', color: 'var(--danger)' }}>
                              {t('节点离线', 'Offline')}
                            </span>
                          ) : (
                            <span className="rounded-full px-2 py-0.5 text-[10px] font-medium" style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
                              {t('就绪', 'Ready')}
                            </span>
                          )}
                          {!desktopAllowed && (
                            <span
                              className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                              style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                              title={t('免费中继不含远程桌面，仅支持对话、审批、终端与文件传输', 'Free relays exclude Remote Desktop; use LAN or a self-hosted relay for desktop streaming')}
                            >
                              {t('不含远程桌面', 'No desktop')}
                            </span>
                          )}
                        </div>
                      </div>

                      {r.lastLatencyMs != null && (
                        <span
                          className="font-mono-code shrink-0 text-[12px] font-semibold tabular-nums"
                          style={{ color: r.lastLatencyMs < 80 ? 'var(--success)' : 'var(--text-secondary)' }}
                        >
                          {Math.round(r.lastLatencyMs)} ms
                        </span>
                      )}
                    </div>

                    {displayNote && (
                      <div className="mt-2 text-[11.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {displayNote}
                      </div>
                    )}

                    {(r.error || r.lastError) && officialEnabled && (
                      <div className="mt-1.5 rounded-[7px] px-2 py-1 text-[11px]" style={{ background: 'var(--danger-tint)', color: 'var(--danger)' }}>
                        {r.error || r.lastError}
                      </div>
                    )}

                    <div className="mt-2.5 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                        {r.providerName && <span>{r.providerName}</span>}
                        <span>· {loadLabel(r.loadLevel)}{r.loadPercent > 0 ? ` (${loadPct}%)` : ''}</span>
                        <span>· {r.authMode === 'ticket' ? t('24h 无感票据', '24h ticket') : t('免票据直连', 'Open')}</span>
                        {rateLimit && <span>· {rateLimit}</span>}
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full" style={{ background: 'var(--bg-subtle)' }}>
                        <div
                          className="h-full rounded-full transition-[width] duration-300"
                          style={{
                            width: `${Math.max(loadPct > 0 ? 4 : 0, loadPct)}%`,
                            background: loadPct >= 80 ? 'var(--warning)' : 'var(--success)',
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t pt-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                    <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                      {isDraining
                        ? t('仅保留现有连接', 'Existing connections only')
                        : hasCustomRelay
                          ? t('自建中继备用', 'Backup for self-hosted')
                          : t('免配置自动择优', 'Zero-config automatic')}
                    </span>
                    {r.status === 'active' && officialEnabled && !isOfflineHealth && (
                      <button
                        type="button"
                        disabled={preferringId === r.id}
                        onClick={() => void handleSetPreferred(r)}
                        className={`${isPreferred ? 'hs-btn-surface' : 'hs-btn-ghost'} flex h-7 items-center gap-1 px-2 text-[11.5px]`}
                      >
                        {preferringId === r.id ? (
                          <Loader2 size={11.5} className="animate-spin" />
                        ) : (
                          <Star size={11.5} style={isPreferred ? { color: 'var(--fox)' } : undefined} />
                        )}
                        <span>{isPreferred ? t('恢复自动择优', 'Use automatic') : t('优先此节点', 'Prefer')}</span>
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Section B: Self-Hosted Private Relays */}
      <div className="space-y-2.5 border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="flex items-center gap-1.5 text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              <Radio size={14} style={{ color: 'var(--accent)' }} />
              <span>{t('我的自建私有中继', 'My Self-Hosted Relays')}</span>
              <span className="font-mono-code text-[12px] font-normal" style={{ color: 'var(--text-tertiary)' }}>
                ({customRelays.length})
              </span>
            </h4>
            <p className="mt-0.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              {t('添加自建私有中继后，跨网连接将自动优先走你的私有服务器，独享带宽。', 'When configured, self-hosted relays always take priority over official free relays.')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenSshDeploy && (
              <button
                type="button"
                onClick={() => onOpenSshDeploy('relay')}
                className="inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[12px] font-medium text-white transition hover:opacity-92"
                style={{ background: 'var(--fox)' }}
              >
                <Server size={13} />
                <span>{t('SSH 一键部署中继', 'SSH 1-Click Relay')}</span>
              </button>
            )}
            <button type="button" onClick={openNewForm} className="hs-btn-surface flex h-8 items-center gap-1.5 px-3 text-[12px]">
              <Plus size={13} />
              <span>{t('手动添加已有中继', 'Add Existing Relay')}</span>
            </button>
          </div>
        </div>

        {/* Add / Edit Custom Relay Drawer */}
        {showForm && (
          <div
            className="space-y-3.5 rounded-[14px] border p-4"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--accent)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                <Server size={15} style={{ color: 'var(--accent)' }} />
                <span>{editingId ? t('编辑自建中继服务器', 'Edit Custom Relay Server') : t('添加自建中继服务器', 'Add Custom Relay Server')}</span>
              </div>
              <button type="button" onClick={() => setShowForm(false)} className="hs-icon-btn !h-7 !w-7">
                <X size={13} />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('显示名称', 'Display Name')}
                </label>
                <input
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder={t('例如：香港 VPS 私有中继 / 家里 NAS', 'e.g. HK VPS Relay / Home NAS')}
                  className="hs-input h-9 w-full px-3 text-[12.5px]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('节点地区 / 备注（可选）', 'Region / Note (Optional)')}
                </label>
                <input
                  value={regionDraft}
                  onChange={(e) => setRegionDraft(e.target.value)}
                  placeholder={t('例如：香港 · 阿里云 / Tailscale', 'e.g. Singapore · Self-hosted')}
                  className="hs-input h-9 w-full px-3 text-[12.5px]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('中继服务器地址 (支持直接粘贴含 #key= 的完整链接)', 'Relay Server URL (supports full URL with #key=)')}
                </label>
                <input
                  value={urlDraft}
                  onChange={(e) => {
                    setUrlDraft(e.target.value)
                    setDraftProbe(null)
                  }}
                  placeholder="https://relay.yourdomain.com"
                  spellCheck={false}
                  className="hs-input font-mono-code h-9 w-full px-3 text-[12.5px]"
                />
              </div>
              <div className="sm:col-span-2">
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t('访问密钥 Access Key（可选，仅存本机 0600 加密文件）', 'Access Key (Optional, stored locally with 0600 permissions)')}
                  </label>
                  {editingId && (
                    <label className="flex cursor-pointer items-center gap-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                      <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} />
                      <span>{t('清除已保存密钥', 'Clear saved key')}</span>
                    </label>
                  )}
                </div>
                <div className="relative flex items-center">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={keyDraft}
                    disabled={clearKey}
                    onChange={(e) => setKeyDraft(e.target.value)}
                    placeholder={editingId ? t('留空保持原密钥不变；填写则更新', 'Leave blank to keep existing key') : 'hrk_…'}
                    autoComplete="off"
                    spellCheck={false}
                    className="hs-input font-mono-code h-9 w-full pr-9 pl-3 text-[12.5px] disabled:opacity-45"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-2 flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    {showKey ? <EyeOff size={13.5} /> : <Eye size={13.5} />}
                  </button>
                </div>
              </div>
            </div>

            {draftProbe && (
              <div
                className="flex items-center justify-between rounded-[9px] border px-3 py-2 text-[12px]"
                style={{
                  background: draftProbe.reachable ? 'var(--success-tint)' : 'var(--danger-tint)',
                  borderColor: draftProbe.reachable ? 'rgba(16, 185, 129, 0.3)' : 'var(--danger-border)',
                  color: draftProbe.reachable ? 'var(--success)' : 'var(--danger)',
                }}
              >
                <span className="flex items-center gap-1.5 font-medium">
                  <CheckCircle2 size={13.5} />
                  {draftProbe.reachable
                    ? t(`连接正常 · 延迟 ${draftProbe.latencyMs ?? 0} ms${draftProbe.version ? ` · v${draftProbe.version}` : ''}`, `Reachable · ${draftProbe.latencyMs ?? 0} ms`)
                    : t(`探测失败：${draftProbe.error || '无法连接'}`, `Failed: ${draftProbe.error || 'Unreachable'}`)}
                </span>
                <span className="font-mono-code text-[11px]">{draftProbe.url}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                disabled={!urlDraft.trim() || testingKey === 'draft'}
                onClick={() => void handleTest({ url: urlDraft.trim(), key: 'draft' })}
                className="hs-btn-surface flex h-8 items-center gap-1.5 px-3 text-[12px] disabled:opacity-45"
              >
                {testingKey === 'draft' ? <Loader2 size={12.5} className="animate-spin" /> : <Activity size={12.5} />}
                <span>{t('测试连通性', 'Test Connection')}</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving || !urlDraft.trim()}
                  onClick={() => void handleSave()}
                  className="hs-btn-primary flex h-8 items-center gap-1.5 px-3.5 text-[12px] disabled:opacity-45"
                >
                  {saving ? <Loader2 size={12.5} className="animate-spin" /> : <Check size={12.5} />}
                  <span>{t('保存', 'Save')}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {customRelays.length === 0 ? (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-dashed px-4 py-4"
            style={{ background: 'var(--bg-card-soft)', borderColor: 'var(--border-default)' }}
          >
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('尚未配置自建私有中继', 'No self-hosted relay servers configured')}
              </div>
              <p className="mt-0.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                {officialEnabled && officialRelays.length > 0
                  ? t('官方免费中继已可直接远程使用；如需完全私密独享带宽，可随时用一行命令或 SSH 部署自有中继。', 'Free official relays already work out of the box. Add your own server anytime for dedicated private bandwidth.')
                  : t('开源版支持随时部署你自己的轻量级零知识中继（单条 Docker 或 Node 命令），添加后会自动优先使用。', 'Deploy your own lightweight zero-knowledge relay with a single Docker or CLI command.')}
              </p>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {customRelays.map((r) => {
              const isOnline = r.connection === 'online'
              const isConnecting = r.connection === 'connecting'
              const isBroken = r.connection === 'error'
              return (
                <div
                  key={r.id}
                  className="flex flex-col justify-between gap-3 rounded-[14px] border p-4 transition"
                  style={{
                    background: 'var(--bg-surface)',
                    borderColor: isOnline ? 'var(--success)' : isBroken ? 'var(--danger-border)' : isConnecting ? 'var(--warning)' : 'var(--border-default)',
                    boxShadow: isOnline ? '0 0 0 1px var(--success)' : undefined,
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {r.name}
                        </span>
                        <span className="rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}>
                          {t('自建优先', 'Self-hosted')}
                        </span>
                        {r.region && (
                          <span className="rounded px-1.5 py-0.5 text-[10px]" style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
                            {r.region}
                          </span>
                        )}
                        {isOnline && (
                          <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ background: 'var(--success-tint)', color: 'var(--success)' }}>
                            {r.url === status?.relayUrl && customRelays.length > 1 ? t('已连接 · 最快', 'Connected · Fastest') : t('已连接', 'Connected')}
                          </span>
                        )}
                        {isConnecting && (
                          <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ background: 'var(--warning-tint)', color: 'var(--warning)' }}>
                            {t('连接中…', 'Connecting…')}
                          </span>
                        )}
                        {isBroken && (
                          <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ background: 'var(--danger-tint)', color: 'var(--danger)' }}>
                            {t('连接异常', 'Error')}
                          </span>
                        )}
                      </div>
                      <div className="font-mono-code mt-0.5 truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        {r.url}
                      </div>
                      {isBroken && r.error && (
                        <div className="mt-1.5 rounded-[7px] px-2 py-1 text-[11px]" style={{ background: 'var(--danger-tint)', color: 'var(--danger)' }}>
                          {r.error}
                        </div>
                      )}
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                        {r.hasAccessKey ? (
                          <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono-code text-[10.5px]" style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
                            <KeyRound size={10} />
                            {r.keyHint || '••••'}
                          </span>
                        ) : (
                          <span>{t('无访问密钥', 'Open key')}</span>
                        )}
                        {r.lastStatus === 'ok' && r.lastLatencyMs != null && (
                          <span className="tabular font-mono-code font-medium" style={{ color: 'var(--success)' }}>
                            · {r.lastLatencyMs} ms
                          </span>
                        )}
                        {r.lastStatus === 'error' && (
                          <span className="truncate" style={{ color: 'var(--danger)' }}>
                            · {r.lastError || t('探测异常', 'Probe failed')}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button type="button" onClick={() => openEditForm(r)} title={t('编辑', 'Edit')} className="hs-icon-btn !h-7 !w-7">
                        <Edit3 size={12.5} />
                      </button>
                      <button type="button" onClick={() => void handleDelete(r)} title={t('删除', 'Delete')} className="hs-icon-btn !h-7 !w-7 hover:text-[var(--danger)]">
                        <Trash2 size={12.5} />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t pt-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                    <button
                      type="button"
                      disabled={testingKey === r.id}
                      onClick={() => void handleTest({ id: r.id, key: r.id })}
                      className="hs-btn-ghost flex h-7 items-center gap-1 px-2 text-[11.5px]"
                    >
                      {testingKey === r.id ? <Loader2 size={11.5} className="animate-spin" /> : <Activity size={11.5} />}
                      <span>{t('测速', 'Ping')}</span>
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Self-Host Quick Reference Footer */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-[13px] border px-4 py-3"
        style={{ background: 'var(--bg-card-soft)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <Terminal size={15} style={{ color: 'var(--accent)' }} />
          <div className="min-w-0">
            <div className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('一行命令自建零知识开源中继', 'Self-Host a Zero-Knowledge Relay in 1 Command')}
            </div>
            <code className="font-mono-code mt-0.5 block truncate text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              {selfHostCmd}
            </code>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(selfHostCmd)
              onToast('success', t('已复制自建中继命令', 'Copied self-host relay command'))
            }}
            className="hs-btn-surface flex h-7.5 items-center gap-1 px-2.5 text-[11.5px]"
          >
            <Copy size={11.5} />
            <span>{t('复制命令', 'Copy')}</span>
          </button>
          <button type="button" onClick={onOpenLinuxWizard} className="hs-btn-surface flex h-7.5 items-center gap-1 px-2.5 text-[11.5px]">
            <Laptop size={11.5} />
            <span>{t('Docker / systemd 向导', 'Docker Wizard')}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
