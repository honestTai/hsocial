import { Suspense } from 'react'
import type { FeedbackKind } from '../components/BugFeedbackModal'
import type { DeepLinkPreview } from '../lib/api'
import { useDesktopI18n } from '../lib/i18n'
import type {
  AcpAgentInfo,
  AcpSessionDetail,
  AgentLifecycleSettings,
  AgentOneClickSetupResponse,
  CrashLogEntry,
  DoctorCheck,
  ImportExternalSessionsResp,
  NavTab,
  OnboardingState,
  RemotePeerSummary,
} from '../types'
import {
  LazyAccountsModal,
  LazyBugFeedbackModal,
  LazyImportSessionsModal,
  LazyOnboardingModal,
  LazyProviderDeepLinkModal,
  LazyRemoteDesktop,
  LazyTransferModal,
} from './workbench-registry'

export interface AppModalsProps {
  accountsModal: { open: boolean; platformId: string | null }
  onCloseAccounts: () => void
  feedbackModal: { open: boolean; kind?: FeedbackKind; crash?: CrashLogEntry | null }
  onCloseFeedback: () => void
  activeSession: AcpSessionDetail | null
  doctorChecks: DoctorCheck[]
  transferModalOpen: boolean
  transferModalHost: string
  remotePeers: RemotePeerSummary[]
  localPlatform: string
  onCloseTransfer: () => void
  onAttachTransferToChat: (file: { name: string }) => void
  desktopHost: { hostId: string; name: string; platform: string; share?: number } | null
  onCloseDesktopHost: () => void
  onboardingOpen: boolean
  onboardingBlocked: boolean
  onboardingState: OnboardingState | null
  acpAgents: AcpAgentInfo[]
  agentSettings: AgentLifecycleSettings
  onCloseOnboarding: () => void
  onSaveOnboardingStep: (step: number) => void
  onInstallAgent: (agentId: string) => Promise<void>
  onOneClickSetupAgents: (agentIds?: string[]) => Promise<AgentOneClickSetupResponse | null | void>
  onUpdateAgent: (agentId: string) => Promise<void>
  onCancelAgentJob: (agentId: string) => Promise<void>
  onToggleAutoUpdate: (enabled: boolean) => Promise<void>
  onRefreshAgents: () => Promise<void>
  onNavigate: (tab: NavTab) => void
  onInsertOnboardingPrompt: (prompt: string) => void
  deepLinkQueue: Array<{ preview: DeepLinkPreview; initialHostId: string }>
  onShiftDeepLink: () => void
  onCommittedDeepLink: (info: {
    agentId: string
    hostId: string
    hostName: string
    name: string
    applied: boolean
  }) => void
  importModalOpen: boolean
  onCloseImportModal: () => void
  onImportedExternalSessions: (resp: ImportExternalSessionsResp) => void
  onToast: (kind: 'success' | 'error' | 'info' | 'attention', title: string, detail?: string) => void
}

export function AppModals({
  accountsModal,
  onCloseAccounts,
  feedbackModal,
  onCloseFeedback,
  activeSession,
  doctorChecks,
  transferModalOpen,
  transferModalHost,
  remotePeers,
  localPlatform,
  onCloseTransfer,
  onAttachTransferToChat,
  desktopHost,
  onCloseDesktopHost,
  onboardingOpen,
  onboardingBlocked,
  onboardingState,
  acpAgents,
  agentSettings,
  onCloseOnboarding,
  onSaveOnboardingStep,
  onInstallAgent,
  onOneClickSetupAgents,
  onUpdateAgent,
  onCancelAgentJob,
  onToggleAutoUpdate,
  onRefreshAgents,
  onNavigate,
  onInsertOnboardingPrompt,
  deepLinkQueue,
  onShiftDeepLink,
  onCommittedDeepLink,
  importModalOpen,
  onCloseImportModal,
  onImportedExternalSessions,
  onToast,
}: AppModalsProps) {
  useDesktopI18n()

  return (
    <Suspense fallback={null}>
      {accountsModal.open && (
        <LazyAccountsModal
          open={accountsModal.open}
          platformId={accountsModal.platformId}
          onClose={onCloseAccounts}
          onToast={onToast}
        />
      )}

      {feedbackModal.open && (
        <LazyBugFeedbackModal
          open={feedbackModal.open}
          initialKind={feedbackModal.kind}
          initialCrash={feedbackModal.crash}
          activeSession={activeSession}
          doctorChecks={doctorChecks}
          onClose={onCloseFeedback}
          onToast={onToast}
        />
      )}

      {transferModalOpen && (
        <LazyTransferModal
          open={transferModalOpen}
          initialHost={transferModalHost}
          peers={remotePeers}
          localPlatform={localPlatform}
          onClose={onCloseTransfer}
          onAttachToChat={onAttachTransferToChat}
        />
      )}

      {desktopHost && (
        <LazyRemoteDesktop
          key={`${desktopHost.hostId}:${desktopHost.share ?? 0}`}
          hostId={desktopHost.hostId}
          name={desktopHost.name}
          platform={desktopHost.platform}
          onClose={onCloseDesktopHost}
        />
      )}

      {onboardingOpen && !onboardingBlocked && (
        <LazyOnboardingModal
          open
          initialStep={onboardingState?.lastStep ?? 0}
          agents={acpAgents}
          agentSettings={agentSettings}
          onClose={onCloseOnboarding}
          onSaveStep={onSaveOnboardingStep}
          onInstallAgent={onInstallAgent}
          onOneClickSetupAgents={onOneClickSetupAgents}
          onUpdateAgent={onUpdateAgent}
          onCancelAgentJob={onCancelAgentJob}
          onToggleAutoUpdate={onToggleAutoUpdate}
          onRefreshAgents={onRefreshAgents}
          onOpenExtensions={() => onNavigate('marketplace')}
          onOpenDevices={() => onNavigate('mobile')}
          onInsertPrompt={onInsertOnboardingPrompt}
        />
      )}

      {deepLinkQueue.length > 0 && (
        <LazyProviderDeepLinkModal
          preview={deepLinkQueue[0]?.preview ?? null}
          initialHostId={deepLinkQueue[0]?.initialHostId ?? 'local'}
          queueCount={deepLinkQueue.length}
          peers={remotePeers}
          onClose={onShiftDeepLink}
          onCommitted={onCommittedDeepLink}
          onToast={onToast}
        />
      )}

      {importModalOpen && (
        <LazyImportSessionsModal
          open={importModalOpen}
          onClose={onCloseImportModal}
          onImported={onImportedExternalSessions}
          onToast={onToast}
        />
      )}
    </Suspense>
  )
}
