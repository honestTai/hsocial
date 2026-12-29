import {
  ArrowDownToLine,
  ArrowUp,
  Check,
  Inbox as InboxIcon,
  PauseCircle,
  Play,
  RefreshCw,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { workspaceRpc } from '../lib/execution'
import { useDesktopI18n } from '../lib/i18n'
import {
  downloadFile,
  getInboxFileStatus,
  getPendingInboxCount,
  inboxChanged,
  isAttachmentInboxFile,
  listInbox,
  transferSize,
  uploadFile,
  useInboxFileStatus,
  useInboxPending,
  useTransferReceipts,
  useTransfers,
  type Inbox,
  type InboxFile,
} from '../lib/transfers'
import type { RemotePeerSummary } from '../types'
import type { PreviewFileMeta } from './FilePreviewPane'
import { OsGlyph, peerTransportLabel } from './OsGlyph'
import { TransferFileIcon, TransferGlyph } from './TransferGlyph'

const MAX_SPOOL_BYTES = 512 * 1024 * 1024

function formatSpoolUsage(bytes: number): string {
  if (bytes <= 0) return '0'
  const mib = bytes / (1024 * 1024)
  if (mib < 0.1) return '0.1'
  return mib >= 100 ? String(Math.round(mib)) : mib.toFixed(1)
}

function formatRelativeFileTime(iso: string | undefined, isEn: boolean): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMin = Math.floor(diffMs / 60_000)
  if (diffMin < 1) return isEn ? 'Just now' : '刚刚'
  if (diffMin < 60) return isEn ? `${diffMin}m ago` : `${diffMin} 分钟前`
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const diffDays = Math.round((startOfToday - startOfDate) / 86_400_000)
  if (diffDays === 0) {
    const hh = String(date.getHours()).padStart(2, '0')
    const mm = String(date.getMinutes()).padStart(2, '0')
    return isEn ? `Today ${hh}:${mm}` : `今天 ${hh}:${mm}`
  }
  if (diffDays === 1) return isEn ? 'Yesterday' : '昨天'
  if (diffDays > 1 && diffDays < 7) return isEn ? `${diffDays}d ago` : `${diffDays} 天前`
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function formatReceiptTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return `${hh}:${mm}`
  }
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${hh}:${mm}`
}

function InboxModalRow({
  host,
  file,
  online,
  writable,
  confirmId,
  onConfirm,
  onRemove,
  onError,
  onAttachToChat,
  onClose,
}: {
  host: string
  file: InboxFile
  online: boolean
  writable: boolean
  confirmId: string
  onConfirm: (id: string) => void
  onRemove: (file: InboxFile) => void
  onError: (msg: string) => void
  onAttachToChat?: (file: { name: string; hostId: string; id: string }) => void
  onClose: () => void
}) {
  const { isEn, t } = useDesktopI18n()
  const delivery = useInboxFileStatus(host, file)
  const pct = Math.round((delivery.progress ?? 0) * 100)
  const verifiedTime = delivery.receipt ? formatReceiptTime(delivery.receipt.verifiedAt) : ''
  const relativeTime = formatRelativeFileTime(file.createdAt, isEn)

  const badge = (() => {
    switch (delivery.status) {
      case 'verified':
        return (
          <span
            title={
              verifiedTime
                ? t(`已另存到本机并通过 SHA-256 校验 · ${verifiedTime}`, `Saved locally & SHA-256 verified · ${verifiedTime}`)
                : t('已另存到本机并通过 SHA-256 校验', 'Saved locally & SHA-256 verified')
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
          >
            <Check size={10.5} strokeWidth={2.5} />
            <span>{t('已保存 · 已校验', 'Saved · Verified')}</span>
          </span>
        )
      case 'downloading':
        return (
          <span
            className="tabular inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            <span>{t(`下载中 ${pct}%`, `Downloading ${pct}%`)}</span>
          </span>
        )
      case 'paused':
        return (
          <span
            className="tabular inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
          >
            <PauseCircle size={10.5} />
            <span>{t(`断点暂停 · ${pct}%`, `Paused · ${pct}%`)}</span>
          </span>
        )
      case 'pending':
        return (
          <span
            title={t('跨设备收到的互传文件，点击右侧「保存」另存到指定目录', 'Incoming transfer file — click Save to store locally')}
            className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            {t('待保存', 'To save')}
          </span>
        )
      case 'attachment':
        return (
          <span
            title={t('对话或助理任务附带的文件，不计入收件箱提醒', 'Attached in chat or assistant task — excluded from inbox alerts')}
            className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
          >
            {t('聊天附件', 'Chat file')}
          </span>
        )
      case 'uploaded':
        return (
          <span
            className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
          >
            {t('我发送的', 'Sent')}
          </span>
        )
    }
  })()

  const sourceMeta = (() => {
    if (!file.sender) return ''
    if (delivery.status === 'uploaded' || file.sender === '本机') return file.sender
    return isEn ? `from ${file.sender}` : `来自 ${file.sender}`
  })()

  const subtitleParts = [
    transferSize(file.size),
    sourceMeta,
    delivery.status === 'paused' && delivery.downloadedBytes != null
      ? t(`已接收 ${transferSize(delivery.downloadedBytes)}`, `Received ${transferSize(delivery.downloadedBytes)}`)
      : relativeTime,
  ].filter(Boolean)

  const actionPillClass =
    'inline-flex h-[28px] items-center justify-center gap-1 rounded-[8px] border px-2.5 text-[12px] font-medium transition hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] disabled:opacity-45'
  const iconSquareClass =
    'inline-flex h-[28px] w-[28px] items-center justify-center rounded-[8px] border transition hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] disabled:opacity-45'

  return (
    <div className="group flex flex-col gap-2 py-3 transition">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <TransferFileIcon name={file.name} mime={file.mime} size="md" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span
                className="truncate text-[13px] font-semibold leading-snug"
                style={{ color: 'var(--text-primary)' }}
                title={file.name}
              >
                {file.name}
              </span>
              {badge}
            </div>
            <div className="mt-0.5 truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              {subtitleParts.join(' · ')}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {delivery.status === 'pending' && (
            <button
              type="button"
              disabled={!online}
              onClick={() =>
                void downloadFile(host, file).catch((err) =>
                  onError(err instanceof Error ? err.message : String(err)),
                )
              }
              title={t(`另存到本机 ${file.name}`, `Save ${file.name} locally`)}
              className={actionPillClass}
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              {t('保存', 'Save')}
            </button>
          )}

          {delivery.status === 'paused' && (
            <>
              <button
                type="button"
                disabled={!online}
                onClick={() => {
                  if (delivery.retry) delivery.retry()
                  else void downloadFile(host, file).catch((err) => onError(err instanceof Error ? err.message : String(err)))
                }}
                title={t(`从 ${pct}% 断点续传`, `Resume from ${pct}%`)}
                className={actionPillClass}
                style={{
                  background: 'var(--fox-soft)',
                  borderColor: 'var(--fox-border)',
                  color: 'var(--fox-ink)',
                }}
              >
                <Play size={11} />
                <span>{t('续传', 'Resume')}</span>
              </button>
              <button
                type="button"
                onClick={() => delivery.cancel?.()}
                title={t('放弃断点', 'Discard paused download')}
                className={iconSquareClass}
                style={{
                  background: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                <X size={13} />
              </button>
            </>
          )}

          {delivery.status === 'downloading' && (
            <button
              type="button"
              onClick={() => delivery.cancel?.()}
              title={t('取消下载', 'Cancel download')}
              className={iconSquareClass}
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--danger)',
              }}
            >
              <X size={13} />
            </button>
          )}

          {onAttachToChat && (
            <button
              type="button"
              onClick={() => {
                onAttachToChat({ name: file.name, hostId: host, id: file.id })
                onClose()
              }}
              title={t('在当前对话中引用该文件', 'Reference in current chat')}
              className={actionPillClass}
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              {t('引用', 'Use')}
            </button>
          )}

          {delivery.status !== 'pending' && delivery.status !== 'downloading' && delivery.status !== 'paused' && (
            <button
              type="button"
              disabled={!online}
              onClick={() =>
                void downloadFile(host, file).catch((err) =>
                  onError(err instanceof Error ? err.message : String(err)),
                )
              }
              title={
                delivery.status === 'verified'
                  ? t(`重新另存 ${file.name}`, `Save ${file.name} again`)
                  : t(`另存到本机 ${file.name}`, `Save ${file.name}`)
              }
              className={iconSquareClass}
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              <ArrowDownToLine size={13.5} />
            </button>
          )}

          {writable && file.canRemove && (
            confirmId === file.id ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onRemove(file)}
                  title={t('确认删除', 'Confirm delete')}
                  className={iconSquareClass}
                  style={{
                    background: 'var(--danger-soft)',
                    borderColor: 'var(--danger-border)',
                    color: 'var(--danger)',
                  }}
                >
                  <Check size={13.5} />
                </button>
                <button
                  type="button"
                  onClick={() => onConfirm('')}
                  title={t('取消', 'Cancel')}
                  className={iconSquareClass}
                  style={{
                    background: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onConfirm(file.id)}
                title={t('删除', 'Delete')}
                className={`${iconSquareClass} hover:!text-[var(--danger)]`}
                style={{
                  background: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-secondary)',
                }}
              >
                <Trash2 size={13.5} />
              </button>
            )
          )}
        </div>
      </div>

      {(delivery.status === 'downloading' || delivery.status === 'paused') && (
        <div className="ml-[46px] h-1 overflow-hidden rounded-full" style={{ background: 'var(--bg-subtle)' }}>
          <div
            className="h-full rounded-full transition-all"
            style={{
              width: `${Math.max(4, pct)}%`,
              background:
                delivery.status === 'paused'
                  ? 'var(--fox)'
                  : 'linear-gradient(90deg, var(--accent), var(--fox))',
            }}
          />
        </div>
      )}
      {delivery.status === 'paused' && delivery.error && (
        <div className="ml-[46px] truncate text-[11px]" style={{ color: 'var(--fox-ink)' }}>
          {delivery.error}
        </div>
      )}
    </div>
  )
}

interface TransferModalProps {
  open: boolean
  initialHost: string
  peers: RemotePeerSummary[]
  localPlatform?: string
  onClose: () => void
  onAttachToChat?: (file: { name: string; hostId: string; id: string }) => void
}

export function TransferModal({
  open,
  initialHost,
  peers,
  onClose,
  onAttachToChat,
}: TransferModalProps) {
  const { isEn, t } = useDesktopI18n()
  const [host, setHost] = useState(initialHost || 'local')
  const [recipient, setRecipient] = useState('')
  const [tab, setTab] = useState<'inbox' | 'attachments' | 'shared'>('inbox')
  const [inbox, setInbox] = useState<Inbox>()
  const [localRecipients, setLocalRecipients] = useState<NonNullable<Inbox['recipients']>>([])
  const [exports, setExports] = useState<PreviewFileMeta[]>([])
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [revision, setRevision] = useState(0)
  const jobs = useTransfers()
  useTransferReceipts()
  useInboxPending()
  const inputRef = useRef<HTMLInputElement>(null)
  const dragDepthRef = useRef(0)

  const visiblePeers = peers.filter((p) => !p.revoked)
  const local = host === 'local'
  const peer = visiblePeers.find((p) => p.hostId === host)
  const online = local || Boolean(peer?.online)
  const writable = online && (local || Boolean(peer && peer.grant !== 'readonly'))
  const lastDone = jobs.find((task) => task.hostId === host && task.state === 'done')?.id

  useEffect(() => {
    if (open && initialHost) {
      setHost(initialHost)
      setRecipient('')
      setTab('inbox')
      setError('')
    }
  }, [open, initialHost])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const reload = useCallback(() => setRevision((n) => n + 1), [])

  useEffect(() => {
    if (!open || !local) return
    window.addEventListener(inboxChanged, reload)
    return () => window.removeEventListener(inboxChanged, reload)
  }, [open, local, reload])

  // Keep paired phones listed in the left sidebar even while browsing a remote peer.
  useEffect(() => {
    if (!open || local) return
    let active = true
    void listInbox('local')
      .then((r) => {
        if (active && r.recipients) setLocalRecipients(r.recipients)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [open, local])

  useEffect(() => {
    if (!open || !online) return
    let active = true
    const refresh = () => {
      void listInbox(host)
        .then((r) => {
          if (!active) return
          setInbox(r)
          if (host === 'local' && r.recipients) setLocalRecipients(r.recipients)
          setError('')
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : String(err))
        })
    }
    refresh()
    const timer = window.setInterval(() => {
      if (!document.hidden) refresh()
    }, 8000)
    if (!local) {
      void workspaceRpc<{ files: PreviewFileMeta[] }>(host, 'files.list', { forceRefresh: true })
        .then((r) => {
          if (active) setExports(r.files)
        })
        .catch(() => {
          if (active) setExports([])
        })
    } else {
      setExports([])
    }
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [open, host, online, local, revision, lastDone])

  if (!open) return null

  async function handleFiles(files: File[]) {
    if (!writable || files.length === 0) return
    setError('')
    try {
      for (const file of files) {
        await uploadFile(host, file, local && recipient ? recipient : undefined, undefined, 'inbox')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function removeFile(file: InboxFile) {
    try {
      await workspaceRpc(host, 'transfers.remove', { id: file.id, confirmed: true })
      setConfirm('')
      reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const activeHostJobs = jobs.filter((job) => job.hostId === host && (job.state === 'running' || job.state === 'failed'))
  const localPendingCount = getPendingInboxCount('local')
  const allInboxFiles = inbox?.files ?? []
  const inboxFiles = allInboxFiles.filter((file) => !isAttachmentInboxFile(file))
  const attachmentFiles = allInboxFiles.filter(isAttachmentInboxFile)
  const spoolUsedBytes = allInboxFiles.reduce((sum, f) => sum + (f.size || 0), 0)
  const spoolPct = Math.min(100, (spoolUsedBytes / MAX_SPOOL_BYTES) * 100)
  const inboxStatusCounts = inboxFiles.reduce(
    (acc, file) => {
      const st = getInboxFileStatus(host, file).status
      if (st === 'pending' || st === 'paused') acc.pending += 1
      else if (st === 'verified') acc.verified += 1
      return acc
    },
    { pending: 0, verified: 0 },
  )

  const phones = local ? (inbox?.recipients ?? localRecipients) : localRecipients
  const selectedPhone = local && recipient ? phones.find((r) => r.deviceId === recipient) : undefined
  const activeTargetLabel = local
    ? selectedPhone
      ? selectedPhone.name
      : t('本机收件箱', 'Local Inbox')
    : peer?.name || t('远端设备', 'Remote device')

  const headerSubtitle = !online
    ? t('目标设备当前离线，上线后可继续传输', 'Target device is offline')
    : !writable
      ? t('只读授权 · 仅支持下载保存到本机', 'Read-only access · Download & save only')
      : selectedPhone
        ? t('直投至该手机收件箱 · 端到端加密 · 单文件上限 64 MiB', 'Direct to phone inbox · E2E encrypted · 64 MiB max')
        : t('端到端加密 · 单文件上限 64 MiB', 'E2E encrypted · 64 MiB max per file')

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
      style={{ background: 'rgba(0, 0, 0, 0.32)', backdropFilter: 'blur(6px)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('跨设备文件互传', 'Cross-device File Transfer')}
        onClick={(e) => e.stopPropagation()}
        className="flex h-[min(600px,84vh)] w-full max-w-[860px] flex-col overflow-hidden rounded-[16px] border md:flex-row"
        style={{
          background: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        {/* Left Sidebar: Devices & Spool Quota */}
        <aside
          className="flex w-full shrink-0 flex-col border-b md:w-[228px] md:border-r md:border-b-0"
          style={{
            background: 'var(--bg-card-soft)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {/* Brand Lockup */}
          <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border"
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
                boxShadow: 'var(--shadow-card)',
              }}
            >
              <TransferGlyph size={17} />
            </span>
            <div className="min-w-0">
              <div className="truncate text-[13.5px] font-semibold leading-tight" style={{ color: 'var(--text-primary)' }}>
                {t('跨设备文件互传', 'File Transfer')}
              </div>
              <div className="truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                hsocial
              </div>
            </div>
          </div>

          {/* Device Navigation */}
          <div className="flex-1 overflow-y-auto px-2.5 py-1.5">
            <div className="px-2 pb-1.5 text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
              {t('设备', 'Devices')}
            </div>
            <button
              type="button"
              onClick={() => {
                setHost('local')
                setRecipient('')
                if (tab === 'shared') setTab('inbox')
                setError('')
              }}
              className="flex w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-left transition"
              style={
                local && !recipient
                  ? {
                      background: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      boxShadow: 'var(--shadow-card)',
                    }
                  : { color: 'var(--text-secondary)' }
              }
            >
              <span className="flex min-w-0 items-center gap-2">
                <InboxIcon size={15} className="shrink-0" style={{ color: local && !recipient ? 'var(--text-primary)' : 'var(--icon-default)' }} />
                <span className="truncate text-[13px] font-medium">{t('本机收件箱', 'Local Inbox')}</span>
              </span>
              {localPendingCount > 0 && (
                <span
                  className="tabular inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1.5 text-[10.5px] font-semibold leading-none"
                  style={{ background: 'var(--fox)', color: 'var(--on-fox-solid)' }}
                >
                  {localPendingCount}
                </span>
              )}
            </button>

            {(phones.length > 0 || visiblePeers.length > 0) && (
              <>
                <div className="mt-4 px-2 pb-1.5 text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                  {t('已配对设备', 'Paired Devices')}
                </div>
                <div className="space-y-0.5">
                  {phones.map((phone) => {
                    const active = local && recipient === phone.deviceId
                    return (
                      <button
                        key={phone.deviceId}
                        type="button"
                        onClick={() => {
                          setHost('local')
                          setRecipient(phone.deviceId)
                          if (tab === 'shared') setTab('inbox')
                          setError('')
                        }}
                        className="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition hover:bg-[var(--bg-hover)]"
                        style={
                          active
                            ? {
                                background: 'var(--bg-surface)',
                                color: 'var(--text-primary)',
                                boxShadow: 'var(--shadow-card)',
                              }
                            : { color: 'var(--text-secondary)' }
                        }
                      >
                        <Smartphone
                          size={14.5}
                          className="shrink-0"
                          style={{ color: active ? 'var(--fox)' : 'var(--icon-default)' }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                            {phone.name}
                          </div>
                          <div className="truncate text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                            {t('手机直投', 'Direct to phone')}
                          </div>
                        </div>
                      </button>
                    )
                  })}

                  {visiblePeers.map((p) => {
                    const active = host === p.hostId
                    const peerPending = getPendingInboxCount(p.hostId)
                    return (
                      <button
                        key={p.hostId}
                        type="button"
                        onClick={() => {
                          setHost(p.hostId)
                          setRecipient('')
                          setTab('inbox')
                          setError('')
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-left transition hover:bg-[var(--bg-hover)]"
                        style={
                          active
                            ? {
                                background: 'var(--bg-surface)',
                                color: 'var(--text-primary)',
                                boxShadow: 'var(--shadow-card)',
                              }
                            : { color: 'var(--text-secondary)' }
                        }
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <OsGlyph platform={p.platform} headless={p.headless} size={14.5} />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                              {p.name}
                            </div>
                            <div className="flex items-center gap-1.5 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ background: p.online ? 'var(--success)' : 'var(--text-disabled)' }}
                              />
                              <span className="truncate">
                                {p.online
                                  ? peerTransportLabel(p, isEn)
                                  : t('离线', 'Offline')}
                              </span>
                            </div>
                          </div>
                        </div>
                        {peerPending > 0 && (
                          <span
                            className="tabular inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1.5 text-[10.5px] font-semibold leading-none"
                            style={{ background: 'var(--fox)', color: 'var(--on-fox-solid)' }}
                          >
                            {peerPending}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </>
            )}
          </div>

          {/* Bottom Storage Quota Meter */}
          <div className="border-t px-4 py-3" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
              <span>{t('暂存空间', 'Spool')}</span>
              <span className="tabular font-mono-code">
                {formatSpoolUsage(spoolUsedBytes)} / 512 MiB
              </span>
            </div>
            <div className="mt-1.5 h-[4px] w-full overflow-hidden rounded-full" style={{ background: 'var(--bg-subtle)' }}>
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${spoolUsedBytes > 0 ? Math.max(3, spoolPct) : 0}%`,
                  background: spoolPct > 90 ? 'var(--danger)' : spoolPct > 75 ? 'var(--fox)' : 'var(--accent)',
                }}
              />
            </div>
          </div>
        </aside>

        {/* Right Main Pane: Header, Tabs, Files & Docked Live Transfer Bar */}
        <section
          className="relative flex min-h-0 min-w-0 flex-1 flex-col"
          style={{ background: 'var(--bg-surface)' }}
          onDragEnter={(e) => {
            if (!writable) return
            e.preventDefault()
            dragDepthRef.current += 1
            setDragOver(true)
          }}
          onDragOver={(e) => {
            if (!writable) return
            e.preventDefault()
          }}
          onDragLeave={() => {
            dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
            if (dragDepthRef.current === 0) setDragOver(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            dragDepthRef.current = 0
            setDragOver(false)
            if (writable) void handleFiles(Array.from(e.dataTransfer.files))
          }}
        >
          <input
            ref={inputRef}
            type="file"
            hidden
            multiple
            onChange={(e) => {
              void handleFiles(Array.from(e.target.files ?? []))
              e.target.value = ''
            }}
          />

          {/* Main Header */}
          <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-3.5">
            <div className="min-w-0">
              <h2 className="truncate text-[18px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
                {selectedPhone ? t(`发送给 ${selectedPhone.name}`, `Send to ${selectedPhone.name}`) : activeTargetLabel}
              </h2>
              <p className="mt-0.5 truncate text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                {headerSubtitle}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={!writable}
                onClick={() => inputRef.current?.click()}
                title={
                  !online
                    ? t('目标设备当前离线', 'Target device is offline')
                    : !writable
                      ? t('只读授权，仅可下载', 'Read-only access')
                      : t(`发送文件到「${activeTargetLabel}」（也支持直接拖入窗口）`, `Send files to "${activeTargetLabel}" (or drop anywhere here)`)
                }
                className="inline-flex h-[32px] items-center gap-1.5 rounded-[9px] px-3.5 text-[12.5px] font-medium transition hover:opacity-90 disabled:opacity-45"
                style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
              >
                <ArrowUp size={13.5} strokeWidth={2.2} />
                <span>{t('发送文件', 'Send files')}</span>
              </button>
              <button
                type="button"
                onClick={reload}
                title={t('刷新列表', 'Refresh')}
                className="inline-flex h-[32px] w-[32px] items-center justify-center rounded-[9px] border transition hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
              >
                <RefreshCw size={14} />
              </button>
              <button
                type="button"
                onClick={onClose}
                title={t('关闭 (Esc)', 'Close (Esc)')}
                className="inline-flex h-[32px] w-[32px] items-center justify-center rounded-[9px] border transition hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
              >
                <X size={15} />
              </button>
            </div>
          </div>

          {/* Segmented Tabs & Status Summary */}
          <div className="flex items-center justify-between gap-3 border-b px-6 pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="hs-seg">
              <button
                type="button"
                onClick={() => setTab('inbox')}
                className={`hs-seg-btn !h-[26px] !px-3 !text-[12px] ${tab === 'inbox' ? 'hs-seg-btn-active' : ''}`}
              >
                {t('收件箱', 'Inbox')} <span className="tabular ml-0.5 opacity-75">{inboxFiles.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('attachments')}
                className={`hs-seg-btn !h-[26px] !px-3 !text-[12px] ${tab === 'attachments' ? 'hs-seg-btn-active' : ''}`}
              >
                {t('聊天附件', 'Chat files')} <span className="tabular ml-0.5 opacity-75">{attachmentFiles.length}</span>
              </button>
              {!local && (
                <button
                  type="button"
                  onClick={() => setTab('shared')}
                  className={`hs-seg-btn !h-[26px] !px-3 !text-[12px] ${tab === 'shared' ? 'hs-seg-btn-active' : ''}`}
                >
                  {t('共享原件', 'Shared')} <span className="tabular ml-0.5 opacity-75">{exports.length}</span>
                </button>
              )}
            </div>

            <span className="tabular truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              {tab === 'inbox'
                ? [
                    inboxStatusCounts.pending > 0 ? t(`${inboxStatusCounts.pending} 待保存`, `${inboxStatusCounts.pending} to save`) : '',
                    inboxStatusCounts.verified > 0 ? t(`${inboxStatusCounts.verified} 已保存`, `${inboxStatusCounts.verified} saved`) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : tab === 'attachments'
                  ? t('不计入互传提醒', 'Excluded from alerts')
                  : t('共享导出原件', 'Shared originals')}
            </span>
          </div>

          {error && (
            <div
              className="mx-6 mt-3 rounded-[9px] px-3 py-2 text-[12px]"
              style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
            >
              {error}
            </div>
          )}

          {/* File List */}
          <div className="min-h-0 flex-1 overflow-y-auto px-6">
            {tab === 'inbox' || tab === 'attachments' ? (
              (tab === 'inbox' ? inboxFiles : attachmentFiles).length > 0 ? (
                <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  {(tab === 'inbox' ? inboxFiles : attachmentFiles).map((file) => (
                    <InboxModalRow
                      key={file.id}
                      host={host}
                      file={file}
                      online={online}
                      writable={writable}
                      confirmId={confirm}
                      onConfirm={setConfirm}
                      onRemove={(f) => void removeFile(f)}
                      onError={setError}
                      onAttachToChat={onAttachToChat}
                      onClose={onClose}
                    />
                  ))}
                </div>
              ) : (
                <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-2 text-center">
                  <span
                    className="flex h-11 w-11 items-center justify-center rounded-[12px]"
                    style={{ background: 'var(--bg-card-soft)', color: 'var(--text-tertiary)' }}
                  >
                    <TransferGlyph size={20} />
                  </span>
                  <div className="text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {tab === 'inbox'
                      ? t('暂无跨设备互传文件', 'No transferred files yet')
                      : t('暂无聊天附件', 'No chat attachments')}
                  </div>
                  {tab === 'inbox' && writable && (
                    <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                      {t('点击右上角「发送文件」或直接将文件拖入窗口', 'Click "Send files" or drag and drop files anywhere here')}
                    </div>
                  )}
                </div>
              )
            ) : exports.length > 0 ? (
              <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {exports.map((file) => (
                  <div key={file.id} className="flex items-center justify-between gap-3 py-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <TransferFileIcon name={file.name} mime={file.mime} size="md" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {file.name}
                        </div>
                        <div className="mt-0.5 truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                          {transferSize(file.size)}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {onAttachToChat && (
                        <button
                          type="button"
                          onClick={() => {
                            onAttachToChat({ name: file.name, hostId: host, id: file.id })
                            onClose()
                          }}
                          title={t('在当前对话中引用该文件', 'Reference in current chat')}
                          className="inline-flex h-[28px] items-center rounded-[8px] border px-2.5 text-[12px] font-medium transition hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]"
                          style={{
                            background: 'var(--bg-surface)',
                            borderColor: 'var(--border-default)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {t('引用', 'Use')}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!online}
                        onClick={() =>
                          void downloadFile(host, file, file.relPath).catch((err) =>
                            setError(err instanceof Error ? err.message : String(err)),
                          )
                        }
                        title={t(`另存到本机 ${file.name}`, `Save ${file.name}`)}
                        className="inline-flex h-[28px] w-[28px] items-center justify-center rounded-[8px] border transition hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] disabled:opacity-45"
                        style={{
                          background: 'var(--bg-surface)',
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <ArrowDownToLine size={13.5} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex h-full min-h-[220px] items-center justify-center text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
                {t('暂无共享原件', 'No shared originals')}
              </div>
            )}
          </div>

          {/* Docked Bottom Live Transfer Bar (only rendered when active or failed transfers exist) */}
          {activeHostJobs.length > 0 && (
            <div
              className="space-y-2 border-t px-6 py-3"
              style={{
                background: 'var(--bg-card-soft)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {activeHostJobs.map((job) => {
                const pct = Math.round(job.progress * 100)
                return (
                  <div key={job.id} className="flex items-center gap-3">
                    <TransferFileIcon name={job.name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-3">
                        <span className="truncate text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                          {job.state === 'running'
                            ? job.action === 'upload'
                              ? t(`正在发送到 ${activeTargetLabel} · ${job.name}`, `Sending to ${activeTargetLabel} · ${job.name}`)
                              : t(`正在保存 · ${job.name}`, `Saving · ${job.name}`)
                            : job.name}
                        </span>
                        {job.state === 'running' ? (
                          <div className="flex shrink-0 items-center gap-2.5">
                            <div
                              className="hidden h-[5px] w-36 overflow-hidden rounded-full sm:block"
                              style={{ background: 'var(--bg-subtle)' }}
                            >
                              <div
                                className="h-full rounded-full transition-all"
                                style={{
                                  width: `${Math.max(4, pct)}%`,
                                  background: 'linear-gradient(90deg, var(--accent), var(--fox))',
                                }}
                              />
                            </div>
                            <span className="tabular font-mono-code text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                              {pct}%
                            </span>
                            <button
                              type="button"
                              onClick={job.cancel}
                              title={t('取消', 'Cancel')}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] transition hover:bg-[var(--bg-hover)]"
                              style={{ color: 'var(--text-tertiary)' }}
                            >
                              <X size={13} />
                            </button>
                          </div>
                        ) : (
                          <div className="flex shrink-0 items-center gap-2">
                            {job.error && (
                              <span className="max-w-[200px] truncate text-[11px]" style={{ color: 'var(--danger)' }}>
                                {job.error}
                              </span>
                            )}
                            {job.retry && (
                              <button
                                type="button"
                                onClick={job.retry}
                                className="rounded-[6px] px-2 py-0.5 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
                                style={{ color: 'var(--accent)' }}
                              >
                                {t('重试', 'Retry')}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      {job.state === 'running' && (
                        <div
                          className="mt-1.5 h-[4px] w-full overflow-hidden rounded-full sm:hidden"
                          style={{ background: 'var(--bg-subtle)' }}
                        >
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${Math.max(4, pct)}%`,
                              background: 'linear-gradient(90deg, var(--accent), var(--fox))',
                            }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/* Full-Pane Drag & Drop Overlay */}
          {dragOver && writable && (
            <div
              className="pointer-events-none absolute inset-3 z-10 flex flex-col items-center justify-center gap-2 rounded-[12px] border-2 border-dashed backdrop-blur-[2px]"
              style={{
                background: 'color-mix(in srgb, var(--bg-surface) 88%, transparent)',
                borderColor: 'var(--accent)',
              }}
            >
              <span
                className="flex h-11 w-11 items-center justify-center rounded-full"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <ArrowUp size={20} />
              </span>
              <div className="text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(`松开以发送到「${activeTargetLabel}」`, `Drop to send to "${activeTargetLabel}"`)}
              </div>
              <div className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                {t('端到端加密传输 · 单文件上限 64 MiB', 'E2E encrypted · 64 MiB max per file')}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
