# Workspace App Plugin Specification (v1)

**English** · [简体中文](../zh-CN/workspace-plugins.md)

> **Status**: This specification defines the hsocial `v1` Workspace App Plugin protocol (`kind: "workspace-app"`): package layout, manifest schema, isolated UI container contract, Host Bridge SDK, native Scheduler integration, and security boundaries. It serves as the single contract shared by the **hsocial core host** and **independent vertical workbench plugins** (such as a Creator Analytics Workbench or Video Studio Workbench) without polluting the open-source core.

---

## 1. Goals & Architectural Boundaries

The hsocial open-source core remains **business-agnostic**. Building on top of platform adapter plugins (`kind: "plugin"`, see [Plugin SDK & Marketplace](plugins.md)), Workspace App Plugins (`kind: "workspace-app"`) package vertical dashboards, multi-platform adapters, MCP servers, Skills, and scheduled jobs into one installable bundle:

1. **Single-Package Delivery, Zero Core Changes**: Installing one plugin adds **one sidebar button** and automatically wires its bundled platform adapters, MCP server, Skills, and schedule templates into hsocial. Disabling or uninstalling removes every entry cleanly.
2. **Progressive Releases & Dynamic Capability Discovery**: Plugins can start small (e.g., `x` + `youtube` in v1) and ship additional platforms in later updates. Plugin UIs MUST render dynamically from runtime active platforms — **never hardcode locked gray placeholder cards** — and analytics views should provide a platform scope switcher (`All` / single platform).
3. **Reuse Native Host Primitives (No Reinventing)**:
   - Scheduled jobs write directly into hsocial's native **Scheduler** (`SchedulerService`, supporting both local desktop and 24/7 headless Linux nodes);
   - Agent tools mount automatically into **McpHub** and **Skills Hub**, making them immediately usable by Claude Code, Codex, Antigravity, Gemini CLI, Cursor, and Assistants;
   - Browser credential capture, 4K Byte-Range media streaming, and `confirm: true` write approval gates are all provided by the host.
4. **Cross-platform UI isolation**. Plugin UIs use `window.hsocial` to exchange JSON-RPC 2.0 messages in a sandboxed desktop iframe or an isolated mobile WebView. Headless Linux nodes can serve UI files and execute plugin calls for paired devices without starting a local UI server.

---

## 2. Package Layout & Distribution

Workspace App Plugins reuse `~/.hsocial/plugins/<plugin-id>/` and the Marketplace `.tgz` pipeline (SHA-256 verification, symlink rejection, path-traversal protection, and automatic load-failure rollback):

```text
~/.hsocial/plugins/<plugin-id>/
├── manifest.json          # Required: metadata, sidebar entry, UI, capabilities, schedules, permissions
├── ui/                    # Optional (omit for headless-only packs): self-contained static frontend bundle
│   ├── index.html         # Must work fully offline with no host-private paths
│   └── assets/
├── platforms/             # Optional: bundled platform adapters reusing the Core Plugin SDK
│   ├── x/
│   │   ├── manifest.json
│   │   └── index.cjs
│   └── youtube/
│       ├── manifest.json
│       └── index.cjs
├── mcp/                   # Optional: aggregated MCP server auto-mounted for all Agents
│   └── server.mjs
├── skills/                # Optional: domain SOPs/skills auto-discovered by all Agents
│   └── <skill-name>/SKILL.md
└── service.mjs            # Optional: isolated local worker subprocess managed by the host
```

> **Safety invariants**:
> - `plugin-id` MUST match `^[a-z0-9][a-z0-9_-]{0,40}$`.
> - Relative paths MUST NOT contain `..`, NUL bytes, or absolute roots; symlinks are rejected (`O_NOFOLLOW` + `realpath` boundary checks).
> - Maximum archive size: `64 MiB`.

---

## 3. `manifest.json` Specification (`kind: "workspace-app"`)

