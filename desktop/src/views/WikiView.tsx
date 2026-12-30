import { lazy, Suspense, useCallback } from 'react'
import type { ConfirmRequest } from '../components/ConfirmModal'
import { formatWikiVaultName } from '../features/wiki/WikiControls'
import { useWikiWorkspace } from '../features/wiki/useWikiWorkspace'
import { WikiDocumentPane } from '../features/wiki/WikiDocumentPane'
import { WikiModals } from '../features/wiki/WikiModals'
import { WikiSidebarPane } from '../features/wiki/WikiSidebarPane'
import type { RemotePeerSummary } from '../types'

const LazyWikiGraphModal = lazy(() =>
  import('../features/wiki/WikiGraphModal').then((m) => ({ default: m.WikiGraphModal })),
)
const LazyWikiSyncModal = lazy(() =>
  import('../features/wiki/WikiSyncModal').then((m) => ({ default: m.WikiSyncModal })),
)

interface WikiViewProps {
  hostId: string
  visible?: boolean
  remotePeers?: RemotePeerSummary[]
  onSelectHostId?: (hostId: string) => void
  onOpenSession?: (sessionId: string) => void
  onAskAgentWithPrompt?: (prompt: string, projectId?: string | null, hostId?: string) => void
  onRequestConfirm?: (req: ConfirmRequest) => void
  onToast?: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

/**
 * Thin composition shell for the Shared Knowledge Base (Wiki).
 * State orchestration, sequence fencing, dirty-draft identity binding, and host
 * permission gating live in `useWikiWorkspace`; panes live under `features/wiki/`.
 */
export function WikiView({
  hostId,
  visible = true,
  remotePeers = [],
  onSelectHostId,
  onOpenSession,
  onAskAgentWithPrompt,
  onRequestConfirm,
  onToast,
}: WikiViewProps) {
  const ws = useWikiWorkspace({
    hostId,
    visible,
    remotePeers,
    onSelectHostId,
    onAskAgentWithPrompt,
    onRequestConfirm,
    onToast,
  })
  const handleCloseGraph = useCallback(() => ws.setGraphModalOpen(false), [ws.setGraphModalOpen])
  const handleCloseSync = useCallback(() => ws.setSyncModalOpen(false), [ws.setSyncModalOpen])
  const handleOpenGraphNode = useCallback(
    (slug: string, missing?: boolean) => ws.handleClickWikilink(slug, !missing, slug),
    [ws.handleClickWikilink],
  )

  return (
    <div className="@container/wiki flex h-full min-h-0 flex-1 overflow-hidden" style={{ background: 'var(--bg-app)' }}>
      <WikiSidebarPane
        hostId={ws.hostId}
        activePeer={ws.activePeer}
        onlinePeers={ws.onlinePeers}
        hostOffline={ws.hostOffline}
        canWrite={ws.canWrite}
        canMount={ws.canMount}
        vaults={ws.vaults}
        activeVault={ws.activeVault}
        activeVaultId={ws.activeVaultId}
        loadingVaults={ws.loadingVaults}
        loadingList={ws.loadingList}
        listMode={ws.listMode}
        pages={ws.pages}
        tags={ws.tags}
        selectedTag={ws.selectedTag}
        rawItems={ws.rawItems}
        searchQuery={ws.searchQuery}
        searchResults={ws.searchResults}
        searching={ws.searching}
        selectedSlug={ws.selectedSlug}
        syncStatus={ws.peerSync.syncStatus}
        syncingNow={Boolean(ws.peerSync.syncingHostId)}
        onOpenSyncModal={() => ws.setSyncModalOpen(true)}
        onSwitchHost={onSelectHostId ? ws.requestSwitchHost : undefined}
        onSwitchVault={ws.requestSwitchVault}
        onRefresh={ws.refreshAll}
        onOpenMountModal={() => ws.setMountModalOpen(true)}
        onUnmountActiveVault={ws.handleUnmountActiveVault}
        onChangeSearch={ws.setSearchQuery}
        onChangeListMode={ws.setListMode}
        onSelectTag={ws.setSelectedTag}
        onNewPage={() => ws.startNewPage()}
        onOpenIngestModal={() => ws.setIngestModalOpen(true)}
        onSelectPage={ws.requestSelectPage}
        onCompileRaw={ws.handleCompileRawWithAgent}
      />

      <WikiDocumentPane
        activeVault={ws.activeVault}
        canWrite={ws.canWrite}
        canSaveDraft={ws.canSaveDraft}
        hostOffline={ws.hostOffline}
        canMount={ws.canMount}
        pageDetail={ws.pageDetail}
        selectedSlug={ws.selectedSlug}
        loadingPage={ws.loadingPage}
        draft={ws.draft}
        isDraftDirty={ws.isDraftDirty}
        saving={ws.saving}
        graph={ws.graph}
        rightTab={ws.rightTab}
        rightOpen={ws.rightOpen}
        onChangeRightTab={ws.setRightTab}
        onToggleRightOpen={() => ws.setRightOpen((v) => !v)}
        onOpenFullGraph={() => ws.setGraphModalOpen(true)}
        onUpdateDraft={ws.updateDraft}
        onStartNewPage={() => ws.startNewPage()}
        onStartEdit={ws.startEditCurrent}
        onCancelEdit={ws.cancelEdit}
        onSavePage={() => void ws.handleSavePage()}
        onDeletePage={ws.handleDeleteCurrent}
        onOpenMountModal={() => ws.setMountModalOpen(true)}
        onClickWikilink={ws.handleClickWikilink}
        onSelectPage={(slug) => ws.requestSelectPage(slug)}
        onOpenSession={onOpenSession}
        onAskAgentAboutPage={onAskAgentWithPrompt ? ws.handleAskAgentAboutPage : undefined}
      />

      <WikiModals
        mountModalOpen={ws.mountModalOpen}
        mountPath={ws.mountPath}
        mountName={ws.mountName}
        mountBusy={ws.mountBusy}
        onChangeMountPath={ws.setMountPath}
        onChangeMountName={ws.setMountName}
        onCloseMount={() => ws.setMountModalOpen(false)}
        onSubmitMount={() => void ws.handleMountVault()}
        ingestModalOpen={ws.ingestModalOpen}
        ingestName={ws.ingestName}
        ingestContent={ws.ingestContent}
        ingestBusy={ws.ingestBusy}
        onChangeIngestName={ws.setIngestName}
        onChangeIngestContent={ws.setIngestContent}
        onCloseIngest={() => ws.setIngestModalOpen(false)}
        onSubmitIngest={() => void ws.handleIngestRaw()}
      />

      {visible && ws.graphModalOpen && (
        <Suspense fallback={null}>
          <LazyWikiGraphModal
            open
            canWrite={ws.canWrite}
            vaultName={formatWikiVaultName(ws.activeVault, ws.t)}
            graph={ws.graph}
            activeSlug={ws.selectedSlug}
            tags={ws.tags}
            onClose={handleCloseGraph}
            onOpenNode={handleOpenGraphNode}
          />
        </Suspense>
      )}

      {visible && ws.syncModalOpen && (
        <Suspense fallback={null}>
          <LazyWikiSyncModal
            open
            status={ws.peerSync.syncStatus}
            configuring={ws.peerSync.configuring}
            syncingHostId={ws.peerSync.syncingHostId}
            onClose={handleCloseSync}
            onUpdateSettings={(patch) => void ws.peerSync.updateSyncSettings(patch)}
            onSyncNow={(targetHostId) => void ws.peerSync.triggerSyncNow(targetHostId)}
            onOpenConflictPage={ws.requestOpenConflictPage}
            onAskAgentMergeConflict={onAskAgentWithPrompt ? ws.handleAskAgentMergeConflict : undefined}
          />
        </Suspense>
      )}
    </div>
  )
}
