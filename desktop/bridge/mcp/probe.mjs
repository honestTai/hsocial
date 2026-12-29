import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { mcpEnvironment, mcpSecrets, redactMcpText } from './identity.mjs'

// The SDK overlays its own inherited defaults before spawning. Mask those
// outside the allowlist, including SHELL and USER, with undefined.
export function stdioTransport(spec, base) {
  if (isAbsolute(spec.command) && !existsSync(spec.command)) throw Object.assign(new Error('没有找到启动命令'), { code: 'ENOENT' })
  const env = Object.fromEntries(Object.keys(getDefaultEnvironment()).map(k => [k, undefined]))
  return new StdioClientTransport({ command: spec.command, args: spec.args, cwd: spec.cwd, stderr: 'ignore',
    env: { ...env, ...mcpEnvironment(spec.env, base) } })
}
export async function probe(spec, { authProvider } = {}) {
  const client = new Client({ name: 'hsocial-workbench', version: '2.0.0' }, { capabilities: {} })
  const result = (status, error, tools = []) => ({ status, error, tools, checkedAt: new Date().toISOString() })
  try {
    const transport = spec.transport === 'http'
      ? new StreamableHTTPClientTransport(new URL(spec.url), {
          fetch: authProvider?.fetch,
          requestInit: { headers: spec.headers },
        })
      : stdioTransport(spec)
    const signal = AbortSignal.timeout(15000)
    await client.connect(transport, { signal, timeout: 15000 })
    const data = await client.request({ method: 'tools/list', params: {} }, ResultSchema, { signal, timeout: 15000 })
    const secrets = mcpSecrets(spec)
    const tools = data.tools.slice(0, 200).map(tool => ({ name: redactMcpText(tool.name, secrets).slice(0, 120), description: redactMcpText(tool.description, secrets).slice(0, 220) }))
    return result('connected', null, tools)
  } catch (e) {
    if (e.code === 'ENOENT') return result('missing_dependency', '找不到启动程序')
    if (/401|403|oauth|unauthorized|sign.?in|授权/i.test(`${e.name} ${e.code} ${e.message}`)) return result('needs_auth', '需要 OAuth 授权登录或检查访问凭证')
    return result('error', 'MCP 握手或工具列表请求失败')
  } finally { await client.close().catch(() => {}) }
}
