<div align="center">

<img src="https://hsocial.app/media/logo.png" width="88" height="88" alt="hsocial logo" />

# hsocial

### 让你的 Agent 与设备，开始彼此社交。

开源、本地优先的五端 AI Agent 协同工作台（**macOS · Windows · Linux · iOS · Android**）。<br />
在一张 **Noise IK 端到端加密**私有网里，让多台设备上的 **29 款 AI 引擎**共享 P2P 知识库与记忆并彼此分工；<br />
支持内置 iOS / Android 模拟器操控、手机随时审批写入，需要时直接以 **4K / 60fps** 接管桌面。

<p>
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p>
  <a href="https://github.com/honestTai/hsocial/releases/latest"><img src="https://img.shields.io/github/v/release/honestTai/hsocial?style=flat-square&label=%E7%89%88%E6%9C%AC&color=059669" alt="最新版本" /></a>
  <a href="https://github.com/honestTai/hsocial/stargazers"><img src="https://img.shields.io/github/stars/honestTai/hsocial?style=flat-square&color=EAB308" alt="GitHub Stars" /></a>
  <a href="https://github.com/honestTai/hsocial/network/members"><img src="https://img.shields.io/github/forks/honestTai/hsocial?style=flat-square&color=6366F1" alt="GitHub Forks" /></a>
  <a href="https://hsocial.app"><img src="https://img.shields.io/badge/%E5%AE%98%E7%BD%91-hsocial.app-111827?style=flat-square&logo=googlechrome&logoColor=white" alt="官网" /></a>
  <a href="https://apps.microsoft.com/detail/9N063TMS0VHH"><img src="https://img.shields.io/badge/Windows-Microsoft%20Store-0078D4?style=flat-square" alt="Microsoft Store" /></a>
  <a href="https://testflight.apple.com/join/FnP6fz5z"><img src="https://img.shields.io/badge/iOS-TestFlight%20%E5%85%AC%E6%B5%8B-0A84FF?style=flat-square&logo=apple&logoColor=white" alt="iOS TestFlight" /></a>
  <a href="https://github.com/honestTai/hsocial-mobile"><img src="https://img.shields.io/badge/iOS%20%E5%BC%80%E6%BA%90-hsocial--mobile-0A84FF?style=flat-square&logo=github&logoColor=white" alt="iOS 开源仓库" /></a>
  <a href="https://github.com/honestTai/hsocial-android"><img src="https://img.shields.io/badge/Android%20%E5%BC%80%E6%BA%90-hsocial--android-3DDC84?style=flat-square&logo=android&logoColor=black" alt="Android 开源仓库" /></a>
</p>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2563EB?style=flat-square" alt="MIT 许可证" /></a>
  <a href="docs/zh-CN/security.md"><img src="https://img.shields.io/badge/%E5%AE%89%E5%85%A8-Noise%20IK%20%E7%AB%AF%E5%88%B0%E7%AB%AF%E5%8A%A0%E5%AF%86-7C3AED?style=flat-square" alt="Noise 端到端加密" /></a>
  <img src="https://img.shields.io/badge/%E5%BC%95%E6%93%8E-29%20%E6%AC%BE%20AI%20Agent-111827?style=flat-square" alt="29 款 AI 引擎" />
  <img src="https://img.shields.io/badge/MCP-26%20%E6%A0%B8%E5%BF%83%E5%B7%A5%E5%85%B7%20%C2%B7%2046%20%E5%86%85%E7%BD%AE%E7%9B%AE%E5%BD%95-10B981?style=flat-square" alt="MCP 控制中心" />
  <img src="https://img.shields.io/badge/%E6%8A%80%E6%9C%AF%E6%A0%88-Tauri%20v2%20%C2%B7%20React%2019%20%C2%B7%20Node%2022%2B-0F172A?style=flat-square" alt="技术栈" />
  <a href="https://m8ven.ai/mcp/honesttai-hsocial-yp9jxp?s=readme"><img src="https://m8ven.ai/badge/mcp/honesttai-hsocial-yp9jxp?v=832de9928e6f4f3aabfb36e27d386f25" alt="M8ven Score" /></a>
</p>

