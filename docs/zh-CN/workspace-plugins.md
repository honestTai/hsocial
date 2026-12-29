# 工作台应用插件协议规范（Workspace App Plugin Spec v1）

[English](../en/workspace-plugins.md) · **简体中文**

> **状态说明**：本规范定义 hsocial `v1` 工作台应用插件（`kind: "workspace-app"`）的标准包结构、UI 宿主契约、Host Bridge SDK、定时任务联动与安全红线。面向**独立扩展仓库**（如自媒体工作台、视频工作台、垂类数据分析看板）与 **hsocial 底座插件宿主** 共同对齐，避免垂直业务侵入开源底座。

---

## 1. 设计目标与架构边界

hsocial 开源核心坚持**底座极简、业务外置**。在现有平台适配器插件（`kind: "plugin"`，见 [插件 SDK 与官方市场](plugins.md)）基础上，工作台应用插件（`kind: "workspace-app"`）用于承载**带完整看板界面、多能力聚合与定时自动化**的独立垂直套件：

1. **一包交付、零改底座**：用户安装一个插件包，侧边栏自动增加 **1 个入口按钮**，同时把包内平台适配器、MCP 工具、Skills 规范与定时任务模板统一接入底座；停用或卸载后干净退出，未安装用户零感知。
2. **动态平台与版本渐进**：插件可按版本逐步上新平台或能力（例如首版仅含 `x` + `youtube`，后续陆续上新更多平台）。前端通过运行时能力发现动态渲染，**禁止硬编码未上线平台的灰色占位卡**，且所有看板指标支持按已上线平台自由切换视角（全部 / 单平台）。
3. **直连底座已有机制，不重复造轮子**：
   - 定时任务直接写入并共用 hsocial 原生 **「定时」调度引擎**（`SchedulerService`，支持本机与 7×24 Linux 节点）；
   - AI 能力自动挂载至底座 **MCP Hub** 与 **Skills Hub**，所有 Agent（Claude Code、Codex、Antigravity、Gemini CLI、个人助理等）开箱可调；
   - 凭证采集、4K 大媒体播放、外部写操作审批门禁（`confirm: true`）全部复用底座能力。
4. **跨端 UI 隔离**。插件 UI 运行在桌面沙箱 iframe 或移动端隔离 WebView 中，通过 `window.hsocial` 与宿主交换 JSON-RPC 2.0 消息。无头 Linux 节点可以向已配对设备提供 UI 文件并执行插件调用，无需启动本机 UI 服务器。

---

## 2. 插件包目录结构与分发规范

工作台应用插件复用现有 `~/.hsocial/plugins/<plugin-id>/` 目录与市场 `.tgz` 分发管道（SHA-256 校验、禁止符号链接、禁止路径穿越、加载失败自动回滚）：

```text
~/.hsocial/plugins/<plugin-id>/
├── manifest.json          # 必填：插件元数据、侧栏按钮、UI、能力、定时模板与权限声明
├── ui/                    # 可选（无 UI 纯能力套件可省略）：独立构建好的静态前端产物
│   ├── index.html         # 入口页（须支持离线加载，严禁依赖宿主私有路径）
│   └── assets/
├── platforms/             # 可选：内嵌的一个或多个平台适配器子目录（复用 Core Plugin SDK）
│   ├── x/
│   │   ├── manifest.json
│   │   └── index.cjs
│   └── youtube/
│       ├── manifest.json
│       └── index.cjs
├── mcp/                   # 可选：随插件自动挂载给所有 Agent 的聚合 MCP 服务
│   └── server.mjs
├── skills/                # 可选：随插件自动注入给所有 Agent 的领域规范 / SOP
│   └── <skill-name>/SKILL.md
└── service.mjs            # 可选：插件私有本地 worker（独立子进程，崩溃不影响底座）
```

> **安全约束**：
> - `plugin-id` 必须匹配 `^[a-z0-9][a-z0-9_-]{0,40}$`。
> - 所有相对路径均不得包含 `..`、空字节或绝对路径，且解压与加载时严格拒绝符号链接（`O_NOFOLLOW` / `realpath` 边界检查）。
> - 单插件压缩包体积上限 `64 MiB`。

---

## 3. `manifest.json` 规范（`kind: "workspace-app"`）

