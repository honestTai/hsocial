import assert from 'node:assert/strict'
import http from 'node:http'
import { Readable } from 'node:stream'
import { link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { managedChromeStdio } from '../bridge/cli-runner.mjs'
import { McpHub } from '../bridge/mcp-hub.mjs'
import { workspaceRoots } from '../bridge/mcp-workspace.mjs'

// Speaks just enough MCP over stdio, and records every start in a file.
const FAKE_SERVER = `
import { appendFileSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
const starts = process.env.STARTS || new URL('./starts', import.meta.url)
const changed = process.argv.includes('--change') && statSync(starts).size > 0
appendFileSync(starts, process.pid + '\\n')
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const waiting = new Map()
let roots
if (process.argv.includes('--legacy') && process.argv.length !== 3) process.exit(2)
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (process.argv.includes('--hang') && m.method === 'initialize') return
  if (m.method === 'initialize') roots = m.params.capabilities.roots
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'fake', version: '1' } } })
  if (m.method === 'tools/list') return send({ id: m.id, result: { tools: [
    { name: 'echo', inputSchema: { type: 'object' }, annotations: { readOnlyHint: !changed } },
    { name: 'write', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
    { name: 'ask', inputSchema: { type: 'object' } }, { name: 'hidden', inputSchema: { type: 'object' } } ] } })
  if (m.method === 'tools/call') {
    if (m.params.name === 'environment') return send({ id: m.id, result: { content: [{ type: 'text', text: String(!!process.env.STARTS && !process.env.PRIVATE_FIXTURE) }] } })
    if (m.params.name === 'roots') {
      if (!roots) return send({ id: m.id, result: { content: [{ type: 'text', text: 'null' }] } })
      waiting.set('roots', m.id)
      return send({ id: 'roots', method: 'roots/list' })
    }
    if (m.params.name === 'error') return send({ id: m.id, error: { code: -32603, message: 'private endpoint' } })
    if (m.params.name === 'cdp') return send({ id: m.id, result: { isError: true, content: [{ type: 'text', text: 'failed ws://localhost/private' }] } })
    if (m.params.name === 'ask') { waiting.set('q1', m.id); return send({ id: 'q1', method: 'elicitation/create', params: { mode: 'form', message: 'ok?', requestedSchema: { type: 'object', properties: { ok: { type: 'boolean' } } } } }) }
    return setTimeout(() => send({ id: m.id, result: { content: [{ type: 'text', text: m.params.name + ':' + (m.params.arguments?.text ?? '') + ':' + process.pid }] } }), m.params.arguments?.wait ?? 0)
  }
  if (m.id === 'roots') send({ id: waiting.get('roots'), result: { content: [{ type: 'text', text: JSON.stringify({ capability: roots, ...m.result }) }] } })
  if (m.id === 'q1') send({ id: waiting.get('q1'), result: { content: [{ type: 'text', text: JSON.stringify(m.result) }] } })
})
`

async function setup(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'hsocial-hub-'))
  const starts = join(dir, 'starts')
  await writeFile(join(dir, 'server.mjs'), FAKE_SERVER)
  await writeFile(starts, '')
  const hub = new McpHub({ env: () => ({ STARTS: starts }), ...options })
  t.after(async () => { await hub.dispose(); await rm(dir, { recursive: true, force: true }) })
  const spec = { isolation: 'shared', id: 'fake', name: 'fake', transport: 'stdio', command: process.execPath, args: [join(dir, 'server.mjs')], env: { STARTS: starts }, disabledTools: ['hidden'] }
  const request = (token, endpoint) => {
    let id = 0
    return async (method, params, { headers = {}, url = endpoint, ...init } = {}) => {
      const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), ...init })
      return { status: res.status, body: res.status === 200 ? await res.json() : null }
    }
  }
  const open = async (session, specs = [spec]) => {
    const { token, servers } = await hub.connect(session, specs)
    return request(token, servers[0].url)
  }
  const browser = async (session, args = [], cwd) => {
    const owner = new AbortController()
    const { url, token } = await hub.connectManagedChrome(session, { ...spec, cwd, args: [...spec.args, ...args] }, owner.signal)
    return { url, call: request(token, url), close: () => owner.abort() }
  }
  const pids = async () => (await readFile(starts, 'utf8')).split('\n').filter(Boolean).map(Number)
  return { dir: await realpath(dir), hub, spec, open, browser, pids, started: async () => (await pids()).length }
}
const textOf = (r) => r.body.result.content[0].text