Machine-readable JSON Schema: [workspace-plugin-manifest.v1.schema.json](../schemas/workspace-plugin-manifest.v1.schema.json).

### 3.1 Top-Level Fields

| Field | Required | Type | Description |
| --- | :---: | --- | --- |
| `id` | Yes | `string` | Unique plugin ID matching its directory name (e.g. `creator-suite`) |
| `kind` | Yes | `"workspace-app"` | Identifies a Workspace App Plugin (distinct from single-platform `"plugin"`) |
| `protocolVersion` | Yes | `"1"` | Protocol major version (`"1"`) |
| `name` / `enName` | Yes / No | `string` | Localized display names |
| `version` | Yes | `string` | SemVer version (e.g. `1.0.0`) |
| `minHostVersion` | No | `string` | Minimum compatible hsocial host version (e.g. `0.8.0`) |
| `enabled` | No | `boolean` | Enabled flag (default `true`) |
| `sidebar` | Conditional | `object` | Required when `ui` is declared: `{ label, enLabel?, icon, order?, badgeKey? }` |
| `ui` | No | `object` | `{ entry, themeTokens?, retention? }` (`"unmount" \| "keep-alive"`) |
| `provides` | No | `object` | `{ platformsDir?, mcp?, skillsDir?, service? }` |
| `schedules` | No | `array` | Schedule templates registered directly into native `SchedulerService` |
| `permissions` | Yes | `string[]` | Least-privilege capability list (undeclared calls fail with `FORBIDDEN`) |

### 3.2 Example `manifest.json` (Initial v1.0 with X + YouTube)

```json
{
  "$schema": "https://hsocial.app/schemas/workspace-plugin-manifest.v1.schema.json",
  "id": "creator-suite",
  "kind": "workspace-app",
  "protocolVersion": "1",
  "name": "自媒体工作台",
  "enName": "Creator Suite",
  "version": "1.0.0",
  "minHostVersion": "0.8.0",
  "description": "多平台自媒体数据分析看板、评论互动与 Agent 协同套件。",
  "enDescription": "Multi-platform creator analytics dashboard, comments workflow, and Agent toolset.",
  "sidebar": {
    "label": "自媒体",
    "enLabel": "Creator",
    "icon": "radio",
    "order": 10,
    "badgeKey": "pending_comments"
  },
  "ui": {
    "entry": "ui/index.html",
    "themeTokens": true,
    "retention": "keep-alive"
  },
  "provides": {
    "platformsDir": "platforms",
    "mcp": {
      "id": "creator-suite",
      "entry": "mcp/server.mjs",
      "transport": "stdio"
    },
    "skillsDir": "skills"
  },
  "schedules": [
    {
      "id": "sch_creator_sync_stats",
      "name": "Sync platform metrics & comments",
      "defaultEnabled": true,
      "preferredHost": "linux_or_local",
      "permission": "readonly",
      "trigger": {
        "kind": "cron",
        "expr": "0 21 * * *"
      },
      "executor": {
        "kind": "shell_command",
        "command": "hsocial run creator-suite sync-stats"
      }
    },
    {
      "id": "sch_creator_hot_radar",
      "name": "Topic radar with AI escalation",
      "defaultEnabled": true,
      "preferredHost": "linux_or_local",
      "permission": "readonly",
      "trigger": {
        "kind": "interval",
        "everyMinutes": 120
      },
      "executor": {
        "kind": "shell_command",
        "command": "hsocial run creator-suite radar-poll",
        "escalate": {
          "onNonZeroExit": false,
          "matchRegex": "ESCALATE_TOPIC",
          "agentPrompt": "Summarize newly triggered high-signal topics and export 3 actionable angles to exports/.",
          "permissionMode": "readonly"
        }
      }
    }
  ],
  "permissions": [
    "platforms.read",
    "platforms.write_confirm",
    "browser.capture",
    "schedules.manage",
    "datasets.read",
    "datasets.write",
    "agents.launch",
    "storage.private"
  ]
}
```

