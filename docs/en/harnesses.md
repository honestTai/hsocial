# Choosing a coding agent

Start a session, choose the device that will run it and open the model menu. The current agent comes first in the installed list. In narrow windows, choose **Agents** to open the list. Search by name or vendor, for example `Copilot`, `Cursor` or `DeepSeek`. Search includes entries under **More agents**. Select an agent, then pick a model or use its default. Remote sessions use the CLI, accounts and settings on the selected host.

## Installation and sign-in

- **Managed installation**. Open Settings → Agents, choose **Install** or search across all groups, then click **Install** beside the agent. The desktop app stores each one under `~/.hsocial/agents/managed/<id>/`. If you have already installed a CLI, refresh the list. A managed copy takes precedence over a system installation.
- **Manual installation**. Follow the link next to the agent. Verify the command below is available on the `PATH` of the workbench or Linux service. Check the vendor’s platform and CPU requirements. IDE extensions and hosted chat pages alone do not expose these commands.
- **Sign-in**. GitHub Copilot CLI can start GitHub device sign-in from the agent’s account page. Other new agents use the account or provider you configured in their CLI. Managed binaries are in `node_modules/.bin/` under the agent directory, with `.cmd` launchers on Windows. On headless servers use the vendor’s supported non-graphical login flow.

## Compatibility

We used the [2026 Stack Overflow Developer Survey on coding agents](https://survey.stackoverflow.co/2026/ai/data/ai-code-agent.md) to prioritize integrations. Of 12,255 respondents to this question, 65.5% had used Claude Code in the past year, followed by GitHub Copilot (58.7%), Codex (29.5%), Cursor (25.5%) and Antigravity (16.0%). The survey includes IDE assistants. The workbench connects through each product’s CLI. For example, Cursor sessions require `cursor-agent` even when the editor is installed.

Codex, Claude Code, Antigravity, Gemini, Kimi Code, Qwen Code and OpenCode keep their existing integrations. The shared ACP catalog covers the following agents, including DeepSeek Harness.

| Agent | Workbench ID | ACP command | Installation |
| --- | --- | --- | --- |
| GitHub Copilot CLI | `copilot` | `copilot --acp` | Managed |
| Cursor Agent | `cursor` | `cursor-agent acp` | Manual |
| Pi | `pi` | `pi-acp` | Install `pi` and the community `pi-acp` adapter |
| Cline | `cline` | `cline --acp` | Managed |
| Kilo Code | `kilo` | `kilo acp` | Managed |
| Kiro CLI | `kiro` | `kiro-cli acp` | Manual |
| Goose | `goose` | `goose acp` | Manual |
| Factory Droid | `droid` | `droid exec --output-format acp-daemon` | Managed |
| Auggie CLI | `auggie` | `auggie --acp` | Managed |
| Mistral Vibe | `vibe` | `vibe-acp` | Manual |
| Grok Build | `grok` | `grok agent stdio` | Managed |
| CodeBuddy Code | `codebuddy` | `codebuddy --acp` | Managed |
| Qoder CLI | `qoder` | `qodercli --acp` | Managed |
| MiniMax Code | `minimax` | `code-acp acp` | Managed |
| Devin CLI | `devin` | `devin acp` | Manual |
| Junie | `junie` | `junie --acp=true` | Manual |
| GitLab Duo | `gitlab-duo` | `duo acp` | Manual |
| IBM Bob | `bob` | `bob acp` | Managed |
| Amp | `amp` | `amp-acp` | Install `amp` and the community `amp-acp` adapter |
| Hermes Agent | `hermes` | `hermes acp` | Install with ACP dependencies |
| OpenClaw | `openclaw` | `openclaw acp` | Set up the CLI and Gateway |
| DeepSeek Harness | `dsh` | `dsh acp` | Manual |

## Permissions and models

- The agents in the table use ACP over stdio. Opening the workbench checks for executables. Selecting an agent or refreshing its models can start a probe session. `CLI default` leaves the choice to the CLI. Refresh after signing in. Some adapters do not list models.
- History, reasoning controls, MCP and approvals depend on the adapter. The workbench handles approval requests forwarded to it. An external CLI can run tools under its own local policies. Check its settings before using it in a trusted workspace.
- Pi, Hermes and OpenClaw require Full Access. The workbench never raises permissions automatically. Pi and OpenClaw do not receive per-session MCP servers, including `workbench_agents`. OpenClaw uses the configured Gateway, which may run elsewhere. Verify its destination and workspace before sending project context.

See the [ACP registry](https://github.com/agentclientprotocol/registry), [Pi adapter](https://github.com/svkozak/pi-acp), [OpenClaw Gateway documentation](https://docs.openclaw.ai/cli/acp) and the [bundled catalog](../../desktop/bridge/acp-harnesses.json). The workbench never downloads or runs new registry entries automatically.