const listRoots = async (call) => JSON.parse(textOf(await call('tools/call', { name: 'roots' })))
const expectedRoots = (...dirs) => ({ capability: {}, roots: dirs.map((dir) => ({ uri: pathToFileURL(dir).href })) })

test('roots/list is optional, URI encoded and isolated by directory, explicit roots and browser lifetime', async (t) => {
  const { dir, open, spec, browser } = await setup(t)
  const project = join(dir, '图 # %')
  await mkdir(project)
  assert.equal(await listRoots(await open('none')), null)
  assert.equal(await listRoots(await open('disabled', [{ ...spec, cwd: dir, roots: [] }])), null)
  const a = await open('a', [{ ...spec, cwd: project }])
  const b = await open('b', [{ ...spec, cwd: dir }])
  const c = await open('c', [{ ...spec, cwd: dir, roots: [project, project] }])
  const d = await open('d', [{ ...spec, roots: [dir, { uri: pathToFileURL(project).href }] }])
  const first = await browser('a', [], project)
  const next = await browser('a', [], dir)
  const results = await Promise.all([a, b, c, d, first.call, next.call].map(listRoots))
  assert.deepEqual(results, [
    expectedRoots(project), expectedRoots(dir), expectedRoots(project), expectedRoots(dir, project),
    expectedRoots(project), expectedRoots(dir),
  ])
  const uri = results[0].roots[0].uri
  assert.match(uri, process.platform === 'win32' ? /^file:\/\/\/[A-Za-z]:\// : /^file:\/\/\//)
  assert.match(uri, /%E5%9B%BE%20%23%20%25$/)
  assert.equal(fileURLToPath(uri), project)
})

test('roots refuse filesystem and state directories, state ancestors, missing paths and linked roots', async (t) => {
  const { dir, open, spec } = await setup(t)
  const before = process.env.HSOCIAL_HOME
  t.after(() => { if (before === undefined) delete process.env.HSOCIAL_HOME; else process.env.HSOCIAL_HOME = before })
  const state = join(dir, 'state')
  process.env.HSOCIAL_HOME = state
  const isolated = join(state, 'workspace')
  await mkdir(isolated, { recursive: true })
  await mkdir(join(state, 'auth'))
  const alias = join(dir, 'link')
  await symlink(state, alias, 'junction')
  const roots = [parse(dir).root, homedir(), dir, state, join(state, 'auth'), alias, join(alias, 'workspace'),
    join(dir, 'missing'), spec.args[0], '.', { uri: 'https://example.invalid' }]
  assert.equal(await listRoots(await open('unsafe', [{ ...spec, roots }])), null)
  assert.deepEqual(workspaceRoots({ cwd: isolated }), expectedRoots(isolated).roots)
})

test('managed Chrome limits file arguments to the project even when the upstream ignores roots', async (t) => {
  const { dir, browser } = await setup(t)
  const project = join(dir, 'app')
  const outside = join(dir, 'app-other')
  await mkdir(project)
  await mkdir(outside)
  await symlink(outside, join(project, 'escape'), 'junction')
  await writeFile(join(outside, 'private'), 'private')
  await link(join(outside, 'private'), join(project, 'linked'))
  await writeFile(join(project, 'file.txt'), 'ok')
  const { call } = await browser('files', ['--legacy'], project)
  const upload = (filePaths) => call('tools/call', { name: 'upload_file', arguments: { filePaths } })
  assert.match(textOf(await upload([join(project, 'file.txt')])), /^upload_file:/)
  assert.match(textOf(await call('tools/call', { name: 'take_screenshot', arguments: { filePath: 'exports/new.png' } })), /^take_screenshot:/)
  for (const path of [join(outside, 'file'), '../file', 'linked', 'escape/new.png', pathToFileURL(join(project, 'escape', 'file')).href]) {
    assert.equal((await upload(['ok.txt', path])).body.result.isError, true)
  }
})

test('a root replaced by a link after registration is not advertised or usable', async (t) => {
  const { dir, browser } = await setup(t)
  const project = join(dir, 'app')
  const moved = join(dir, 'moved')
  await mkdir(project)
  const { call } = await browser('replaced', [], project)
  await rename(project, moved)
  await symlink(moved, project, 'junction')
  assert.deepEqual(await listRoots(call), expectedRoots())
  assert.equal((await call('tools/call', { name: 'upload_file', arguments: { filePath: 'private' } })).body.result.isError, true)
})

test('stdio adapter supplies its own roots without agent negotiation, keeps strict legacy argv and readonly checks', async (t) => {
  const { dir, spec } = await setup(t)
  for (const readonly of [true, false]) {
    const chrome = managedChromeStdio({ command: spec.command, args: [...spec.args, '--legacy'] }, dir, readonly)
    const client = new Client({ name: 'no-roots', version: '1' })
    try {
      await client.connect(new StdioClientTransport(chrome))
      if (!readonly) {
        const reply = await client.callTool({ name: 'roots' })
        assert.deepEqual(JSON.parse(reply.content[0].text), expectedRoots(dir))
      }
      assert.equal(Boolean((await client.callTool({ name: 'write' })).isError), readonly)
      assert.match((await client.callTool({ name: 'echo' })).content[0].text, /^echo:/)
    } finally { await client.close() }
  }
})

// The OS may deliver the child's close event well after the signal under load.
async function waitForServerExit(hub, pid) {
  assert.ok(Number.isInteger(pid) && pid > 1)
  for (let i = 0; i < 250; i++) {
    if (!hub.runtimeStats().pids.includes(pid)) {
      try { process.kill(pid, 0) } catch (err) {
        if (err.code === 'ESRCH') return
        throw err
      }
    }
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.fail(`MCP server ${pid} did not exit`)
}

test('explicit shared isolation uses one running server', async (t) => {
  const { open, started } = await setup(t)
  const sessions = await Promise.all(['a', 'b', 'c'].map((s) => open(s)))
  const inits = await Promise.all(sessions.map((call) => call('initialize', { protocolVersion: '2025-06-18' })))
  assert.ok(inits.every((r) => r.body.result.protocolVersion === '2025-06-18' && r.body.result.serverInfo.name === 'fake'))
  // Requests with the same ID in different sessions never swap answers.
  const answers = await Promise.all(sessions.map((call, i) => call('tools/call', { name: 'echo', arguments: { text: `s${i}`, wait: 30 - i * 10 } })))
  assert.deepEqual(answers.map((r) => textOf(r).split(':')[1]), ['s0', 's1', 's2'])
  assert.equal(new Set(answers.map((r) => textOf(r).split(':')[2])).size, 1)
  assert.equal(await started(), 1)
})

test('a token only opens the servers of its own session', async (t) => {
  const { hub, spec, open } = await setup(t)
  const call = await open('a')
  assert.equal((await call('ping', {}, { headers: { authorization: 'Bearer nope' } })).status, 401)
  assert.equal((await call('ping', {}, { headers: { origin: 'https://evil.example' } })).status, 403)
  await hub.connect('b', [{ ...spec, id: 'private' }])
  const { servers } = await hub.connect('b', [{ ...spec, id: 'private' }])
  assert.equal((await call('ping', {}, { url: servers[0].url })).status, 404)
  hub.release('a')
  assert.equal((await call('ping', {})).status, 401)
})

test('disabled tools are hidden and refused, read-only sessions cannot write', async (t) => {
  let mode = 'confirm_writes'
  const { open } = await setup(t, { mode: () => mode })
  const call = await open('a')
  assert.deepEqual((await call('tools/list', {})).body.result.tools.map((x) => x.name), ['echo', 'write', 'ask'])
  assert.equal((await call('tools/call', { name: 'hidden' })).body.result.isError, true)
  assert.match(textOf(await call('tools/call', { name: 'write' })), /^write:/)
  mode = 'readonly'
  assert.match(textOf(await call('tools/call', { name: 'write' })), /只读/)
  assert.match(textOf(await call('tools/call', { name: 'ask' })), /只读/)
  assert.match(textOf(await call('tools/call', { name: 'echo' })), /^echo:/)
})

test("a server's question goes to the session that caused it, or to nobody", async (t) => {
  const asked = []
  const { hub, open } = await setup(t, { elicit: async (session, { params }) => {
    assert.equal(hub.hasPendingRequests(session), true)
    assert.equal(hub.hasPendingRequests('b'), false)
    asked.push([session, params.message])
    return { action: 'accept', content: { ok: true } }
  } })
  const [a, b] = [await open('a'), await open('b')]
  assert.match(textOf(await a('tools/call', { name: 'ask' })), /"accept"/)
  assert.equal(hub.hasPendingRequests('a'), false)
  assert.deepEqual(asked, [['a', 'ok?']])
  const slow = b('tools/call', { name: 'echo', arguments: { wait: 300 } })
  await new Promise((r) => setTimeout(r, 60))
  assert.match(textOf(await a('tools/call', { name: 'ask' })), /"decline"/)
  assert.equal(asked.length, 1)
  await slow
})

test('a server that stopped starts again on the next call, and an idle one is closed', async (t) => {
  const { hub, open, started } = await setup(t, { idleMs: 60 })
  const call = await open('a')
  const pid = Number(textOf(await call('tools/call', { name: 'echo' })).split(':')[2])
  process.kill(pid, 'SIGKILL')
  await waitForServerExit(hub, pid)
  const second = Number(textOf(await call('tools/call', { name: 'echo' })).split(':')[2])
  assert.notEqual(second, pid)
  assert.equal(await started(), 2)
  await waitForServerExit(hub, second)
})

test('Discovery alone releases local MCP processes early, real calls keep their session warm', async (t) => {
  const { hub, spec, open, started } = await setup(t, { discoveryIdleMs: 100 })
  const browser = { ...spec, args: [...spec.args, '@playwright/mcp'] }
  const call = await open('a', [browser])
  await call('initialize', {})
  await call('tools/list', {})
  const [first] = hub.runtimeStats().pids
  await waitForServerExit(hub, first)
  assert.deepEqual(hub.runtimeStats(), { connected: 0, upstreams: 0, pids: [] })
  const response = await call('tools/call', { name: 'echo', arguments: { wait: 200 } })
  const second = Number(textOf(response).split(':')[2])
  assert.notEqual(first, second)
  await call('initialize', {})
  await call('tools/list', {})
  await new Promise((r) => setTimeout(r, 200))
  assert.deepEqual(hub.runtimeStats().pids, [second])
  assert.equal(await started(), 2)
})

test('release closes a private server even while initialize is still pending', async (t) => {
  const { hub, spec, open, pids } = await setup(t)
  const call = await open('a', [{ ...spec, args: [...spec.args, '@playwright/mcp', '--hang'] }])
  const init = call('initialize', {})
  for (let i = 0; i < 250 && !(await pids()).length; i++) await new Promise((r) => setTimeout(r, 20))
  const [pid] = await pids()
  assert.equal(hub.hasPendingRequests('a'), true)
  hub.release('a')
  await waitForServerExit(hub, pid)
  assert.ok((await init).body.error)
  assert.equal(hub.runtimeStats().upstreams, 0)
})

test('managed browsers keep active state until their own agent exits, even across replacement', async (t) => {
  const { hub, open, browser, started } = await setup(t, { idleMs: 100, discoveryIdleMs: 50 })
  const plugin = await open('a')
  const first = await browser('a')
  const other = await browser('b')
  assert.equal(await started(), 0)
  assert.equal((await plugin('ping', {}, { url: first.url })).status, 404)
  assert.equal((await other.call('ping', {}, { url: first.url })).status, 404)
  const run = async (owner) => Number(textOf(await owner.call('tools/call', { name: 'echo' })).split(':')[2])
  const a = await run(first)
  const b = await run(other)
  const next = await browser('a')
  const c = await run(next)
  assert.equal(new Set([a, b, c]).size, 3)
  await next.call('tools/list', {})
  await new Promise((r) => setTimeout(r, 200))
  first.close()
  await waitForServerExit(hub, a)
  first.close()
  assert.equal((await first.call('ping', {})).status, 401)
  assert.equal((await plugin('ping', {})).status, 200)
  assert.equal(await run(next), c)
  hub.release('a')
  await waitForServerExit(hub, c)
  assert.equal((await next.call('ping', {})).status, 401)
  assert.equal(await run(other), b)
  assert.doesNotMatch(textOf(await other.call('tools/call', { name: 'error' })), /private endpoint/)
  assert.doesNotMatch(textOf(await other.call('tools/call', { name: 'cdp' })), /localhost|private/)
  other.close()
  await waitForServerExit(hub, b)
})

test('discovery-only Chrome exits, cold calls recheck the new process permissions in the owning session', async (t) => {
  let readonly = true
  const { hub, browser, started } = await setup(t, {
    discoveryIdleMs: 100, mode: (id) => readonly && id === 'a' ? 'readonly' : 'full',
  })
  const tab = await browser('a', ['--change'])
  const tools = (await tab.call('tools/list', {})).body.result.tools
  assert.equal(tools[0].annotations.readOnlyHint, true)
  await waitForServerExit(hub, hub.runtimeStats().pids[0])
  assert.match(textOf(await tab.call('tools/call', { name: 'echo' })), /只读/)
  assert.equal(await started(), 2)
  assert.match(textOf(await tab.call('tools/call', { name: 'unknown' })), /只读/)
  readonly = false
  assert.match(textOf(await tab.call('tools/call', { name: 'echo' })), /^echo:/)
  tab.close()
})

test('agent cancellation tears down pending browser initialization and revokes its endpoint', async (t) => {
  const { hub, browser, pids } = await setup(t)
  const tab = await browser('a', ['--hang'])
  const init = tab.call('initialize', {})
  for (let i = 0; i < 250 && !(await pids()).length; i++) await new Promise((r) => setTimeout(r, 20))
  const [pid] = await pids()
  assert.equal(hub.hasPendingRequests('a'), true)
  tab.close()
  await waitForServerExit(hub, pid)
  assert.ok((await init).body.error)
  assert.equal(hub.hasPendingRequests('a'), false)
  assert.equal((await tab.call('tools/list', {})).status, 401)
})

test('a missing program is reported to the agent', async (t) => {
  const { open, spec } = await setup(t)
  const call = await open('a', [{ ...spec, command: '/nonexistent/program' }])
  assert.match(textOf(await call('tools/call', { name: 'echo' })), /没有找到启动命令/)
})

// ---- Remote servers

async function remote(t, { needsLogin }) {
  const { createServer } = await import('node:http')
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    if (needsLogin) return res.writeHead(401).end()
    const m = body ? JSON.parse(body) : {}
    if (m.id === undefined) return res.writeHead(req.method === 'POST' ? 202 : 405).end()
    const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'remote', version: '1' } }
      : { content: [{ type: 'text', text: 'from-url' }] }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  return `http://127.0.0.1:${server.address().port}/mcp`
}

