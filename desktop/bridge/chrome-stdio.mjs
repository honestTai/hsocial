// Private adapter for agents without HTTP MCP or reliable roots negotiation.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { McpHub } from './mcp-hub.mjs'

const [root, mode, command, ...args] = process.argv.slice(2)
// A cold restart of npx or --autoConnect can repeat installation or consent.
const hub = new McpHub({ discoveryIdleMs: 0 })
const lifetime = new AbortController()
async function stop() {
  if (lifetime.signal.aborted) return
  lifetime.abort()
  await hub.dispose()
  process.exit()
}
process.stdin.once('end', stop)
process.stdin.once('close', stop)
process.once('SIGINT', stop)
process.once('SIGTERM', stop)

try {
  const { info, request } = await hub.managedChromeTools({
    command, args, cwd: root === '-' ? undefined : root, readonly: mode !== 'writable',
  }, lifetime.signal)
  const server = new Server(info.serverInfo, { capabilities: { tools: {} }, instructions: info.instructions })
  server.setRequestHandler(ListToolsRequestSchema, request)
  server.setRequestHandler(CallToolRequestSchema, request)
  await server.connect(new StdioServerTransport())
} catch {
  // Startup diagnostics may contain private CDP endpoints.
  process.exitCode = 1
  await stop()
}
