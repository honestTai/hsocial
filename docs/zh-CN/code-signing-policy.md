# 代码签名策略（Code Signing Policy）

[English](../../CODE_SIGNING_POLICY.md) · **简体中文**

本文档说明 `hsocial` 官方二进制与安装包的构建来源、签名方式及用户验真方法。

## 各平台当前签名状态

- **macOS（Apple Developer ID）**：官方正式版使用 Apple Developer ID 深度签名并通过 `notarytool` 公证装订。
- **Windows —— Microsoft Store（MSIX，`runFullTrust`）**：**已上架 [Microsoft Store](https://apps.microsoft.com/detail/9N063TMS0VHH)**（`9N063TMS0VHH`，详见 [.github/msix/README.md](../../.github/msix/README.md)）。官方 `.msix` 包由 GitHub 官方托管运行器（`windows-latest`）自动打包并提交至 Microsoft Store，由**微软官方商店证书自动签名**，用户通过商店安装零 SmartScreen 警告并支持自动更新。
- **Windows —— GitHub Releases 直链安装包（`.exe` / `.msi`）**：目前为未签名开源构建，附带 `SHA256SUMS.txt` 与 Ed25519 签名更新清单；首次运行可能触发 Windows Defender SmartScreen 提示。
- **更新清单与校验和**：每个官方版本均发布 `SHA256SUMS.txt` 及 Ed25519 签名的更新清单（`HSUPD1`）。

## 打包与签名范围

本公开仓库构建的 Windows 官方发布产物包括：

- 核心桌面主程序：`hsocial-desktop.exe`
- Windows 原生 4K 远程桌面被控端：`runtime/remote-desktop.exe`
- Microsoft Store 商店包：`hsocial_<version>_x64.msix`（声明 `runFullTrust` 与 `hsocial://` 协议，由微软商店认证签名）
- 直链 Windows 安装包：`hsocial_<version>_x64-setup.exe`（NSIS）与 `hsocial_<version>_x64_en-US.msi`（WiX MSI）

### 不在范围内的内容

- 内置的上游第三方运行时（如官方 Node.js `node.exe`，保留其 OpenJS Foundation 原生签名）以及第三方原生插件与脚本不重新签名。
- 开发预览包、PR 测试构建（[.github/workflows/desktop-windows.yml](../../.github/workflows/desktop-windows.yml)）及开发者本机编译产物不作为官方发布包分发。

## 构建流程与可信溯源

- **仅限公开自动化 CI 构建**：所有官方 Windows 发布包均在 GitHub 官方托管的 `windows-latest` 运行器上由 [.github/workflows/desktop-release.yml](../../.github/workflows/desktop-release.yml) 从 `honestTai/hsocial` 公开源码编译产出。
- **MSIX 打包流程**：商店版 `.msix` 由 [desktop/scripts/pack-msix.mjs](../../desktop/scripts/pack-msix.mjs) 配合 Windows SDK `makeappx.exe` 及 `desktop/src-tauri/installer/msix/Assets/` 图标资产自动生成。
- **后续直链签名扩展**：发布工作流同时保留了可选的云端两段式 Authenticode 签名扩展（`.github/signpath/`），便于未来满足条件后无缝启用。

## 团队角色与安全控制

`hsocial` 是基于 **MIT** 协议的独立开源项目，由单人维护：

- **维护者 / 提交者 / 发布人**：[`@honestTai`](https://github.com/honestTai) —— 负责源码维护、社区 PR 审查、发布流水线触发及商店提审。
- **账号安全**：GitHub、Apple Developer 与 Microsoft Partner Center 发布账号均强制开启多因素认证（MFA）。

## 隐私政策与联网说明

完整隐私政策见：**[https://hsocial.app/privacy](https://hsocial.app/privacy)**。

`hsocial` 采用本地优先设计，无云端用户账号、无广告 SDK、无第三方统计分析、无用户行为遥测。除用户或运维人员主动配置或触发外，本软件不会向外部网络传输个人数据、源代码、对话记录或凭证：

- **匿名版本更新检查**：桌面端启动或手动检查更新时，会向 `https://hsocial.app/api/updater/latest.json` 发起只读 HTTPS 请求以获取 Ed25519 签名的版本清单（不发送账号 ID、设备标识或任何个人信息，可在设置中关闭）。
- **仅由用户主动触发的连接**：其余所有网络流量（局域网 / Tailscale / 自建零知识 Noise IK 中继、第三方模型供应商 API、官方市场插件按需下载、用户自配 Google Workspace OAuth）均仅在用户主动操作或配置后发生。

## 下载验真方式

1. **Microsoft Store 官方签名**（商店版 MSIX）：由 Windows 与 Microsoft Store 官方证书自动校验。
2. **SHA-256 校验和**（GitHub Releases 直链 `.exe` / `.msi`）：将本地文件哈希与 [GitHub Releases](https://github.com/honestTai/hsocial/releases) 对应版本的 `SHA256SUMS.txt` 比对。

## 安全与漏洞上报

端到端加密安全边界与漏洞私密上报方式请见 [安全策略](security.md)（英文版见 [SECURITY.md](../../SECURITY.md)），或联系 `sponsor@hsocial.app`。
