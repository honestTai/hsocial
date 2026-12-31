import { useEffect } from 'react'
import { AlertTriangle, Check, MessageSquare, RefreshCw, Shield, X } from 'lucide-react'
import { useDesktopI18n } from '../../lib/i18n'
import type { PeerSyncConflictItem, PeerSyncMode, PeerSyncStatusSnapshot } from '../../types'
import { WikiSelect } from './WikiControls'
import { formatUpdatedShort } from './useWikiWorkspace'
import { BrandOrbitLoader } from '../../components/BrandOrbitLoader'

interface WikiSyncModalProps {
  open: boolean
  status: PeerSyncStatusSnapshot | null
  configuring: boolean
  syncingHostId: string | null
  onClose: () => void
  onUpdateSettings: (patch: {
    enabled?: boolean
    autoSync?: boolean
    syncWiki?: boolean
    syncMemory?: boolean
    peerModes?: Record<string, PeerSyncMode>
  }) => void
  onSyncNow: (hostId?: string) => void
  onOpenConflictPage: (conflictSlug: string) => void
  onAskAgentMergeConflict?: (item: PeerSyncConflictItem) => void
}

/**
 * Clean studio dialog for Device ↔ Device P2P Automatic Sync (Global Wiki + Global Agent Memory).
 */
