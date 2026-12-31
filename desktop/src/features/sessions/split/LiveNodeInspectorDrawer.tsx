import { Maximize2, Minimize2, X } from 'lucide-react'
import { memo, useCallback, useMemo, useState } from 'react'
import { OsGlyph } from '../../../components/OsGlyph'
import type { CollabHostContext, CollabJumpTarget } from '../../../lib/collab-view'
import { useDesktopI18n } from '../../../lib/i18n'
import type { CollabMeta } from '../../../types'
import { WorkflowNodeInspector } from '../workflow/WorkflowNodeInspector'
import { toWorkflowInspectorNode, type LiveTopologyNode } from './live-topology-model'

const DOCKED_BREAKPOINT = 860
const DRAWER_MIN_WIDTH = 440
const CANVAS_MIN_REMAINING = 300

function computeDefaultDrawerWidth(stageWidth: number, expanded: boolean): number {
  const safeStage = stageWidth > 0 ? stageWidth : 1200
  const maxAllowed = Math.max(DRAWER_MIN_WIDTH, safeStage - CANVAS_MIN_REMAINING)
  const ratio = expanded ? 0.72 : 0.54
  const preferred = Math.round(safeStage * ratio)
  const cap = expanded ? 960 : 760
  return Math.max(DRAWER_MIN_WIDTH, Math.min(maxAllowed, Math.min(cap, preferred)))
}

export interface LiveNodeInspectorDrawerProps {
  node: LiveTopologyNode | null
  hostCtx: CollabHostContext
  /** Current width of the surrounding monitor workspace stage for responsive sizing & drag clamping. */
  stageWidth: number
  onClose: () => void
  onOpenFullSession: (hostId: string, sessionId: string) => void
  onSelectChildNode?: (hostId: string, sessionId: string) => void
  onJumpCollabTarget?: (target: CollabJumpTarget, collab: CollabMeta) => void
  onPreviewFile?: (target: string) => void
  onCopyText?: (text: string, label: string) => void
  onRunCommand?: (command: string) => Promise<boolean>
}

/**
 * Right slide-out / docked live session detail drawer for the Live Topology & Split Monitor.
 * Adapts generously to the available workspace width, supports dragging the left splitter
 * or toggling wide reading mode, and reuses WorkflowNodeInspector without duplicating host chrome.
 */
