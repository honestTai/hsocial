# Changelog

All notable changes to **hsocial** are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.8.2] - 2026-12-31

### Added
- **P2P Global Wiki, Live Force Graph & Shared Memory Sync (`desktop/bridge/wiki/`, `desktop/bridge/sync/`, `WikiView.tsx`, `WikiLiveGraphCanvas.tsx`, `WikiGraphCanvas.tsx`)**: Added multi-vault Markdown Global Wiki with live force-directed graph simulation and conflict-safe peer-to-peer Wiki & Shared Memory synchronization across paired devices over Noise encryption.
- **Live Session Topology Canvas, Floating Mini-Map & Split Monitor (`LiveTopologyCanvas.tsx`, `LiveNodeInspectorDrawer.tsx`, `SplitMonitorView.tsx`, `live-topology-layout.ts`, `AgentLiveDock.tsx`)**: Added real-time multi-device / multi-agent session topology canvas, floating mini-topology HUD, split-screen multi-agent monitoring, slide-out node inspector drawer, and refined collaboration & tool activity formatting.
- **Infinite Canvas, Git Worktree Isolation & Session Importers (`InfiniteCanvasStage.tsx`, `desktop/bridge/importers/`, `desktop/bridge/sessions/worktrees.mjs`, `desktop/bridge/project-git.mjs`)**: Added pan/zoom infinite annotation canvas, per-session Git worktree isolation, and one-click session importers for Claude Code, Codex, and T3 Code.
- **Built-in Android Emulator & Device Simulator Control (`desktop/bridge/android-simulator.mjs`, `workspace-simulator.mjs`, `SimulatorPane.tsx`)**: Added native Android Emulator and USB/TCP device discovery, screen capture, input forwarding, and simulator pane integration alongside macOS iOS Simulator control.
- **Android Companion Direct APK Distribution & In-App OTA Remote Updates (`honestTai/hsocial-android` v1.0.1, `website/`, `README.md`)**: Shipped signed zero-GMS Android APK builds (`hsocial_0.8.2_android.apk`) on GitHub Releases and `dl.hsocial.app`, plus in-app SHA-256 verified APK download & remote update feed (`https://hsocial.app/android/latest.json`).

### Changed
- **MIT License, Unified Zero-Shadow Flat UI & Brand Orbit Loader (`LICENSE`, `BrandOrbitLoader.tsx`, `desktop/src/`)**: Relicensed the open-source core & desktop workbench to MIT, unified the desktop interface around a restrained zero-shadow flat aesthetic with the brand orbit logo loader, and refreshed bilingual READMEs and `hsocial.app` around Agent & Device Social workflows.

### Fixed
- **Test/Temp Bridge DAU Isolation & Concise Workbench Guidance (`desktop/bridge/portal-traffic.mjs`, `acp-host.mjs`, `artifacts.mjs`, `file-transfers.mjs`)**: Prevented test and temp-directory bridge runs from polluting production DAU telemetry, kept workbench guidance within the macOS preamble budget, clarified workspace boundary artifact path errors, and resolved cross-device file transfer edge cases.

## [0.8.1] - 2026-12-29

### Added
- **MCP OAuth 2.1 Connectors, Cross-Device Sync & 13-Service Google Suite (`desktop/bridge/mcp/oauth.mjs`, `peer-oauth.mjs`, `sync.mjs`, `catalog-builtin.json`, `google-auth.mjs`, `google-rest.mjs`, `McpCenterView.tsx`, `McpSyncModal.tsx`)**: Redesigned the MCP Control Center with guided OAuth 2.1 connectors, a categorized 46-entry catalog, a docked detail inspector, inline multi-agent sharing, secret-free cross-device MCP sync (`mcp.syncToPeers`), proxied remote OAuth (`mcp.oauthBegin`/`Finish`), and 13 Google services (Workspace MCP plus Forms, Meet, Classroom, and YouTube REST adapters) with per-service toggles, incremental OAuth, and 6 Google Cloud remote MCP entries.
- **Multi-Model Provider Switcher & Draggable Effort Slider (`ProvidersPage.tsx`, `AgentSettings.tsx`, `AgentModelPicker.tsx`, `EffortSlider.tsx`)**: Upgraded multi-model provider management with streamlined per-provider model configuration and added a draggable `EffortSlider` for reasoning-effort control across sessions.
- **Unified Sub-Agent Topology & Collaboration Isolation (`WorkflowCollabPane.tsx`, `WorkflowNodeInspector.tsx`, `SessionSubagentBar.tsx`, `collab-view.ts`, `sessions/collab.mjs`)**: Unified multi-agent and cross-device sub-agent tracking with stricter topology session isolation, real-time status synchronization, and inline node inspection.