完整机器校验 Schema 见 [workspace-plugin-manifest.v1.schema.json](../schemas/workspace-plugin-manifest.v1.schema.json)。

### 3.1 核心字段说明

| 字段 | 必填 | 类型 | 说明 |
| --- | :---: | --- | --- |
| `id` | 是 | `string` | 插件全局唯一 ID，与目录名一致（如 `creator-suite`） |
| `kind` | 是 | `"workspace-app"` | 标识为工作台应用插件（区别于单平台适配器 `"plugin"`） |
| `protocolVersion` | 是 | `"1"` | 协议主版本号，当前固定为 `"1"` |
| `name` / `enName` | 是 / 否 | `string` | 中文与英文展示名称 |
| `version` | 是 | `string` | 语义化版本号（SemVer，如 `1.0.0`） |
| `minHostVersion` | 否 | `string` | 要求的最低 hsocial 宿主版本（如 `0.8.0`） |
| `enabled` | 否 | `boolean` | 启停状态，默认 `true` |
| `sidebar` | 条件必填 | `object` | 声明 `ui` 时必填：`{ label, enLabel?, icon, order?, badgeKey? }` |
| `ui` | 否 | `object` | `{ entry, themeTokens?, retention? }`；`retention` 支持 `"unmount" \| "keep-alive"` |
| `provides` | 否 | `object` | 声明 `{ platformsDir?, mcp?, skillsDir?, service? }` |
| `schedules` | 否 | `array` | 预置定时任务模板，直接映射到 hsocial 原生 `SchedulerService` |
| `permissions` | 是 | `string[]` | 声明式最小权限列表（未声明能力调用一律报 `FORBIDDEN`） |

### 3.2 示例 `manifest.json`（以首版仅含 X + YouTube 的自媒体工作台为例）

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
  "description": "多平台自媒体数据分析看板、评论互动与 Agent 协同套件（随版本动态扩展平台）。",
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
      "name": "全平台作品指标与评论同步",
      "description": "定时拉取已上线平台作品数据与评论快照，更新看板趋势与热力图。",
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
      "name": "热点趋势监控与高分升级",
      "description": "零 Token 轮询热榜与爆款权重打分，命中阈值后升级唤起 Agent 输出选题。",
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
          "agentPrompt": "汇总刚命中的高热选题并结合历史数据生成 3 个可执行切入点，输出至 exports/。",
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

## 4. 权限模型（`permissions`）

插件必须在 `manifest.json` 显式声明所需权限；桌面端安装/更新插件时向用户展示权限摘要，Bridge 宿主在每次 RPC 调用前强制校验：

| 权限标识 | 允许能力 | 安全边界 |
| --- | --- | --- |
| `platforms.read` | 列出当前插件关联/已安装平台、调用 `READ_ACTIONS` 白名单只读动作、读取离线/在线健康摘要 | 严禁返回明文 Cookie / Token / 设备私钥 |
| `platforms.write_confirm` | 发起非只读平台动作（如 `item publish`、`comment add`） | **强制经过底座一次性绑定审批令牌（`confirmToken`）+ 人工确认门禁**（支持桌面弹窗或已配对移动端审批），插件不可绕过 |
| `browser.capture` | 唤起底座「浏览器一键配置 / 账号管理」流程 | 登录态由底座原子落盘至 `~/.hsocial/accounts/`（`0600`），插件仅获知账号状态与公开昵称 |
| `schedules.manage` | 读写**仅归属本插件**（`sourcePlugin === pluginId`）的定时任务 | 不得修改或删除用户自建或其他插件的定时任务；权限不得突破宿主上限 |
| `datasets.read` / `datasets.write` | 查询与写入结构化采集数据集与爆款打分结果（复用 `structured-data.mjs`） | 仅写入经过脱敏的公开结构化指标 |
| `agents.launch` | 携带看板上下文与预设指令打开底座新会话草稿 | 仅预填草稿由用户确认 Agent 与权限后发送，受当前设备权限模式与审批策略约束 |
| `media.stream` | 为工作区或插件数据目录下的本地音视频申请回环 Byte-Range 播放链接 | 复用 `media-server.mjs` 临时 token 授权，不可越界读取任意系统文件 |
| `storage.private` | 读写插件专属持久化目录 `~/.hsocial/plugin-data/<plugin-id>/` | 目录 `0700`、文件 `0600` 原子写入；严禁存放账号凭证 |
| `service.spawn` | 按需拉起 `provides.service` 独立子进程 | 宿主托管生命周期与内存/退出监控，停用/卸载时立即终止 |

