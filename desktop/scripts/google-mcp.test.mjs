import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GOOGLE_SERVICES } from '../bridge/google-auth.mjs'
import { GoogleMcp, searchTools } from '../bridge/google-mcp.mjs'
import { McpHub } from '../bridge/mcp-hub.mjs'

const TOOLS = {
  gmail: [
    { name: 'search_threads', description: 'Search email threads', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    { name: 'get_message', description: 'One message', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    { name: 'reply', description: 'Replies', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
    { name: 'send_message', description: 'Sends a new email', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
  ],
  tasks: [{ name: 'delete_task', title: 'Delete task', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false, destructiveHint: true } }],
  calendar: [{ name: 'create_event', description: 'Creates a calendar event', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } }],
}
const needsApproval = {
  resultType: 'input_required', requestState: 'opaque-state',
  inputRequests: { approval_choice: { method: 'elicitation/create', params: { mode: 'form', message: '**Hi**', requestedSchema: { type: 'object', properties: { approval_choice: { type: 'string', enum: ['ALLOW_ONCE', 'DENY_ONCE'] } } } } } },
}
const done = { resultType: 'complete', content: [{ type: 'text', text: 'done' }] }

function setup({ replies = [], connected = true, ...options } = {}) {
  const sent = []
  const state = { connected }
  const auth = {
    offered: true, status: () => ({ available: true, connected: state.connected }), accessToken: async ({ force } = {}) => (force ? 'fresh' : 'held'),
    grantedServices: () => (state.connected ? GOOGLE_SERVICES.filter((s) => TOOLS[s.id]) : []),
  }
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    const id = GOOGLE_SERVICES.find((s) => s.url === url).id
    if (body.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: TOOLS[id] } })
    sent.push({ id, auth: init.headers.authorization, params: body.params })
    const reply = replies.shift() ?? done
    return typeof reply === 'number' ? new Response('', { status: reply }) : Response.json({ jsonrpc: '2.0', id: 1, result: reply })
  }
  return { google: new GoogleMcp({ auth, fetchImpl, ...options }), sent, state }
}
const call = (google, name, args, options) => google.callTool('s1', { name, arguments: args }, undefined, options)
const said = (r) => r.content[0].text

test('all 14 REST tools share Google auth, validate routes, and confirm every write', async () => {
  const services = GOOGLE_SERVICES.filter(service => service.kind === 'rest')
  const enabledServiceIds = services.map(service => service.id)
  const sent = [], asks = []
  let allow = false
  const google = new GoogleMcp({
    auth: { offered: true, status: () => ({ connected: true, enabledServiceIds }), grantedServices: () => services, accessToken: async () => 'test-only' },
    elicit: async (_, request) => { asks.push(request); return { action: 'accept', content: { approval_choice: allow ? 'ALLOW_ONCE' : 'DENY_ONCE' } } },
    fetchImpl: async (url, init) => { sent.push({ url: new URL(url), init }); return Response.json({ ok: true }) },
  })
  const rows = [
    ['forms.get_form', { formId: 'abc' }, '/v1/forms/abc'], ['forms.list_responses', { formId: 'abc' }, '/v1/forms/abc/responses'],
    ['meet.get_space', { spaceId: 'abc' }, '/v2/spaces/abc'], ['meet.list_conference_records', {}, '/v2/conferenceRecords'],
    ['meet.list_transcripts', { conferenceRecordId: 'abc' }, '/v2/conferenceRecords/abc/transcripts'],
    ['classroom.list_courses', {}, '/v1/courses'], ['classroom.list_coursework', { courseId: '123' }, '/v1/courses/123/courseWork'],
    ['youtube.list_subscriptions', {}, '/youtube/v3/subscriptions'], ['youtube.list_playlists', {}, '/youtube/v3/playlists'],
    ['youtube.list_playlist_items', { playlistId: 'abc' }, '/youtube/v3/playlistItems'], ['youtube.get_channel', {}, '/youtube/v3/channels'],
    ['youtube.search_videos', { q: 'a&key=abc' }, '/youtube/v3/search'],
  ]
  for (const [tool, args, path] of rows) {
    const result = await call(google, 'read', { tool, arguments: args })
    assert.equal(result.structuredContent.ok, true)
    assert.equal(sent.at(-1).url.pathname, path)
    assert.equal(sent.at(-1).init.method, 'GET')
    assert.equal(sent.at(-1).init.redirect, 'error')
    assert.ok(sent.at(-1).init.headers.authorization)
  }
  assert.equal(sent.at(-1).url.searchParams.has('key'), false)
  await assert.rejects(call(google, 'read', { tool: 'forms.get_form', arguments: { formId: '../other' } }), { code: 'USAGE' })
  for (const tool of ['forms.create_form','meet.create_space']) {
    const found = JSON.parse(said(await call(google, 'find_tools', { query: tool })))
    assert.equal(found.find(entry => entry.name === tool).use, 'write')
    const args = { tool, arguments: tool.startsWith('forms') ? { title: 'demo' } : {} }
    assert.ok((await call(google, 'read', args)).isError)
    assert.ok((await call(google, 'write', args, { readonly: true })).isError)
    allow = false
    assert.ok((await call(google, 'write', args)).isError)
    allow = true
    await call(google, 'write', args)
    assert.equal(sent.at(-1).init.method, 'POST')
  }
  assert.equal(asks.length, 4)
  assert.equal(sent.length, 14)
  enabledServiceIds.length = 0
  assert.deepEqual(google.services(), [])
  await assert.rejects(call(google, 'read', { tool: 'youtube.get_channel' }), { code: 'USAGE' })
})