### Changed
- **Official Website Agent & Device Social Redesign (`website/`)**: Refreshed `hsocial.app` around multi-agent and multi-device collaboration with an interactive diamond topology showcase, live official marketplace catalog synchronization, and responsive dual-language SSR pages.

### Fixed
- **Antigravity (`agy acp`) Cold-Start Model Catalog Self-Healing (`desktop/bridge/acp-host.mjs`, `desktop/bridge/sessions/projection.mjs`)**: Added cold-start model-catalog verification for Google Antigravity `session/new`, `session/resume`, and `session/load` with automatic fresh-process retries to recover cleanly from transient proxy or network hiccups, tightened model-switch failure handling, and added executor-error taint protection so transient startup glitches no longer surface as `plan model not specified` or `unknown model key`.
- **OAuth SSRF, Path Boundary & Cross-Host UI Race Hardening (`desktop/bridge/mcp/oauth.mjs`, `filesystem.mjs`, `McpDetailView.tsx`)**: Hardened OAuth SSRF, header, and token lifecycle checks, enforced filesystem path boundaries, and guarded against cross-host MCP detail race conditions.

## [0.8.0] - 2026-12-29

### Added
- **Split Workflow Topology Pane & Sub-Agent Delegation Composer (`WorkflowCollabPane.tsx`, `WorkflowGraphCanvas.tsx`, `WorkflowNodeInspector.tsx`, `SubAgentDelegateComposer.tsx`, `workflow-model.ts`, `SmoothCollapse.tsx`)**: Added an interactive split multi-device / multi-agent workflow DAG topology pane with flow-state visuals, node inspector, smooth collapse transitions, and a bottom sub-agent delegation composer while keeping the top collaboration bar read-only.
- **MCP Control Center v2 (`desktop/bridge/mcp/*`, `McpCenterView.tsx`, `rpc/mcp.mjs`)**: Decoupled MCP management from Marketplace into a dedicated Control Center backed by modular discovery, registry, policy store, runtime planner, live file watcher, health probing, v3 config migration, and remote RPC support.
- **Cross-Device File Transfer Inbox & Mobile Handshake Summary (`file-transfers.mjs`, `mobile-link.mjs`, `TopBar.tsx`, `TransferModal.tsx`, `TransferPanel.tsx`)**: Added incoming file transfer inbox summaries to the mobile welcome handshake, pending inbox indicators across desktop navigation and transfer panels, and opening-stage grant race guards.

### Changed
- **Collaboration & Tool Stream UI Redesign (`sessions/collab.mjs`, `CollabRelayCard.tsx`, `ToolRuntimeBadge.tsx`, `MarkdownDocument.tsx`, `table-layout.ts`)**: Added cross-device collaboration protocol projection that merges same-target lifecycle events and renders explicit `Parent -> Child` tree headers and `L`-branch connectors across streams and sidebars in a restrained monochrome hairline style; added semantic runtime brand icons (Python, TypeScript, Node, Rust, Swift, Go, Git, Docker, MCP, Browser, Computer, Shell) with GPU-composited orbital loading, a shared 1s live clock, `<br>` line breaks, and CJK column protection in Markdown tables.
- **Marketplace Remote Icons & Open-Source Mobile Companion Links (`MarketplaceView.tsx`, `README.md`, `README.zh-CN.md`)**: Rendered remote plugin and workspace-app icons in Marketplace cards and linked the open-source iOS (`hsocial-mobile`) and Android (`hsocial-android`) companion repositories.

### Fixed
- **Atomic File Write Hardening & Restrained Workflow Card Styling (`src/core/fsutil.ts`, `WorkflowCollabPane.tsx`, `WorkflowGraphCanvas.tsx`, `index.css`)**: Hardened `writeFileAtomic` with `O_NOFOLLOW` to block symlink write races, and removed decorative left stripes and tinted washes from workflow cards with regression coverage.