export const LiveNodeInspectorDrawer = memo(function LiveNodeInspectorDrawer({
  node,
  hostCtx,
  stageWidth,
  onClose,
  onOpenFullSession,
  onSelectChildNode,
  onJumpCollabTarget,
  onPreviewFile,
  onCopyText,
  onRunCommand,
}: LiveNodeInspectorDrawerProps) {
  const { isEn, t } = useDesktopI18n()
  const [customWidth, setCustomWidth] = useState<number | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [dragging, setDragging] = useState(false)

  const workflowNode = useMemo(
    () => (node ? toWorkflowInspectorNode(node, isEn) : null),
    [isEn, node],
  )

  const scopedHostCtx = useMemo<CollabHostContext>(
    () => (node ? { ...hostCtx, executionHostId: node.hostId } : hostCtx),
    [hostCtx, node],
  )

  const docked = stageWidth >= DOCKED_BREAKPOINT
  const maxDockedWidth = Math.max(DRAWER_MIN_WIDTH, stageWidth - CANVAS_MIN_REMAINING)
  const defaultDockedWidth = computeDefaultDrawerWidth(stageWidth, expanded)
  const effectiveDockedWidth =
    customWidth !== null
      ? Math.max(DRAWER_MIN_WIDTH, Math.min(maxDockedWidth, customWidth))
      : defaultDockedWidth
  const isWide = expanded || (customWidth !== null && effectiveDockedWidth >= Math.round(stageWidth * 0.64))

  const handleToggleWide = useCallback(() => {
    setCustomWidth(null)
    setExpanded(!isWide)
  }, [isWide])

  if (!node || !workflowNode) return null

  return (
    <>
      {/* Subtle click-away backdrop only when overlaid on compact windows */}
      {!docked && (
        <div
          aria-hidden="true"
          onClick={onClose}
          className="absolute inset-0 z-20 bg-black/10 transition-opacity"
        />
      )}

      {/* Draggable vertical splitter in docked split mode */}
      {docked && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('拖动调整会话详情宽度', 'Resize session detail panel')}
          tabIndex={0}
          data-dragging={dragging ? 'true' : undefined}
          title={t('拖动调节宽度，双击切换标准/宽屏', 'Drag to resize; double-click to toggle standard / wide')}
          className="ks-split-handle relative z-20 -ml-[5px] -mr-[5px]"
          onDoubleClick={handleToggleWide}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault()
              const delta = e.key === 'ArrowLeft' ? 24 : -24
              setCustomWidth(Math.max(DRAWER_MIN_WIDTH, Math.min(maxDockedWidth, effectiveDockedWidth + delta)))
            } else if (e.key === 'Enter') {
              handleToggleWide()
            }
          }}
          onPointerDown={(e) => {
            setDragging(true)
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const parent = e.currentTarget.parentElement
            if (!parent) return
            const rect = parent.getBoundingClientRect()
            const nextWidth = Math.round(rect.right - e.clientX)
            const maxAllowed = Math.max(DRAWER_MIN_WIDTH, Math.round(rect.width) - CANVAS_MIN_REMAINING)
            setCustomWidth(Math.max(DRAWER_MIN_WIDTH, Math.min(maxAllowed, nextWidth)))
          }}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
        />
      )}

      <aside
        aria-label={t('会话实时详情', 'Live session details')}
        className={
          docked
            ? 'flex h-full shrink-0 flex-col overflow-hidden border-l'
            : 'absolute inset-y-0 right-0 z-30 flex w-[min(640px,92%)] flex-col overflow-hidden border-l'
        }
        style={{
          ...(docked ? { width: `${effectiveDockedWidth}px` } : {}),
          borderColor: 'var(--border-default)',
          background: 'var(--bg-app)',
        }}
      >
        {/* Clean Drawer Chrome Bar: Host · Transport · Project + Wide Toggle & Close */}
        <div
          className="flex h-[38px] shrink-0 items-center justify-between gap-2 border-b px-3.5"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-[12px]" style={{ color: 'var(--text-secondary)' }}>
            <OsGlyph platform={node.platform} headless={node.headless} size={13} className="shrink-0" />
            <span className="shrink-0 font-semibold" style={{ color: 'var(--text-primary)' }}>
              {node.hostName}
            </span>
            {node.transportLabel && (
              <span
                className="font-mono-code shrink-0 rounded-[4px] px-1.5 py-0.5 text-[10px]"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
              >
                {node.transportLabel}
              </span>
            )}
            <span className="shrink-0" style={{ color: 'var(--text-disabled)' }}>·</span>
            <span className="min-w-0 truncate" title={node.projectName || node.roleLabel}>
              {node.projectName || node.roleLabel}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {docked && (
              <button
                type="button"
                onClick={handleToggleWide}
                title={isWide ? t('还原标准宽度', 'Restore standard width') : t('加宽会话窗口', 'Widen session panel')}
                aria-label={isWide ? t('还原标准宽度', 'Restore standard width') : t('加宽会话窗口', 'Widen session panel')}
                className="hs-icon-btn !h-6.5 !w-6.5"
              >
                {isWide ? <Minimize2 size={12.5} /> : <Maximize2 size={12.5} />}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title={t('关闭详情抽屉', 'Close detail drawer')}
              aria-label={t('关闭详情抽屉', 'Close detail drawer')}
              className="hs-icon-btn !h-6.5 !w-6.5"
            >
              <X size={13.5} />
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <WorkflowNodeInspector
            key={workflowNode.key}
            node={workflowNode}
            activeSessionHostId={node.hostId}
            hostCtx={scopedHostCtx}
            hideHostMeta
            onOpenFullSession={(hid, sid) => onOpenFullSession(hid, sid)}
            onSelectChildNode={onSelectChildNode}
            onJumpCollabTarget={onJumpCollabTarget}
            onPreviewFile={onPreviewFile}
            onCopyText={onCopyText}
            onRunCommand={onRunCommand}
          />
        </div>
      </aside>
    </>
  )
})