<p>
  <a href="#-主要特色功能">✨ 主要特色功能</a> ·
  <a href="#-系统架构与代码结构">🏗️ 架构与代码结构</a> ·
  <a href="#-快速启动">🚀 快速启动</a> ·
  <a href="#-文档导航">📚 文档导航</a> ·
  <a href="#-项目动态">📈 项目动态</a>
</p>

</div>

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Agent × Agent 社交</strong><br />
      在一座零阴影极简工作台里并发调度 <b>Claude Code、Codex、Antigravity、Cursor、Gemini、Copilot CLI</b> 等 29 款引擎 —— 支持 <code>Parent → Child</code> 实时拓扑画布与浮窗缩略图、跨机 P2P 知识库与共享记忆、Git Worktree 隔离，以及全引擎共享的 <b>MCP 控制中心</b>。
    </td>
    <td width="50%" valign="top">
      <strong>设备 × 设备社交</strong><br />
      让你的 <b>Mac、Windows 电脑、Linux 服务器、iPhone 与 Android</b> 一次配对、自动互相引荐 —— 局域网 / Tailscale 直连优先、零知识中继自动容灾、64 MiB 加密收件箱互传、内置 iOS &amp; Android 模拟器，以及双端原生 <b>4K / 60fps</b> 硬件控屏。
    </td>
  </tr>
</table>

---

## ✨ 主要特色功能

<div align="center">
  <a href="https://hsocial.app/media/hero-launch.mp4">
    <img src="https://hsocial.app/media/hsocial-launch-preview.gif" width="820" alt="hsocial 宣传片预览 —— 多引擎 AI Agent 工作台、Noise IK 端到端加密五端协同、4K/60fps 硬件远程桌面与 confirmToken 审批门禁" />
  </a>
  <p>
    <a href="https://hsocial.app/media/hero-launch.mp4"><strong>▶ 观看完整 4K / 60fps 发布会短片（15s，MP4）</strong></a>
    &nbsp;·&nbsp;
    <a href="https://hsocial.app"><strong>前往官网体验可交互工作流拓扑 ↗</strong></a>
  </p>
</div>

<table>
  <tr>
    <td width="40%" align="center" valign="bottom">
      <img src="https://hsocial.app/media/desktop-home.webp" alt="hsocial 桌面指挥中心" />
      <br /><sub><b>指挥中心</b> —— 29 款引擎，一处协同</sub>
    </td>
    <td width="40%" align="center" valign="bottom">
      <img src="https://hsocial.app/media/desktop-session.webp" alt="hsocial 实时会话与拓扑、文件、Git、预览、浏览器和控屏面板" />
      <br /><sub><b>实时会话</b> —— 对话、拓扑、Worktree、预览与控屏同窗</sub>
    </td>
    <td width="20%" align="center" valign="bottom">
      <img src="https://hsocial.app/media/ios-home.webp" alt="hsocial iOS 伴侣端扫码配对" />
      <br /><sub><b>iOS &amp; Android</b> —— 扫码一次，加入五端网络</sub>
    </td>
  </tr>
</table>

### 1. 多引擎工作台、实时拓扑画布与历史会话导入
- **29 款 AI 引擎 & 37 套模型供应商预设**：内置 7 款一等托管引擎（`Codex`、`Claude Code`、`Gemini`、`Qwen`、`OpenCode`、`Antigravity`、`Kimi`）+ 22 款外部 ACP 引擎（`Copilot CLI`、`Cursor`、`Pi`、`Cline`、`Kilo`、`Kiro`、`Goose`、`Droid`、`Auggie`、`Vibe`、`Grok`、`CodeBuddy`、`Qoder`、`MiniMax`、`Devin`、`Junie`、`GitLab Duo`、`Bob`、`Amp`、`Hermes`、`OpenClaw`、`dsh`）；提供可拖拽思考档位滑块（`EffortSlider`）、AI Tab 灰字续写与 `hsocial://` 一键导入供应商。（[查看兼容清单](docs/zh-CN/harnesses.md)）
- **实时会话拓扑与分屏监控**：通过 `LiveTopologyCanvas` 实时可视化本机子智能体与远端主机节点的 `Parent → Child` DAG 执行流，支持悬浮迷你拓扑（`FloatingMiniTopology`）、节点详情抽屉（`LiveNodeInspectorDrawer`）以及多智能体并排分屏监控（`SplitMonitorView`）。
- **历史会话导入 & Git Worktree 隔离**：支持从 **Claude Code、Codex、T3 Code** 一键导入既有会话记录；支持按会话创建独立 **Git Worktree**，多个 Agent 并发修改不同分支互不干扰。