## [0.7.8] - 2026-12-28

### Added
- **Official Free Zero-Knowledge Managed Relays & Policy Guard (`relay-server.mjs`, `relay-policy.mjs`, `account-store.mjs`, `mobile-link.mjs`)**: Added official managed free relay nodes backed by Ed25519 `HSRT1` short-lived tickets, per-host rate/device quotas, and an automatic remote-desktop policy guard (`free_relay_desktop_disabled`) while keeping LAN direct and self-hosted private relays unrestricted.
- **AI Tab Ghost Prompt Suggestions (`sessions/suggestions.mjs`, `composer-tab.ts`, `HsocialComposer.tsx`)**: Added context-aware inline prompt completions in the session composer with Tab acceptance and keyboard navigation.
- **Workspace-App Mobile Bridge & `confirmToken` Approval Hardening (`rpc/workspace-apps.mjs`, `acp-host.mjs`, `platform-command.mjs`)**: Exposed sandboxed workspace-app plugin assets and RPC bridges to paired mobile clients, and hardened approval flows with scoped `confirmToken` verification.
- **MCP Tool Annotations & Dual-Language Zero-JS Website SSR (`src/mcp/server.ts`, `website/`)**: Added all 4 standard boolean MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) across all 26 core MCP tools with contract tests, and shipped dual-language Zero-JS SSR (`/` + `/en/*`) with fixed JSON-LD breadcrumbs, `VideoObject.uploadDate` timezone offset, and clean `hreflang` sitemaps.

### Fixed
- **Official Free Relay Live WS Latency & Domain Privacy (`mobile-link.mjs`, `account-store.mjs`, `server.mjs`, `DeviceRelayAndAccountHub.tsx`, `MobileView.tsx`, `SettingsView.tsx`)**: Replaced cold HTTPS `/healthz` latency probes with live WebSocket `ping`/`pong` RTT (plus warmed `/v1/ping` probing for disconnected nodes) so latency accurately reflects real round-trip time instead of TLS handshake overhead, and removed all official relay URLs/domains from desktop UI cards, settings summaries, diagnostics, and pairing defaults.

## [0.7.7] - 2026-12-27

### Added
- **Workspace-App Plugin Host v1 (`PluginAppHost`, `WorkspaceAppManager`, `WorkspaceAppServer`)**: Added a sandboxed workspace-app plugin runtime with sidebar slots, isolated loopback asset serving, plugin manifest v1 JSON schema, Marketplace installation/management, and bilingual developer guides (`docs/en/workspace-plugins.md`, `docs/zh-CN/workspace-plugins.md`).
- **29-Agent ACP Directory & Session Workspace Tabs**: Expanded the built-in ACP agent directory to 29 engines with dedicated harness brand marks; added multi-tab session workspace & artifact pane (`SessionWorkspaceTabBar`, `SessionArtifactPane`), live subagent status bar (`SessionSubagentBar`), composer tab, steer queue, and resumable session event buffering (`session-event-buffer.mjs`).
- **macOS Developer ID Signing / Apple Notarization, Homebrew Cask & Microsoft Store MSIX Pipeline**: Added bottom-up Mach-O signing & Apple notarization automation (`desktop/scripts/notarize-macos.mjs`), official Homebrew Cask formula (`brew install --cask honestTai/tap/hsocial`), and the Windows Microsoft Store `runFullTrust` MSIX packaging pipeline (`desktop/scripts/pack-msix.mjs`, `desktop/scripts/gen-msix-assets.mjs`).
- **Website strict ZH/EN isolation & mobile navigation**: Enforced zero mixed-language leakage across all 9 pages on `hsocial.app` with a responsive mobile navigation drawer and dedicated Privacy & Support pages.

