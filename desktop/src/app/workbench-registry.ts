import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

export {
  getSidePanelDescriptor,
  getWorkbenchViewDescriptor,
  SIDE_PANEL_REGISTRY,
  WORKBENCH_VIEW_REGISTRY,
  type FeatureRetentionMode,
  type SidePanelPluginDescriptor,
  type WorkbenchViewDescriptor,
} from './workbench-descriptors'

/**
 * Lazy-loaded secondary workbench views.
 * Keeps initial WebView bundle parse time and resident memory low while preserving
 * synchronous startup for `new-session` and `session`.
 */
export const LazyProjectsView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../views/ProjectsView').then((m) => ({ default: m.ProjectsView })),
)
export const LazyArtifactsView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../views/ArtifactsView').then((m) => ({ default: m.ArtifactsView })),
)
export const LazyMcpCenterView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../views/mcp/McpCenterView').then((m) => ({ default: m.McpCenterView })),
)
export const LazyPluginAppHost: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/PluginAppHost').then((m) => ({ default: m.PluginAppHost })),
)
export const LazySchedulesView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../views/SchedulesView').then((m) => ({ default: m.SchedulesView })),
)
export const LazyWikiView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../views/WikiView').then((m) => ({ default: m.WikiView })),
)
export const LazySplitMonitorView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../features/sessions/split/SplitMonitorView').then((m) => ({ default: m.SplitMonitorView })),
)
export const LazyMarketplaceView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../views/MarketplaceView').then((m) => ({ default: m.MarketplaceView })),
)
export const LazyUsageView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../views/UsageView').then((m) => ({ default: m.UsageView })),
)
export const LazyBotsView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../views/BotsView').then((m) => ({ default: m.BotsView })),
)
export const LazyMobileView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../views/MobileView').then((m) => ({ default: m.MobileView })),
)
export const LazySettingsView: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../views/SettingsView').then((m) => ({ default: m.SettingsView })),
)

/**
 * Lazy-loaded pluggable right-hand tool panel plugins & heavy document viewers.
 * Prevents PDF.js (~865 kB), Xterm.js (~334 kB), and auxiliary tool panes from loading
 * into the initial WebView heap until the user actually opens them.
 */
export const LazyProjectInspectorPane: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/ProjectInspectorPane').then((m) => ({ default: m.ProjectInspectorPane })),
)
export const LazyBrowserPane: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/BrowserPane').then((m) => ({ default: m.BrowserPane })),
)
export const LazyComputerPane: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/ComputerPane').then((m) => ({ default: m.ComputerPane })),
)
export const LazySimulatorPane: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/SimulatorPane').then((m) => ({ default: m.SimulatorPane })),
)
export const LazyFilePreviewPane: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/FilePreviewPane').then((m) => ({ default: m.FilePreviewPane })),
)
export const LazyTerminalDock: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/TerminalDock').then((m) => ({ default: m.TerminalDock })),
)
export const LazyPdfViewerStage: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/PdfViewerStage').then((m) => ({ default: m.PdfViewerStage })),
)

/**
 * Lazy-loaded global modals & overlays (only fetched when opened).
 */
export const LazyAccountsModal: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/AccountsModal').then((m) => ({ default: m.AccountsModal })),
)
export const LazyBugFeedbackModal: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/BugFeedbackModal').then((m) => ({ default: m.BugFeedbackModal })),
)
export const LazyTransferModal: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/TransferModal').then((m) => ({ default: m.TransferModal })),
)
export const LazyOnboardingModal: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/OnboardingModal').then((m) => ({ default: m.OnboardingModal })),
)
export const LazyProviderDeepLinkModal: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/ProviderDeepLinkModal').then((m) => ({ default: m.ProviderDeepLinkModal })),
)
export const LazyImportSessionsModal: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/ImportSessionsModal').then((m) => ({ default: m.ImportSessionsModal })),
)
export const LazyRemoteDesktop: LazyExoticComponent<ComponentType<any>> = lazy(() =>
  import('../components/RemoteDesktop').then((m) => ({ default: m.RemoteDesktop })),
)