### 2. 跨机共享大脑 —— 全局 Wiki、实时力导图谱与 P2P 同步
- **多知识库 Markdown Wiki + 实时力导图谱**：本地 Markdown 知识库支持 Frontmatter、全文检索、快捷跳转面板与交互式物理力导关系图谱（`WikiLiveGraphCanvas`）。
- **端到端加密 P2P Wiki 与共享记忆同步**：通过 Noise 网格在你的 Mac、Windows 与 Linux 设备间直接点对点同步全局 Wiki 与持久化 Agent Memory（`desktop/bridge/sync/`），无需中心化云数据库，自动合并并检测冲突（`#sync-conflict`）。

### 3. 独立 MCP 控制中心 v2 & 13 项 Google 服务套件
- **配置一次，全引擎共享**：内置 **7 大分类、46 项 MCP 目录**，本机去重共享单实例运行；支持引导式 **OAuth 2.1** 授权、无密钥跨机同步（`mcp.syncToPeers`）、远端代理 OAuth 与工作区隔离的 Chrome CDP（`hsocial-chrome`）。
- **13 项 Google 套件**：原生 Google 登录统一接入 Workspace MCP 及 **Forms、Meet、Classroom、YouTube** 适配器。（[Google 登录指南](docs/zh-CN/google-sign-in.md)）

### 4. 五端零知识 Mesh 网格 & 7×24 云端哨兵
- **一次配对，互相引荐**：将 Mac、Windows、Linux 服务器、iPhone 和 Android 连成私有 **Noise IK / IKpsk1** 网格；局域网 / mDNS / Tailscale 直连优先（`TCP 18642`），跨网自动在官方免费零知识中继（Ed25519 短期票据）或最多 4 个自建中继间容灾切换。
- **7×24 定时任务与零 Token 哨兵**：在本机与无头 Linux 节点上运行 Cron、间隔或一次性任务——可先跑零 Token 的纯 Shell 巡检，仅在命中阈值时才升级唤起 AI。
- **全设备硬件遥测 & 64 MiB 加密收件箱**：实时监控各配对主机的 CPU / 内存 / 磁盘与进程占用，复用 Noise 通道进行 64 MiB 分块断点续传与 SHA-256 校验。

### 5. 4K / 60fps 硬件控屏、iOS / Android 模拟器、后台静默控窗与本地语音
- **双端原生 4K / 60fps 远程桌面**：macOS 采用 **ScreenCaptureKit + VideoToolbox**，Windows 内置独立 Rust 被控端（`desktop/native/remote-desktop-win`，**DXGI + GPU NV12 + Media Foundation H.264**，自动软编回落）——支持码率自适应、多显示器切换、剪贴板互通、手机触控与 **iPhone 投屏至电脑**。
- **内置 iOS & Android 设备模拟器**：在工作台内实时投屏、点击/滑动、键盘输入/粘贴、返回/主页/多任务导航及独立弹窗——macOS 支持 **iOS Simulator**，Windows 与桌面 Linux 支持 **Android Emulator 及 USB / TCP 真机**（`adb` / `emulator` / `scrcpy`）。
- **macOS 后台静默操控电脑**：基于原生 **Accessibility + ScreenCaptureKit + Apple Vision**，向目标软件窗口直接投递点击与输入——**不抢鼠标、不切前台焦点**，窗口被遮挡也能稳定执行。
- **零上传本地语音 & 灵动岛 HUD**：macOS 原生 **AVAudioEngine + SFSpeechRecognizer**（实时声波、中英混排自动标点，Windows / Linux 回落 Web Speech），配合无边框灵动岛实时展示长任务与待审批状态。