### Fixed
- **`hsocial-chrome` MCP workspace roots negotiation (`mcp-hub.mjs`, `mcp-workspace.mjs`, `chrome-stdio.mjs`)**: Fixed `Access denied: path ... is not within any of the configured workspace roots` errors with `chrome-devtools-mcp@1.17+` by implementing standard MCP `roots` capability & `roots/list` negotiation across both HTTP `McpHub` and a lightweight stdio adapter for Antigravity, Codex, and Claude Code — strictly scoped to the active session workspace while blocking filesystem roots, `$HOME`, `~/.hsocial` state/credentials, symlinks, and hard links.
- **Intel macOS (`x86_64`) Swift compilation & Linux CI test determinism**: Broke up the chained `CGEventMask` bitwise expression in `desktop/native/WorkspaceControl.swift` so `macos-15-intel` Swift builds succeed cleanly, and made `tests/website-attribution.test.ts` platform-deterministic on Ubuntu CI runners.

## [0.7.6] - 2026-12-27

### Added
- **Scheduled task session isolation (`Sidebar`, `TopBar`, `NewSessionView`, `MobileView`)**: Separated scheduled-job runs into a dedicated **Scheduled** sidebar tab grouped by job with scoped tidy/archive actions, a TopBar quick-jump pill, `NewSessionView` & `MobileView` isolation, and session index v3 metadata persistence (`origin`, `scheduleId`, `scheduleName`, `scheduleRunId`).
- **Loopback Byte-Range local media streaming (`MediaStreamServer`, `FilePreviewPane`)**: Added an authenticated loopback-only HTTP/1.1 Byte-Range streaming server (`206 Partial Content`, `HEAD`, `416`, TOCTOU invalidation) for local video and audio previews (`MP4`, `MOV`, `WebM`, `MP3`, `M4A`, `WAV`) so large media files start instantly, seek smoothly, and avoid WKWebView `blob:` memory spikes.

### Changed
- **Desktop UI session rendering & Bridge/RPC modularization**: Overhauled long-thread performance with thread windowing, cached Markdown AST parsing (`MarkdownDocument`), single-flight session refreshers, LRU session detail caching, batched file probes, a shared `BridgeEventHub`, and declarative workbench view/panel registries; modularized the Bridge session repository, digest prioritization, RPC registry, outbound frame queue, and event log for lower memory overhead and faster cold startup.

