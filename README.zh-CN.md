<div align="center">

<img src="https://hsocial.app/media/logo.png" width="88" height="88" alt="hsocial logo" />

# hsocial

### 让你的 Agent 与设备，开始彼此社交。

开源、本地优先的五端 AI Agent 协同工作台（**macOS · Windows · Linux · iOS · Android**）。<br />
在一张 **Noise IK 端到端加密**私有网里，让多台设备上的 **29 款 AI 引擎**彼此分工对话；<br />
出门后用手机随时审批写入，需要时直接以 **4K / 60fps** 接管桌面。

<p>
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p>
  <a href="https://github.com/honestTai/hsocial/releases/latest"><img src="https://img.shields.io/github/v/release/honestTai/hsocial?style=for-the-badge&label=%E4%B8%8B%E8%BD%BD&color=059669" alt="最新版本" /></a>
  <a href="https://hsocial.app"><img src="https://img.shields.io/badge/%E5%AE%98%E7%BD%91-hsocial.app-111827?style=for-the-badge&logo=googlechrome&logoColor=white" alt="官网" /></a>
  <a href="https://testflight.apple.com/join/FnP6fz5z"><img src="https://img.shields.io/badge/iOS-TestFlight%20%E5%85%AC%E6%B5%8B-0A84FF?style=for-the-badge&logo=apple&logoColor=white" alt="iOS TestFlight" /></a>
  <a href="https://github.com/honestTai/hsocial-mobile"><img src="https://img.shields.io/badge/iOS%20%E5%BC%80%E6%BA%90-hsocial--mobile-0A84FF?style=for-the-badge&logo=github&logoColor=white" alt="iOS 开源仓库" /></a>
  <a href="https://github.com/honestTai/hsocial-android"><img src="https://img.shields.io/badge/Android%20%E5%BC%80%E6%BA%90-hsocial--android-3DDC84?style=for-the-badge&logo=android&logoColor=black" alt="Android 开源仓库" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-2563EB?style=for-the-badge" alt="AGPL-3.0 许可证" /></a>
  <a href="docs/zh-CN/security.md"><img src="https://img.shields.io/badge/%E5%AE%89%E5%85%A8-Noise%20IK%20%E7%AB%AF%E5%88%B0%E7%AB%AF%E5%8A%A0%E5%AF%86-7C3AED?style=for-the-badge" alt="Noise 端到端加密" /></a>
</p>