test('an open remote server is used directly, one that needs an account signs in once for everybody', async (t) => {
  const { open, spec, started } = await setup(t)
  const direct = await open('a', [{ ...spec, id: 'open', transport: 'http', url: await remote(t, { needsLogin: false }) }])
  assert.equal(textOf(await direct('tools/call', { name: 'echo' })), 'from-url')
  assert.equal(await started(), 0)
  const locked = { ...spec, id: 'locked', transport: 'http', url: await remote(t, { needsLogin: true }) }
  const [a, b] = [await open('a', [locked]), await open('b', [locked])]
  const answers = await Promise.all([a('tools/call', { name: 'echo' }), b('tools/call', { name: 'echo' })])
  assert.ok(answers.every((r) => /^echo:/.test(textOf(r))))
  assert.equal(await started(), 1)
})

test('explicit OAuth never starts a legacy command on unauthorized HTTP', async t => {
  const { open, spec, started } = await setup(t)
  const locked = { ...spec, id: 'locked', authMode: 'oauth', transport: 'http', url: await remote(t, { needsLogin: true }) }
  const call = await open('oauth', [locked])
  assert.doesNotMatch(textOf(await call('tools/call', { name: 'echo' })), /^echo:/)
  assert.equal(await started(), 0)
})

test('default isolation, empty scopes and revocation invalidate every prior bearer', async t => {
  const { hub, open, spec, started } = await setup(t)
  const isolated = { ...spec, isolation: undefined }
  const a = await open('a', [isolated]), b = await open('b', [isolated])
  await Promise.all([a('tools/list', {}), b('tools/list', {})])
  assert.equal(await started(), 2)
  await hub.connect('a', [])
  assert.equal((await a('ping', {})).status, 401)
  assert.equal((await b('ping', {})).status, 200)
  hub.revokeInstance(spec.id)
  assert.equal((await b('ping', {})).status, 401)
  assert.equal(hub.runtimeStats().upstreams, 0)
})