### Fixed
- **Desktop startup crash (React error `#310`, fixes #14)**: Moved 20 `useCallback`/`useMemo` hooks in `App.tsx` ahead of early boot returns and added a static TypeScript AST regression test verifying Rules of Hooks across `desktop/src/**/*.{ts,tsx}`.
- **Native window lifecycle & Dynamic Island focus handoff (`lib.rs`, `deeplink.rs`, `island.rs`)**: Unified `show_main_window` / `hide_main_window` behavior for macOS close-to-hide and Dock reopen (never focusing the auxiliary Dynamic Island HUD), added defensive main-window recreation, and ensured clean exit on Windows/Linux when auxiliary windows are open.
- **Windows 8.3 short-path canonicalization in `FileTransfers`**: Switched `FileTransfers.init()` from JS `realpathSync` to `realpathSync.native` to match `fs/promises.realpath` (`GetFinalPathNameByHandleW`), preventing spurious attachment write/preview failures on Windows paths containing 8.3 short segments.

## [0.7.5] - 2026-12-26

### Added
- **Unified cross-platform Scheduler (`SchedulesView`, `SchedulerService`)**: Schedule Cron, interval (with optional active time windows), and one-shot jobs across macOS, Windows, and 24/7 headless Linux nodes (`daemon.mjs`). Supports AI session, personal assistant (`bot_task`), and zero-token shell command executors with conditional AI escalation, Dynamic Island status integration, run history, failure circuit-breaker alerts, and natural-language scheduling via the built-in `schedule` MCP tool.
- **Secret-free `hsocial://` provider deep-link import (with `ccswitch://` compatibility)**: Registered the `hsocial://` custom URL scheme across macOS, Windows, and Linux with single-instance takeover (`tauri-plugin-single-instance`). Incoming URLs are staged directly over private Rust→Bridge stdio IPC (never broadcast to WebViews) and previewed redacted in `ProviderDeepLinkModal` with connectivity testing, model auto-pick, and target-device selection (local or paired remote hosts), plus a manual paste-link entry in `ProvidersPage`.
- **Live System Memory & Process Footprint Telemetry (`SystemMemoryPopover`)**: Added a top-bar memory pill, Command Palette shortcut, and Settings performance panel showing physical RAM breakdown, Swap, live trend charts, remote-device switching, and hsocial process breakdown (Tauri, Bridge V8 heap, AI agents, terminals, browser, MCP) across macOS (`vm_stat`), Linux (`/proc/meminfo`), and Windows (`tasklist`), with one-click Markdown diagnostic snapshot copy.
- **Full-screen Artifact preview & inline chat images (`SessionPreviews`)**: Artifact cards display live generation progress and open into a full-screen viewer (`Esc` to return to chat); attached images and local images referenced in replies render inline with thumbnail streaming support for large images.
- **3-tier Marketplace, cross-agent MCP hub & split session storage**: Upgraded marketplace source organization, machine-wide cross-agent MCP hub management, and split session persistence.
- **Website-synced bilingual in-app Changelog**: `UpdatePanel` and `UpdateModal` now share curated Chinese/English release notes (`website/src/changelog.json`) with the official website and switch automatically with the desktop UI language, with bilingual signed-note fallback and strict XSS-safe text rendering.

### Fixed
- **External link handoff on macOS & Windows**: Native AppKit handoff on macOS avoids routing clicked external URLs into running `--headless` or `--user-data-dir=` automation browsers (keeping your primary Chrome active); Windows now uses `ShellExecuteW` directly without `cmd.exe` truncation or console flash.
- **Embedded browser & core BrowserManager lifecycle**: Improved auto/shared-Chrome/isolated-window mode selection (`BrowserPane`), automatic Linux headless detection (`DISPLAY`/`WAYLAND_DISPLAY`) and `XDG_CONFIG_HOME` Chrome path support, orphan headless browser reaping, and fast process-tree shutdown across macOS, Windows (`taskkill`), and Linux.
- **Bug feedback modal performance & URL length safety**: Cached sanitized crash logs during typing, asynchronously probed `gh` CLI login without blocking browser submission, and safely truncated long Chinese GitHub Issue URLs at code-point boundaries while preserving the full clipboard copy.

## [0.7.4] - 2026-12-25

### Added
- **Automatic marketplace plugin updates & one-click update UI**: `MarketplaceManager` now detects newer semver releases and same-version SHA-256 hotfixes, automatically updates enabled official marketplace plugins in the background on startup and every 6 hours (with an opt-out toggle in Marketplace, toast notifications via `marketplace:autoUpdated`, single-flight concurrency protection, and automatic rollback to the previous working version if an update fails to load). Added per-card `vOld → vNew` Update buttons, `↑N` badge, and one-click `Update All` in `MarketplaceView`, plus `marketplace.update` / `marketplace.setAutoUpdate` RPCs on desktop and headless Linux daemons.
- **Clickable external links in inline Markdown & messages**: Added `markdown-inline.ts` tokenizer and `ExternalLinkText` across `SessionView`, `BotsView`, and `MobileView` to safely render bare HTTP(S) URLs, `<url>` autolinks, `www.` links, and standalone code-wrapped URLs as clickable external links.

### Fixed
- **macOS Dynamic Island white border & corner bleed**: Cleared `#root` background for the `?window=island` HUD from frame 0 (`index.html` pre-paint `hs-island` class + `index.css` transparent `#root` / `color-scheme: dark`), aligned pill dimensions to integer points, and hardened `island.rs` (`WebviewWindowBuilder::background_color(0,0,0,0)`, pure borderless style mask via `minimizable(false)/maximizable(false)/closable(false)`, `setOpaque: false`, `clearColor`, `invalidateShadow`).
- **Marketplace state persistence on restart**: Added missing `await` calls on `ensureSecurePrivateDir` and `readPrivateJsonStrict` in `MarketplaceManager` so custom registry URLs and plugin auto-update preferences reliably reload across restarts.

## [0.7.3] - 2026-12-25

### Added
- **One-click Google Antigravity CLI (`agy`) install & auto-update**: `AgentManager` now supports installing and updating Google Antigravity CLI directly from official release manifests with strict `storage.googleapis.com` host allowlisting, `SHA-512` verification, proxy support, atomic staging into `~/.hsocial/agents/managed/antigravity/bin/`, and spawn-free version tracking via `manifest.json` (while preserving system-installed `agy` self-updates).
- **Signed-in official account status & account name display**: `agentLogin.status` now verifies Antigravity OAuth sign-in via single-provider `OAuthQuotaReader.readAntigravity()` (reusing the 45s cache without probing unrelated providers) and surfaces non-secret local account display labels (`email` / display name) for Antigravity, Claude Code, and Codex in `AgentAccount` (showing signed-in status, account name, and a "Switch account" action instead of "Sign in").

### Fixed
- **Windows Antigravity CLI (`agy.exe`) detection**: `resolveBinary` in `acp-host.mjs` and `agySearchDirs` in `oauth-quota-reader.mjs` now search `%LOCALAPPDATA%\agy\bin`, `%LOCALAPPDATA%\Programs\Antigravity\bin`, `~/.hsocial/agents/managed/antigravity/bin`, and macOS `/Applications/Antigravity.app/Contents/Resources/app/bin` even when GUI `PATH` is stale.
- **Safe Windows binary replacement & quota cache refresh**: Closes idle agent processes before replacing managed binaries on Windows and invalidates the OAuth quota cache after agent install/update or sign-in.

## [0.7.2] - 2026-12-25

### Added
- **Self-contained bundled Node.js + npm/npx runtime**: Packaged desktop installers on macOS and Windows now bundle a verified standalone Node.js runtime (`runtime/node/`) with hardened-runtime JIT entitlements (`NodeEntitlements.plist`) and macOS `otool -L` standalone verification — eliminating the external Node.js prerequisite for fresh installs. Bundled `runtime/node/` is appended at the tail of child `PATH` as a fallback so any externally installed Node.js (`nvm`, `fnm`, `Volta`, Homebrew, or Windows `nodejs`) stays preferred in project terminals and Agent commands.
- **In-app crash diagnostics & one-click GitHub Issue feedback**: Captures UI (`ErrorBoundary`, `window.error`, `unhandledrejection`), Bridge (`uncaughtException`, `unhandledRejection`), and native Rust panic / unexpected Bridge exit reports locally under `~/.hsocial/state/crash-reports/` (`0600`, `O_NOFOLLOW`, 256 KiB rotation). Adds a `BugFeedbackModal` with strict local redaction of secrets, cookies, emails, private IPs, and home paths, live redacted Markdown preview, `.md` export, pre-filled browser Issue flow, and optional confirmed `gh` CLI submission (local-only, never exposed to remote peers).
- **Rich Usage Analytics & Session Ledger**: Redesigned Usage view with paginated, searchable, filterable session-level token ledgers (`usage.sessions`), 30-day & hourly breakdowns, token composition (cache read/write, input, output), active relay indicators on OAuth quota rows, and cross-device remote usage parity.
- **Model Provider Switcher upgrades**: Unified official account + provider route summary bar, live inline OAuth quota bars, selective read-only preview & import modal for local CC Switch entries (`providers.previewCcSwitch`), post-switch receipts with redacted config previews, and automatic quota cache invalidation on provider switch.
- **Codex Fast Mode (`serviceTier`) & session telemetry**: Support toggling Codex fast mode (`serviceTier`) per session and improved live context/compaction handoff and session telemetry in the composer, top bar, and session view.

### Changed
- **macOS runtime codesigning**: `pack-runtime.mjs` now also signs bundled `node`, native `.node` addons, and `spawn-helper` when `APPLE_SIGNING_IDENTITY` is configured, preparing packaged `.app`/`.dmg` builds for clean Apple Notarization.

### Fixed
- **Antigravity (`agy`) quota & `gh` CLI discovery in packaged macOS/Windows apps**: `OAuthQuotaReader` and `DiagnosticsManager` now probe standard user and package-manager install directories (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `/Applications/Antigravity.app/...`, and Windows user/local bin paths) when launched from Finder/Dock with a minimal GUI `PATH`, preventing Antigravity quota cards from disappearing and `gh` submission checks from falsely reporting not installed.
- **Windows crash-log symlink guard**: Added an explicit `lstatSync().isSymbolicLink()` check in `appendCrashLine()` alongside `O_NOFOLLOW` so crash logs refuse to follow symlinks on Windows where `fs.constants.O_NOFOLLOW` is unavailable.

## [0.7.1] - 2026-12-24

### Fixed
- **Desktop auto-update restart on macOS & Windows**: Fixed a bug where `emitEvent()` in `bridge/server.mjs` dropped the final `updater:status` (`phase: "restarting"`) event after `onBeforeExit` set `disposal`, preventing the Tauri desktop host from exiting so the swap script / silent Windows installer could finish replacing the app.
- **Rust host exit guard**: `BridgeClient` now triggers host exit and locks `closing = true` (preventing Bridge respawn) on both `updater:status` (`restarting`) events and `updater.install` RPC replies.
- **macOS updater staging cleanup**: `swapScript` now removes its temporary `.hsocial-update-*` staging directory if it aborts or times out before swapping `/Applications/hsocial.app`.

## [0.7.0] - 2026-12-24

### Added
- **Windows native hardware Remote Desktop host (`desktop/native/remote-desktop-win`)**: Standalone Rust helper (static CRT, zero extra runtime install) using DXGI Desktop Duplication capture, GPU NV12 conversion, Media Foundation H.264 High profile encoding (hardware with software fallback), per-monitor DPI v2, clipboard sync, and `SendInput` keyboard/mouse/wheel/text replay — enabling macOS, Windows, and iPhone to view and control Windows PCs.
- **Live device hardware telemetry**: Real-time CPU, memory, and disk usage per linked device shown right beside each host in the sidebar device tree, with full hardware details on hover.
- **Redesigned bilingual macOS & Windows installers**: Studio Light Retina `@2x` macOS `.dmg` (`660 × 420 pt` / `1320 × 840 px @ 144 DPI`) with bilingual drag-to-Applications canvas and custom volume icon; branded Windows NSIS `.exe` and WiX `.msi` installers with Obsidian + Fox Orange sidebar/headers, dedicated install/uninstall icons, automatic Simplified Chinese / English localization, and reproducible asset generation (`npm --prefix desktop run gen:installer`).
- **Personal assistant on a server**: Assistants live only on a cloud server and keep working while your computer is off. Their base, the agent and model they run on, is chosen automatically or by you, on the desktop and the phone. They handle mail, calendar, research and documents, run scheduled tasks, and show every mail as a card before it is sent.
- **Google sign-in**: One sign-in gives the assistant and all agents Google's official MCP servers for Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks, Contacts and Chat. Builds need their own Google client, see [docs/en/google-sign-in.md](docs/en/google-sign-in.md).
- **Add a server in one step**: Enter an address and password; hsocial installs the version it ships with, including the relay, sets up HTTPS and pairs.
- **Connect a relay with an address and a key**: hsocial finds the right path and a model and switches at once. A provider can be copied to another of your devices, or an agent sets it up for you; the key goes into a separate box and never into the chat.
- **Official sign-in for agents**: Sign in to Claude Code, Codex, Kimi Code and Antigravity from the settings, also for a server. The agent's own command does the sign-in and keeps the account.
- **Settings per agent**: Choose the model new sessions start with, and whether a message sent while the agent works steers it or waits in the queue. Codex can be steered now.
- **Memory**: Tell any agent to remember something and all agents on that device know it. Secrets are refused.
- **Terminal on servers**: Open a terminal of a paired server in the side panel. Kimi Code can be installed there with one click.
- **Remote desktop between your devices**: Any linked computer with full access (or allowed on its device page) can be used from the side panel on the Mac or Windows app and on the phone, and a computer can also be controlled from the phone. Servers still never control your computers.
- **See the phone's screen on a computer**: On the phone, choose "投屏到 …" under Remote; the computer opens the phone's screen in a window. iOS only lets you start it on the phone, and the computer can watch but not touch.
- **Copied providers keep the main model**: Copying a provider to another device now also carries the model each tool should start with.

### Changed
- **Usage page**: Shows the quota left first, then what was used and by whom, for each device.
- **Pair once, reach every device**: A computer you paired introduces your devices to each other, so a phone or another computer reaches a server directly, also while that computer is off. Access is never higher than it was through that computer, and removing a device there removes it everywhere.
- **All devices in the sidebar**: Sessions of every device are listed together.
- **Servers never control your computer**: Access goes one way. Access that servers got from earlier versions is removed.
- **Automatic connection**: Devices use the local network when they share one and otherwise the fastest of up to four relays. They switch by themselves when a relay fails or the local network returns. The manual relay choice is gone; details are under Advanced.
- **Shared MCP servers**: A server added to any agent is available to all of them and runs once per machine. Duplicates are merged.

### Fixed
- Adding an MCP server from the market failed with "not found".
- Automatic pairing after a server installation never completed.
- A server installation reported success although the service did not start, and the service could not find the installed agents.
- A server installed from the desktop no longer gets full access to that desktop by default.
- Fixed a process-exit race in `pack-runtime.mjs` when verifying `remote-desktop.exe` on headless Windows CI runners.

## [0.6.0] - 2026-12-23

First public open-source release of **hsocial** (AGPL-3.0).

### Added
- **Pure Open-Source Core & Hot-Loadable Plugin Architecture**: Decoupled social platform adapters into external marketplace packages (`~/.hsocial/plugins/<id>/`). Core provides the unified CLI, 26-tool stdio MCP runtime, generic Chrome CDP capture framework, and frozen Plugin SDK (`src/core/plugin-sdk.ts`).
- **4K / 60fps Hardware Remote Desktop (macOS)**: Native Apple `ScreenCaptureKit + VideoToolbox` H.264 streaming with adaptive RTT congestion/bitrate control (up to 60 Mbps on LAN, smooth scaling on 4G/5G), multi-display switching, clipboard sync, desktop & iPhone touch/gesture control, and per-device Noise E2EE kill switch.
- **Local Privacy-First Voice Input**: Native macOS `AVAudioEngine + SFSpeechRecognizer` speech dictation with live audio level waveform, pause/resume, and smart CJK + English spacing/punctuation, plus seamless Web Speech API fallback on Windows & Linux.
- **Silent Background Computer Control (macOS)**: Native `Accessibility + ScreenCaptureKit + Apple Vision` window-targeted automation that never steals your mouse or foreground focus, with hardcoded exclusion of password managers, macOS security dialogs, and hsocial's own approval UI. Every step returns the recognised words with their positions next to the picture, and clicking a field, typing and sending run as one batch that checks where the text landed before it sends.
- **Model Provider Switcher**: Manage and switch 30+ third-party API providers per Agent (Claude Code, Codex, Kimi Code, Gemini, Qwen Code, OpenCode), import presets from CC Switch, and push encrypted configs to paired desktops and headless Linux nodes (credited under MIT in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
- **Integrated Workspace Tools**: Built-in project PTY terminal (`Ctrl+\``) with one-click `Run` on shell blocks, embedded isolated/Chrome browser stage, interactive Artifact & multi-format document preview (`HTML`, `PDF`, `DOCX`, `XLSX`, `PPTX`, `CSV`, `SVG`, `Markdown`), macOS Dynamic Island status, selection-to-reply, and 1d–30d usage telemetry.
- **Bilingual Documentation & Community Templates**: Complete English and Simplified Chinese documentation (`README.md`, `README.zh-CN.md`, `desktop/README.md`, `deploy/linux-node/README.md`, `docs/en/*`, `docs/zh-CN/*`), `CONTRIBUTING.md`, `SECURITY.md`, and GitHub Issue/PR templates.

### Changed
- **Decentralized Zero-Cloud Architecture**: Removed cloud account systems, license/CDK gating, and hosted official relay dependencies. All paired devices communicate directly over LAN/Tailscale or optional self-hosted zero-knowledge WebSocket relays using Noise IK / IKpsk1.
- **Clean Open-Source Build Pipeline**: Removed frontend code obfuscation from the open-source desktop Vite build, pruned unused legacy dependencies, and added `macos_arm64` to `.github/workflows/desktop-release.yml`.

### Fixed
- **Antigravity Session Start**: One slow MCP server no longer holds up every new session for the full 7 seconds. The session starts once the other servers are ready; tools of a late server are available from the next message on.

## [0.5.0] - 2026-12-21

### Added
- Multi-device peer mesh, headless Linux execution node (`deploy/linux-node/`), persistent personal assistants, cross-device task delegation (`workbench_agents` MCP), encrypted file transfer, and bilingual Chinese/English desktop UI.

## [0.4.0] - 2026-12-16

### Added
- Side-by-side multi-format document preview (`PDF`, `DOCX`, `XLSX`, `HTML`), multi-account UID auto-reconciliation, Chrome `autoConnect` background capture, and native macOS/Windows installers.