### 6. 无限画布、实时产物预览与热加载插件市场
- **无限画布 & 侧栏原生交付预览**：支持缩放平移的无限批注画布（`InfiniteCanvasStage`），侧栏原生渲染 **HTML、PDF、DOCX、XLSX、PPTX、CSV、SVG、Markdown** 及 Byte-Range 本地流式音视频（`MP4/MOV/WebM/MP3`），配齐内置 PTY 终端（``Ctrl+` ``）、Git 分支差异审查与可控 Chrome 舞台。
- **纯净平台无关核心 & 热加载插件宿主**：主仓库零硬编码私域平台代码；在 **桌面端 → 市场** 按需热装官方或社区 **Workspace Apps** 与平台插件至 `~/.hsocial/plugins/`，内置 SHA-256 校验、后台更新与异常自动回滚。（[插件 SDK 文档](docs/zh-CN/plugins.md)）

### 为什么是 hsocial？

| 能力维度 | **hsocial** | 普通单机 Agent 客户端 | 传统终端 CLI | 云端 AI SaaS |
| --- | :---: | :---: | :---: | :---: |
| **多引擎 + 跨设备实时拓扑画布** | ✅ 29 款引擎跨 Mac / Win / Linux 协同 | ⚠️ 仅限单机多会话 | ❌ 多窗口各自为战 | ❌ 绑定单一厂商 |
| **五端真 Mesh 组网（零云账号）** | ✅ Noise IK · 一次配对互相引荐 | ⚠️ 单主机 + 手机查看 | ❌ 仅限本机 | ❌ 强依赖第三方云 |
| **跨机 P2P 全局 Wiki、图谱与记忆** | ✅ 本地 Markdown + Noise 点对点同步 | ❌ 仅单会话上下文 | ❌ 手动维护文件 | ⚠️ 云端数据锁定 |
| **4K 硬件远程桌面 + iOS/Android 模拟器** | ✅ 双端原生 H.264 + 手机投屏 + 模拟器 | ❌ 不支持 | ❌ 需另装工具 | ❌ 不支持 |
| **独立 MCP 控制中心 + OAuth 2.1 同步** | ✅ 46 项目录 · 无密钥跨机同步 | ⚠️ 各引擎单独配 JSON | ⚠️ 手动拼 JSON | ❌ 封闭生态 |
| **超越编码（画布、产物、语音、哨兵）** | ✅ 画布/Office/音视频 · 本地语音 · 定时 | ⚠️ 偏重纯写代码 | ❌ 纯文本交互 | ⚠️ 强绑定云端 |

### 安全与信任边界

- **零云账号 & Noise IK 端到端加密**：首次配对核对 6 位指纹；官方免费中继与自建中继只盲转密文，不存账号与密钥。
- **服务器单向不可反控铁律**：个人电脑与手机可调度 7×24 Linux 节点，但云端服务器**永远无法**反向控制个人电脑。
- **只读白名单 & 三档设备授权**：每台设备独立授予「只读 / 写入确认 / 完全访问」；写操作与高危动作强制停住等待单次 `confirmToken` 审批；远程桌面默认关闭且支持单设备一键急停。
- **敏感界面硬禁区 & 原子本地保险箱**：后台静默控窗永久拒绝触碰 1Password、Bitwarden、钥匙串、系统授权弹窗及 hsocial 自身审批界面；凭证仅存 `~/.hsocial/`（`0700`/`0600`），采用 `writeFileAtomic` + `O_NOFOLLOW` 禁止符号链接；更新清单经 **Ed25519 签名**校验。详见 [安全策略](docs/zh-CN/security.md) 与 [代码签名策略](docs/zh-CN/code-signing-policy.md)。

---

## 🏗️ 系统架构与代码结构

### 系统架构

```mermaid
flowchart TB
    subgraph Clients["你的五台终端（Noise IK / IKpsk1 端到端加密）"]
        Desktop["🖥️ 桌面工作台（Tauri v2 + React 19）<br/>实时拓扑 · P2P Wiki 图谱 · 无限画布 · 模拟器 · 4K 控屏 · Artifact"]
        Mobile["📱 开源移动端伴侣<br/>iOS (hsocial-mobile) &amp; Android (hsocial-android)<br/>单手审批 · 4K 触控 · 64 MiB 收件箱"]
    end

    Transport["🔐 局域网 / mDNS / Tailscale 直连 (TCP 18642)<br/>官方免费零知识中继或自建私有中继 (WSS)"]

    Desktop <--> Transport
    Mobile <--> Transport

    subgraph Hosts["执行主机（零云账号）"]
        DeskHost["🍎 macOS / 🪟 Windows 主机<br/>Bridge RPC · 终端 · Chrome CDP · iOS/Android 模拟器 · 后台操控 · 4K H.264"]
        LinuxHost["🐧 Linux 无头服务器 / NAS<br/>7×24 守护进程 · 零 Token 哨兵 · MCP · 可选自建中继"]
    end

    Transport <--> DeskHost
    Transport <--> LinuxHost

    subgraph Bridge["模块化桌面桥接层 (desktop/bridge/)"]
        ACP["🧠 ACP 调度与会话管线<br/>acp-host · sessions/ · importers/ · worktrees"]
        MeshSync["🕸️ 设备 Mesh 与 P2P 同步引擎<br/>mobile-noise · peer-mesh · sync/ (Wiki &amp; Memory) · file-transfers"]
        Hub["🔌 共享 MCP 控制中心 v2<br/>mcp/ (46 项目录 · OAuth 2.1 · 跨机同步) · google-mcp"]
    end

    DeskHost --> Bridge
    LinuxHost --> Bridge

    subgraph Core["开源核心运行时 (src/)"]
        Runtime["⚙️ 统一 CLI + 26 工具 stdio MCP + 热加载插件宿主 (~/.hsocial/plugins/)"]
        Engines["🤖 29 款 AI 引擎 &amp; 37 套模型供应商预设<br/>Claude Code · Codex · Antigravity · Gemini · Cursor · OpenCode · Ollama"]
    end

    Bridge --> Runtime
    Bridge --> Engines