---

## 5. 与 hsocial 原生「定时」打通规范

工作台插件**禁止自建独立后台定时器或私有 cron 引擎**，所有周期性拉数、巡检、复盘均必须接入 hsocial 原生 `SchedulerService`：

1. **字段对齐**：`manifest.json` 中 `schedules[]` 的 `trigger`（`cron` / `interval` / `once`）与 `executor`（`shell_command` 含可选 `escalate`、`agent_session`）与 `desktop/bridge/schedule-expr.mjs`、`desktop/bridge/scheduler-service.mjs` 保持严格 Schema 一致。
2. **来源归属（`sourcePlugin`）**：由插件注册到 `SchedulerService` 的任务自动打上 `sourcePlugin: "<plugin-id>"` 与稳定任务 ID（匹配 `^sch_[a-zA-Z0-9_-]{4,48}$`）。
3. **双向实时同步**：
   - 在插件看板内切换启停开关、调整执行节点（本机 / 已配对 7×24 Linux 节点）或点「立即运行」，实际直接调用底座 `schedules.*` RPC；
   - 用户在 hsocial 原生 **「定时」** 页面同样可见这些任务（带插件来源标签），两边状态实时一致，执行会话自动归入侧栏 **「定时」** 专属分组。
4. **生命周期回收**：停用插件时自动暂停其关联定时任务；卸载插件时按用户确认决定暂停或删除归属任务。

---

## 6. UI 宿主规范与主题契约

### 6.1 隔离加载方式

- 桌面端 Bridge 启动回环限定 HTTP 静态托管（类似 `media-server.mjs`，仅监听 `127.0.0.1` + 每会话随机 scoped token + 严格路径越界与符号链接检查），为每个启用的 `workspace-app` 插件提供独立沙箱源。
- 前端通过统一宿主组件（`PluginAppHost`）以沙箱容器挂载 `ui/index.html`：
  - 启用 `sandbox="allow-scripts allow-forms allow-downloads"`（禁止 `allow-same-origin` 窃取宿主 Cookie/Storage，禁止直接访问 Tauri `__TAURI_INTERNALS__`）；
  - 静态资源全部打包在插件 `ui/` 内，保证离线可用。

### 6.2 主题与设计 Token 同步

宿主在加载与切换主题/语言时，通过 `host:theme` 事件下发标准 CSS 变量，插件 UI 应优先消费这些变量以保持原生视觉一致性：

- **表面与边框**：`--bg-desk`、`--bg-sheet`、`--bg-card`、`--bg-card-soft`、`--bg-subtle`、`--border-default`、`--border-subtle`
- **文字层级**：`--text-primary`、`--text-secondary`、`--text-tertiary`
- **品牌与语义色**：`--fox`（主强调色 `#f2581b` / 暗色 `#ff6b31`）、`--fox-soft`、`--fox-border`、`--accent`、`--success`、`--warning`、`--danger`
- **状态属性**：`theme: "light" | "dark"`、`lang: "zh-CN" | "en"`、`hostPlatform: "darwin" | "win32" | "linux"`

### 6.3 侧栏入口与市场引导规范

桌面端侧边栏在 **`Artifact` 下方、`全部设备` 上方** 预留工作台插件槽位，按已启用插件数呈现三种状态：

1. **未安装 / 未启用任何工作台插件（0 个）**：展示 1 行与 `助理 / 定时 / Artifact` 等高的轻量入口（`插件` + 右侧 `去市场` 提示），点击直接打开 **「市场 → 工作台插件」** 分类引导安装。
2. **已启用 1–3 个插件**：直接平铺各插件按钮（显示 `sidebar.label`、图标与实时角标），右侧附轻量 `+` 按钮直达市场。
3. **已启用 4 个及以上**：收进可折叠分组「工作台插件（N）」，保持会话列表可见空间。

### 6.4 看板交互规范（面向数据类工作台推荐）

