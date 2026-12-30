import { Loader2, MessageSquare } from 'lucide-react'
import { Suspense, memo } from 'react'
import { LazyFilePreviewPane } from '../../../app/workbench-registry'
import type { SessionCanvasImageItem } from '../../canvas/InfiniteCanvasStage'
import { useDesktopI18n } from '../../../lib/i18n'
import type { ChatArtifact } from '../../../lib/session-artifacts'
import type { SessionWorkspaceTab } from './session-tabs'

interface SessionArtifactPaneProps {
  tabs: readonly SessionWorkspaceTab[]
  activeTabId: string
  artifacts: ChatArtifact[]
  sessionImages?: readonly SessionCanvasImageItem[]
  projectId?: string | null
  projectPath?: string | null
  sessionId?: string | null
  worktreePath?: string | null
  hostId: string
  hostName: string
  onUpdateTabTarget: (tabId: string, nextTarget: string) => void
  onBackToChat: () => void
  onCloseTab: (tabId: string) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

/**
 * Renders opened Artifact tabs inline inside the session workspace area.
 * Hidden tabs remain mounted with `active={false}` so switching Chat <-> Artifact
 * preserves iframe state and scroll position, while closing a tab unmounts it immediately.
 */
export const SessionArtifactPane = memo(function SessionArtifactPane({
  tabs,
  activeTabId,
  artifacts,
  sessionImages,
  projectId,
  projectPath,
  sessionId,
  worktreePath,
  hostId,
  hostName,
  onUpdateTabTarget,
  onBackToChat,
  onCloseTab,
  onToast,
}: SessionArtifactPaneProps) {
  const { t } = useDesktopI18n()

  if (tabs.length === 0) return null

  return (
    <>
      {tabs.map((tab) => {
        const isActive = activeTabId === tab.id
        return (
          <div
            key={tab.id}
            role="tabpanel"
            aria-label={tab.title}
            className={isActive ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'}
          >
            {tab.target ? (
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center gap-2 text-[13px]" style={{ color: 'var(--text-tertiary)' }}>
                    <Loader2 size={15} className="animate-spin" style={{ color: 'var(--fox)' }} />
                    <span>{t('正在打开预览…', 'Loading preview…')}</span>
                  </div>
                }
              >
                <LazyFilePreviewPane
                  previewTarget={tab.target}
                  active={isActive}
                  artifacts={artifacts}
                  sessionImages={sessionImages}
                  projectId={projectId}
                  projectPath={projectPath}
                  sessionId={sessionId}
                  worktreePath={worktreePath}
                  remoteHostId={hostId === 'local' ? null : hostId}
                  remoteHostLabel={hostName}
                  onSelectPreviewTarget={(nextTarget: string) => onUpdateTabTarget(tab.id, nextTarget)}
                  onToast={onToast}
                />
              </Suspense>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-[13.5px]" role="status">
                {tab.pendingAfter !== undefined && (
                  <Loader2 size={20} className="motion-safe:animate-spin" style={{ color: 'var(--fox)' }} />
                )}
                <div style={{ color: 'var(--text-primary)' }}>
                  {tab.pendingAfter !== undefined
                    ? t('正在生成 Artifact，完成后将自动在此标签页展示…', 'Generating artifact — it will open in this tab when ready…')
                    : t('本轮未发布可预览的文件', 'No previewable file was published this turn')}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onBackToChat}
                    className="hs-btn-surface inline-flex h-7.5 items-center gap-1.5 px-3 text-[12px]"
                  >
                    <MessageSquare size={13} />
                    <span>{t('回到对话', 'Back to chat')}</span>
                  </button>
                  {tab.empty && (
                    <button
                      type="button"
                      onClick={() => onCloseTab(tab.id)}
                      className="hs-btn-ghost inline-flex h-7.5 items-center px-3 text-[12px]"
                    >
                      {t('关闭标签页', 'Close tab')}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )
      })}
    </>
  )
})