export function WikiSyncModal({
  open,
  status,
  configuring,
  syncingHostId,
  onClose,
  onUpdateSettings,
  onSyncNow,
  onOpenConflictPage,
  onAskAgentMergeConflict,
}: WikiSyncModalProps) {
  const { isEn, t } = useDesktopI18n()

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, open])

  if (!open) return null

  const settings = status?.settings ?? {
    enabled: true,
    autoSync: true,
    syncWiki: true,
    syncMemory: true,
    peerModes: {},
  }
  const peers = status?.peers ?? []
  const conflicts = status?.recentConflicts ?? []
  const allSyncing = syncingHostId === '__all__' || Boolean(status?.syncing)

  const grantNote = (grant: string) => {
    if (grant === 'full') return t('完全权限（双向推送与拉取）', 'Full (bidirectional push & pull)')
    if (grant === 'confirm_writes') return t('标准协同（双向 Wiki + 记忆拉取收敛）', 'Confirm writes (Wiki + pull-converged memory)')
    return t('只读权限（仅拉取对方 Wiki）', 'Read-only (pull Wiki only)')
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--scrim)' }}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('多设备自动同步设置', 'Device-to-Device Auto Sync')}
    >
      <div
        className="flex max-h-[84vh] w-full max-w-[600px] flex-col overflow-hidden rounded-[12px] border"
        style={{ background: 'var(--bg-card)', borderColor: 'var(--border-default)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('设备间 P2P 自动同步', 'Device-to-Device P2P Sync')}
            </h3>
            <p className="mt-0.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              {t(
                '通过 Noise IK 端到端加密通道自动同步全局知识库与 Agent 长期记忆，防止多设备间记忆混乱或丢失。',
                'Automatically converges Global Wiki & Global Agent Memory over encrypted Noise IK links across paired devices.',
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={!settings.enabled || allSyncing}
              onClick={() => onSyncNow()}
              className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2.5 text-[11.5px] font-medium transition hover:opacity-90 disabled:opacity-45"
              style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
            >
              {allSyncing ? <BrandOrbitLoader size={14} tone="remote" /> : <RefreshCw size={12} className="shrink-0" />}
              <span>{t('立即全部同步', 'Sync all now')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-[7px] p-1.5 transition hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-tertiary)' }}
              aria-label={t('关闭', 'Close')}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5">
          {/* Core Toggles */}
          <div
            className="divide-y rounded-[9px] border"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
          >
            <label className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
              <div>
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t('启用跨设备 P2P 同步', 'Enable cross-device P2P sync')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t('允许当前设备与已配对的在线设备同步全局知识库与 Agent 长期记忆', 'Allow syncing Global Wiki & Global Agent Memory with paired online devices')}
                </div>
              </div>
              <input
                type="checkbox"
                disabled={configuring}
                checked={settings.enabled}
                onChange={(e) => onUpdateSettings({ enabled: e.target.checked })}
                className="h-4 w-4 shrink-0 accent-[var(--fill-ink)]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
              <div>
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t('变更与重连时自动同步', 'Auto-sync on edits & reconnect')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t('关闭后仍可随时点击「立即全部同步」手动触发', 'When off, you can still trigger manual sync anytime')}
                </div>
              </div>
              <input
                type="checkbox"
                disabled={configuring || !settings.enabled}
                checked={settings.autoSync}
                onChange={(e) => onUpdateSettings({ autoSync: e.target.checked })}
                className="h-4 w-4 shrink-0 accent-[var(--fill-ink)]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
              <div>
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t('同步全局共享知识库（~/.hsocial/wiki）', 'Sync Global Wiki (~/.hsocial/wiki)')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t('三方版本比对合并；多机同时改同一页时自动保留 #sync-conflict 副本，绝不静默覆盖', '3-way merge; concurrent edits preserve a #sync-conflict copy instead of overwriting')}
                </div>
              </div>
              <input
                type="checkbox"
                disabled={configuring || !settings.enabled}
                checked={settings.syncWiki}
                onChange={(e) => onUpdateSettings({ syncWiki: e.target.checked })}
                className="h-4 w-4 shrink-0 accent-[var(--fill-ink)]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
              <div>
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t('同步 Agent 全局记忆（MemoryStore）', 'Sync Global Agent Memory')}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t('仅同步全局长期偏好（不含设备私有项目记忆与任何密钥），带删除墓碑防已删记忆复活', 'Global preferences only (excludes device project memories & secrets) with delete tombstones')}
                </div>
              </div>
              <input
                type="checkbox"
                disabled={configuring || !settings.enabled}
                checked={settings.syncMemory}
                onChange={(e) => onUpdateSettings({ syncMemory: e.target.checked })}
                className="h-4 w-4 shrink-0 accent-[var(--fill-ink)]"
              />
            </label>
          </div>

          {/* Safety note */}
          <div
            className="flex items-start gap-2 rounded-[8px] border px-3 py-2 text-[11px]"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
          >
            <Shield size={13} className="mt-0.5 shrink-0" />
            <span>
              {t(
                '安全隔离：含敏感凭证/脱敏标记的词条与密钥文本不会离开本机；本地挂载的 Obsidian/项目目录不参与自动复制，仍可通过顶部设备下拉远程直连访问。',
                'Privacy boundary: redacted pages and detected secrets never leave this device; custom mounted folders & project vaults stay local and remain accessible via live peer RPC.',
              )}
            </span>
          </div>

          {/* Paired Peers Table */}
          <div>
            <div className="mb-2 flex items-center justify-between text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              <span>{t('已配对设备', 'Paired Devices')} ({peers.length})</span>
              {status?.lastSyncAt && (
                <span className="font-normal" style={{ color: 'var(--text-tertiary)' }}>
                  {t('最近同步：', 'Last sync: ')}
                  {formatUpdatedShort(status.lastSyncAt, isEn)}
                </span>
              )}
            </div>

            {peers.length === 0 ? (
              <div
                className="rounded-[9px] border border-dashed px-4 py-6 text-center text-[12px]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-tertiary)' }}
              >
                {t('尚未配对其他设备。在「设备互联」配对 Mac / Windows / Linux 服务器后即可自动同步。', 'No paired devices yet. Pair another Mac, Windows, or Linux host in Devices to enable sync.')}
              </div>
            ) : (
              <div className="divide-y rounded-[9px] border" style={{ borderColor: 'var(--border-subtle)' }}>
                {peers.map((peer) => {
                  const rowSyncing = syncingHostId === peer.hostId || peer.state === 'syncing'
                  const totalMoved = peer.wikiPulled + peer.wikiPushed + peer.memoryPulled + peer.memoryPushed
                  return (
                    <div key={peer.hostId} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{
                              background: peer.revoked
                                ? 'var(--danger)'
                                : peer.online
                                  ? 'var(--success, #16a34a)'
                                  : 'var(--border-strong)',
                            }}
                          />
                          <span className="truncate text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                            {peer.name}
                          </span>
                          <span className="text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                            {peer.revoked
                              ? t('已撤销', 'Revoked')
                              : peer.online
                                ? t('在线', 'Online')
                                : t('离线', 'Offline')}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                          {grantNote(peer.grant)}
                          {peer.lastSyncAt && ` · ${formatUpdatedShort(peer.lastSyncAt, isEn)}`}
                          {totalMoved > 0 &&
                            ` · Wiki ${peer.wikiPulled}↓/${peer.wikiPushed}↑ · Mem ${peer.memoryPulled}↓/${peer.memoryPushed}↑`}
                        </div>
                        {peer.lastError && (
                          <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--danger)' }}>
                            {peer.lastError}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <WikiSelect
                          size="sm"
                          value={peer.mode}
                          disabled={configuring || peer.revoked}
                          onChange={(e) =>
                            onUpdateSettings({
                              peerModes: {
                                ...settings.peerModes,
                                [peer.hostId]: e.target.value as PeerSyncMode,
                              },
                            })
                          }
                          aria-label={t(`设置 ${peer.name} 同步方式`, `Sync mode for ${peer.name}`)}
                          wrapperClassName="w-[88px]"
                        >
                          <option value="auto">{t('自动', 'Auto')}</option>
                          <option value="manual">{t('仅手动', 'Manual')}</option>
                          <option value="off">{t('关闭', 'Off')}</option>
                        </WikiSelect>

                        <button
                          type="button"
                          disabled={!settings.enabled || !peer.online || peer.revoked || peer.mode === 'off' || rowSyncing}
                          onClick={() => onSyncNow(peer.hostId)}
                          className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border px-2.5 text-[11.5px] font-medium transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card)', color: 'var(--text-primary)' }}
                        >
                          {rowSyncing ? (
                            <BrandOrbitLoader size={14} tone="remote" />
                          ) : peer.state === 'synced' ? (
                            <Check size={11} className="shrink-0" />
                          ) : (
                            <RefreshCw size={11} className="shrink-0" />
                          )}
                          <span>{t('同步', 'Sync')}</span>
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Conflict Copies (if any) */}
          {conflicts.length > 0 && (
            <div>
              <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: 'var(--danger)' }}>
                <AlertTriangle size={12.5} />
                <span>{t('保留的同步冲突副本', 'Preserved Sync Conflict Copies')} ({conflicts.length})</span>
              </div>
              <div className="space-y-1.5">
                {conflicts.map((item) => (
                  <div
                    key={`${item.conflictSlug}:${item.at}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3 py-2 text-[11.5px]"
                    style={{ borderColor: 'var(--border-default)', background: 'var(--bg-card-soft)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-mono-code truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                        {item.conflictSlug}.md
                      </div>
                      <div className="text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        {t('原词条：', 'Primary: ')}
                        {item.slug} · {item.peerName} · {formatUpdatedShort(item.at, isEn)}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          onOpenConflictPage(item.conflictSlug)
                          onClose()
                        }}
                        className="inline-flex h-[26px] shrink-0 items-center whitespace-nowrap rounded-[6px] border px-2 text-[11px] hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                      >
                        {t('查看副本', 'Open')}
                      </button>
                      {onAskAgentMergeConflict && (
                        <button
                          type="button"
                          onClick={() => {
                            onAskAgentMergeConflict(item)
                            onClose()
                          }}
                          className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] px-2 text-[11px] font-medium hover:opacity-90"
                          style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
                        >
                          <MessageSquare size={11} className="shrink-0" />
                          <span>{t('让 Agent 合并', 'Ask Agent to merge')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
