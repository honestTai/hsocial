import {
  FileAudio,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  LayoutGrid,
  MessageSquare,
  Presentation,
  X,
} from 'lucide-react'
import { memo } from 'react'
import { useDesktopI18n } from '../../../lib/i18n'
import { CHAT_TAB_ID, type SessionWorkspaceTab } from './session-tabs'
import { BrandOrbitLoader } from '../../../components/BrandOrbitLoader'

interface SessionWorkspaceTabBarProps {
  tabs: readonly SessionWorkspaceTab[]
  activeTabId: string
  chatRunning?: boolean
  onSelectTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  onCloseAllTabs: () => void
}

function tabIcon(tab: SessionWorkspaceTab) {
  if (tab.pendingAfter !== undefined) {
    return <BrandOrbitLoader size="xs" />
  }
  switch (tab.fileKind) {
    case 'html':
      return <LayoutGrid size={12.5} className="shrink-0" style={{ color: 'var(--fox)' }} />
    case 'xlsx':
    case 'csv':
      return <FileSpreadsheet size={12.5} className="shrink-0" style={{ color: 'var(--success)' }} />
    case 'pptx':
      return <Presentation size={12.5} className="shrink-0" style={{ color: 'var(--warning)' }} />
    case 'image':
    case 'svg':
      return <ImageIcon size={12.5} className="shrink-0" style={{ color: 'var(--accent)' }} />
    case 'video':
      return <Film size={12.5} className="shrink-0" style={{ color: 'var(--accent)' }} />
    case 'audio':
      return <FileAudio size={12.5} className="shrink-0" style={{ color: 'var(--accent)' }} />
    default:
      return <FileText size={12.5} className="shrink-0" style={{ color: 'var(--icon-default)' }} />
  }
}

/**
 * Pluggable closable workspace tab strip for session artifacts & previews.
 * Hidden automatically when no artifact tabs are open so plain chats stay minimal.
 */
export const SessionWorkspaceTabBar = memo(function SessionWorkspaceTabBar({
  tabs,
  activeTabId,
  chatRunning = false,
  onSelectTab,
  onCloseTab,
  onCloseAllTabs,
}: SessionWorkspaceTabBarProps) {
  const { t } = useDesktopI18n()

  if (tabs.length === 0) return null

  const onChat = activeTabId === CHAT_TAB_ID

  return (
    <div
      role="tablist"
      aria-label={t('会话工作区标签页', 'Session workspace tabs')}
      data-select-none
      className="flex h-[36px] shrink-0 items-center gap-1 border-b px-2.5"
      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
    >
      {/* Fixed conversation tab */}
      <button
        type="button"
        role="tab"
        aria-selected={onChat}
        title={t('切回对话并聚焦输入框 (Ctrl+Tab)', 'Switch to chat & focus composer (Ctrl+Tab)')}
        onClick={() => onSelectTab(CHAT_TAB_ID)}
        className="flex h-[27px] shrink-0 items-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] font-medium transition"
        style={{
          background: onChat ? 'var(--bg-app)' : 'transparent',
          borderColor: onChat ? 'var(--border-default)' : 'transparent',
          color: onChat ? 'var(--text-primary)' : 'var(--text-secondary)',
        }}
      >
        <MessageSquare size={12.5} className="shrink-0" style={{ color: onChat ? 'var(--fox)' : 'var(--icon-default)' }} />
        <span>{t('对话', 'Chat')}</span>
        {chatRunning && !onChat && (
          <span
            className="ks-turn-dot h-1.5 w-1.5 rounded-full"
            style={{ background: 'var(--loading-ember)' }}
            title={t('智能体正在回复', 'Agent is running')}
          />
        )}
      </button>

      <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0" style={{ background: 'var(--border-default)' }} />

      {/* Scrollable closable artifact tabs */}
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5">
        {tabs.map((tab) => {
          const active = activeTabId === tab.id
          return (
            <div
              key={tab.id}
              role="presentation"
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  onCloseTab(tab.id)
                }
              }}
              className="group flex h-[27px] max-w-[210px] shrink-0 items-center rounded-[7px] border pr-1 transition"
              style={{
                background: active ? 'var(--bg-app)' : 'transparent',
                borderColor: active ? 'var(--border-default)' : 'transparent',
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                title={tab.title}
                onClick={() => onSelectTab(tab.id)}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-l-[7px] pl-2 pr-1 text-[12px] font-medium transition hover:text-[var(--text-primary)]"
                style={{ color: active ? 'var(--text-primary)' : 'var(--text-secondary)' }}
              >
                {tabIcon(tab)}
                <span className="truncate">{tab.title}</span>
              </button>
              <button
                type="button"
                aria-label={t(`关闭 ${tab.title}`, `Close ${tab.title}`)}
                title={t('关闭标签页', 'Close tab')}
                onClick={(e) => {
                  e.stopPropagation()
                  onCloseTab(tab.id)
                }}
                className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] transition hover:bg-[var(--bg-hover)] ${
 active ? 'opacity-75 hover:opacity-100' : 'opacity-50 group-hover:opacity-100'
 }`}
                style={{ color: 'var(--text-tertiary)' }}
              >
                <X size={11.5} />
              </button>
            </div>
          )
        })}
      </div>

      {tabs.length >= 2 && (
        <button
          type="button"
          onClick={onCloseAllTabs}
          title={t('关闭全部 Artifact 标签页', 'Close all artifact tabs')}
          className="ml-1 flex h-[24px] shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition hover:bg-[var(--bg-hover)]"
          style={{ color: 'var(--text-tertiary)' }}
        >
          <span>{t('关闭全部', 'Close all')}</span>
        </button>
      )}
    </div>
  )
})