1. **动态能力渲染**：通过 `plugin.getRuntime()` 获取当前真实可用平台列表；**只渲染已上线且已安装的平台**，上新即出现，不放未解锁的灰色占位卡。
2. **平台视角切换**：多平台看板应在顶部提供统一的平台视角切换条（`全部` + 各已上线平台胶囊），切换后 KPI、趋势图、漏斗、热力图、评论情绪、体裁表、热榜与评论列表同步按所选平台重算。
3. **窄屏与暗色适配**：插件页面须在 `360px` 及以上宽度无整页横向滚动（宽表放入局部滚动容器），同时兼容浅色与深色模式。

### 6.5 底座 Bridge RPC 与事件契约

桌面前端宿主与无头守护进程通过 `desktop/bridge/rpc/workspace-apps.mjs` 暴露的统一 RPC 通信：

| Bridge RPC | 作用域 | 说明 |
| --- | --- | --- |
| `workspaceApps.list` | `desktop` / `daemon`（`paired`, `read`） | 返回 `{ apps, loadErrors }` |
| `workspaceApps.getUiUrl` | `desktop`（`local`, `read`） | 返回 `{ url, origin, token, app }` 供沙箱容器加载 |
| `workspaceApps.readAsset` | `desktop` / `daemon`（`paired`, `read`） | `{ pluginId, path? }` → `{ pluginId, version, entry, path, mimeType, base64, byteLength, sha256 }` |
| `workspaceApps.call` | `desktop` / `daemon`（`paired`, `write`） | `{ pluginId, method, params? }` → SDK 方法结果，校验设备授权和插件 `permissions` |
| `workspaceApps.setEnabled` | `desktop` / `daemon`（`paired`, `write`） | 启停插件并同步平台/MCP/Skills/定时任务 |
| `workspaceApps.sync` | `desktop` / `daemon`（`paired`, `write`） | 重新扫描磁盘并广播 `workspaceApps:changed` 事件 |

配对设备用 `readonly` 即可列出插件、读取资源并调用只读方法。`platforms.invoke` 按核心 `READ_ACTIONS` 判定读写。写入需要至少 `confirm_writes`（其中涉及 `shell_command` 定时任务的写操作强制要求 `full`），平台写入返回 `CONFIRM_REQUIRED` 时，宿主展示 `error.detail` 的 `{ platform, resource, action, summary }`（仅宿主内部保存服务端签发的一次性绑定令牌 `confirmToken`，绝不透给插件），用户确认后再带 `params.confirm: true` 与 `params.confirmToken` 重试。`setEnabled` 和 `sync` 需要 `full`。经 `mobile.peers.call` 转发时逐跳检查目标 `expectedHostId` 和权限上限 `permissionCeiling`。媒体流地址仅限本机。

`readAsset` 省略 `path` 或传空串时返回入口。其他资源按插件相对路径请求，例如 `ui/styles.css`，仅开放入口目录。单个资源最多 4 MiB，长度和 SHA-256 十六进制摘要均按实际返回的字节计算。入口自动补入相对脚本 `./__hsocial_sdk__.js`。

---

## 7. Host Bridge SDK 通信协议（`v1`）

桌面 SDK 使用 `window.parent.postMessage`，只接收父窗口消息。iOS 和 Android 宿主在 SDK 执行前注入 `window.__hsocialNativePost(jsonString)`，通过 `window.__hsocialHostReceive(jsonStringOrObject)` 传回响应和事件。宿主应将请求绑定到当前插件，使用 `host:ready` 通知 SDK 开始发送。

### 7.1 消息信封

```ts
// 插件 -> 宿主 请求
interface PluginRpcRequest {
  jsonrpc: '2.0'
  id: string
  method: string
  params?: Record<string, unknown>
}

// 宿主 -> 插件 响应
interface PluginRpcResponse {
  jsonrpc: '2.0'
  id: string
  result?: unknown
  error?: { code: string; message: string; detail?: unknown }
}

// 宿主 -> 插件 推送事件
interface PluginHostEvent {
  jsonrpc: '2.0'
  method: 'host:ready' | 'host:theme' | 'host:platformsChanged' | 'host:schedulesChanged' | 'host:datasetUpdated'
  params: Record<string, unknown>
}
```

