import { Layers, Maximize2, Minimize2, Network, X } from 'lucide-react'
import { memo, type ReactNode } from 'react'
import { useDesktopI18n } from '../../../lib/i18n'
import type { SessionWorkspaceTab } from '../tabs/session-tabs'

export type RightSplitMode = 'preview' | 'workflow'

interface SessionRightSplitPaneProps {
  mode: RightSplitMode
  hasWorkflow: boolean
  hasPreviewTabs: boolean
  tabs: readonly SessionWorkspaceTab[]
  activeTabId: string
  maximized: boolean
  onSelectMode: (mode: RightSplitMode) => void
  onSelectTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  onToggleMaximize: () => void
  onClosePane: () => void
  workflowContent: ReactNode
  previewContent: ReactNode
}

/**
 * Unified right-side studio split workspace alongside Chat.
 * Hosts both the Agent Workflow Topology (`WorkflowCollabPane`) and the
 * Infinite Canvas / Artifact Preview (`SessionArtifactPane`), so users can inspect,
 * flip session images, annotate, and right-click quote without leaving Chat.
 */
export const SessionRightSplitPane = memo(function SessionRightSplitPane({
  mode,
  hasWorkflow,
  hasPreviewTabs,
  tabs,
  activeTabId,
  maximized,
  onSelectMode,
  onSelectTab,
  onCloseTab,
  onToggleMaximize,
  onClosePane,
  workflowContent,
  previewContent,
}: SessionRightSplitPaneProps) {
  const { t } = useDesktopI18n()
  const effectiveMode: RightSplitMode =
    mode === 'workflow' && hasWorkflow ? 'workflow' : hasPreviewTabs ? 'preview' : 'workflow'

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-l"
      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-app)' }}
    >
      {/* Unified Monochrome Studio Header */}
      <div
        className="flex h-10 shrink-0 items-center justify-between gap-2 border-b px-2.5"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
          {hasWorkflow && hasPreviewTabs ? (
            <div className="hs-seg inline-flex shrink-0">
              <button
                type="button"
                onClick={() => onSelectMode('preview')}
                className={`hs-seg-btn !inline-flex !items-center !gap-1 !px-2 !py-0.5 !text-[11px] ${
                  effectiveMode === 'preview' ? 'hs-seg-btn-active' : ''
                }`}
              >
                <Layers size={11.5} />
                <span>{t('画布预览', 'Canvas')}</span>
              </button>
              <button
                type="button"
                onClick={() => onSelectMode('workflow')}
                className={`hs-seg-btn !inline-flex !items-center !gap-1 !px-2 !py-0.5 !text-[11px] ${
                  effectiveMode === 'workflow' ? 'hs-seg-btn-active' : ''
                }`}
              >
                <Network size={11.5} />
                <span>{t('拓扑图', 'Topology')}</span>
              </button>
            </div>
          ) : (
            <div className="flex shrink-0 items-center gap-1.5 text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
              {effectiveMode === 'workflow' ? <Network size={13} /> : <Layers size={13} />}
              <span>{effectiveMode === 'workflow' ? t('协作拓扑图', 'Topology') : t('右侧画布预览', 'Canvas & Preview')}</span>
            </div>
          )}

          {effectiveMode === 'preview' && tabs.length > 1 && (
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto pl-1">
              {tabs.map((tab) => {
                const active = tab.id === activeTabId
                return (
                  <div
                    key={tab.id}
                    className="inline-flex max-w-[150px] shrink-0 items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[11px]"
                    style={{
                      background: active ? 'var(--bg-card)' : 'transparent',
                      borderColor: active ? 'var(--border-default)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-tertiary)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectTab(tab.id)}
                      className="min-w-0 truncate text-left"
                      title={tab.title}
                    >
                      {tab.title}
                    </button>
                    <button
                      type="button"
                      onClick={() => onCloseTab(tab.id)}
                      className="shrink-0 rounded p-0.5 hover:bg-[var(--bg-hover)]"
                      style={{ color: 'var(--text-tertiary)' }}
                      aria-label={t('关闭标签', 'Close tab')}
                    >
                      <X size={10.5} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onToggleMaximize}
            className="rounded-[6px] p-1 transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-tertiary)' }}
            title={maximized ? t('还原分栏', 'Restore split') : t('展开全宽', 'Expand full width')}
          >
            {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
          <button
            type="button"
            onClick={onClosePane}
            className="rounded-[6px] p-1 transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-tertiary)' }}
            title={t('关闭右侧面板', 'Close right pane')}
          >
            <X size={13.5} />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {effectiveMode === 'workflow' && hasWorkflow ? (
          workflowContent
        ) : (
          previewContent
        )}
      </div>
    </div>
  )
})
