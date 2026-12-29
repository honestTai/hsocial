# 在工作台选择编程智能体

打开新会话，先选运行任务的设备，再打开模型菜单。当前智能体排在已安装列表首位。窄窗口里点「切换智能体」打开列表。按名称或厂商搜索，例如 `Copilot`、`Cursor` 或 `DeepSeek`，也能找到折叠在「更多智能体」中的入口。点击智能体后选择模型，或使用它的默认模型。远端项目使用远端机器上的 CLI、账号和模型配置。

## 安装与登录

- **工作台安装**。在「设置 → 智能体管理」切到「一键安装」，也可以直接搜索全部智能体。点目标旁的「安装」。桌面端将它保存在 `~/.hsocial/agents/managed/<id>/`。如果已经按厂商说明安装，可直接刷新。工作台优先选用自己管理的版本。
- **自行安装**。从智能体旁的链接查看说明，确认工作台或 Linux 服务的 `PATH` 能找到下表中的命令。具体支持的操作系统和 CPU 取决于上游发行版。只有 IDE、扩展或聊天网页时，还需对应的命令行入口。
- **认证**。GitHub Copilot CLI 可以在智能体账号页发起 GitHub 设备码登录。其他新增智能体使用各自 CLI 已有的账号或模型配置。桌面端托管安装的命令位于对应目录下的 `node_modules/.bin/`，Windows 使用 `.cmd` 启动器。无桌面服务器请选用厂商支持的无头认证方式。

## 兼容目录

选型参考了 [Stack Overflow 2026 年开发者调查的编程智能体数据](https://survey.stackoverflow.co/2026/ai/data/ai-code-agent.md)。在回答该题的 12,255 人中，过去一年使用过 Claude Code、GitHub Copilot、Codex、Cursor、Antigravity 的比例依次为 65.5%、58.7%、29.5%、25.5%、16.0%。调查涵盖 IDE 助手，工作台接入的是各产品的命令行入口。比如 Cursor 需要 `cursor-agent`，仅安装编辑器无法启动会话。

原有的 Codex、Claude Code、Antigravity、Gemini、Kimi Code、Qwen Code 和 OpenCode 保留各自的接入方式。下表列出使用统一 ACP 目录的智能体，包括原有的 DeepSeek Harness。

| 智能体 | 工作台 ID | ACP 启动命令 | 安装方式 |
| --- | --- | --- | --- |
| GitHub Copilot CLI | `copilot` | `copilot --acp` | 工作台 |
| Cursor Agent | `cursor` | `cursor-agent acp` | 自行安装 |
| Pi | `pi` | `pi-acp` | 需同时安装 `pi` 和社区适配器 `pi-acp` |
| Cline | `cline` | `cline --acp` | 工作台 |
| Kilo Code | `kilo` | `kilo acp` | 工作台 |
| Kiro CLI | `kiro` | `kiro-cli acp` | 自行安装 |
| Goose | `goose` | `goose acp` | 自行安装 |
| Factory Droid | `droid` | `droid exec --output-format acp-daemon` | 工作台 |
| Auggie CLI | `auggie` | `auggie --acp` | 工作台 |
| Mistral Vibe | `vibe` | `vibe-acp` | 自行安装 |
| Grok Build | `grok` | `grok agent stdio` | 工作台 |
| CodeBuddy Code | `codebuddy` | `codebuddy --acp` | 工作台 |
| Qoder CLI | `qoder` | `qodercli --acp` | 工作台 |
| MiniMax Code | `minimax` | `code-acp acp` | 工作台 |
| Devin CLI | `devin` | `devin acp` | 自行安装 |
| Junie | `junie` | `junie --acp=true` | 自行安装 |
| GitLab Duo | `gitlab-duo` | `duo acp` | 自行安装 |
| IBM Bob | `bob` | `bob acp` | 工作台 |
| Amp | `amp` | `amp-acp` | 需同时安装 `amp` 和社区适配器 `amp-acp` |
| Hermes Agent | `hermes` | `hermes acp` | 自行安装，需 ACP 依赖 |
| OpenClaw | `openclaw` | `openclaw acp` | 自行安装并配置 Gateway |
| DeepSeek Harness | `dsh` | `dsh acp` | 自行安装 |

## 权限和模型

- 表中引擎通过标准输入输出连接。打开工作台时只检查可执行文件。选中智能体或刷新模型时才会启动探测会话。`CLI default` 表示沿用 CLI 的模型选择。如果登录后仍只显示这一项，可重新刷新。有些 CLI 不提供模型目录。
- 能否恢复历史、调整思考强度、接收 MCP 和请求审批取决于具体适配器。工作台处理发到客户端的审批请求。外部 CLI 自己执行的工具还受它的本机配置控制。只在可信工作区使用已核实的 CLI。
- Pi、Hermes 和 OpenClaw 仅允许在完全访问模式下执行。工作台不会自动提权。Pi 和 OpenClaw 不接收工作台的会话 MCP，无法在这些会话里直接调用 `workbench_agents`。OpenClaw 使用已配置的 Gateway，可能运行在另一台机器上，发送项目前请核对网关及其工作区。

启动参数可对照 [ACP 注册表](https://github.com/agentclientprotocol/registry)、[Pi 适配器](https://github.com/svkozak/pi-acp)、[OpenClaw 网关说明](https://docs.openclaw.ai/cli/acp) 和[仓库内的固定目录](../../desktop/bridge/acp-harnesses.json)。工作台不从线上注册表自动下载或执行新条目。