### 7.2 标准方法清单

| 命名空间.方法 | 所需权限 | 说明 |
| --- | --- | --- |
| `plugin.getRuntime` | 无（基础） | 返回 `{ pluginId, version, hostVersion, theme, lang, permissions, platforms, mcpIds, skills }` |
| `ui.setBadge` | 无（基础） | 更新侧栏插件按钮角标数字（`number \| null`） |
| `ui.toast` | 无（基础） | 复用底座原生提示条（`type`, `title`, `detail?`） |
| `platforms.list` | `platforms.read` | 返回当前插件关联/已安装的活跃平台列表与支持命令元数据 |
| `platforms.health` | `platforms.read` | 返回账号在线/离线健康摘要（零明文凭证） |
| `platforms.invoke` | `platforms.read` 或 `platforms.write_confirm` | 执行平台能力（只读动作直接执行；非只读动作强制进入底座审批门禁） |
| `platforms.capture` | `browser.capture` | 打开底座浏览器一键配置 / 账号管理弹窗 |
| `schedules.list` | `schedules.manage` | 读取归属本插件的所有定时任务与最近运行摘要 |
| `schedules.upsert` | `schedules.manage` | 创建或更新归属本插件的定时任务（自动写入 `sourcePlugin`） |
| `schedules.toggle` | `schedules.manage` | 启停归属本插件的定时任务，同步底座「定时」 |
| `schedules.runNow` | `schedules.manage` | 立即触发一次定时任务执行 |
| `schedules.openInHost` | `schedules.manage` | 跳转至 hsocial 原生「定时」视图并定位到指定任务 |
| `datasets.query` | `datasets.read` | 按平台/时间范围查询结构化指标与采集快照 |
| `datasets.score` | `datasets.read` | 调用底座 `structured-data.mjs` 权重算法实时重算爆款分 |
| `datasets.append` | `datasets.write` | 追加脱敏后的结构化数据快照 |
| `agents.launchSession` | `agents.launch` | 携带看板上下文、Prompt、绑定插件 MCP/Skills 发起或打开底座会话 |
| `media.grantStreamUrl` | `media.stream` | 获取本地音视频的回环 Byte-Range 播放链接 |
| `storage.get` / `set` / `delete` | `storage.private` | 读写插件私有配置与轻量状态 |
| `service.call` | `service.spawn` | 调用插件自带 `service.mjs` 的受限 RPC 方法 |

---

## 8. 平台与 Agent 自动联动规则

当一个 `workspace-app` 插件被安装并启用时，底座按以下顺序自动完成能力装配：

1. **平台适配器热加载**：扫描 `provides.platformsDir` 下所有合规平台目录，注册进 `PLATFORMS` / `ACTIVE_PLATFORMS`（与单平台 `kind: "plugin"` 共享运行时和凭证保险箱）。
2. **MCP 自动接入**：若声明 `provides.mcp`，自动挂载至 `McpHub`，使本机所有已安装 Agent（Claude Code、Codex、Antigravity、Gemini CLI、Cursor 等）与个人助理立即可见。
3. **Skills 自动发现**：若声明 `provides.skillsDir`，纳入统一 Skills Hub，会话启动时按需加载。
4. **定时模板注册**：将 `schedules[]` 同步至 `SchedulerService`（尊重用户后续手工启停与节点修改，插件升级时不覆盖用户已改过的开关与 Cron）。

---

## 9. 底座实现分工与演进状态

- **当前阶段（规范已定稿）**：完成 `v1` 协议文档与 [JSON Schema](../schemas/workspace-plugin-manifest.v1.schema.json)，供外部工作台插件仓库与底座宿主并行开发对齐。
- **底座宿主落地清单（下一迭代）**：
  1. **Bridge / 协议层**：扩展 `marketplace-manager.mjs` 识别 `kind: "workspace-app"`，新增 `app-plugin-manager.mjs`（清单元校验、子平台/MCP/Skills/定时模板挂载、回环静态托管与权限守卫）并接入 `rpc/registry.mjs`；
  2. **桌面前端层**：在 `Sidebar.tsx` 增加动态工作台插件入口槽位，新增通用 `PluginAppHost.tsx`（沙箱容器、`postMessage` 桥接与浅/深色 Token 同步）。