```

### 仓库代码结构

```text
hsocial/
├── src/                                  # 纯净平台无关开源核心 (TypeScript)
│   ├── cli/                              # 统一 CLI：`hsocial <platform> <resource> <action>` + commands/
│   ├── core/                             # 原子保险箱 (0700/0600, O_NOFOLLOW)、代理优先级、插件 SDK、只读白名单
│   ├── browser/                          # Chrome CDP 管理器、静默启动、隔离/共享会话抓取
│   ├── mcp/                              # 26 工具全注解 stdio MCP 服务端与一键客户端接入器
│   └── platforms/                        # 内置注册表与热加载插件加载器 (~/.hsocial/plugins/)
│
├── desktop/                              # 桌面工作台 (Tauri v2 + React 19 + Node.js Bridge)
│   ├── bridge/                           # 本机与远端执行守护进程 (ES Modules)
│   │   ├── acp-host.mjs                  # 多引擎 ACP 编排器与多轮会话生命周期
│   │   ├── agent-collab-mcp.mjs          # 跨智能体与跨设备协作 MCP 工具集
│   │   ├── agent-manager.mjs             # 7 款一等托管引擎 + 22 款外部 ACP 引擎 (acp-harnesses.json)
│   │   ├── sessions/                     # 模块化会话仓储、协作协议、上下文接力、脱敏投影、Git Worktree
│   │   ├── sync/                         # P2P 同步引擎：Wiki 与共享记忆合并、日志与轮次交换
│   │   ├── wiki/                         # 多知识库 Markdown Wiki 存储、Frontmatter、索引与搜索
│   │   ├── mcp/                          # MCP 控制中心 v2（46 项内置目录、OAuth 2.1、跨机同步、策略存储）
│   │   ├── importers/                    # 可插拔会话导入器（Claude Code、Codex、T3 Code）
│   │   ├── rpc/                          # 模块化 JSON-RPC 路由注册表（sessions/wiki/sync/mcp/git/diagnostics）
│   │   ├── runtime/                      # 出站队列与二进制流帧封装
│   │   ├── mobile-noise.mjs              # Noise IK / IKpsk1 端到端加密握手与传输层
│   │   ├── peer-mesh.mjs                 # 多设备网格、自动互相引荐、mDNS 发现与中继容灾
│   │   ├── remote-desktop.mjs            # 4K/60fps 硬件抓屏与手机投屏
│   │   ├── workspace-simulator.mjs       # 统一 iOS 模拟器 + Android 模拟器/真机控制器
│   │   ├── android-simulator.mjs         # 跨平台 Android SDK / adb / emulator / scrcpy 控制器
│   │   ├── workspace-computer.mjs        # macOS 后台静默窗口操控
│   │   ├── scheduler-service.mjs         # 7×24 Cron/间隔定时调度器与零 Token 哨兵
│   │   ├── marketplace-manager.mjs       # 插件与 Workspace-App 安装器（SHA-256 校验 + 自动回滚）
│   │   └── updater-client.mjs            # Ed25519 签名自动更新与原子替换安装器
│   │
│   ├── src/                              # React 19 + Vite + Tailwind CSS v4 前端（零阴影极简扁平 UI）
│   │   ├── views/                        # 会话、项目、Wiki、产物、机器人、定时、市场、用量、移动端、设置视图
│   │   ├── features/
│   │   │   ├── sessions/                 # split/（实时拓扑画布、缩略图、分屏监控）、workflow/、subagents/、thread/、tabs/、composer/、markdown/
│   │   │   ├── wiki/                     # WikiLiveGraphCanvas、WikiDocumentPane、WikiSyncModal 与知识库 Hooks
│   │   │   ├── canvas/                   # InfiniteCanvasStage 无限画布与批注引擎
│   │   │   ├── projects/                 # Git 分支 / Worktree 横幅与操作控制器
│   │   │   └── sidebar/                  # 实时设备遥测与侧栏会话索引
│   │   ├── components/                   # 可复用工作台组件（SimulatorPane、RemoteDesktop、TerminalDock、BrandOrbitLoader 等）
│   │   └── lib/                          # RPC 客户端、37 套供应商预设、双语 i18n、collab-view、step-format、tool-runtime
│   │
│   ├── src-tauri/                        # Rust 原生壳层（bridge、灵动岛、hsocial:// 协议、下载、NSIS/WiX/DMG）
│   ├── native/remote-desktop-win/        # 独立 Windows Rust 4K/60fps 被控端（DXGI + GPU NV12 + Media Foundation H.264）
│   └── scripts/                          # 运行时打包器（pack-runtime、pack-linux-daemon、pack-msix）与 990+ 回归测试
│
├── deploy/linux-node/                    # 7×24 Linux 无头节点（Docker Compose、systemd、可选 Caddy 自建中继）
├── docs/                                 # 双语文档（`docs/en/`、`docs/zh-CN/`、自动生成的 `docs/capabilities.md`）
├── tests/                                # 核心 CLI、MCP 与 Golden 契约 Vitest 测试集
└── website/                              # hsocial.app 官网与交互式拓扑展示页
```

### 核心架构设计亮点

- **平台无关核心与全链路可插拔**：`src/` 与 `desktop/bridge/` 严守零私域平台硬编码，新能力通过统一注册表（`rpc/registry.mjs`、`importers/registry.mjs`、`mcp/registry.mjs`）与 `~/.hsocial/plugins/` 热加载扩展。
- **单一事实来源与边界脱敏投影**：会话、Wiki 与共享记忆均以本地文件为唯一权威来源，跨 RPC、SSE、日志与 P2P 同步前统一经过脱敏投影层。
- **多路复用加密传输总线**：局域网 / Tailscale TCP 直连与 WSS 零知识中继共享同一套 Noise IK / IKpsk1 帧复用器（`stream-mux.mjs`），统一承载 JSON-RPC、64 MiB 分块文件传输、P2P 同步轮次与 4K H.264 视频流。

---

## 🚀 快速启动

### 1. 30 秒下载开箱即用

桌面安装包已内置独立 **Node.js** 运行时，**无需预装环境、无需注册云账号、无会员墙**——直接复用你自己的官方订阅、API Key 或本地 Ollama。

| 平台 | 最快安装方式 | 下载与仓库 |
| --- | --- | --- |
| **macOS（Apple Silicon）** | `brew install --cask honestTai/tap/hsocial` *（Developer ID 签名 + Apple 公证）* | [下载 `.dmg`](https://github.com/honestTai/hsocial/releases/latest) · [Homebrew Tap](https://github.com/honestTai/homebrew-tap) · [官网下载](https://hsocial.app/#download) |
| **Windows（x64）** | 通过 **[Microsoft Store](https://apps.microsoft.com/detail/9N063TMS0VHH)** 安装 *（微软官方签名 · 零 SmartScreen）*，或运行 `hsocial_0.8.2_windows_x64-setup.exe` *（内置 Node.js + 独立 Rust 4K 控屏）* | [Microsoft Store](https://apps.microsoft.com/detail/9N063TMS0VHH) · [下载 `.exe`](https://github.com/honestTai/hsocial/releases/latest) · [官网下载](https://hsocial.app/download) |
| **iOS 伴侣端** | 加入 TestFlight 公测，或直接编译开源 SwiftUI 工程 | [TestFlight 公测](https://testflight.apple.com/join/FnP6fz5z) · [`hsocial-mobile`](https://github.com/honestTai/hsocial-mobile) |
| **Android 伴侣端** | 直接安装签名版 `hsocial_0.8.2_android.apk` *（零 GMS · 支持应用内远程更新）* | [下载 `.apk`](https://dl.hsocial.app/releases/v0.8.2/hsocial_0.8.2_android.apk) · [Android Releases](https://github.com/honestTai/hsocial-android/releases/latest) · [`hsocial-android`](https://github.com/honestTai/hsocial-android) |
| **7×24 Linux 服务器 / NAS** | `cd deploy/linux-node && docker compose up -d --build` | [无头节点部署指南](deploy/linux-node/README.zh-CN.md) |

> **安装验真提示**：可在 GitHub Releases 核对 `SHA256SUMS.txt` 并阅读 [代码签名策略](docs/zh-CN/code-signing-policy.md)。macOS 安装包已通过 Apple 公证零拦截；Windows 已正式上架 **[Microsoft Store](https://apps.microsoft.com/detail/9N063TMS0VHH)**（微软官方签名 MSIX，零 SmartScreen 警告且自动更新）。GitHub 直链 `.exe` 如遇 SmartScreen 弹窗请点击「**更多信息 → 仍要运行**」。

### 2. 从源码启动与构建

**环境要求**：
- **Node.js**：`^22.22.2 || ^24.15.0 || >=26.0.0`
- **Rust**：`>= 1.85` *（仅自行编译原生 Tauri v2 桌面端或 Windows 4K 被控端时需要）*

```bash
git clone https://github.com/honestTai/hsocial.git
cd hsocial