---

## 4. Permission Model (`permissions`)

Every privileged host bridge call checks the plugin's declared permissions before execution:

| Permission | Scope | Guardrail |
| --- | --- | --- |
| `platforms.read` | List active platforms, invoke `READ_ACTIONS` allowlisted actions, inspect account health summaries | Never returns plaintext cookies, tokens, or device secrets |
| `platforms.write_confirm` | Request non-read-only platform actions (`item publish`, `comment add`, etc.) | **Always gated by host server-issued one-time `confirmToken` + explicit approval** (desktop modal or paired mobile approval); plugins cannot forge approval |
| `browser.capture` | Trigger host browser capture / account management dialog | Credentials persist atomically in `~/.hsocial/accounts/` (`0600`); plugins receive only status & public display metadata |
| `schedules.manage` | Read/write schedules owned by this plugin (`sourcePlugin === pluginId`) | Cannot mutate user-owned or other plugins' jobs; bound by host permission ceiling |
| `datasets.read` / `datasets.write` | Query, score (`structured-data.mjs`), and append structured analytics datasets | Public redacted structured metrics only |
| `agents.launch` | Open a new Agent session draft prefilled with dashboard context and prompt | Opens draft for user review; inherits session permission mode and host guardrails |
| `media.stream` | Mint loopback Byte-Range streaming URLs for local audio/video previews | Reuses `media-server.mjs` scoped grants; no arbitrary filesystem reads |
| `storage.private` | Read/write `~/.hsocial/plugin-data/<plugin-id>/` | `0700` dir / `0600` atomic writes; never store account credentials |
| `service.spawn` | Spawn optional `provides.service` worker subprocess | Lifecycle managed by host; terminated immediately on disable/uninstall |

---

## 5. Native Scheduler Integration

Workspace plugins **MUST NOT** build parallel cron loops. All recurring data sync, health checks, and reviews integrate directly with hsocial's native `SchedulerService`:

1. **Strict Schema Alignment**: `schedules[]` uses the validated `trigger` (`cron` / `interval` / `once`) and `executor` (`shell_command` + optional `escalate`, `agent_session`) definitions aligned with `desktop/bridge/schedule-expr.mjs` and `desktop/bridge/scheduler-service.mjs`.
2. **Ownership Tagging (`sourcePlugin`)**: Jobs registered by a plugin carry `sourcePlugin: "<plugin-id>"` and a stable ID matching `^sch_[a-zA-Z0-9_-]{4,48}$`.
3. **Bi-Directional Live Sync**: Toggling enabled state, switching execution host (local vs paired 24/7 Linux node), or running a job in either the plugin view or hsocial's native **Schedules** view updates the same single source of truth; scheduled runs appear in the native **Scheduled** sidebar tab.
4. **Clean Teardown**: Disabling a plugin pauses its owned schedules; uninstalling pauses or deletes them cleanly upon confirmation.

---

## 6. Isolated UI Container & Theme Contract

- **Loopback Scoped Serving**: The desktop Bridge serves `ui/` over `127.0.0.1` with per-session scoped tokens and strict path/symlink validation (matching `media-server.mjs`).
- **Sandbox Isolation**: `PluginAppHost` mounts `ui/index.html` with `sandbox="allow-scripts allow-forms allow-downloads"` — no `allow-same-origin` access to host storage and no direct access to Tauri internals.
- **Design Tokens**: The host synchronizes theme (`light` / `dark`), language (`zh-CN` / `en`), and core CSS variables (`--bg-desk`, `--bg-sheet`, `--bg-card`, `--text-primary`, `--text-secondary`, `--fox`, `--border-default`, etc.) via `host:theme` events so plugins feel visually native.
- **Responsive & Adaptive UX**: Support narrow viewports down to `360px` without page-level horizontal scroll, dynamically render only installed/active platforms, and provide a platform scope switcher for multi-platform analytics.
- **Sidebar Discovery & Slot Rules**: Located between **Artifacts** and **All Devices** in the desktop sidebar:
  - **0 enabled workspace apps**: shows a single compact row (`Plugins` + `Market` hint) that opens **Marketplace → Workspace Apps** directly.
  - **1–3 enabled apps**: lists each app button directly with its live badge plus a compact `+` shortcut to Marketplace.
  - **4+ enabled apps**: renders inside a collapsible `Workspace Apps (N)` section.