test('one small server reaches every signed-in service', async () => {
  const { google, sent } = setup()
  assert.deepEqual(google.listTools().map((t) => t.name), ['find_tools', 'read', 'write'])
  assert.ok(JSON.stringify(google.listTools()).length < 3000)
  const found = JSON.parse(said(await call(google, 'find_tools', { query: 'gmail search' })))
  assert.deepEqual([found[0].name, found[0].use], ['gmail.search_threads', 'read'])
  await call(google, 'read', { tool: 'gmail.search_threads', arguments: { query: 'is:unread' } })
  await call(google, 'write', { tool: 'calendar.create_event', arguments: { summary: 'x' } })
  assert.deepEqual(sent.map((s) => [s.id, s.params.name]), [['gmail', 'search_threads'], ['calendar', 'create_event']])
})

test('a change can never pass as a read, and read-only sessions cannot change anything', async () => {
  const { google, sent } = setup()
  assert.match(said(await call(google, 'read', { tool: 'gmail.send_message' })), /write tool/)
  assert.match(said(await call(google, 'write', { tool: 'gmail.send_message' }, { readonly: true })), /只读/)
  assert.match(said(await call(google, 'write', { tool: 'gmail.made_up' })), /Unknown tool/)
  assert.equal(sent.length, 0)
})

test('without a sign-in the user gets a card, and the same session works afterwards', async () => {
  const cards = []
  const { google, state } = setup({ connected: false, needsSignIn: (id) => cards.push(id) })
  assert.equal((await call(google, 'find_tools', { query: 'gmail' })).isError, true)
  assert.deepEqual(cards, ['s1'])
  state.connected = true
  assert.equal(said(await call(google, 'read', { tool: 'gmail.search_threads' })), 'done')
})

test('Google asks before sending, and the identical call is repeated with the answer', async () => {
  const asked = []
  const answer = { action: 'accept', content: { approval_choice: 'ALLOW_ONCE' } }
  const { google, sent } = setup({ replies: [needsApproval, done], elicit: async (id, q) => { asked.push([id, q.server, q.params.message]); return answer } })
  const result = await call(google, 'write', { tool: 'gmail.send_message', arguments: { to: ['x@example.com'] } })
  assert.equal(said(result), 'done')
  assert.deepEqual(asked, [['s1', 'Gmail', '**Hi**']])
  assert.deepEqual([sent[1].params.requestState, sent[1].params.inputResponses], ['opaque-state', { approval_choice: answer }])
  assert.deepEqual(sent[1].params.arguments, sent[0].params.arguments)
})