# 1. 构建开源核心运行时
npm ci && npm run build

# 2. 启动桌面工作台
cd desktop && npm ci
npm run workbench:web      # 浏览器工作台 (http://127.0.0.1:18620)
# 或
npm run dev                # 原生 Tauri v2 桌面开发窗口
# 或
npx tauri build            # 构建原生 macOS (.app/.dmg) 或 Windows (.exe/.msi) 安装包
```

### 3. 核心 CLI 与 26 工具 stdio MCP 接入

```bash
npm link
hsocial doctor

# 一键将 26 工具 stdio MCP 服务接入主流 AI 客户端
hsocial mcp install --agent claude   # Claude Code
hsocial mcp install --agent codex    # Codex CLI
hsocial mcp install --agent cursor   # Cursor
hsocial mcp install --agent kimi     # Kimi Code
hsocial mcp install --agent json     # 导出标准 JSON 配置
```

### 4. 部署并配对 7×24 Linux 无头节点

```bash
cd deploy/linux-node
docker compose up -d --build
docker exec -it hsocial-node node /app/dist-linux/daemon.js pair
```

<details>
<summary><strong>🧪 开发者全量验收命令</strong></summary>

```bash
# 核心 CLI 与 MCP 验证
npm run gen:capabilities
npm run typecheck
npm run build
npm test
node scripts/smoke.mjs

