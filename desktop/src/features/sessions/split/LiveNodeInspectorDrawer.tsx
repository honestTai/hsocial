import { X } from 'lucide-react'
import { memo, useMemo } from 'react'
import { OsGlyph } from '../../../components/OsGlyph'
import type { CollabHostContext, CollabJumpTarget } from '../../../lib/collab-view'
import { useDesktopI18n } from '../../../lib/i18n'
import type { CollabMeta } from '../../../types'
import { WorkflowNodeInspector } from '../workflow/WorkflowNodeInspector'
import { toWorkflowInspectorNode, type LiveTopologyNode } from './live-topology-model'

export interface LiveNodeInspectorDrawerProps {
  node: LiveTopologyNode | null
  hostCtx: CollabHostContext
  onClose: () => void
  onOpenFullSession: (hostId: string, sessionId: string) => void
  onSelectChildNode?: (hostId: string, sessionId: string) => void
  onJumpCollabTarget?: (target: CollabJumpTarget, collab: CollabMeta) => void
  onPreviewFile?: (target: string) => void
  onCopyText?: (text: string, label: string) => void
  onRunCommand?: (command: string) => Promise<boolean>
}

/**
 * Right slide-out live session detail drawer for the Live Topology & Split Monitor.
 * Directly reuses WorkflowNodeInspector so thoughts, tool calls, Markdown replies,
 * verifiable inline approvals, stop control, and direct follow-up work identically
 * to the main conversation workbench.
 */
export const LiveNodeInspectorDrawer = memo(function LiveNodeInspectorDrawer({
  node,
  hostCtx,
  onClose,
  onOpenFullSession,
  onSelectChildNode,
  onJumpCollabTarget,
  onPreviewFile,
  onCopyText,
  onRunCommand,
}: LiveNodeInspectorDrawerProps) {
  const { isEn, t } = useDesktopI18n()

  const workflowNode = useMemo(
    () => (node ? toWorkflowInspectorNode(node, isEn) : null),
    [isEn, node],
  )

  const scopedHostCtx = useMemo<CollabHostContext>(
    () => (node ? { ...hostCtx, executionHostId: node.hostId } : hostCtx),
    [hostCtx, node],
  )

  if (!node || !workflowNode) return null

  return (
    <aside
      aria-label={t('会话实时详情', 'Live session details')}
      className="absolute inset-y-0 right-0 z-30 flex w-full max-w-[440px] flex-col border-l @[960px]:static @[960px]:z-auto @[960px]:w-[420px] @[960px]:shrink-0"
      style={{
        borderColor: 'var(--border-default)',
        background: 'var(--bg-app)',
        boxShadow: 'var(--shadow-drawer)',
      }}
    >
      {/* Compact Drawer Dismissal Bar */}
      <div
        className="flex h-[36px] shrink-0 items-center justify-between gap-2 border-b px-3"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
      >
        <div className="flex min-w-0 items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
          <OsGlyph platform={node.platform} headless={node.headless} size={12} />
          <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
            {node.hostName}
          </span>
          <span style={{ color: 'var(--text-disabled)' }}>·</span>
          <span className="truncate">{node.projectName || node.roleLabel}</span>
        </div>

        <button
          type="button"
          onClick={onClose}
          title={t('关闭详情抽屉', 'Close detail drawer')}
          aria-label={t('关闭详情抽屉', 'Close detail drawer')}
          className="hs-icon-btn !h-6 !w-6"
        >
          <X size={13} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <WorkflowNodeInspector
          key={workflowNode.key}
          node={workflowNode}
          activeSessionHostId={node.hostId}
          hostCtx={scopedHostCtx}
          onOpenFullSession={(hid, sid) => onOpenFullSession(hid, sid)}
          onSelectChildNode={onSelectChildNode}
          onJumpCollabTarget={onJumpCollabTarget}
          onPreviewFile={onPreviewFile}
          onCopyText={onCopyText}
          onRunCommand={onRunCommand}
        />
      </div>
    </aside>
  )
})