test('offline Hub handler uses a real stdio child with minimal environment, denies unannotated calls and revokes tokens', async t => {
  let handle
  t.mock.method(http, 'createServer', fn => {
    handle = fn
    return { once() {}, listen(port, host, done) { done() }, unref() {}, address: () => ({ port: 1 }), close() {} }
  })
  let mode = 'full'
  const { hub, spec, started } = await setup(t, { env: () => ({ PRIVATE_FIXTURE: 'sensitive' }), mode: () => mode })
  const request = async session => {
    const { token, servers } = await hub.connect(session, [{ ...spec, isolation: undefined }])
    return name => new Promise(resolve => {
      const req = Readable.from([Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', id: 1, params: { name } }))])
      Object.assign(req, { url: new URL(servers[0].url).pathname, method: 'POST', headers: { authorization: 'Bearer ' + token } })
      let status
      handle(req, { writeHead(code) { status = code }, on() {}, end(body) { resolve({ status, body: body && JSON.parse(body) }) } })
    })
  }
  const a = await request('one'), b = await request('two')
  assert.equal(textOf(await a('environment')), 'true')
  assert.doesNotMatch(textOf(await b('error')), /private endpoint/)
  assert.doesNotMatch(textOf(await b('cdp')), /localhost|private/)
  assert.equal(await started(), 2)
  mode = 'readonly'
  assert.match(textOf(await a('ask')), /只读/)
  assert.match(textOf(await a('echo')), /^echo:/)
  await hub.connect('one', [])
  assert.equal((await a('echo')).status, 401)
  hub.revokeInstance('fake')
  assert.equal((await b('echo')).status, 401)
  assert.equal(hub.runtimeStats().upstreams, 0)
})