# 桌面工作台验证
npm --prefix desktop run typecheck
npm --prefix desktop run build:ui
npm --prefix desktop test
node --test desktop/scripts/desktop.test.mjs
node desktop/scripts/pack-runtime.mjs --verify-only
```

</details>

---

## 📚 文档导航

| 主题 | English | 简体中文 |
| --- | --- | --- |
| **文档中心** | [docs/README.md](docs/README.md) | [docs/zh-CN/README.md](docs/zh-CN/README.md) |
| **桌面端与执行节点** | [desktop/README.md](desktop/README.md) | [desktop/README.zh-CN.md](desktop/README.zh-CN.md) |
| **iOS 伴侣端与自建中继** | [honestTai/hsocial-mobile](https://github.com/honestTai/hsocial-mobile) | [README.zh-CN.md](https://github.com/honestTai/hsocial-mobile/blob/main/README.zh-CN.md) |
| **Android 伴侣端（零 GMS）** | [honestTai/hsocial-android](https://github.com/honestTai/hsocial-android) | [README.zh-CN.md](https://github.com/honestTai/hsocial-android/blob/main/README.zh-CN.md) |
| **编程智能体兼容清单** | [docs/en/harnesses.md](docs/en/harnesses.md) | [docs/zh-CN/harnesses.md](docs/zh-CN/harnesses.md) |
| **Linux 节点与自建中继** | [deploy/linux-node/README.md](deploy/linux-node/README.md) | [deploy/linux-node/README.zh-CN.md](deploy/linux-node/README.zh-CN.md) |
| **Google 登录（13 项服务）** | [docs/en/google-sign-in.md](docs/en/google-sign-in.md) | [docs/zh-CN/google-sign-in.md](docs/zh-CN/google-sign-in.md) |
| **CLI 快速上手** | [docs/en/quick-start.md](docs/en/quick-start.md) | [docs/zh-CN/quick-start.md](docs/zh-CN/quick-start.md) |
| **MCP 与 Chrome CDP** | [docs/en/mcp.md](docs/en/mcp.md) | [docs/zh-CN/mcp.md](docs/zh-CN/mcp.md) |
| **插件 SDK 与官方市场** | [docs/en/plugins.md](docs/en/plugins.md) | [docs/zh-CN/plugins.md](docs/zh-CN/plugins.md) |
| **登录、隔离与体检** | [docs/en/login.md](docs/en/login.md) | [docs/zh-CN/login.md](docs/zh-CN/login.md) |
| **配置与网络代理** | [docs/en/configuration.md](docs/en/configuration.md) | [docs/zh-CN/configuration.md](docs/zh-CN/configuration.md) |
| **输出格式与退出码** | [docs/en/output.md](docs/en/output.md) | [docs/zh-CN/output.md](docs/zh-CN/output.md) |
| **Docker 部署** | [docs/en/docker.md](docs/en/docker.md) | [docs/zh-CN/docker.md](docs/zh-CN/docker.md) |
| **常见问题（FAQ）** | [docs/en/faq.md](docs/en/faq.md) | [docs/zh-CN/faq.md](docs/zh-CN/faq.md) |
| **能力矩阵（自动生成）** | [docs/capabilities.md](docs/capabilities.md) | [docs/capabilities.md](docs/capabilities.md) |
| **更新日志** | [CHANGELOG.md](CHANGELOG.md) | [CHANGELOG.md](CHANGELOG.md) |
| **贡献与安全策略** | [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [Code signing policy](CODE_SIGNING_POLICY.md) | [贡献指南](docs/zh-CN/contributing.md) · [安全策略](docs/zh-CN/security.md) · [代码签名策略](docs/zh-CN/code-signing-policy.md) |

---

## 📄 许可证与致谢

Copyright © 2026 **honestTai-studio**.

本项目以 **[MIT License](LICENSE)** 开源发布，允许自由使用、修改、分发与商用。

第三方组件版权与许可说明（含参考 [CC Switch](https://github.com/farion1231/cc-switch)（MIT）的模型供应商预设与卡片设计）详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。欢迎贡献代码、反馈问题与发布社区插件，详见 [贡献指南](docs/zh-CN/contributing.md) 与 [安全策略](docs/zh-CN/security.md)。

---

<div align="center">

Made by **[honestTai](https://github.com/honestTai)** · [hsocial](https://hsocial.app) · [ZZ Geo](https://github.com/honestTai/geo-console) · [HRouter](https://hrouter.net/)

**觉得有用，欢迎 Star；有想法，欢迎到 Issues 交流。**

</div>

## 📈 项目动态

当前 Star / Fork 数量与留存事件历史，计划每日更新。

<a href="https://www.star-history.com/#honestTai/hsocial&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=honestTai/hsocial&type=Date&theme=dark">
    <img src="https://api.star-history.com/svg?repos=honestTai/hsocial&type=Date" alt="hsocial 的 Star 历史">
  </picture>
</a>

[每日实测趋势](https://raw.githubusercontent.com/honestTai/honestTai/main/assets/metrics/hsocial-daily.svg) · [数据口径](https://github.com/honestTai/honestTai/blob/main/data/METHODOLOGY.zh-CN.md)

<sub>历史曲线仅重建当前仍保留的 Star 与可见 Fork，并非过去每日净总量。每日实测总量自 2026-10-06 开始，不伪造回填。</sub>