test('mail approved on the card is sent without asking twice, and failures are errors', async () => {
  const { google, sent } = setup({ replies: [needsApproval, done, { isError: true, content: [{ type: 'text', text: 'Invalid address' }] }], elicit: () => assert.fail('asked again') })
  await google.callApproved('gmail', 'send_message', { to: ['x@example.com'] })
  assert.equal(sent[1].params.inputResponses.approval_choice.content.approval_choice, 'ALLOW_ONCE')
  await assert.rejects(google.callApproved('gmail', 'send_message', {}), /Invalid address/)
})

test('an old token is renewed once, and a service without permission is not reachable', async () => {
  const { google, sent } = setup({ replies: [401, done] })
  assert.equal(said(await call(google, 'read', { tool: 'gmail.search_threads' })), 'done')
  assert.deepEqual(sent.map((s) => s.auth), ['Bearer held', 'Bearer fresh'])
  await assert.rejects(call(google, 'write', { tool: 'drive.search_files' }), /没有开启/)
})

test('it works through the shared hub', async (t) => {
  const { google } = setup()
  const hub = new McpHub({ local: { google } })
  t.after(() => hub.dispose())
  const { token, servers } = await hub.connect('s1', [{ id: 'google', name: 'google' }])
  const post = async (method, params) => (await (await fetch(servers[0].url, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result
  assert.equal((await post('initialize', { protocolVersion: '2025-06-18' })).serverInfo.name, 'google')
  assert.equal((await post('tools/list')).tools.length, 3)
  assert.equal(said(await post('tools/call', { name: 'read', arguments: { tool: 'gmail.search_threads' } })), 'done')
})

test('search prefers the named service', () => {
  const tools = [{ name: 'drive.search_files' }, { name: 'gmail.search_threads' }]
  assert.equal(searchTools(tools, 'gmail search')[0].name, 'gmail.search_threads')
  assert.deepEqual(searchTools(tools, '邮件'), [])
})

test("an assistant's mail becomes a card that shows who gets it, and nothing is sent", async () => {
  const cards = []
  const original = { content: [{ type: 'text', text: JSON.stringify({ sender: 'chen@example.com', subject: '报价', toRecipients: ['me@example.com', 'li@example.com'] }) }] }
  const { google, sent } = setup({ replies: [original], outbox: async (id, mail) => { cards.push([id, mail]); return true } })
  const result = await call(google, 'write', { tool: 'gmail.reply', arguments: { messageId: 'm1', body: '可以', replyAll: true } })
  assert.match(said(result), /NOT sent/)
  assert.deepEqual(sent.map((s) => s.params.name), ['get_message'])
  const [, mail] = cards[0]
  assert.deepEqual([mail.to, mail.cc, mail.subject, mail.body], [['chen@example.com'], ['me@example.com', 'li@example.com'], '回复：报价', '可以'])
})

test('mail whose recipients cannot be shown is left to Google to confirm', async () => {
  const { google, sent } = setup({ replies: [{ isError: true, content: [{ type: 'text', text: 'not found' }] }, done], outbox: () => assert.fail('no card without recipients') })
  await call(google, 'write', { tool: 'gmail.reply', arguments: { messageId: 'gone', body: 'x' } })
  assert.deepEqual(sent.map((s) => s.params.name), ['get_message', 'reply'])
})

test('deleting always asks once, and a no stops it', async () => {
  let choice = 'DENY_ONCE'
  const asked = []
  const { google, sent } = setup({ replies: [needsApproval, done], elicit: async (_id, q) => { asked.push(q.params.message); return { action: 'accept', content: { approval_choice: choice } } } })
  const remove = () => call(google, 'write', { tool: 'tasks.delete_task', arguments: { taskId: 't1' } })
  assert.equal((await remove()).isError, true)
  assert.equal(sent.length, 0)
  choice = 'ALLOW_ONCE'
  assert.equal(said(await remove()), 'done')
  assert.equal(asked.length, 2)
  assert.match(asked[0], /taskId: t1/)
})
