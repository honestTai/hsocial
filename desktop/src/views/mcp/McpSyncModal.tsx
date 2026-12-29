import { Check, ExternalLink, Laptop, Loader2, ShieldCheck, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { OsGlyph } from '../../components/OsGlyph'
import { useDesktopI18n } from '../../lib/i18n'
import type { McpInstanceView, McpSyncPeerResult } from '../../types'

export type { McpSyncPeerResult }

export interface McpSyncTargetHost {
  hostId: string
  name: string
  platform: string
  headless: boolean
  transport?: string | null
}

interface McpSyncModalProps {
  open: boolean
  item: McpInstanceView | null
  sourceHostName: string
  targets: McpSyncTargetHost[]
  syncing: boolean
  oauthBusyHostId?: string | null
  results: McpSyncPeerResult[] | null
  onClose: () => void
  onSync: (opts: { targetHostIds: string[]; includePolicy: boolean; includeDisabledTools: boolean }) => Promise<void>
  onStartRemoteOAuth?: (targetHostId: string, targetInstanceId: string) => Promise<void>
  onSwitchToHost?: (targetHostId: string, targetInstanceId?: string | null) => void
}

export function McpSyncModal({
  open,
  item,
  sourceHostName,
  targets,
  syncing,
  oauthBusyHostId = null,
  results,
  onClose,
  onSync,
  onStartRemoteOAuth,
  onSwitchToHost,
}: McpSyncModalProps) {
  const { t } = useDesktopI18n()
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [includePolicy, setIncludePolicy] = useState(true)
  const [includeDisabledTools, setIncludeDisabledTools] = useState(true)

  useEffect(() => {
    if (!open) return
    setSelectedIds(targets.map((h) => h.hostId))
    setIncludePolicy(true)
    setIncludeDisabledTools(true)
  }, [open, item?.id, targets])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [onClose, open])

  if (!open || !item) return null

  const toggleTarget = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const resultMap = new Map((results || []).map((r) => [r.hostId, r]))

  const statusText = (r: McpSyncPeerResult): { label: string; color: string } => {
    switch (r.status) {
      case 'synced':
        return { label: t('已同步', 'Synced'), color: 'var(--success)' }
      case 'updated':
        return { label: t('已更新策略', 'Updated'), color: 'var(--success)' }
      case 'already_exists':
        return { label: t('目标已存在', 'Already exists'), color: 'var(--text-secondary)' }
      case 'needs_auth':
        return { label: t('已同步 · 待 OAuth 授权', 'Synced · Needs OAuth'), color: 'var(--warning)' }
      case 'needs_config':
        return {
          label: r.missingKeys?.length
            ? t(`已同步 · 待填 ${r.missingKeys.length} 项密钥`, `Synced · ${r.missingKeys.length} key(s) needed`)
            : t('已同步 · 待填密钥', 'Synced · Needs keys'),
          color: 'var(--warning)',
        }
      case 'unsupported':
        return { label: r.error || t('暂不支持同步', 'Unsupported'), color: 'var(--text-tertiary)' }
      default:
        return { label: r.error || t('同步失败', 'Sync failed'), color: 'var(--danger)' }
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--scrim)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t(`同步 ${item.name} 到其他设备`, `Sync ${item.name} to devices`)}
        className="w-full max-w-[500px] overflow-hidden rounded-[16px] border"
        style={{
          background: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-modal)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b px-5 py-4" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="min-w-0">
            <h4 className="truncate text-[15.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t(`同步「${item.name}」到其他设备`, `Sync "${item.name}" to other devices`)}
            </h4>
            <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
              {t(`来源设备：${sourceHostName}`, `Source: ${sourceHostName}`)}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label={t('关闭', 'Close')} className="hs-icon-btn !h-7.5 !w-7.5">
            <X size={14.5} />
          </button>
        </div>

        <div className="space-y-4 p-5 text-[12.5px]">
          <div
            className="flex items-start gap-2 rounded-[10px] border px-3.5 py-2.5 text-[11.5px] leading-relaxed"
            style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
          >
            <ShieldCheck size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
            <span>
              {t(
                '仅同步服务定义与策略，绝不跨设备传输 API Key、Bearer Token 或 OAuth 令牌。同步后可直接在下方为目标设备代办 OAuth 授权。',
                'Only syncs the server definition and policy. API keys and OAuth tokens never leave a device; you can authorize OAuth for target devices right below.',
              )}
            </span>
          </div>

          {targets.length === 0 ? (
            <div
              className="flex flex-col items-center rounded-[11px] border px-4 py-8 text-center"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)', color: 'var(--text-tertiary)' }}
            >
              <Laptop size={18} />
              <div className="mt-2 font-medium" style={{ color: 'var(--text-primary)' }}>
                {t('当前没有其他在线的配对设备', 'No other paired devices are online')}
              </div>
              <p className="mt-1 text-[11.5px]">
                {t('在「设备」页配对并上线 Mac、Windows 或 Linux 服务器后即可跨机同步 MCP。', 'Pair another computer or Linux node to sync MCP servers across devices.')}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t('选择目标设备', 'Target devices')}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds((prev) =>
                      prev.length === targets.length ? [] : targets.map((h) => h.hostId),
                    )
                  }
                  className="text-[11.5px] transition hover:underline"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  {selectedIds.length === targets.length ? t('取消全选', 'Deselect all') : t('全选在线设备', 'Select all')}
                </button>
              </div>

              <div
                className="divide-y overflow-hidden rounded-[11px] border"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}
              >
                {targets.map((target) => {
                  const checked = selectedIds.includes(target.hostId)
                  const rec = resultMap.get(target.hostId)
                  const st = rec ? statusText(rec) : null
                  const isAuthBusy = oauthBusyHostId === target.hostId

                  return (
                    <div
                      key={target.hostId}
                      className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={syncing}
                          onChange={() => toggleTarget(target.hostId)}
                          className="h-3.5 w-3.5 rounded accent-[var(--fill-ink)]"
                        />
                        <OsGlyph size={14} platform={target.platform} headless={target.headless} />
                        <div className="min-w-0">
                          <div className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                            {target.name}
                          </div>
                          <div className="truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                            {target.headless ? t('无头服务器', 'Headless node') : target.platform}
                            {target.transport ? ` · ${target.transport.toUpperCase()}` : ''}
                          </div>
                        </div>
                      </label>

                      {rec && st && (
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="inline-flex items-center gap-1 text-[11.5px] font-medium" style={{ color: st.color }}>
                            {rec.ok && rec.status !== 'needs_auth' && rec.status !== 'needs_config' && <Check size={12} />}
                            <span>{st.label}</span>
                          </span>

                          {rec.status === 'needs_auth' && rec.canRemoteOAuth && rec.targetInstanceId && onStartRemoteOAuth && (
                            <button
                              type="button"
                              disabled={isAuthBusy}
                              onClick={() => void onStartRemoteOAuth(target.hostId, rec.targetInstanceId!)}
                              className="hs-btn-primary inline-flex h-6.5 items-center gap-1 !px-2.5 text-[11px]"
                            >
                              {isAuthBusy ? <Loader2 size={11} className="animate-spin" /> : <ExternalLink size={10.5} />}
                              <span>{t('代办授权', 'Authorize')}</span>
                            </button>
                          )}

                          {rec.ok && onSwitchToHost && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose()
                                onSwitchToHost(target.hostId, rec.targetInstanceId)
                              }}
                              className="text-[11px] font-medium underline"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {t('去查看', 'Open')}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={includePolicy}
                    disabled={syncing}
                    onChange={(e) => setIncludePolicy(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-[var(--fill-ink)]"
                  />
                  <span>{t('同步隔离策略与智能体范围', 'Sync isolation & agent scope')}</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={includeDisabledTools}
                    disabled={syncing}
                    onChange={(e) => setIncludeDisabledTools(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-[var(--fill-ink)]"
                  />
                  <span>{t('同步已关闭的工具开关', 'Sync disabled tools')}</span>
                </label>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="hs-btn-ghost !h-8.5 !px-3.5 text-[12.5px]">
              {results ? t('完成', 'Done') : t('取消', 'Cancel')}
            </button>
            {targets.length > 0 && (
              <button
                type="button"
                disabled={syncing || selectedIds.length === 0}
                onClick={() =>
                  void onSync({
                    targetHostIds: selectedIds,
                    includePolicy,
                    includeDisabledTools,
                  })
                }
                className="hs-btn-primary flex items-center gap-1.5 !h-8.5 !px-4 text-[12.5px]"
              >
                {syncing && <Loader2 size={12.5} className="animate-spin" />}
                <span>
                  {results
                    ? t('重新同步', 'Sync Again')
                    : t(`同步到 ${selectedIds.length} 台设备`, `Sync to ${selectedIds.length} device(s)`)}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