- **Host Bridge RPC** (`desktop/bridge/rpc/workspace-apps.mjs`). Paired phones and peers can use `workspaceApps.list`, `workspaceApps.readAsset`, `workspaceApps.call`, `workspaceApps.setEnabled` and `workspaceApps.sync`. Only the local desktop can use `workspaceApps.getUiUrl`.

`workspaceApps.readAsset({ pluginId, path? })` returns `{ pluginId, version, entry, path, mimeType, base64, byteLength, sha256 }`. An empty or omitted path selects the entry. Request files inside the entry directory using plugin-relative paths such as `ui/styles.css`. Each file is limited to 4 MiB. The byte count and hexadecimal SHA-256 cover the returned bytes, including any injected `./__hsocial_sdk__.js` script tag.

`workspaceApps.call({ pluginId, method, params? })` returns the SDK method result. Each hop checks `expectedHostId` and `permissionCeiling`. A `readonly` device can list apps, fetch assets and call read methods. Writes require `confirm_writes` or higher (`shell_command` schedules require `full`). For `platforms.invoke`, actions outside `READ_ACTIONS` require explicit confirmation: the host strips untrusted `confirm`/`confirmToken` on the first call, displays `error.detail` (`{ platform, resource, action, summary }`), keeps the server-issued one-time `confirmToken` strictly inside trusted host UI, and retries with `params.confirm: true` and `params.confirmToken` only after user approval. Enabling, disabling and syncing require `full`. Media stream URLs remain local.

---

## 7. Host Bridge SDK Protocol (`v1`)

The desktop SDK sends via `window.parent.postMessage` and accepts messages only from the parent. On iOS and Android, inject `window.__hsocialNativePost(jsonString)` before the SDK loads, bind requests to the active plugin and deliver JSON-RPC replies and events via `window.__hsocialHostReceive(jsonStringOrObject)`. Send `host:ready` when the host can handle requests.

- **Runtime & UI**: `plugin.getRuntime`, `ui.setBadge`, `ui.toast`
- **Platforms**: `platforms.list`, `platforms.health`, `platforms.invoke`, `platforms.capture`
- **Scheduler**: `schedules.list`, `schedules.upsert`, `schedules.toggle`, `schedules.runNow`, `schedules.openInHost`
- **Analytics Datasets**: `datasets.query`, `datasets.score`, `datasets.append`
- **Agents, Media & Private Storage**: `agents.launchSession`, `media.grantStreamUrl`, `storage.get` / `set` / `delete`, `service.call`
- **Host Push Events**: `host:ready`, `host:theme`, `host:platformsChanged`, `host:schedulesChanged`, `host:datasetUpdated`

---

## 8. Host Implementation Roadmap

- **Current Milestone (Spec Frozen)**: `v1` bilingual specification and [JSON Schema](../schemas/workspace-plugin-manifest.v1.schema.json) are finalized for parallel development across external plugin repositories and the hsocial host.
- **Next Host Milestone**:
  1. **Bridge / Protocol**: Extend `marketplace-manager.mjs` for `kind: "workspace-app"`, add `app-plugin-manager.mjs` (manifest validation, bundled platforms/MCP/Skills/schedules wiring, loopback UI serving, permission enforcement), and register RPC routes via `rpc/registry.mjs`;
  2. **Desktop UI**: Add dynamic sidebar slot in `Sidebar.tsx` and the sandboxed `PluginAppHost.tsx` component with theme/event bridging.
