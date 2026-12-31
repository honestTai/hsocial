import { Check, ShieldAlert } from 'lucide-react'
import { BrandOrbitLoader } from '../../../components/BrandOrbitLoader'
import { inspectPermissionDetails, type PermissionEntry } from '../../../lib/approval-guard'
import { useDesktopI18n } from '../../../lib/i18n'

interface PermissionCardProps {
  entry: PermissionEntry
  executionHostId: string
  onRespondPermission: (permissionId: string, decision: 'allow_once' | 'allow_always' | 'reject') => void
}

export function PermissionCard({ entry, executionHostId, onRespondPermission }: PermissionCardProps) {
  const { t } = useDesktopI18n()
  const isPending = entry.status === 'pending'
  const isApproved = entry.status === 'approved'
  const check = isPending ? inspectPermissionDetails(entry) : null

  return (
    <div
      className="ks-stream-card p-3.5"
      style={isPending ? undefined : { borderColor: 'var(--border-subtle)' }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-[12.8px] font-semibold" style={{ color: 'var(--text-primary)' }}>
          {isPending ? (
            <BrandOrbitLoader size={16} tone={executionHostId !== 'local' ? 'remote' : 'fox'} />
          ) : isApproved ? (
            <span
              className="flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-full"
              style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
            >
              <Check size={9.5} strokeWidth={2.75} />
            </span>
          ) : (
            <ShieldAlert size={14} className="shrink-0" style={{ color: 'var(--danger)' }} />
          )}
          <span className="truncate">
            {entry.localOnly && executionHostId !== 'local'
              ? t('需要执行设备确认', 'Approval on the execution device')
              : t('请求确认敏感操作', 'Confirm sensitive action')}
          </span>
        </div>
        <span
          className="shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
          style={{
            background: 'var(--bg-card-soft)',
            borderColor: 'var(--border-subtle)',
            color: isPending
              ? 'var(--text-secondary)'
              : isApproved
                ? 'var(--success)'
                : 'var(--danger)',
          }}
        >
          {isPending
            ? t('待审批', 'Pending')
            : isApproved
              ? t('已授权', 'Approved')
              : t('已拒绝', 'Rejected')}
        </span>
      </div>

      <div
        className="font-mono-code mt-2.5 whitespace-pre-wrap break-words rounded-[8px] border px-3 py-2 text-[12px] leading-relaxed [overflow-wrap:anywhere]"
        style={{
          background: 'var(--bg-code-block)',
          borderColor: 'var(--border-subtle)',
          color: isPending ? 'var(--text-primary)' : 'var(--text-tertiary)',
        }}
      >
        {entry.command || t('需要您确认后才能继续执行写入或互动操作', 'Approval required to continue this write action')}
      </div>

      {isPending && check && !(entry.localOnly && executionHostId !== 'local') && (
        <div className="mt-3 space-y-2">
          {!check.verifiable && (
            <div
              role="status"
              className="rounded-[7px] border px-2.5 py-1.5 text-[11.5px]"
              style={{ borderColor: 'var(--danger-border)', color: 'var(--danger)', background: 'var(--bg-card)' }}
            >
              {check.truncated
                ? t('此审批的操作命令过长已被截断，无法完整核验风险，已禁止直接放行。', 'Operation command is truncated and cannot be fully verified; direct approval is blocked.')
                : t('此审批缺少可核验的目标操作详情，已禁止直接放行。', 'Missing verifiable operation details; direct approval is blocked.')}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!check.verifiable}
              onClick={() => check.verifiable && onRespondPermission(entry.id, 'allow_once')}
              className="inline-flex h-[30px] items-center rounded-[8px] px-3 text-[12px] font-medium transition hover:opacity-90 disabled:opacity-40"
              style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
            >
              {t('允许本次执行', 'Allow once')}
            </button>
            {!entry.localOnly && !entry.onceOnly && (
              <button
                type="button"
                disabled={!check.verifiable}
                onClick={() => check.verifiable && onRespondPermission(entry.id, 'allow_always')}
                className="hs-btn-surface h-[30px] px-3 text-[12px] disabled:opacity-40"
              >
                {t('本会话始终允许', 'Always in session')}
              </button>
            )}
            <button
              type="button"
              onClick={() => onRespondPermission(entry.id, 'reject')}
              className="inline-flex h-[30px] items-center rounded-[8px] px-2.5 text-[12px] font-medium transition hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {t('拒绝', 'Reject')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