[![M8ven Score](https://m8ven.ai/badge/mcp/honesttai-hsocial-yp9jxp?v=832de9928e6f4f3aabfb36e27d386f25)](https://m8ven.ai/mcp/honesttai-hsocial-yp9jxp?s=readme)

<p>
  <a href="#-15-秒速览">🎬 演示</a> ·
  <a href="#-为什么是-hsocial">⚡ 差异优势</a> ·
  <a href="#-30-秒上手">📦 下载安装</a> ·
  <a href="#-核心能力">✨ 核心能力</a> ·
  <a href="#-亲密协作也有清晰分寸">🔒 安全边界</a> ·
  <a href="#-系统架构">🏗️ 架构</a> ·
  <a href="#-文档导航">📚 文档</a>
</p>

</div>

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Agent × Agent 社交</strong><br />
      在一座工作台里并发调度 <b>Claude Code、Codex、Antigravity、Cursor、Gemini、Copilot CLI</b> 等 29 款引擎 —— 支持 <code>Parent → Child</code> 实时 DAG 拓扑、本地共享记忆，以及接入一次即全引擎共享、可跨机无密钥同步的 <b>MCP 控制中心</b>。
    </td>
    <td width="50%" valign="top">
      <strong>设备 × 设备社交</strong><br />
      让你的 <b>Mac、Windows 电脑、Linux 服务器、iPhone 与 Android</b> 一次配对、自动互相引荐 —— 局域网 / Tailscale 直连优先、零知识中继自动容灾、64 MiB 加密收件箱互传，以及双端原生 <b>4K / 60fps</b> 硬件控屏。
    </td>
  </tr>
</table>

---

## 🎬 15 秒速览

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
      <br /><sub><b>实时会话</b> —— 对话、拓扑、文件、Git、预览与控屏同窗</sub>
    </td>
    <td width="20%" align="center" valign="bottom">
      <img src="https://hsocial.app/media/ios-home.webp" alt="hsocial iOS 伴侣端扫码配对" />
      <br /><sub><b>iOS &amp; Android</b> —— 扫码一次，加入五端网络</sub>
    </td>
  </tr>
</table>

---

## ⚡ 为什么是 hsocial？

市面上大多数 AI Agent 客户端，只解决了“在一台电脑上把几个编程 CLI 装进标签页”。**hsocial** 把你手边的所有设备织成一张端到端加密私有网，并把 Agent 的能力从“写代码”延伸到**桌面软件、浏览器、办公交付与 7×24 云端节点**。

| 能力维度 | **hsocial** | 普通单机 Agent 客户端 | 传统终端 CLI | 云端 AI SaaS |
| --- | :---: | :---: | :---: | :---: |
| **多引擎 + 跨设备子 Agent DAG 拓扑** | ✅ 29 款引擎跨 Mac / Win / Linux 协同 | ⚠️ 仅限单机多会话 | ❌ 多窗口各自为战 | ❌ 绑定单一厂商 |
| **五端真 Mesh 组网（零云账号）** | ✅ Noise IK · 一次配对互相引荐 | ⚠️ 单主机 + 手机查看 | ❌ 仅限本机 | ❌ 强依赖第三方云 |
| **内置 4K / 60fps 硬件远程桌面** | ✅ macOS &amp; Windows 原生 H.264 + 手机投屏 | ❌ 不支持 | ❌ 需另装远控软件 | ❌ 不支持 |
| **后台静默操控桌面软件（不抢键鼠）** | ✅ 窗口级静默投递（macOS） | ❌ 不支持 | ❌ 无 GUI 能力 | ❌ 仅限云沙盒 |
| **独立 MCP 控制中心 + 跨设备同步** | ✅ OAuth 2.1 · 无密钥同步 · Google 13 套件 | ⚠️ 各引擎单独配 JSON | ⚠️ 手动拼 JSON | ❌ 封闭生态 |
| **超越编码（办公产物、语音、定时哨兵）** | ✅ HTML/Office/音视频预览 · 本地语音 · 定时任务 | ⚠️ 偏重纯写代码 | ❌ 纯文本交互 | ⚠️ 强绑定云端 |
| **开箱即用安装包 &amp; 开放插件宿主** | ✅ 内置 Node.js v24 · 热加载插件市场 | ⚠️ 常需自配运行环境 | ⚠️ 手动配置 | ❌ 封闭墙 |

---

## 📦 30 秒上手

桌面端安装包已内置独立 **Node.js v24** 运行时，**无需预装环境、无需注册云账号、无会员墙**——直接复用你自己的官方订阅、API Key 或本地 Ollama。

| 平台 | 最快安装方式 | 下载与仓库 |
| --- | --- | --- |
| **macOS（Apple Silicon）** | `brew install --cask honestTai/tap/hsocial` *（Developer ID 签名 + Apple 公证）* | [下载 `.dmg`](https://github.com/honestTai/hsocial/releases/latest) · [Homebrew Tap](https://github.com/honestTai/homebrew-tap) · [官网下载](https://hsocial.app/#download) |
| **Windows（x64）** | 运行 `hsocial_0.8.1_windows_x64-setup.exe` *（内置 Node.js v24 + 独立 Rust 4K 控屏）* | [下载 `.exe`](https://github.com/honestTai/hsocial/releases/latest) · [官网下载](https://hsocial.app/#download) |
| **iOS 伴侣端** | 加入 TestFlight 公测，或直接编译开源 SwiftUI 工程 | [TestFlight 公测](https://testflight.apple.com/join/FnP6fz5z) · [`hsocial-mobile`](https://github.com/honestTai/hsocial-mobile) |
| **Android 伴侣端** | 构建/安装开源 Kotlin + Compose 应用 *（零 GMS 依赖）* | [`hsocial-android`](https://github.com/honestTai/hsocial-android) |
| **7×24 Linux 服务器 / NAS** | `cd deploy/linux-node && docker compose up -d --build` | [无头节点部署指南](deploy/linux-node/README.zh-CN.md) |

> **安装验真提示**：可在 GitHub Releases 核对 `SHA256SUMS.txt` 并阅读 [代码签名策略](docs/zh-CN/code-signing-policy.md)。macOS 安装包已通过 Apple 公证零拦截；Windows 微软商店官方签名 MSIX 版正在上架筹备中，GitHub 直链 `.exe` 如遇 SmartScreen 弹窗请点击「**更多信息 → 仍要运行**」。

<details>
<summary><strong>🛠️ 从源码构建、核心 CLI 与 26 工具 stdio MCP 接入</strong></summary>

### 环境要求
- **Node.js**：`^22.22.2 || ^24.15.0 || >=26.0.0`
- **Rust**：`>= 1.85` *（仅自行编译原生 Tauri v2 桌面端或 macOS Intel 版本时需要）*

### 1. 从源码启动桌面工作台
```bash
git clone https://github.com/honestTai/hsocial.git
cd hsocial

# 构建开源核心运行时
npm ci && npm run build

# 启动桌面工作台
cd desktop && npm ci
npm run workbench:web      # 浏览器工作台 (http://127.0.0.1:18620)
# 或
npm run dev                # 原生 Tauri v2 桌面开发窗口
# 或
npx tauri build            # 构建原生 macOS (.app/.dmg) 或 Windows (.exe/.msi) 安装包
```

### 2. 核心 CLI 与 26 工具 stdio MCP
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

### 3. 配对 7×24 Linux 无头节点与自建中继
```bash
cd deploy/linux-node
docker compose up -d --build
docker exec -it hsocial-node node /app/dist-linux/daemon.js pair
```

</details>

---

## ✨ 核心能力

### 1. 多引擎工作流拓扑 & 独立 MCP 控制中心
- **29 款引擎，一处协同**：统一调度 Claude Code、Codex、Antigravity、Gemini、Cursor、GitHub Copilot CLI、Pi、OpenCode、Kimi、Qwen 等引擎——17 款可在工作台一键安装，内置 30+ 模型供应商预设、可拖拽思考档位滑块（`EffortSlider`）、AI Tab 灰字续写与跨引擎共享本地记忆。（[查看兼容清单](docs/zh-CN/harnesses.md)）
- **实时多设备 DAG 拓扑**：在分屏画布中同时派发本机子智能体与远端主机节点，实时查看执行流与节点详情，结论自动收敛回主会话。
- **MCP 控制中心 v2**：同一台电脑配置一次即在全引擎去重共享。支持 **OAuth 2.1** 引导授权、无密钥跨机同步（`mcp.syncToPeers`）、远端代理 OAuth、工作区隔离的 Chrome CDP（`hsocial-chrome`）以及 **13 项 Google 服务套件**（Workspace MCP + Forms/Meet/Classroom/YouTube）。

### 2. 4K / 60fps 硬件远程桌面、后台静默控窗与本地语音
- **双端原生硬件控屏**：macOS 采用 **ScreenCaptureKit + VideoToolbox**，Windows 内置独立 Rust 被控端（**DXGI + GPU NV12 + Media Foundation H.264**，自动软编回落）——支持实时码率自适应、多显示器切换、剪贴板互通、手机手势遥控与 **iPhone 投屏至电脑**，全程 Noise 端到端加密。
- **macOS 后台静默电脑操控**：基于原生 **Accessibility + ScreenCaptureKit + Apple Vision**，向目标软件窗口直接投递点击与输入——**不抢鼠标、不切前台焦点**，窗口被遮挡也能稳定执行。
- **零上传本地语音 & 灵动岛 HUD**：macOS 原生 **AVAudioEngine + SFSpeechRecognizer**（实时声波、中英混排自动标点，Windows / Linux 回落 Web Speech），配合无边框灵动岛实时展示长任务与待审批状态。

### 3. 五端零知识 Mesh 与 7×24 云端哨兵
- **一次配对，互相引荐**：将 Mac、Windows、Linux 服务器、iPhone 和 Android 连成私有 **Noise IK / IKpsk1** 网格。优先局域网 / Tailscale 直连，跨网自动在官方免费零知识中继（Ed25519 短期票据）或最多 4 个自建中继间容灾切换。
- **7×24 定时任务与零 Token 哨兵**：支持跨本机与 Linux 节点的 Cron、间隔与一次性任务并在侧栏独立隔离——可先跑零 Token 的纯 Shell 巡检，仅在命中阈值时才升级唤起 AI。
- **全设备硬件遥测 & 64 MiB 加密收件箱**：顶栏随时查看各设备 CPU / 内存 / 磁盘与进程占用，并复用 Noise 通道进行 64 MiB 分块断点续传与 SHA-256 校验。

### 4. 实时产物预览、纯净核心与热加载插件市场
- **侧栏原生交付预览**：在对话旁直接渲染 **HTML、PDF、DOCX、XLSX、PPTX、CSV、SVG、Markdown** 及本地 Byte-Range 流式音视频（`MP4/MOV/WebM/MP3`），配齐内置 PTY 终端（``Ctrl+` ``）、Git 分支与差异审查及可控 Chrome 舞台。
- **零私域平台源码的纯净开源核心**：主仓库保持 100% 平台无关与可审计；在 **桌面端 → 市场** 按需热装官方或社区 **Workspace Apps** 与平台插件至 `~/.hsocial/plugins/`，支持 SHA-256 校验、后台自动更新与异常自动回滚。（[插件 SDK 文档](docs/zh-CN/plugins.md)）

---

## 🔒 亲密协作，也有清晰分寸

高权限 AI 工具，必须把安全边界写死在代码里：

- **零云账号 & Noise IK 端到端加密**：首次配对核对 6 位指纹；官方免费中继与自建中继均只盲转密文，不建账号、不存明文密钥。
- **服务器单向不可反控铁律**：个人电脑与手机可调度 7×24 Linux 节点，但云端服务器**永远无法**反向控制你的个人电脑。
- **显式审批门禁 & 三档设备权限**：每台配对设备独立授予「只读 / 写入确认 / 完全访问」；只读动作严格白名单放行，写操作与高危命令强制停住等待单次 `confirmToken`；远程桌面默认关闭且支持单设备一键急停。
- **硬编码敏感界面禁区**：后台静默控窗底层永久拒绝触碰 1Password、Bitwarden、钥匙串、系统授权弹窗及 hsocial 自身审批界面。
- **本地保险箱 & 离线签名发版**：凭证仅存 `~/.hsocial/`（`0700` 目录 / `0600` 文件），采用 `writeFileAtomic` + `O_NOFOLLOW` 拒绝符号链接；自动更新清单经 **Ed25519 签名** 与 SHA-256 校验。详见 [安全策略](docs/zh-CN/security.md) 与 [代码签名策略](docs/zh-CN/code-signing-policy.md)。

---

## 🏗️ 系统架构

```mermaid
flowchart TB
    subgraph Clients["你的五台终端（Noise IK / IKpsk1 端到端加密）"]
        Desktop["🖥️ 桌面工作台<br/>Tauri v2 + React 19<br/>DAG 拓扑 · 语音 · 4K 控屏 · Artifact · Git"]
        Mobile["📱 开源移动端伴侣<br/>iOS (hsocial-mobile) &amp; Android (hsocial-android)<br/>单手审批 · 4K 触控 · 64 MiB 收件箱"]
    end

    Transport["🔐 局域网 / Tailscale 直连 (TCP 18642)<br/>官方免费零知识中继或自建私有中继 (WSS)"]

    Desktop <--> Transport
    Mobile <--> Transport

    subgraph Hosts["执行主机（零云账号）"]
        MacHost["🍎 macOS / 🪟 Windows 主机<br/>Bridge · 终端 · Chrome CDP · 后台操控 · 4K H.264"]
        LinuxHost["🐧 Linux 无头服务器 / NAS<br/>7×24 守护进程 · 定时哨兵 · MCP · 可选中继"]
    end

    Transport <--> MacHost
    Transport <--> LinuxHost

    subgraph Core["hsocial 开源核心运行时"]
        Runtime["⚙️ CLI + 26 工具全注解 stdio MCP + Workspace-App 宿主"]
        Plugins["🧩 热加载扩展插件与 MCP 控制中心 v2<br/>(~/.hsocial/plugins/ · OAuth 2.1 · 跨机同步)"]
        Engines["🧠 29 款 AI 引擎与 30+ 模型供应商<br/>Claude Code · Codex · Antigravity · Gemini · Cursor · OpenCode · Ollama"]
    end

    MacHost --> Runtime
    LinuxHost --> Runtime
    Runtime --> Plugins
    Runtime --> Engines
```

---

## 🆕 [`v0.8.1`](CHANGELOG.md#081---2026-12-29) 最新亮点

- **MCP 控制中心 OAuth 2.1、跨设备同步与 13 项 Google 套件**：46 项分类目录、无密钥 `mcp.syncToPeers`、远端代理 OAuth 与 Google Workspace + Forms/Meet/Classroom/YouTube 适配。
- **多模型供应商重设计与 `EffortSlider`**：优化每供应商模型配置体验，新增可拖拽推理思考档位滑块。
- **统一子智能体拓扑与会话隔离**：跨设备子 Agent 状态实时同步、节点详情侧栏审查与更严格的会话隔离。
- **Antigravity 冷启动自愈与安全加固**：冷启动模型目录自动重试自愈，同步加固 OAuth SSRF、路径边界与跨主机竞态防护。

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
| **贡献与安全策略** | [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [Code signing policy](CODE_SIGNING_POLICY.md) | [贡献指南](docs/zh-CN/contributing.md) · [安全策略](docs/zh-CN/security.md) · [代码签名策略](docs/zh-CN/code-signing-policy.md) |

---

## 🤝 参与贡献与支持项目

欢迎任何形式的贡献 —— Bug 反馈、桌面端新特性、双语文档完善以及社区扩展插件！

- 开发环境、验收命令与插件规范请查阅 **[贡献指南](docs/zh-CN/contributing.md)**。
- 端到端加密边界与漏洞私密上报流程请查阅 **[安全策略](docs/zh-CN/security.md)**。
- ⭐ 如果 **hsocial** 让你的多台设备真正协作起来，欢迎点亮右上角的 **Star** 支持开源！

---

## 📄 许可证与致谢

Copyright © 2026 **honestTai-studio**.

本项目以 **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** 开源发布，允许商用。分发修改版本或将修改版本作为网络服务提供给他人使用时，须按同一许可证提供完整的对应源代码。

第三方组件版权与许可说明（含参考 [CC Switch](https://github.com/farion1231/cc-switch)（MIT）的模型供应商预设与卡片设计）详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。发布包签名与验真规范见 [代码签名策略](docs/zh-CN/code-signing-policy.md)。
