import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  beginDelegationRequest,
  cancelPendingWorkflowSelection,
  collabMergeKey,
  consumePendingWorkflowSelection,
  createDelegationGuard,
  extractRemoteLinkedSessions,
  formatCollabActionText,
  formatModelShortName,
  isAcceptedDispatchEvent,
  isDelegationRequestCurrent,
  isRichCollabAction,
  mergeCollabTimeline,
  resolveClientHostKey,
  resolveCollabCardState,
  resolveCollabJumpIntent,
  resolveCollabTarget,
  resolveRemoteOriginJump,
  selectThreadLiveCollabs,
  setPendingWorkflowSelection,
  switchDelegationSession,
} from '../src/lib/collab-view.ts'
import { groupSteps } from '../src/lib/step-format.ts'
import { describeToolRuntime, detectRuntimeFromText } from '../src/lib/tool-runtime.ts'
import {
  buildSessionWorkflowGraph,
  groupWorkflowWorkersByHost,
  partitionHostGroupWorkers,
  partitionWorkflowWorkers,
  pickDefaultWorkflowNodeKey,
  resolveWorkflowVisualStatus,
  shouldUseDirectTopology,
} from '../src/features/sessions/workflow/workflow-model.ts'

function makePeer(hostId, name, deviceId) {
  return {
    hostId,
    deviceId,
    name,
    platform: 'linux',
    arch: 'x64',
    version: '0.7.8',
    headless: true,
    grant: 'full',
    addresses: [],
    relays: [],
    pairedAt: '2026-12-28T00:00:00.000Z',
    lastConnectedAt: '2026-12-28T00:00:00.000Z',
    state: 'connected',
    online: true,
    transport: 'relay',
    routeLabel: 'Relay',
    latencyMs: 32,
    error: null,
    agents: [],
    activeSessionCount: 1,
    routineCount: 0,
  }
}

function makeSummary(overrides) {
  return {
    title: 'Session',
    agentId: 'codex',
    modelId: 'gpt-6.3-astra',
    effort: 'high',
    permissionMode: 'full',
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:01:00.000Z',
    entryCount: 2,
    ...overrides,
  }
}

function makeCollab(overrides = {}) {
  return {
    id: 'clb_1234',
    scope: 'device',
    action: 'start_session',
    direction: 'outbound',
    status: 'running',
    sourceHost: { hostId: 'host_mac', hostName: 'MacBook Pro', platform: 'darwin' },
    targetHost: { hostId: 'host_linux', hostName: 'Linux Server', platform: 'linux', headless: true },
    sourceAgentId: 'antigravity',
    targetAgentId: 'codex',
    role: '后端审查',
    startedAt: '2026-12-28T10:00:00.000Z',
    ...overrides,
  }
}

const ctx = {
  executionHostId: 'local',
  localHost: { hostId: 'host_mac', name: 'MacBook Pro', platform: 'darwin', headless: false },
  remotePeers: [makePeer('host_linux', 'Linux Server', 'dev_linux_1')],
  localSessions: [makeSummary({ id: 'local_child_1', title: 'Local Child' })],
  localRunningIds: new Set(['local_child_1']),
  peerSessionsByHost: {
    host_linux: [
      makeSummary({
        id: 'remote_sess_99',
        title: '后端审查 · Codex',
        remoteOrigin: {
          hostId: 'host_mac',
          hostName: 'MacBook Pro',
          platform: 'darwin',
          sessionId: 'parent_1',
          collabId: 'clb_1234',
        },
      }),
    ],
  },
  peerRunningIdsByHost: {
    host_linux: ['remote_sess_99'],
  },
}

test('collab-view resolves local hostId, peer hostId, and peer deviceId cleanly', () => {
  assert.equal(resolveClientHostKey('local', ctx), 'local')
  assert.equal(resolveClientHostKey('host_mac', ctx), 'local')
  assert.equal(resolveClientHostKey('host_linux', ctx), 'host_linux')
  assert.equal(resolveClientHostKey('dev_linux_1', ctx), 'host_linux')
  assert.equal(resolveClientHostKey('unknown_host', ctx), null)
})

test('collab-view live-resolves a running remote start_session via remoteOrigin.collabId before RPC returns', () => {
  const collab = makeCollab({ targetSessionId: null })
  const resolved = resolveCollabTarget(collab, ctx)
  assert.equal(resolved.sessionId, 'remote_sess_99')
  assert.equal(resolved.liveRunning, true)
  assert.deepEqual(resolved.jump, {
    kind: 'session',
    hostId: 'host_linux',
    hostName: 'Linux Server',
    platform: 'linux',
    sessionId: 'remote_sess_99',
    title: '后端审查 · Codex',
    liveRunning: true,
  })
})

test('collab-view extracts deduplicated remote linked sessions and resolves remoteOrigin return jump', () => {
  const session = {
    id: 'parent_1',
    title: 'Main',
    agentId: 'antigravity',
    modelId: 'gemini-4',
    effort: null,
    permissionMode: 'full',
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:01:00.000Z',
    entries: [],
    collabs: [
      makeCollab({ id: 'clb_1234', targetSessionId: null, status: 'running' }),
      makeCollab({
        id: 'clb_5678',
        action: 'send_message',
        targetSessionId: 'remote_sess_99',
        status: 'done',
        finishedAt: '2026-12-28T10:02:00.000Z',
      }),
    ],
  }

  const linked = extractRemoteLinkedSessions(session, ctx)
  assert.equal(linked.length, 1)
  assert.equal(linked[0].hostId, 'host_linux')
  assert.equal(linked[0].sessionId, 'remote_sess_99')
  assert.equal(linked[0].running, true)

  assert.deepEqual(
    resolveRemoteOriginJump(
      { hostId: 'host_mac', hostName: 'MacBook Pro', sessionId: 'parent_1' },
      ctx,
    ),
    { hostId: 'local', sessionId: 'parent_1' },
  )
})

test('collab-view distinguishes rich handoffs from lightweight probes and groupSteps promotes collab entries', () => {
  assert.equal(isRichCollabAction(makeCollab({ action: 'start_session' })), true)
  assert.equal(isRichCollabAction(makeCollab({ action: 'send_attachment' })), true)
  assert.equal(isRichCollabAction(makeCollab({ action: 'list_targets' })), false)
  assert.match(formatCollabActionText(makeCollab({ status: 'running' }), false), /Linux Server/)
  assert.match(formatCollabActionText(makeCollab({ scope: 'agent', status: 'running' }), true), /sub-agent/i)

  const collab = makeCollab({ scope: 'agent', targetHost: null, targetSessionId: 'local_child_1' })
  const entries = [
    { id: 't1', kind: 'tool', toolCallId: 'c1', title: 'read a.ts', command: 'read a.ts', status: 'done', at: '2026-12-28T10:00:00.000Z' },
    { id: 't2', kind: 'tool', toolCallId: 'c2', title: '启动子智能体会话', command: 'workbench_agents__start_session', status: 'running', collab, at: '2026-12-28T10:00:01.000Z' },
    { id: 't3', kind: 'tool', toolCallId: 'c3', title: 'read b.ts', command: 'read b.ts', status: 'done', at: '2026-12-28T10:00:02.000Z' },
  ]
  const groups = groupSteps(entries)
  assert.deepEqual(groups.map((g) => g.kind), ['tools', 'collab', 'tools'])
  assert.equal(groups[1].collab.id, 'clb_1234')
})

test('mergeCollabTimeline collapses start_session + get_session for the same target into one row while preserving parallel targets', () => {
  const start = makeCollab({
    id: 'clb_a1',
    scope: 'agent',
    targetHost: null,
    targetSessionId: 'local_child_1',
    targetTitle: 'Bridge: exclude chat attachments from inbox pending reminders',
    role: 'Bridge Transfer Protocol',
    status: 'done',
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:00:03.000Z',
    durationMs: 3000,
  })
  const collect = makeCollab({
    id: 'clb_a2',
    scope: 'agent',
    action: 'get_session',
    targetHost: null,
    targetSessionId: 'local_child_1',
    targetTitle: 'Bridge: exclude chat attachments from inbox pending reminders',
    role: undefined, // Legacy polls omit the role. Explicit null now clears it.
    status: 'done',
    startedAt: '2026-12-28T10:00:03.200Z',
    finishedAt: '2026-12-28T10:00:04.200Z',
    durationMs: 1000,
  })
  const parallel = makeCollab({
    id: 'clb_b1',
    scope: 'agent',
    targetHost: null,
    targetAgentId: 'claude-code',
    targetSessionId: 'local_child_2',
    targetTitle: 'UI Review',
    role: '界面样式核验',
    status: 'running',
    startedAt: '2026-12-28T10:00:01.000Z',
  })

  const merged = mergeCollabTimeline([start, collect, parallel], ctx)
  assert.equal(merged.length, 2)
  assert.equal(merged[0].events.length, 2)
  assert.equal(merged[0].collab.action, 'get_session')
  assert.equal(merged[0].collab.role, 'Bridge Transfer Protocol', 'inherits role from earlier start_session')
  assert.equal(mergeCollabTimeline([start, { ...collect, role: null }], ctx)[0].collab.role, null)
  assert.equal(merged[0].totalDurationMs, 4200, 'spans full wall-clock duration across merged lifecycle')
  assert.equal(merged[1].collab.targetSessionId, 'local_child_2')
  assert.equal(merged[1].collab.status, 'running')
})

test('failed get_session polls recover on healthy summaries without concealing genuine failures', () => {
  const targetSessionId = 'remote_sess_99'
  const dispatch = makeCollab({ targetSessionId, status: 'done', targetStatus: 'running', finishedAt: '2026-12-28T10:00:01Z' })
  const poll = makeCollab({ id: 'poll', action: 'get_session', targetSessionId, status: 'error',
    startedAt: '2026-12-28T10:01:10Z', finishedAt: '2026-12-28T10:01:15Z', error: '读取失败' })
  const check = (event, summary, running, expected) => {
    const context = { ...ctx, peerSessionsByHost: { host_linux: summary ? [makeSummary({ id: targetSessionId, ...summary })] : [] },
      peerRunningIdsByHost: { host_linux: running ? [targetSessionId] : [] } }
    const session = { ...makeSummary({ id: 'parent_1' }), collabs: [dispatch, event] }
    const [merged] = mergeCollabTimeline(session.collabs, context)
    assert.equal(extractRemoteLinkedSessions(session, context)[0].failed, expected === 'error')
    assert.equal(buildSessionWorkflowGraph(session, [], context, false, false).workers[0].status, expected)
    if (expected === 'done') {
      assert.equal(merged.collab.status, 'done')
      assert.equal(merged.collab.error, undefined)
    }
    assert.equal(merged.events[1].status, 'error')
    assert.ok(merged.events[1].error)
  }
  const healthy = { failed: false, updatedAt: '2026-12-28T10:02:00Z' }
  const disconnected = { ...poll, error: 'Lab PC 网络连接异常，请检查网络或代理设置后重试' }
  check(poll, healthy, false, 'done')
  check(poll, { failed: false }, true, 'running')
  check(disconnected, { failed: false }, false, 'done')
  check({ ...poll, error: 'peer disconnected' }, { failed: false }, false, 'done')
  check(disconnected, { ...healthy, failed: true }, false, 'error')
  check(disconnected, null, false, 'error')
  check(poll, { failed: false }, false, 'error')
  check({ ...disconnected, action: 'send_message' }, healthy, false, 'error')
})

const sessionId = 'remote_sess_99'
const dispatched = makeCollab({ targetSessionId: sessionId, dispatchAccepted: true, status: 'done',
  targetStatus: 'running', finishedAt: '2026-12-28T10:00:01Z' })
const interrupted = makeCollab({ id: 'poll', targetSessionId: sessionId, action: 'get_session', direction: 'inbound',
  status: 'error', error: 'Linux Server 响应超时，请稍后重试', startedAt: '2026-12-28T10:02:00Z', finishedAt: '2026-12-28T10:02:10Z' })
function idlePeer(summary = {}) {
  return { ...ctx, peerRunningIdsByHost: { host_linux: [] },
    peerSessionsByHost: { host_linux: [makeSummary({ id: sessionId, failed: false, ...summary })] } }
}

test('relay contract: successful background dispatch can end in a failed child', () => {
  const context = idlePeer({ failed: true })
  const [item] = mergeCollabTimeline([dispatched], context)
  const target = resolveCollabTarget(item.collab, context)
  assert.equal(item.collab.status, 'done')
  assert.equal(target.liveRunning, false)
  assert.equal(target.failed, true)
  assert.equal(target.transportInterrupted, false)
  const parent = { ...makeSummary({ id: 'parent_1' }), collabs: [dispatched] }
  assert.equal(buildSessionWorkflowGraph(parent, [], context, false, false).workers[0].status, 'error')
  assert.equal(extractRemoteLinkedSessions(parent, context)[0].failed, true)
})

test('relay contract: rejected dispatch never inherits acceptance or becomes a live interruption', () => {
  for (const action of ['start_session', 'send_message']) {
    for (const error of ['运行权限不足', '参数错误', 'peer RPC permission denied', 'peer RPC restricted', 'peer RPC invalid_params: timeout']) {
      const rejected = { ...interrupted, action, error }
      const [item] = mergeCollabTimeline([dispatched, rejected], ctx)
      const target = resolveCollabTarget(item.collab, ctx)
      assert.equal(target.liveRunning, true)
      assert.equal(target.failed, true)
      assert.equal(target.transportInterrupted, false)
      assert.equal(isAcceptedDispatchEvent(item.collab), false)
      assert.equal(item.events[0].dispatchAccepted, true)
      assert.equal(item.collab.error, error)
    }
    const dropped = resolveCollabTarget({ ...interrupted, action }, ctx)
    assert.equal(dropped.transportInterrupted, true)
    assert.equal(dropped.failed, false)
    const waiting = resolveCollabTarget({ ...interrupted, action, error: '协作权限不足，无法派发任务' }, idlePeer({ pendingCount: 1 }))
    assert.equal(waiting.waiting, true)
    assert.equal(waiting.failed, true)
    assert.equal(waiting.transportInterrupted, false)
  }
  assert.equal(resolveCollabTarget({ ...interrupted, native: true }, ctx).transportInterrupted, false)
})

test('an explicit target timeout remains a business failure until a strictly newer healthy summary', () => {
  const business = { ...interrupted, targetStatus: 'idle' }
  for (const context of [ctx, idlePeer(), idlePeer({ updatedAt: business.finishedAt }),
    idlePeer({ updatedAt: '2026-12-28T10:03:00Z', failed: true })]) {
    const [item] = mergeCollabTimeline([dispatched, business], context)
    assert.equal(item.collab.status, 'error')
    assert.equal(item.collab.error, business.error)
    const target = resolveCollabTarget(item.collab, context)
    assert.equal(target.transportInterrupted, false)
    assert.equal(target.failed, true)
  }
  const stillRunning = resolveCollabTarget({ ...business, targetStatus: 'running' }, ctx)
  assert.equal(stillRunning.transportInterrupted, false)
  assert.equal(stillRunning.failed, true)
  const olderSummary = idlePeer({ updatedAt: '2026-12-28T10:01:30Z' })
  const [legacy] = mergeCollabTimeline([dispatched, { ...business, finishedAt: undefined }], olderSummary)
  assert.equal(resolveCollabTarget(legacy.collab, olderSummary).failed, true)
  const healthy = idlePeer({ updatedAt: '2026-12-28T10:03:00Z' })
  const resumed = { ...healthy, peerRunningIdsByHost: ctx.peerRunningIdsByHost }
  const [active] = mergeCollabTimeline([dispatched, business], resumed)
  assert.equal(active.collab.status, 'error', 'preserve the original poll error while the target is active')
  const target = resolveCollabTarget(active.collab, resumed)
  assert.equal(target.liveRunning, true)
  assert.equal(target.failed, false)
  assert.equal(target.transportInterrupted, false)
  const [item] = mergeCollabTimeline([dispatched, business], healthy)
  assert.equal(item.collab.status, 'done')
  assert.equal(item.collab.error, undefined)
})

test('relay contract: preserve a live poll interruption through repeated merging, then clear only the display copy', () => {
  const parent = { ...makeSummary({ id: 'parent_1' }), collabs: [dispatched, interrupted] }
  const [item] = mergeCollabTimeline(parent.collabs, ctx)
  const [second] = mergeCollabTimeline([item.collab], ctx)
  for (const { collab } of [item, second]) {
    assert.equal(collab.status, 'error')
    assert.equal(collab.error, interrupted.error)
    const target = resolveCollabTarget(collab, ctx)
    assert.equal(target.transportInterrupted, true)
    assert.equal(target.liveRunning, true)
    assert.equal(target.failed, false)
  }
  assert.equal(buildSessionWorkflowGraph(parent, [], ctx, false, false).workers[0].status, 'running')
  assert.equal(extractRemoteLinkedSessions(parent, ctx)[0].failed, false)
  const [recovered] = mergeCollabTimeline(parent.collabs, idlePeer())
  assert.equal(recovered.collab.status, 'done')
  assert.equal(recovered.collab.error, undefined)
  assert.equal(resolveCollabTarget(recovered.collab, idlePeer()).transportInterrupted, false)
  assert.equal(interrupted.status, 'error')
  assert.ok(interrupted.error)
})

test('live dock suppression keys cover aliases of the same target without hiding parallel sessions', () => {
  const alias = { ...interrupted, targetHost: { ...interrupted.targetHost, hostId: 'dev_linux_1' } }
  const parallel = { ...dispatched, id: 'other', targetSessionId: 'other' }
  const keys = new Set(mergeCollabTimeline([dispatched, alias], ctx).map((row) => row.key))
  assert.equal(keys.size, 1)
  assert.equal(keys.has(collabMergeKey(interrupted, ctx)), true)
  assert.equal(keys.has(collabMergeKey(parallel, ctx)), false)
  assert.equal(keys.has(collabMergeKey({ ...dispatched, scope: 'agent' }, ctx)), false)
})

function loadCollabComponents() {
  const { outputFiles } = buildSync({
    stdin: {
      contents: `export { CollabRelayGroup } from './components/CollabRelayCard'
                 export { AgentLiveDock } from './components/AgentLiveDock'`,
      resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
    },
    platform: 'node', format: 'cjs', jsx: 'automatic', packages: 'external', bundle: true, write: false,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, createRequire(import.meta.url))
  return mod.exports
}

const { CollabRelayGroup, AgentLiveDock } = loadCollabComponents()

test('separate narrative groups show one live poll and the original durations of historical calls', () => {
  const done = { ...dispatched, id: '283', action: 'send_message', role: undefined, targetStatus: 'idle',
    durationMs: 47527, finishedAt: '2026-12-28T10:00:47.527Z' }
  const sent = { ...done, id: '285', targetStatus: 'running', startedAt: '2026-12-28T10:01:09Z',
    finishedAt: '2026-12-28T10:01:09.075Z', durationMs: 75 }
  const poll = { ...sent, id: '288', action: 'get_session', startedAt: '2026-12-28T10:03:07Z',
    finishedAt: '2026-12-28T10:03:07.078Z', durationMs: 78 }
  const calls = [done, sent, poll]
  const entries = calls.flatMap((collab) => [{ kind: 'tool', collab }, { kind: 'thought', text: '检查' }])
  const { activeLiveCollabIds, liveStartedAtById, unboundLiveCollabs } = selectThreadLiveCollabs(entries, calls, ctx)
  assert.deepEqual([...activeLiveCollabIds], [poll.id])
  assert.equal(liveStartedAtById.get(poll.id), sent.startedAt)
  assert.deepEqual(unboundLiveCollabs, [])
  const render = (collabs) => renderToStaticMarkup(createElement(CollabRelayGroup, {
    collabs, hostCtx: ctx, activeLiveCollabIds, liveStartedAtById, focusedTargetKey: `host_linux:${sessionId}`, onJump() {},
  }))
  const cards = calls.map((call) => render([call]))
  assert.equal(cards.filter((html) => html.includes('ks-conduit-comet')).length, 1)
  assert.match(cards[0], /47\.5s/)
  assert.match(cards[1], /75ms/)
  assert.doesNotMatch(cards[0] + cards[1], /运行中|ks-shimmer-bar|role="status"/)
  assert.match(cards[2], /已查看状态（运行中）/)
  assert.match(cards[2], /aria-current="true"/)
  assert.match(cards[2], /<span>全屏查看<\/span>/)
  const unfocused = renderToStaticMarkup(createElement(CollabRelayGroup, {
    collabs: [poll], hostCtx: ctx, activeLiveCollabIds, liveStartedAtById, focusedTargetKey: null, onJump() {},
  }))
  assert.match(unfocused, /<span>前往查看<\/span>/)
  const dockFocused = renderToStaticMarkup(createElement(AgentLiveDock, {
    running: true, local: false, hostCtx: ctx, focusedTargetKey: `host_linux:${sessionId}`, onJumpCollab() {},
    session: { id: 'parent_1', collabs: [{ ...sent, status: 'running', finishedAt: undefined }], entries: [] },
  }))
  assert.match(dockFocused, /<span>全屏查看<\/span>/)
  assert.match(render([sent, { ...done, id: 'other', targetSessionId: 'other' }]), /全部完成/)
  assert.equal(poll.startedAt, '2026-12-28T10:03:07Z')
  const legacy = renderToStaticMarkup(createElement(CollabRelayGroup, {
    collabs: [sent], hostCtx: idlePeer({ delegateRole: '后端审查', title: '旧标题' }), activeLiveCollabIds,
  }))
  assert.match(legacy, /后端审查/)
  assert.doesNotMatch(legacy, /旧标题/)
})

test('only missing roles inherit earlier labels or summary roles, including after a second merge', () => {
  const hostCtx = idlePeer({ delegateRole: '过期角色', title: '真实标题' })
  const clear = { ...interrupted, status: 'done', targetStatus: 'idle', error: undefined, role: null }
  const legacy = { ...clear, id: 'legacy', role: undefined, finishedAt: '2026-12-28T10:03:00Z' }
  const merge = (...events) => mergeCollabTimeline(events, hostCtx)[0].collab
  assert.equal(resolveCollabTarget(legacy, hostCtx).role, '过期角色')
  assert.equal(merge(dispatched, legacy).role, dispatched.role)
  assert.equal(merge(clear, dispatched, legacy).role, null, 'a late-arriving older record cannot undo a newer clear')
  for (const c of [clear, merge(dispatched, clear), merge(dispatched, clear, legacy), merge(merge(dispatched, clear), legacy)]) {
    assert.equal(c.role, null)
    assert.equal(resolveCollabTarget(c, hostCtx).role, null)
    const html = renderToStaticMarkup(createElement(CollabRelayGroup, { collabs: [c], hostCtx, activeLiveCollabIds: new Set() }))
    assert.match(html, /真实标题/)
    assert.doesNotMatch(html, /过期角色|后端审查/)
  }
  assert.equal(extractRemoteLinkedSessions({ id: 'parent_1', collabs: [dispatched, clear] }, hostCtx)[0].role, null)
})

test('workflow preserves an explicit role clear through stale remote and local child summaries', () => {
  for (const local of [false, true]) {
    const child = makeSummary({ id: sessionId, delegateRole: 'OLD', parentSessionId: 'parent_1' })
    const context = local ? { ...ctx, localSessions: [child], peerSessionsByHost: {} } : idlePeer(child)
    const start = { ...dispatched, scope: local ? 'agent' : 'device' }
    const clear = { ...interrupted, scope: start.scope, status: 'done', targetStatus: 'idle', role: null, error: undefined }
    const worker = (...collabs) => buildSessionWorkflowGraph({ id: 'parent_1', collabs }, local ? [child] : [], context, false, false).workers[0]
    assert.equal(worker(start, clear).role, null)
    assert.equal(worker({ ...start, role: undefined }).role, 'OLD')
    if (local) {
      context.localSessions = []
      assert.equal(worker(start, clear).role, null)
      assert.equal(worker({ ...start, role: undefined }).role, 'OLD')
    }
  }
})

test('a refused follow-up cannot restart or fail the linked task before or after peer sync', () => {
  const refused = { ...interrupted, action: 'send_message', error: 'peer RPC permission denied' }
  const poll = { ...interrupted, id: 'fresh', status: 'done', targetStatus: 'running', error: undefined,
    startedAt: '2026-12-28T10:03:00Z', finishedAt: '2026-12-28T10:03:01Z' }
  for (const context of [ctx, { ...ctx, peerSessionsByHost: {}, peerRunningIdsByHost: {} }]) {
    const pending = { ...refused, status: 'running', finishedAt: undefined, error: undefined }
    for (const collabs of [[dispatched, pending], [dispatched, refused], [dispatched, refused, poll]]) {
      const parent = { id: 'parent_1', collabs }
      const [worker] = buildSessionWorkflowGraph(parent, [], context, false, false).workers
      assert.equal(worker.startedAt, dispatched.startedAt)
      assert.equal(worker.status, 'running')
      assert.equal(worker.turnCount, 1)
      const [linked] = extractRemoteLinkedSessions(parent, context)
      assert.equal(linked.running, true)
      assert.equal(linked.failed, false)
    }
    assert.equal(mergeCollabTimeline([dispatched, refused, poll], context)[0].startedAt, dispatched.startedAt)
  }
})

const threadEntries = (...events) => events.flatMap((collab) => [{ kind: 'tool', collab }, { kind: 'thought', text: '检查' }])

test('live polls inherit thread role clears across narrative groups and turn boundaries', () => {
  const hostCtx = idlePeer({ title: '真实标题', delegateRole: 'OLD' })
  const nextTurn = Date.parse('2026-12-29')
  for (const role of [null, '新角色', undefined]) {
    const sent = { ...dispatched, action: 'send_message', role }
    for (const status of ['running', 'done']) {
      const poll = { ...interrupted, status, error: undefined, role: undefined, targetStatus: 'running',
        finishedAt: status === 'running' ? undefined : interrupted.finishedAt }
      for (const bound of [[sent, poll], [sent], [poll], []]) {
        const thread = selectThreadLiveCollabs(threadEntries(...bound), [sent, poll], hostCtx, nextTurn)
        const collabs = bound.includes(poll) ? [poll] : thread.unboundLiveCollabs
        const html = renderToStaticMarkup(createElement(CollabRelayGroup, { collabs, hostCtx, ...thread,
          focusedTargetKey: `host_linux:${sessionId}`, onJump() {} }))
        assert.match(html, /全屏查看/)
        if (role !== undefined) assert.doesNotMatch(html, /OLD/)
        assert.ok(html.includes(role === undefined ? 'OLD' : role ?? '真实标题'))
        assert.equal(thread.liveRoleById.get(poll.id), role)
        assert.equal(thread.liveRoleById.has(sent.id), false)
        assert.equal(poll.role, undefined)
      }
    }
  }
})

test('settled polls and stop cards retain an explicit role clear despite a stale summary', () => {
  const sent = { ...dispatched, action: 'send_message', role: null }
  for (const [action, status] of [['get_session', 'done'], ['stop_session', 'done'], ['get_session', 'error']]) {
    const hostCtx = idlePeer({ title: '真实标题', delegateRole: 'OLD', failed: status === 'error' })
    const last = { ...interrupted, action, status, role: undefined, targetStatus: 'idle',
      error: status === 'error' ? '执行失败' : undefined }
    for (const bound of [[sent, last], [sent], [last]]) {
      const thread = selectThreadLiveCollabs(threadEntries(...bound), [sent, last], hostCtx)
      assert.equal(thread.activeLiveCollabIds.size, 0)
      const collabs = bound.includes(last) ? [last] : thread.unboundLiveCollabs
      const html = renderToStaticMarkup(createElement(CollabRelayGroup, { collabs, hostCtx, ...thread }))
      assert.doesNotMatch(html, /OLD/)
      assert.match(html, /真实标题/)
      if (status === 'error') assert.match(html, /执行失败/)
      assert.equal(thread.liveRoleById.get(last.id), null)
      assert.equal(thread.liveRoleById.has(sent.id), false)
    }
  }
})

test('a reused child failure stays on its latest card and historical calls retain their own outcome', () => {
  const hostCtx = idlePeer({ failed: true, updatedAt: '2026-12-28T10:04:00Z' })
  const first = { ...dispatched, action: 'send_message', targetStatus: 'idle' }
  const last = { ...first, id: 'second', startedAt: '2026-12-28T10:03:00Z', finishedAt: '2026-12-28T10:03:03Z' }
  const events = [first, interrupted, last]
  const thread = selectThreadLiveCollabs(threadEntries(...events), [], hostCtx)
  const render = (collabs) => renderToStaticMarkup(createElement(CollabRelayGroup, { collabs, hostCtx, ...thread }))
  assert.doesNotMatch(render([first]), /执行异常|lucide-circle-alert/)
  assert.match(render([last]), /执行异常/)
  assert.match(render([first, { ...first, id: 'other', targetSessionId: 'other' }]), /全部完成/)
  const healthy = idlePeer({ updatedAt: '2026-12-28T10:04:00Z' })
  const recovered = selectThreadLiveCollabs(threadEntries(...events), [], healthy)
  const html = renderToStaticMarkup(createElement(CollabRelayGroup, { collabs: [interrupted], hostCtx: healthy, ...recovered }))
  assert.match(html, /响应超时/)
})

test('rejected follow-ups stay actionable without taking an accepted live task or its poll clock', () => {
  const rejected = { ...interrupted, action: 'send_message', error: '协作权限不足，无法派发任务' }
  const select = (hostCtx, ...calls) => selectThreadLiveCollabs(threadEntries(dispatched, ...calls), [], hostCtx)
  const thread = select(ctx, rejected)
  assert.deepEqual(thread.activeLiveCollabIds, new Set([dispatched.id]))
  const render = (collabs) => renderToStaticMarkup(createElement(CollabRelayGroup, { collabs, hostCtx: ctx, ...thread }))
  assert.match(render([dispatched]), /后台运行中/)
  assert.match(render([rejected]), /协作权限不足/)
  assert.doesNotMatch(render([rejected]), /ks-conduit-comet/)
  assert.match(render([dispatched, rejected]), /后台运行中/)
  assert.match(render([dispatched, rejected]), /协作权限不足/)
  const pending = idlePeer({ pendingCount: 1 })
  const pendingThread = select(pending, rejected)
  const rejection = renderToStaticMarkup(createElement(CollabRelayGroup, { collabs: [rejected], hostCtx: pending, ...pendingThread, onJump() {} }))
  assert.match(rejection, /协作权限不足.*等待确认/)
  assert.match(rejection, /前往处理/)
  const poll = { ...interrupted, id: 'new-poll', status: 'done', error: undefined, targetStatus: 'running',
    startedAt: '2026-12-28T10:03:00Z', finishedAt: '2026-12-28T10:03:01Z' }
  assert.equal(select(ctx, rejected, poll).liveStartedAtById.get(poll.id), dispatched.startedAt)
  const lostWait = { ...rejected, error: 'broken pipe' }
  assert.deepEqual(select(ctx, lostWait).activeLiveCollabIds, new Set([lostWait.id]))
  const accepted = { ...rejected, dispatchAccepted: true, targetStatus: 'idle', error: '执行失败' }
  assert.equal(select(ctx, accepted).activeLiveCollabIds.size, 0)
})

test('an unbound poll stays visible across turns while running or waiting, until an idle result', () => {
  const first = { ...dispatched, action: 'send_message' }
  const poll = { ...interrupted, status: 'done', targetStatus: 'running', error: undefined }
  const next = Date.parse('2026-12-29')
  for (const context of [ctx, idlePeer({ pendingCount: 1, updatedAt: '2026-12-28T10:04:00Z' })]) {
    const state = selectThreadLiveCollabs(threadEntries(first), [first, poll], context, next)
    assert.ok(state.supersededCollabIds.has(first.id))
    assert.deepEqual(state.activeLiveCollabIds, new Set([poll.id]))
    assert.deepEqual(state.unboundLiveCollabs.map((c) => c.id), [poll.id])
    assert.equal(state.liveStartedAtById.get(poll.id), first.startedAt)
  }
  const idle = idlePeer({ updatedAt: '2026-12-28T10:04:00Z' })
  assert.deepEqual(selectThreadLiveCollabs(threadEntries(first), [first, poll], idle, next).unboundLiveCollabs, [])
})

test('a hidden unbound stop or idle result still supersedes older bound calls on the next turn', () => {
  const hostCtx = { ...ctx, peerSessionsByHost: {}, peerRunningIdsByHost: {} }
  const first = { ...dispatched, action: 'send_message' }
  for (const action of ['stop_session', 'get_session']) {
    const stop = { ...interrupted, action, status: 'done', error: undefined, targetStatus: 'idle' }
    const entries = threadEntries(first)
    assert.deepEqual(selectThreadLiveCollabs(entries, [first], hostCtx).activeLiveCollabIds, new Set([first.id]))
    const next = selectThreadLiveCollabs(entries, [first, stop], hostCtx, Date.parse('2026-12-29'))
    assert.deepEqual(next.unboundLiveCollabs, [])
    assert.equal(next.activeLiveCollabIds.size, 0)
    assert.ok(next.supersededCollabIds.has(first.id))
  }
})

test('thread selection covers pending calls, host aliases, unbound polls and independent local sessions', () => {
  const alias = { ...interrupted, status: 'done', error: undefined, targetStatus: 'running',
    targetHost: { ...dispatched.targetHost, hostId: 'dev_linux_1' } }
  const local = { ...dispatched, id: 'local', scope: 'agent', targetSessionId: 'local_child_1' }
  const entries = [dispatched, local].map((collab) => ({ kind: 'tool', collab }))
  const state = selectThreadLiveCollabs(entries, [dispatched, alias], ctx)
  assert.deepEqual(state.activeLiveCollabIds, new Set([alias.id, local.id]))
  assert.deepEqual(state.unboundLiveCollabs.map((c) => c.id), [alias.id])
  const running = { ...alias, id: 'pending', status: 'running', finishedAt: undefined }
  const alsoRunning = { ...running, id: 'pending2' }
  const active = selectThreadLiveCollabs([...entries, { kind: 'tool', collab: running }], [alsoRunning], ctx)
  assert.deepEqual(active.activeLiveCollabIds, new Set([running.id, alsoRunning.id, local.id]))
  assert.equal(resolveCollabCardState(running, ctx, new Set()).running, true)
  assert.equal(resolveCollabCardState(dispatched, ctx).running, true)
  assert.equal(resolveCollabCardState(dispatched, ctx, state.activeLiveCollabIds).jump.liveRunning, true)
  const stopped = { ...alias, action: 'stop_session', targetStatus: 'idle' }
  assert.deepEqual(selectThreadLiveCollabs(entries, [stopped], ctx).activeLiveCollabIds, new Set([local.id]))
  assert.equal(selectThreadLiveCollabs(entries, [alias], ctx, Date.parse('2026-12-29')).unboundLiveCollabs.length, 1)
  assert.ok(selectThreadLiveCollabs(entries, [running], ctx, Date.parse('2026-12-29')).activeLiveCollabIds.has(running.id))
})

test('thread selection honors completion order, waiting, explicit rejection and offline targets', () => {
  const waiting = idlePeer({ questionCount: 1 })
  const latest = { ...interrupted, status: 'done', error: undefined, targetStatus: 'idle' }
  const earlier = { ...latest, id: 'earlier', finishedAt: '2026-12-28T10:02:09Z' }
  const entries = [dispatched, latest, earlier].map((collab) => ({ kind: 'tool', collab }))
  const { activeLiveCollabIds } = selectThreadLiveCollabs(entries, undefined, waiting)
  assert.deepEqual(activeLiveCollabIds, new Set([latest.id]))
  assert.equal(resolveCollabCardState(latest, waiting, activeLiveCollabIds).waiting, true)
  assert.equal(resolveCollabCardState(earlier, waiting, activeLiveCollabIds).waiting, false)
  const rejected = { ...earlier, action: 'send_message', status: 'error', error: '权限不足' }
  const state = resolveCollabCardState(rejected, waiting, activeLiveCollabIds)
  assert.ok(state.waiting && state.errored && !state.running)
  assert.equal(selectThreadLiveCollabs(entries, [], ctx).activeLiveCollabIds.size, 0)
  assert.equal(selectThreadLiveCollabs(entries.slice(0, 1), [], { ...ctx, remotePeers: [] }).activeLiveCollabIds.size, 0)
})

test('collab jumps focus a different worker, open the already visible target, and ignore native calls', () => {
  const target = resolveCollabTarget(dispatched, ctx).jump
  const matchedWorkerKey = `${target.hostId}:${target.sessionId}`
  const opts = { target, collab: dispatched, matchedWorkerKey }
  assert.equal(resolveCollabJumpIntent({ ...opts, focusedTargetKey: null }), 'focus-workflow')
  assert.equal(resolveCollabJumpIntent({ ...opts, focusedTargetKey: `local:${sessionId}` }), 'focus-workflow')
  assert.equal(resolveCollabJumpIntent({ ...opts, focusedTargetKey: matchedWorkerKey }), 'open-target')
  assert.equal(resolveCollabJumpIntent({ ...opts, matchedWorkerKey: undefined }), 'open-target')
  assert.equal(resolveCollabJumpIntent({ ...opts, target: { kind: 'schedules' } }), 'open-target')
  assert.equal(resolveCollabJumpIntent({ ...opts, collab: { ...dispatched, native: true } }), 'ignore')
})

test('relay group renders child failures, rejected follow-ups and interrupted waits distinctly', () => {
  const parallel = { ...dispatched, id: 'other', targetSessionId: 'other', targetStatus: 'idle' }
  const render = (event, hostCtx = ctx) => renderToStaticMarkup(createElement(CollabRelayGroup, {
    collabs: event ? [dispatched, event, parallel] : [dispatched, parallel], hostCtx,
  }))
  const failed = render(null, idlePeer({ failed: true }))
  assert.match(failed, /1 异常/)
  assert.match(failed, /执行异常/)
  assert.doesNotMatch(failed, /全部完成/)
  const rejected = render({ ...interrupted, action: 'send_message', error: '运行权限不足' })
  assert.match(rejected, /1 异常/)
  assert.match(rejected, /运行权限不足/)
  assert.doesNotMatch(rejected, /仍在运行/)
  const business = render({ ...interrupted, targetStatus: 'idle' })
  assert.match(business, /1 异常/)
  assert.match(business, /响应超时/)
  const live = render(interrupted)
  assert.match(live, /1 运行中/)
  assert.match(live, /仍在运行（状态查询中断）/)
  assert.match(render({ ...interrupted, action: 'send_message' }), /仍在运行（等待连接中断）/)
  assert.match(render(interrupted, idlePeer({ pendingCount: 1 })), /1 待确认/)
  const recovered = render(interrupted, idlePeer())
  assert.match(recovered, /全部完成/)
  assert.doesNotMatch(recovered, /中断|响应超时/)
})

test('relay resumes live rendering after a newer healthy summary supersedes a returned timeout', () => {
  const hostCtx = { ...idlePeer({ updatedAt: '2026-12-28T10:03:00Z' }), peerRunningIdsByHost: ctx.peerRunningIdsByHost }
  const business = { ...interrupted, targetStatus: 'idle' }
  const html = renderToStaticMarkup(createElement(CollabRelayGroup, {
    collabs: [dispatched, business], hostCtx, onJump() {},
  }))
  assert.match(html, /ks-conduit-comet/)
  assert.match(html, /已查看状态（运行中）/)
  assert.match(html, /前往查看/)
  assert.doesNotMatch(html, /响应超时|状态查询中断|执行异常/)
})

test('relay counts a rejected follow-up as an error while keeping the pending approval actionable', () => {
  const rejected = { ...interrupted, action: 'send_message', direction: 'outbound', error: '协作权限不足，无法派发任务' }
  const other = { ...dispatched, id: 'other', targetSessionId: 'other', targetStatus: 'idle' }
  const html = renderToStaticMarkup(createElement(CollabRelayGroup, {
    collabs: [dispatched, rejected, other], hostCtx: idlePeer({ pendingCount: 1 }), onJump() {},
  }))
  assert.match(html, /1 异常/)
  assert.match(html, /后端审查 · 协作权限不足，无法派发任务 · 等待确认/)
  assert.match(html, /<button\b[^>]*><span>前往处理<\/span>/)
  assert.match(html, /lucide-circle-alert/)
  assert.doesNotMatch(html, /1 待确认|全部完成|等待连接中断/)
})

test('dock suppresses only represented collabs across timeline and tool entries', () => {
  const visible = makeCollab({ targetSessionId: sessionId, role: '卡片已显示' })
  const alias = { ...visible, id: 'alias', targetHost: { ...visible.targetHost, hostId: 'dev_linux_1' } }
  const parallel = { ...visible, id: 'other', targetSessionId: 'other', role: '并行任务' }
  const render = (collabs, bound, suppressedCollabKeys) => renderToStaticMarkup(createElement(AgentLiveDock, {
    running: true, local: false, hostCtx: ctx, suppressedCollabKeys,
    session: { id: 'parent_1', collabs, entries: [{ kind: 'tool', status: 'running', collab: bound }] },
  }))
  const keys = new Set([visible.id, collabMergeKey(visible, ctx)])
  assert.match(render([visible], alias, undefined), /卡片已显示/)
  assert.equal(render([visible], alias, keys), '')
  for (const html of [render([visible], parallel, keys), render([parallel], alias, keys)]) {
    assert.match(html, /并行任务/)
    assert.doesNotMatch(html, /卡片已显示|\+1 并行/)
  }
})

test('settling a next-day poll cannot rewind a live timer to the previous dispatch', () => {
  const startedAt = '2026-12-29T10:00:00Z'
  const finishedAt = '2026-12-29T10:00:01Z'
  const active = { ...interrupted, startedAt, status: 'running', error: undefined, finishedAt: undefined }
  const settled = { ...active, status: 'done', targetStatus: 'running', finishedAt }
  for (const poll of [active, settled, { ...interrupted, startedAt, finishedAt }]) {
    const parent = { ...makeSummary({ id: 'parent_1' }), collabs: [dispatched, poll] }
    const [item] = mergeCollabTimeline(parent.collabs, ctx)
    const thread = selectThreadLiveCollabs(parent.collabs.map((collab) => ({ kind: 'tool', collab })), [], ctx)
    assert.equal(thread.liveStartedAtById.get(poll.id), startedAt)
    assert.equal(item.startedAt, startedAt)
    assert.equal(item.collab.startedAt, startedAt)
    assert.equal(resolveCollabTarget(item.collab, ctx).liveRunning, true)
    assert.equal(buildSessionWorkflowGraph(parent, [], ctx, false, false).workers[0].startedAt, startedAt)
  }
  assert.equal(mergeCollabTimeline([interrupted, settled], ctx)[0].startedAt, startedAt)
})

test('workflow keeps the live poll clock after dispatch history rotates out', () => {
  const startedAt = '2026-12-29T10:00:00Z'
  const finishedAt = '2026-12-29T10:00:01Z'
  const poll = { ...interrupted, startedAt, finishedAt }
  const workerFor = (event) => {
    const parent = { ...makeSummary({ id: 'parent_1' }), collabs: [event] }
    const { workers } = buildSessionWorkflowGraph(parent, [], ctx, false, false)
    assert.equal(workers.length, 1)
    assert.equal(workers[0].owned, true)
    return workers[0]
  }
  for (const event of [
    { ...poll, status: 'running', error: undefined, finishedAt: undefined },
    { ...poll, status: 'done', targetStatus: 'running', error: undefined },
    poll,
  ]) {
    const worker = workerFor(event)
    assert.equal(worker.status, 'running')
    assert.equal(worker.startedAt, startedAt, event.status)
  }
  const idle = workerFor({ ...poll, status: 'done', targetStatus: 'idle', error: undefined })
  assert.equal(idle.status, 'done')
  assert.equal(idle.startedAt, ctx.peerSessionsByHost.host_linux[0].createdAt)
})

test('live retry after a failed poll preserves the accepted dispatch timer only with continuous running evidence', () => {
  const targetSessionId = 'remote_sess_99'
  const dispatch = makeCollab({ targetSessionId, status: 'done', dispatchAccepted: true, finishedAt: '2026-12-28T10:00:01Z' })
  const failed = makeCollab({ id: 'failed', action: 'get_session', targetSessionId, status: 'error', error: 'broken pipe',
    startedAt: '2026-12-28T10:00:15Z', finishedAt: '2026-12-28T10:00:20Z' })
  const retry = makeCollab({ id: 'retry', action: 'get_session', targetSessionId, startedAt: '2026-12-28T10:03:00Z' })
  const timeline = [dispatch, failed, retry]
  assert.equal(mergeCollabTimeline(timeline, ctx)[0].startedAt, dispatch.startedAt)
  assert.equal(mergeCollabTimeline(timeline, { ...ctx, peerRunningIdsByHost: {} })[0].startedAt, retry.startedAt)
  assert.equal(mergeCollabTimeline([{ ...dispatch, targetStatus: 'idle' }, failed, retry], ctx)[0].startedAt, retry.startedAt)
  const nextDay = { ...retry, startedAt: '2026-12-29T10:00:00Z' }
  assert.equal(mergeCollabTimeline([dispatch, failed, nextDay], ctx)[0].startedAt, nextDay.startedAt)
})

test('tool-runtime detects Python, TypeScript, Node, Rust, Git, Docker, MCP, and Browser cleanly', () => {
  assert.equal(detectRuntimeFromText('shell', 'python3 scripts/analyze.py --days 14', 'shell'), 'python')
  assert.equal(detectRuntimeFromText('shell', 'pytest tests/test_core.py', 'shell'), 'python')
  assert.equal(detectRuntimeFromText('shell', 'tsc --noEmit && vite build', 'shell'), 'ts')
  assert.equal(detectRuntimeFromText('shell', 'npm --prefix desktop test', 'shell'), 'node')
  assert.equal(detectRuntimeFromText('shell', 'cargo check --workspace', 'shell'), 'rust')
  assert.equal(detectRuntimeFromText('shell', 'git diff --stat HEAD~1', 'shell'), 'git')
  assert.equal(detectRuntimeFromText('shell', 'docker compose ps', 'shell'), 'docker')
  assert.equal(detectRuntimeFromText('mcp__plugin_device-doctor__device_startup_audit', '', 'tool', 'mcp'), 'mcp')
  assert.equal(detectRuntimeFromText('browser_navigate', 'https://hsocial.app', 'web'), 'browser')

  const pyMeta = describeToolRuntime(
    { id: 't_py', kind: 'tool', toolCallId: 'c_py', title: 'python3 scripts/analyze.py', command: 'python3 scripts/analyze.py', status: 'running', at: '' },
    false,
  )
  assert.equal(pyMeta.runtime, 'python')
  assert.equal(pyMeta.verb, '运行 Python')
  assert.equal(pyMeta.tone, 'py')
})

test('workflow-model builds deduplicated multi-device & multi-agent DAG snapshot with follow-up gating', () => {
  const readonlyPeer = { ...makePeer('host_ro', 'ReadOnly Mac', 'dev_ro'), transport: 'lan', latencyMs: 5, grant: 'readonly' }
  const offlinePeer = { ...makePeer('host_off', 'Offline Box', 'dev_off'), online: false, state: 'disconnected', transport: null, latencyMs: null }
  const wfCtx = {
    ...ctx,
    remotePeers: [...ctx.remotePeers, readonlyPeer, offlinePeer],
  }
  const session = {
    id: 'parent_1',
    title: 'Multi-Device Audit',
    agentId: 'antigravity',
    modelId: 'gemini-4-neon',
    effort: 'high',
    permissionMode: 'full',
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:02:00.000Z',
    entries: [],
    collabs: [
      makeCollab({
        id: 'c_local_1',
        scope: 'agent',
        targetHost: null,
        targetAgentId: 'antigravity',
        targetSessionId: 'local_child_1',
        targetTitle: 'Local Child',
        role: 'Windows 巡检',
        status: 'running',
      }),
      makeCollab({
        id: 'c_remote_start',
        scope: 'device',
        targetHost: { hostId: 'host_linux', hostName: 'Linux Server', platform: 'linux', headless: true },
        targetAgentId: 'codex',
        targetSessionId: 'remote_sess_99',
        role: 'VPS 核验',
        status: 'done',
      }),
      makeCollab({
        id: 'c_remote_send',
        scope: 'device',
        action: 'send_message',
        targetHost: { hostId: 'host_linux', hostName: 'Linux Server', platform: 'linux', headless: true },
        targetAgentId: 'codex',
        targetSessionId: 'remote_sess_99',
        status: 'running',
        dispatchAccepted: true,
      }),
      makeCollab({
        id: 'c_ro',
        scope: 'device',
        targetHost: { hostId: 'host_ro', hostName: 'ReadOnly Mac', platform: 'darwin' },
        targetAgentId: 'codex',
        targetSessionId: 'ro_sess_1',
        status: 'done',
      }),
      makeCollab({
        id: 'c_off',
        scope: 'device',
        targetHost: { hostId: 'host_off', hostName: 'Offline Box', platform: 'linux' },
        targetAgentId: 'codex',
        targetSessionId: 'off_sess_1',
        status: 'done',
      }),
    ],
  }

  const graph = buildSessionWorkflowGraph(session, ctx.localSessions, wfCtx, true, false)
  assert.equal(graph.workers.length, 4, 'deduplicates start+send on remote_sess_99 and local child session')
  assert.equal(graph.hasMultiDevice, true)
  assert.equal(graph.hasMultiAgent, true)

  const localNode = graph.workers.find((w) => w.sessionId === 'local_child_1')
  const linuxNode = graph.workers.find((w) => w.sessionId === 'remote_sess_99')
  const roNode = graph.workers.find((w) => w.sessionId === 'ro_sess_1')
  const offNode = graph.workers.find((w) => w.sessionId === 'off_sess_1')

  assert.equal(localNode?.canFollowUp, true)
  assert.equal(linuxNode?.canFollowUp, true)
  assert.equal(linuxNode?.transportLabel, 'Relay 32ms')
  assert.equal(linuxNode?.turnCount, 2)
  assert.equal(roNode?.canFollowUp, false, 'read-only grant blocks direct follow-up')
  assert.equal(offNode?.canFollowUp, false, 'offline device blocks direct follow-up')
  assert.equal(graph.join?.status, 'running')
  assert.equal(pickDefaultWorkflowNodeKey(graph.workers, null), localNode?.key)
  assert.equal(pickDefaultWorkflowNodeKey(graph.workers, roNode?.key ?? null), roNode?.key)
})

test('top collaboration bar stays read/view-only while sub-agent delegation lives in the bottom composer dock', () => {
  const barSrc = readFileSync(new URL('../src/features/sessions/subagents/SessionSubagentBar.tsx', import.meta.url), 'utf8')
  const viewSrc = readFileSync(new URL('../src/views/SessionView.tsx', import.meta.url), 'utf8')
  const delegateSrc = readFileSync(new URL('../src/features/sessions/subagents/SubAgentDelegateComposer.tsx', import.meta.url), 'utf8')

  assert.doesNotMatch(barSrc, /\bonOpenDelegate\b|\bonReportToParent\b/, 'top bar must not host outbound authoring actions')
  assert.match(barSrc, /\bonToggleWorkflowSplit\b/, 'top bar keeps workflow split view toggle')

  const barIdx = viewSrc.indexOf('<SessionSubagentBar')
  const splitIdx = viewSrc.indexOf('ref={splitContainerRef}')
  const dockIdx = viewSrc.indexOf('ref={composerDockRef}')
  const delegateIdx = viewSrc.indexOf('<SubAgentDelegateComposer')
  assert.ok(barIdx > 0 && splitIdx > barIdx && dockIdx > splitIdx && delegateIdx > dockIdx, 'delegate composer must mount inside bottom composer dock, never under top bar')

  assert.match(delegateSrc, /<AgentModelPicker\b/, 'delegate composer uses unified AgentModelPicker')
  assert.doesNotMatch(delegateSrc, /<select\b/, 'delegate composer avoids legacy raw <select> controls')

  const badgeSrc = readFileSync(new URL('../src/components/ToolRuntimeBadge.tsx', import.meta.url), 'utf8')
  const cssSrc = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
  const graphSrc = readFileSync(new URL('../src/features/sessions/workflow/WorkflowGraphCanvas.tsx', import.meta.url), 'utf8')
  assert.match(badgeSrc, /ks-orbit-frame/, 'runtime tile loader traces the rounded-square perimeter')
  assert.doesNotMatch(badgeSrc, /ks-orbit-ring/, 'runtime tile no longer overlays a circular SVG ring onto a rounded square')
  assert.match(cssSrc, /\.ks-orbit-core\s*\{[\s\S]*border-radius:\s*5\.5px/, 'inner core uses concentric rounded-square radius')
  assert.doesNotMatch(cssSrc, /\.ks-wf-card::before|\.ks-wf-scope-/, 'workflow cards must stay clean without decorative left color stripes')
  assert.doesNotMatch(graphSrc, /ks-wf-scope-/, 'workflow graph cards stay clean pure-surface without side stripe classes')
})

test('workflow visual status & multi-node worker partitioning prioritize live/waiting nodes and fold quiet completed nodes', () => {
  const mkNode = (id, overrides = {}) => ({
    key: `host:${id}`,
    kind: 'worker',
    scope: 'device',
    hostId: 'host',
    hostName: 'MacBook Pro',
    sessionId: id,
    agentId: 'codex',
    agentLabel: 'Codex',
    title: `Task ${id}`,
    role: `Role ${id}`,
    status: 'done',
    online: true,
    canFollowUp: true,
    ...overrides,
  })

  assert.equal(resolveWorkflowVisualStatus(mkNode('w', { status: 'waiting' })), 'waiting')
  assert.equal(resolveWorkflowVisualStatus(mkNode('r', { status: 'running', sessionId: 's1' })), 'running')
  assert.equal(resolveWorkflowVisualStatus(mkNode('q', { status: 'running', sessionId: null })), 'queued')
  assert.equal(resolveWorkflowVisualStatus(mkNode('e', { status: 'error' })), 'error')
  assert.equal(resolveWorkflowVisualStatus(mkNode('o', { status: 'done', online: false, scope: 'device' })), 'offline')
  assert.equal(resolveWorkflowVisualStatus(mkNode('d', { status: 'done', online: true })), 'done')

  const sixWorkers = [
    mkNode('d1', { scope: 'local', hostId: 'local', hostName: 'HONESTTAI', status: 'done' }),
    mkNode('d2', { status: 'done' }),
    mkNode('d3', { status: 'done' }),
    mkNode('r1', { scope: 'local', hostId: 'local', hostName: 'HONESTTAI', status: 'running' }),
    mkNode('w1', { status: 'waiting' }),
    mkNode('e1', { status: 'error' }),
  ]

  const part = partitionWorkflowWorkers(sixWorkers, { collapseDone: true, selectedKey: 'host:d2' })
  assert.equal(part.counts.waiting, 1)
  assert.equal(part.counts.running, 1)
  assert.equal(part.counts.error, 1)
  assert.equal(part.counts.done, 3)
  assert.equal(part.localCount, 2)
  assert.equal(part.deviceCount, 4)
  // Priority order: waiting -> running -> error -> selected done (d2); d1 and d3 fold cleanly
  assert.deepEqual(
    part.visible.map((n) => n.sessionId),
    ['w1', 'r1', 'e1', 'd2'],
  )
  assert.deepEqual(
    part.foldedDone.map((n) => n.sessionId),
    ['d1', 'd3'],
  )

  const localOnly = partitionWorkflowWorkers(sixWorkers, { scopeFilter: 'local', collapseDone: false })
  assert.equal(localOnly.filtered.length, 2)
  assert.ok(localOnly.filtered.every((n) => n.scope === 'local'))
})

test('standalone get_session / stop_session against foreign running sessions never create workflow nodes or linked bars', () => {
  const foreignMac = makePeer('host_mac_remote', 'Zhou的MacBook Pro', 'dev_mac_remote')
  foreignMac.transport = 'lan'
  foreignMac.latencyMs = 14
  const probeCtx = {
    executionHostId: 'local',
    localHost: { hostId: 'host_win', name: 'HONESTTAI', platform: 'win32', headless: false },
    remotePeers: [foreignMac],
    localSessions: [],
    localRunningIds: new Set(),
    peerSessionsByHost: {
      host_mac_remote: [
        makeSummary({
          id: 'acp_d0c1fa71-4',
          title: 'Mac 执行 v0.8.0 完整发包与发版',
          delegateRole: 'macOS Release Manager',
          remoteOrigin: {
            hostId: 'host_win',
            hostName: 'HONESTTAI',
            platform: 'win32',
            sessionId: 'acp_other_parent',
            collabId: 'clb_origin',
          },
        }),
      ],
    },
    peerRunningIdsByHost: {
      host_mac_remote: ['acp_d0c1fa71-4'],
    },
  }

  const poll1 = makeCollab({
    id: 'clb_poll_1',
    scope: 'device',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    sourceHost: { hostId: 'host_win', hostName: 'HONESTTAI', platform: 'win32' },
    targetHost: { hostId: 'host_mac_remote', hostName: 'Zhou的MacBook Pro', platform: 'darwin' },
    targetSessionId: 'acp_d0c1fa71-4',
    targetTitle: 'Mac 执行 v0.8.0 完整发包与发版',
    role: 'macOS Release Manager',
    targetStatus: 'running',
    hasReply: false,
    startedAt: '2026-12-29T08:58:03.949Z',
    finishedAt: '2026-12-29T08:58:03.971Z',
    durationMs: 22,
  })
  const poll2 = makeCollab({
    id: 'clb_poll_2',
    scope: 'device',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    sourceHost: { hostId: 'host_win', hostName: 'HONESTTAI', platform: 'win32' },
    targetHost: { hostId: 'host_mac_remote', hostName: 'Zhou的MacBook Pro', platform: 'darwin' },
    targetSessionId: 'acp_d0c1fa71-4',
    targetTitle: 'Mac 执行 v0.8.0 完整发包与发版',
    role: 'macOS Release Manager',
    targetStatus: 'running',
    hasReply: false,
    startedAt: '2026-12-29T08:59:06.968Z',
    finishedAt: '2026-12-29T08:59:06.990Z',
    durationMs: 22,
  })
  const stopOnly = makeCollab({
    id: 'clb_stop_1',
    scope: 'device',
    action: 'stop_session',
    direction: 'outbound',
    status: 'done',
    sourceHost: { hostId: 'host_win', hostName: 'HONESTTAI', platform: 'win32' },
    targetHost: { hostId: 'host_mac_remote', hostName: 'Zhou的MacBook Pro', platform: 'darwin' },
    targetSessionId: 'acp_d0c1fa71-4',
    startedAt: '2026-12-29T08:59:10.000Z',
    finishedAt: '2026-12-29T08:59:10.020Z',
    durationMs: 20,
  })

  const currentSession = {
    id: 'acp_80666159-0',
    title: '推广模块下线隐藏并部署官网',
    agentId: 'antigravity',
    modelId: 'gemini-4-neon',
    effort: 'xhigh',
    permissionMode: 'full',
    createdAt: '2026-12-29T08:40:00.000Z',
    updatedAt: '2026-12-29T08:59:10.020Z',
    entries: [],
    collabs: [poll1, poll2, stopOnly],
  }

  const graph = buildSessionWorkflowGraph(currentSession, [], probeCtx, true, false)
  assert.equal(graph.workers.length, 0, 'foreign get_session/stop_session must not spawn workflow worker')
  assert.equal(graph.join, null)

  const linked = extractRemoteLinkedSessions(currentSession, probeCtx)
  assert.equal(linked.length, 0, 'foreign get_session/stop_session must not appear in top collaboration bar')

  // Pure get_session polls merged across 63s idle gap must keep actual 22ms call duration, never 63s!
  const mergedPolls = mergeCollabTimeline([poll1, poll2], probeCtx)
  assert.equal(mergedPolls.length, 1)
  assert.equal(mergedPolls[0].totalDurationMs, 22)
  assert.equal(mergedPolls[0].collab.targetStatus, 'running')
  assert.equal(mergedPolls[0].collab.hasReply, false)
  assert.match(formatCollabActionText(mergedPolls[0].collab, false), /运行中/)
  assert.match(
    formatCollabActionText({ ...poll2, timedOut: true }, false),
    /超时/,
  )
  assert.match(
    formatCollabActionText({ ...poll2, targetStatus: 'idle', hasReply: false }, false),
    /已查询.*状态/,
  )
})

test('workflow graph prevents parent inversion, preserves owned remoteOrigin children after collab rotation, and handles offline/parallel pending nodes', () => {
  // 1) Child reading its own local parent or remoteOrigin parent must NEVER draw parent as worker
  const localChild = {
    id: 'child_1',
    parentSessionId: 'real_parent',
    title: 'Child',
    agentId: 'codex',
    modelId: 'gpt-6.3-astra',
    effort: null,
    permissionMode: 'full',
    createdAt: '2026-12-29T09:00:00.000Z',
    updatedAt: '2026-12-29T09:01:00.000Z',
    entries: [],
    collabs: [
      makeCollab({
        id: 'clb_read_parent',
        scope: 'agent',
        action: 'get_session',
        direction: 'inbound',
        targetHost: null,
        targetSessionId: 'real_parent',
        status: 'done',
      }),
    ],
  }
  const childGraph = buildSessionWorkflowGraph(localChild, [], ctx, false, false)
  assert.equal(childGraph.workers.length, 0, 'child reading local parent must not invert DAG')

  const remoteChild = {
    id: 'remote_child',
    remoteOrigin: { hostId: 'host_linux', hostName: 'Linux Server', sessionId: 'linux_parent' },
    title: 'Remote Child',
    agentId: 'codex',
    modelId: 'gpt-6.3-astra',
    effort: null,
    permissionMode: 'full',
    createdAt: '2026-12-29T09:00:00.000Z',
    updatedAt: '2026-12-29T09:01:00.000Z',
    entries: [],
    collabs: [
      makeCollab({
        id: 'clb_msg_parent',
        scope: 'device',
        action: 'send_message',
        targetHost: { hostId: 'host_linux', hostName: 'Linux Server', platform: 'linux' },
        targetSessionId: 'linux_parent',
        status: 'done',
      }),
    ],
  }
  assert.equal(buildSessionWorkflowGraph(remoteChild, [], ctx, false, false).workers.length, 0)
  assert.equal(extractRemoteLinkedSessions(remoteChild, ctx).length, 0)

  // 2) Owned remoteOrigin child still appears for its TRUE parent even when session.collabs was evicted
  const realParentRotated = {
    id: 'parent_1',
    title: 'Main',
    agentId: 'antigravity',
    modelId: 'gemini-4-neon',
    effort: null,
    permissionMode: 'full',
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:05:00.000Z',
    entries: [],
    collabs: [],
  }
  const recoveredGraph = buildSessionWorkflowGraph(realParentRotated, [], ctx, false, false)
  assert.equal(recoveredGraph.workers.length, 1)
  assert.equal(recoveredGraph.workers[0].sessionId, 'remote_sess_99')
  assert.equal(extractRemoteLinkedSessions(realParentRotated, ctx).length, 1)

  // 3) Parallel pending dispatches with identical role do NOT collapse before sessionId arrives
  const pending1 = makeCollab({ id: 'clb_p1', targetSessionId: null, role: '并行审查', status: 'running' })
  const pending2 = makeCollab({ id: 'clb_p2', targetSessionId: null, role: '并行审查', status: 'running' })
  const emptyPeersCtx = { ...ctx, peerSessionsByHost: { host_linux: [] } }
  const mergedPending = mergeCollabTimeline([pending1, pending2], emptyPeersCtx)
  assert.equal(mergedPending.length, 2, 'distinct pending dispatches with same role stay separate')

  // 4) Offline remote peer with stale running IDs never renders as running
  const offlinePeer = { ...makePeer('host_off', 'Offline Box', 'dev_off'), online: false, state: 'disconnected' }
  const offCtx = {
    ...ctx,
    remotePeers: [...ctx.remotePeers, offlinePeer],
    peerSessionsByHost: {
      ...ctx.peerSessionsByHost,
      host_off: [makeSummary({ id: 'stale_run', title: 'Stale Task' })],
    },
    peerRunningIdsByHost: {
      ...ctx.peerRunningIdsByHost,
      host_off: ['stale_run'],
    },
  }
  const offCollab = makeCollab({
    id: 'clb_off_1',
    targetHost: { hostId: 'host_off', hostName: 'Offline Box', platform: 'linux' },
    targetSessionId: 'stale_run',
    status: 'done',
  })
  assert.equal(resolveCollabTarget(offCollab, offCtx).liveRunning, false)
  const offGraph = buildSessionWorkflowGraph(
    { ...realParentRotated, id: 'p_off', collabs: [offCollab] },
    [],
    offCtx,
    false,
    false,
  )
  assert.equal(offGraph.workers.length, 1)
  assert.equal(resolveWorkflowVisualStatus(offGraph.workers[0]), 'offline')
  assert.equal(
    resolveWorkflowVisualStatus({ ...offGraph.workers[0], status: 'running', online: false }),
    'offline',
    'offline always takes precedence over stale running status for remote devices',
  )
})

test('workflow UI enforces node-scoped inspector isolation, follow-up race guards, and isolated subscription owner', () => {
  const paneSrc = readFileSync(new URL('../src/features/sessions/workflow/WorkflowCollabPane.tsx', import.meta.url), 'utf8')
  const inspectorSrc = readFileSync(new URL('../src/features/sessions/workflow/WorkflowNodeInspector.tsx', import.meta.url), 'utf8')
  const viewSrc = readFileSync(new URL('../src/views/SessionView.tsx', import.meta.url), 'utf8')
  const cardSrc = readFileSync(new URL('../src/components/CollabRelayCard.tsx', import.meta.url), 'utf8')
  const barSrc = readFileSync(new URL('../src/features/sessions/subagents/SessionSubagentBar.tsx', import.meta.url), 'utf8')

  assert.match(paneSrc, /<WorkflowNodeInspector[\s\S]*?key=\{selectedNode\.key\}/, 'inspector remounts per selected node')
  assert.match(paneSrc, /executionHostId:\s*selectedNode\.hostId/, 'inspector scopes nested hostCtx to selected node host')
  assert.match(inspectorSrc, /owner:\s*'workflow-inspector'/, 'inspector uses isolated peer subscription owner')
  assert.match(inspectorSrc, /activeNodeKeyRef\.current\s*!==\s*targetNodeKey/, 'follow-up response guards against node switches')
  assert.match(viewSrc, /<WorkflowCollabPane[\s\S]*?key=\{sessionCompositeKey\}/, 'workflow pane resets cleanly per session')
  assert.match(viewSrc, /<SessionSubagentBar[\s\S]*?executionHostId=\{executionHostId\}/, 'top bar receives real executionHostId')
  assert.match(barSrc, /const childKey = `\$\{executionHostId\}:\$\{cs\.id\}`/, 'top bar keys local children by executionHostId')
  assert.match(cardSrc, /else if \(liveRunning\)/, 'relay card uses unified liveRunning instead of raw collab.targetStatus')
  assert.match(inspectorSrc, /expectedSessionId:\s*sessionId/, 'inspector unsubscribe passes expectedSessionId to prevent out-of-order cancellation')
  assert.match(inspectorSrc, /epoch:\s*subEpoch/, 'inspector subscribe sends monotonic epoch')
  assert.match(inspectorSrc, /applySnapshot\(/, 'inspector applies session + running atomically')
  assert.match(inspectorSrc, /mountedRef\.current/, 'inspector guards async follow-up against unmount')
  assert.match(inspectorSrc, /cur\.trim\(\) === text \? '' : cur/, 'follow-up completion preserves newer user draft')
  assert.match(viewSrc, /if \(hostId === executionHostId\) onSelectSession\?\.\(sessionId\)/, 'nested jump routes foreign host via onOpenHostSession even when hostId is local')
})

test('review regressions: timeout clears on later success, wait=false stays running before sync, next-day polls do not inflate duration, multi-hop ancestors and failed send_message are rejected, offline/revoked nodes never count as done', () => {
  // P1-01: Timeout on poll #1 must be cleared by successful poll #2 (even when timedOut is omitted on success)
  const timedOutPoll = makeCollab({
    id: 'clb_to_1',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'running',
    timedOut: true,
    hasReply: false,
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:01:00.000Z',
    durationMs: 60_000,
  })
  const okPoll = makeCollab({
    id: 'clb_to_2',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'idle',
    hasReply: true,
    startedAt: '2026-12-28T10:01:05.000Z',
    finishedAt: '2026-12-28T10:01:06.000Z',
    durationMs: 1_000,
  })
  const mergedRecovery = mergeCollabTimeline([timedOutPoll, okPoll], ctx)
  assert.equal(mergedRecovery.length, 1)
  assert.equal(mergedRecovery[0].collab.timedOut, undefined, 'later success clears historical timedOut flag')
  assert.equal(mergedRecovery[0].collab.targetStatus, 'idle')
  assert.equal(mergedRecovery[0].collab.hasReply, true)
  assert.match(formatCollabActionText(mergedRecovery[0].collab, false), /已接收.*执行结果/)

  // P2-01: Legacy get_session missing hasReply uses neutral status check label, never falsely claims collected result
  const legacyGet = makeCollab({
    id: 'clb_legacy_get',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
  })
  assert.match(formatCollabActionText(legacyGet, false), /已查询.*状态/)

  // P1-02: wait=false start_session with targetStatus:'running' stays running before peerRunningIdsByHost arrives,
  // and transitions to idle once a newer summary supersedes it
  const bgStart = makeCollab({
    id: 'clb_bg_1',
    action: 'start_session',
    status: 'done',
    targetSessionId: 'brand_new_bg',
    targetStatus: 'running',
    hasReply: false,
    startedAt: '2026-12-28T10:05:00.000Z',
    finishedAt: '2026-12-28T10:05:00.100Z',
    durationMs: 100,
  })
  const preSyncCtx = {
    ...ctx,
    peerSessionsByHost: { host_linux: [] },
    peerRunningIdsByHost: { host_linux: [] },
  }
  assert.equal(resolveCollabTarget(bgStart, preSyncCtx).liveRunning, true, 'wait=false targetStatus:running stays live before sync')
  assert.match(formatCollabActionText(bgStart, false), /后台运行中/)
  const postSyncIdleCtx = {
    ...ctx,
    peerSessionsByHost: {
      host_linux: [makeSummary({ id: 'brand_new_bg', updatedAt: '2026-12-28T10:06:00.000Z' })],
    },
    peerRunningIdsByHost: { host_linux: [] },
  }
  assert.equal(resolveCollabTarget(bgStart, postSyncIdleCtx).liveRunning, false, 'fresher idle summary supersedes stale targetStatus:running')

  // P1-03: Day-1 dispatch + Day-2 status check must NOT inflate duration to 24h
  const day1Start = makeCollab({
    id: 'clb_d1',
    action: 'start_session',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'idle',
    hasReply: true,
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:00:01.000Z',
    durationMs: 1_000,
  })
  const day2Check = makeCollab({
    id: 'clb_d2',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'idle',
    hasReply: true,
    startedAt: '2026-12-29T10:00:00.000Z',
    finishedAt: '2026-12-29T10:00:01.000Z',
    durationMs: 1_000,
  })
  const crossDayMerged = mergeCollabTimeline([day1Start, day2Check], ctx)
  assert.equal(crossDayMerged[0].totalDurationMs, 1_000, 'next-day poll does not inflate duration across 24h gap')

  // Multi-turn: Day-1 start_session + Day-2 send_message scopes cycle startedAt/duration to Day-2
  const day2FollowUp = makeCollab({
    id: 'clb_d2_msg',
    action: 'send_message',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'idle',
    startedAt: '2026-12-29T11:00:00.000Z',
    finishedAt: '2026-12-29T11:00:05.000Z',
    durationMs: 5_000,
  })
  const multiTurnMerged = mergeCollabTimeline([day1Start, day2FollowUp], ctx)
  assert.equal(multiTurnMerged[0].startedAt, '2026-12-29T11:00:00.000Z')
  assert.equal(multiTurnMerged[0].totalDurationMs, 5_000)

  // P1-04: Mixed multi-hop ancestor chain (Linux:G -> Linux:P -> Local:C -> Local:D) blocks D -> Linux:G inversion
  const multiHopCtx = {
    ...ctx,
    localSessions: [
      makeSummary({
        id: 'local_C',
        remoteOrigin: { hostId: 'host_linux', hostName: 'Linux Server', sessionId: 'linux_P' },
      }),
    ],
    peerSessionsByHost: {
      host_linux: [
        makeSummary({ id: 'linux_G', title: 'Grandparent G' }),
        makeSummary({ id: 'linux_P', parentSessionId: 'linux_G', title: 'Parent P' }),
      ],
    },
  }
  const grandChildD = {
    id: 'local_D',
    parentSessionId: 'local_C',
    title: 'Grandchild D',
    agentId: 'codex',
    modelId: 'gpt-6.3-astra',
    effort: null,
    permissionMode: 'full',
    createdAt: '2026-12-29T10:00:00.000Z',
    updatedAt: '2026-12-29T10:01:00.000Z',
    entries: [],
    collabs: [
      makeCollab({
        id: 'clb_msg_grandparent',
        action: 'send_message',
        status: 'done',
        targetHost: { hostId: 'host_linux', hostName: 'Linux Server', platform: 'linux' },
        targetSessionId: 'linux_G',
      }),
    ],
  }
  assert.equal(buildSessionWorkflowGraph(grandChildD, [], multiHopCtx, false, false).workers.length, 0)
  assert.equal(extractRemoteLinkedSessions(grandChildD, multiHopCtx).length, 0)

  // P1-05: Rejected send_message (status:'error') against foreign target never claims node
  const failedSend = makeCollab({
    id: 'clb_fail_send',
    action: 'send_message',
    status: 'error',
    error: '权限不足',
    targetHost: { hostId: 'host_linux', hostName: 'Linux Server', platform: 'linux' },
    targetSessionId: 'foreign_sess_x',
  })
  const failedSendSession = {
    ...grandChildD,
    id: 'caller_x',
    parentSessionId: null,
    collabs: [failedSend],
  }
  assert.equal(buildSessionWorkflowGraph(failedSendSession, [], ctx, false, false).workers.length, 0)
  assert.equal(extractRemoteLinkedSessions(failedSendSession, ctx).length, 0)

  // P2-04 / P2-05 / P2-06: Offline & revoked peers never count as done or running
  const offlinePeer = { ...makePeer('host_off', 'Offline Box', 'dev_off'), online: false, state: 'disconnected' }
  const offOnlyCtx = {
    ...ctx,
    remotePeers: [offlinePeer],
    peerSessionsByHost: { host_off: [makeSummary({ id: 'off_child', title: 'Off Child' })] },
    peerRunningIdsByHost: { host_off: ['off_child'], host_revoked: ['rev_run'] },
  }
  const offOnlySession = {
    ...failedSendSession,
    id: 'p_off_only',
    collabs: [
      makeCollab({
        id: 'clb_off_dispatch',
        action: 'start_session',
        status: 'done',
        targetHost: { hostId: 'host_off', hostName: 'Offline Box', platform: 'linux' },
        targetSessionId: 'off_child',
      }),
    ],
  }
  const offOnlyGraph = buildSessionWorkflowGraph(offOnlySession, [], offOnlyCtx, false, false)
  assert.equal(offOnlyGraph.offlineCount, 1)
  assert.equal(offOnlyGraph.doneCount, 0)
  assert.equal(offOnlyGraph.join?.status, 'offline')
  assert.match(offOnlyGraph.join?.summary ?? '', /离线/)
  // P2-05: Even a scope:'local' worker on an offline remote parent host renders as 'offline'
  assert.equal(
    resolveWorkflowVisualStatus({ ...offOnlyGraph.workers[0], scope: 'local', online: false, status: 'done' }),
    'offline',
  )
  // P2-06: Revoked/missing peer is treated as offline (not liveRunning) when remotePeers is known
  const revokedCollab = makeCollab({
    id: 'clb_rev',
    targetHost: { hostId: 'host_revoked', hostName: 'Revoked Box', platform: 'linux' },
    targetSessionId: 'rev_run',
    status: 'done',
  })
  assert.equal(resolveCollabTarget(revokedCollab, offOnlyCtx).liveRunning, false)
})

test('round-2 review regressions: out-of-order concurrent polls, day-1 wait=false + day-2 poll, local fresher running, dispatchAccepted errors, stop_session parity, and mixed done+offline join', () => {
  // P1-01: Out-of-order concurrent polls — A finishes later (10:00:30, idle+reply) than B (10:00:10, running+timedOut)
  const pollA = makeCollab({
    id: 'clb_oo_a',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'idle',
    hasReply: true,
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:00:30.000Z',
    durationMs: 30_000,
  })
  const pollB = makeCollab({
    id: 'clb_oo_b',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'running',
    timedOut: true,
    hasReply: false,
    startedAt: '2026-12-28T10:00:05.000Z',
    finishedAt: '2026-12-28T10:00:10.000Z',
    durationMs: 5_000,
  })
  const mergedOO = mergeCollabTimeline([pollA, pollB], ctx)
  assert.equal(mergedOO[0].collab.timedOut, undefined, 'later finishedAt response wins over earlier timed-out response')
  assert.equal(mergedOO[0].collab.targetStatus, 'idle')
  assert.equal(mergedOO[0].collab.hasReply, true)

  // P1-02: Local child just dispatched (targetStatus:running newer than child summary) is NOT overwritten to done
  const staleLocalChild = makeSummary({
    id: 'local_fresh_child',
    parentSessionId: 'parent_local_fresh',
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:00:00.000Z',
  })
  const freshLocalCtx = {
    ...ctx,
    localSessions: [staleLocalChild],
    localRunningIds: new Set(),
  }
  const freshLocalParent = {
    id: 'parent_local_fresh',
    title: 'Parent',
    agentId: 'antigravity',
    modelId: 'gemini-4-neon',
    effort: null,
    permissionMode: 'full',
    createdAt: '2026-12-28T09:59:00.000Z',
    updatedAt: '2026-12-28T10:01:00.000Z',
    entries: [],
    collabs: [
      makeCollab({
        id: 'clb_loc_bg',
        scope: 'agent',
        action: 'start_session',
        targetHost: null,
        targetSessionId: 'local_fresh_child',
        status: 'done',
        targetStatus: 'running',
        dispatchAccepted: true,
        startedAt: '2026-12-28T10:00:05.000Z',
        finishedAt: '2026-12-28T10:00:05.100Z',
        durationMs: 100,
      }),
    ],
  }
  const freshLocalGraph = buildSessionWorkflowGraph(freshLocalParent, [staleLocalChild], freshLocalCtx, false, false)
  assert.equal(freshLocalGraph.workers.length, 1)
  assert.equal(freshLocalGraph.workers[0].status, 'running', 'fresher targetStatus:running survives local child summary merge')

  // P1-03: Day-1 wait=false (targetStatus:'running') + Day-2 poll (+24h) does NOT inflate to 24 hours
  const day1Async = makeCollab({
    id: 'clb_async_d1',
    action: 'start_session',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'running',
    dispatchAccepted: true,
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:00:01.000Z',
    durationMs: 1_000,
  })
  const day2Idle = makeCollab({
    id: 'clb_async_d2',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'idle',
    hasReply: true,
    startedAt: '2026-12-29T10:00:00.000Z',
    finishedAt: '2026-12-29T10:00:01.000Z',
    durationMs: 1_000,
  })
  const mergedAsync24h = mergeCollabTimeline([day1Async, day2Idle], ctx)
  assert.equal(mergedAsync24h[0].totalDurationMs, 1_000, 'async dispatch followed by next-day check stays bounded')

  // P1-05: Accepted send_message that executed and failed IS kept as error worker; unaccepted error is dropped
  const execFailedSend = makeCollab({
    id: 'clb_exec_fail',
    action: 'send_message',
    status: 'error',
    dispatchAccepted: true,
    targetStatus: 'idle',
    error: '模型执行失败',
    targetSessionId: 'accepted_err_sess',
  })
  const rejectedSend = makeCollab({
    id: 'clb_reject_send',
    action: 'send_message',
    status: 'error',
    error: '权限不足',
    targetSessionId: 'rejected_sess',
  })
  const mixedSendSession = {
    ...freshLocalParent,
    id: 'p_mixed_send',
    collabs: [execFailedSend, rejectedSend],
  }
  const mixedSendGraph = buildSessionWorkflowGraph(mixedSendSession, [], ctx, false, false)
  assert.deepEqual(mixedSendGraph.workers.map((w) => w.sessionId), ['accepted_err_sess'])
  assert.equal(mixedSendGraph.workers[0].status, 'error')

  // P1-09: stop_session after wait=false start_session updates BOTH workflow graph AND top remoteLinkedSessions
  const bgDispatch = makeCollab({
    id: 'clb_stop_bg',
    action: 'start_session',
    status: 'done',
    targetSessionId: 'stopped_remote',
    targetStatus: 'running',
    dispatchAccepted: true,
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:00:00.100Z',
    durationMs: 100,
  })
  const stopEvent = makeCollab({
    id: 'clb_stop_ev',
    action: 'stop_session',
    status: 'done',
    targetSessionId: 'stopped_remote',
    targetStatus: 'idle',
    startedAt: '2026-12-28T10:00:05.000Z',
    finishedAt: '2026-12-28T10:00:05.100Z',
    durationMs: 100,
  })
  const preSyncNoRunCtx = {
    ...ctx,
    peerSessionsByHost: { host_linux: [] },
    peerRunningIdsByHost: { host_linux: [] },
  }
  const stoppedSess = { ...freshLocalParent, id: 'p_stopped', collabs: [bgDispatch, stopEvent] }
  const stoppedGraph = buildSessionWorkflowGraph(stoppedSess, [], preSyncNoRunCtx, false, false)
  const stoppedLinked = extractRemoteLinkedSessions(stoppedSess, preSyncNoRunCtx)
  assert.equal(stoppedGraph.workers.length, 1)
  assert.equal(stoppedGraph.workers[0].status, 'done')
  assert.equal(stoppedLinked.length, 1)
  assert.equal(stoppedLinked[0].running, false, 'top bar and topology agree after stop_session')

  // P2-01: Mixed 1 done + 1 offline worker does NOT mark join.status as 'done' (merged)
  const offPeer = { ...makePeer('host_off2', 'Off2', 'dev_off2'), online: false, state: 'disconnected' }
  const mixedOffCtx = {
    ...ctx,
    remotePeers: [...ctx.remotePeers, offPeer],
    peerSessionsByHost: {
      host_linux: [makeSummary({ id: 'done_remote', title: 'Done Remote' })],
      host_off2: [makeSummary({ id: 'off_remote', title: 'Off Remote' })],
    },
    peerRunningIdsByHost: { host_linux: [], host_off2: [] },
  }
  const mixedOffSess = {
    ...freshLocalParent,
    id: 'p_mixed_off',
    collabs: [
      makeCollab({ id: 'c_done_r', targetSessionId: 'done_remote', status: 'done', targetStatus: 'idle' }),
      makeCollab({
        id: 'c_off_r',
        targetHost: { hostId: 'host_off2', hostName: 'Off2', platform: 'linux' },
        targetSessionId: 'off_remote',
        status: 'done',
      }),
    ],
  }
  const mixedOffGraph = buildSessionWorkflowGraph(mixedOffSess, [], mixedOffCtx, false, false)
  assert.equal(mixedOffGraph.doneCount, 1)
  assert.equal(mixedOffGraph.offlineCount, 1)
  assert.equal(mixedOffGraph.join?.status, 'offline', 'mixed done+offline join must not falsely report done/merged')
})

test('round-3 review regressions: unaccepted running send_message never flickers, mid-dispatch child summary preserves running, next-day live poll timer & overlapping intervals stay exact, stop_session idle beats stale running set, and historical timeout wording degrades cleanly', () => {
  // P1-03: Unaccepted in-flight send_message (status:'running', no dispatchAccepted) must NOT claim foreign node
  const pendingSendForeign = makeCollab({
    id: 'clb_unacc_send',
    action: 'send_message',
    status: 'running',
    targetHost: { hostId: 'host_linux', hostName: 'Linux Server', platform: 'linux' },
    targetSessionId: 'foreign_unaccepted',
  })
  const baseSess = {
    id: 'p_r3',
    title: 'Main',
    agentId: 'antigravity',
    modelId: 'gemini-4-neon',
    effort: null,
    permissionMode: 'full',
    createdAt: '2026-12-28T09:59:00.000Z',
    updatedAt: '2026-12-28T10:01:00.000Z',
    entries: [],
    collabs: [pendingSendForeign],
  }
  assert.equal(buildSessionWorkflowGraph(baseSess, [], ctx, true, false).workers.length, 0)
  assert.equal(extractRemoteLinkedSessions(baseSess, ctx).length, 0)
  const acceptedSend = { ...pendingSendForeign, dispatchAccepted: true }
  assert.equal(buildSessionWorkflowGraph({ ...baseSess, collabs: [acceptedSend] }, [], ctx, true, false).workers.length, 1)

  // P1-04: Child summary created at 10:00:00.500 mid-dispatch (start 10:00:00.000 -> finish 10:00:01.000 running)
  const midSummary = makeSummary({
    id: 'local_mid_child',
    parentSessionId: 'p_r3',
    createdAt: '2026-12-28T10:00:00.500Z',
    updatedAt: '2026-12-28T10:00:00.500Z',
  })
  const midDispatch = makeCollab({
    id: 'clb_mid_start',
    scope: 'agent',
    action: 'start_session',
    targetHost: null,
    targetSessionId: 'local_mid_child',
    status: 'done',
    targetStatus: 'running',
    dispatchAccepted: true,
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:00:01.000Z',
    durationMs: 1_000,
  })
  const midCtx = { ...ctx, localSessions: [midSummary], localRunningIds: new Set() }
  assert.equal(resolveCollabTarget(midDispatch, midCtx).liveRunning, true)
  const midGraph = buildSessionWorkflowGraph({ ...baseSess, collabs: [midDispatch] }, [midSummary], midCtx, false, false)
  assert.equal(midGraph.workers[0].status, 'running', 'response finishedAt freshness keeps local worker running')

  // P1-05A: Day-1 async dispatch + Day-2 in-flight poll (1st AND 2nd consecutive) uses Day-2 live poll startedAt (never 24h)
  const d1 = makeCollab({
    id: 'clb_r3_d1',
    action: 'start_session',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'running',
    dispatchAccepted: true,
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:00:01.000Z',
    durationMs: 1_000,
  })
  const d2DonePoll = makeCollab({
    id: 'clb_r3_d2_done',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'running',
    startedAt: '2026-12-29T10:00:00.000Z',
    finishedAt: '2026-12-29T10:00:01.000Z',
    durationMs: 1_000,
  })
  const d2LivePoll = makeCollab({
    id: 'clb_r3_d2',
    action: 'get_session',
    direction: 'inbound',
    status: 'running',
    targetSessionId: 'remote_sess_99',
    startedAt: '2026-12-29T10:00:10.000Z',
  })
  const d2Merged = mergeCollabTimeline([d1, d2LivePoll], ctx)
  assert.equal(d2Merged[0].startedAt, '2026-12-29T10:00:10.000Z')
  const d2ConsecutiveMerged = mergeCollabTimeline([d1, d2DonePoll, d2LivePoll], ctx)
  assert.equal(d2ConsecutiveMerged[0].startedAt, '2026-12-29T10:00:10.000Z', '2nd consecutive next-day live poll starts from its own startedAt')
  const d2Graph = buildSessionWorkflowGraph({ ...baseSess, collabs: [d1, d2DonePoll, d2LivePoll] }, [], ctx, true, false)
  assert.equal(d2Graph.workers[0].startedAt, '2026-12-29T10:00:10.000Z')

  // P1-02 (Round 5): When dispatch history was rotated out and child is recovered via remoteOrigin,
  // a live next-day get_session poll must time from poll.startedAt rather than child.createdAt (yesterday)
  const rotatedOwnedCtx = {
    ...ctx,
    peerSessionsByHost: {
      host_linux: [
        makeSummary({
          id: 'remote_sess_99',
          createdAt: '2026-12-28T10:00:00.000Z',
          updatedAt: '2026-12-28T10:01:00.000Z',
          remoteOrigin: { hostId: 'host_mac', hostName: 'MacBook Pro', sessionId: 'p_r3', collabId: 'clb_old' },
        }),
      ],
    },
  }
  const rotatedLiveMerged = mergeCollabTimeline([d2DonePoll, d2LivePoll], rotatedOwnedCtx)
  assert.equal(rotatedLiveMerged[0].startedAt, '2026-12-29T10:00:10.000Z')
  const rotatedLiveGraph = buildSessionWorkflowGraph(
    { ...baseSess, collabs: [d2DonePoll, d2LivePoll] },
    [],
    rotatedOwnedCtx,
    true,
    false,
  )
  assert.equal(rotatedLiveGraph.workers.length, 1)
  assert.equal(rotatedLiveGraph.workers[0].startedAt, '2026-12-29T10:00:10.000Z', 'rotated-history live poll does not fall back to child.createdAt')

  // P2-01 (Round 4): Local child stopped with fresher targetStatus:'idle' beats stale localRunningIds
  const staleLocalStopSummary = makeSummary({
    id: 'local_stop_child',
    parentSessionId: 'p_r3',
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:01:00.000Z',
  })
  const localStopCtx = {
    ...ctx,
    localSessions: [staleLocalStopSummary],
    localRunningIds: new Set(['local_stop_child']),
  }
  const localStartEv = makeCollab({
    id: 'clb_ls_start',
    scope: 'agent',
    action: 'start_session',
    targetHost: null,
    targetSessionId: 'local_stop_child',
    status: 'done',
    targetStatus: 'running',
    dispatchAccepted: true,
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:00:00.100Z',
  })
  const localStopEv = makeCollab({
    id: 'clb_ls_stop',
    scope: 'agent',
    action: 'stop_session',
    targetHost: null,
    targetSessionId: 'local_stop_child',
    status: 'done',
    targetStatus: 'idle',
    startedAt: '2026-12-28T10:02:00.000Z',
    finishedAt: '2026-12-28T10:02:00.100Z',
  })
  const localStopGraph = buildSessionWorkflowGraph(
    { ...baseSess, collabs: [localStartEv, localStopEv] },
    [staleLocalStopSummary],
    localStopCtx,
    false,
    false,
  )
  assert.equal(localStopGraph.workers[0].status, 'done', 'fresher local stop_session idle beats stale localRunningIds')

  // P1-05B: Overlapping concurrent polls (0..1s, 2..10s, 5..30s) span full 30s without early break
  const overlapStart = makeCollab({
    id: 'clb_ov_0',
    action: 'start_session',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'running',
    dispatchAccepted: true,
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:00:01.000Z',
    durationMs: 1_000,
  })
  const overlapA = makeCollab({
    id: 'clb_ov_a',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'running',
    startedAt: '2026-12-28T10:00:02.000Z',
    finishedAt: '2026-12-28T10:00:10.000Z',
    durationMs: 8_000,
  })
  const overlapB = makeCollab({
    id: 'clb_ov_b',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'idle',
    hasReply: true,
    startedAt: '2026-12-28T10:00:05.000Z',
    finishedAt: '2026-12-28T10:00:30.000Z',
    durationMs: 25_000,
  })
  const overlapMerged = mergeCollabTimeline([overlapStart, overlapA, overlapB], ctx)
  assert.equal(overlapMerged[0].totalDurationMs, 30_000, 'overlapping poll B extends interval union to 30s')

  // P2-03: Fresher stop_session returning targetStatus:'idle' overrides stale peerRunningIdsByHost
  const fresherStop = makeCollab({
    id: 'clb_stop_idle',
    action: 'stop_session',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'idle',
    startedAt: '2026-12-28T10:05:00.000Z',
    finishedAt: '2026-12-28T10:05:00.100Z',
    durationMs: 100,
  })
  // ctx.peerRunningIdsByHost still lists 'remote_sess_99' (stale), summary updatedAt is 10:01:00 < 10:05:00
  const stoppedStaleGraph = buildSessionWorkflowGraph({ ...baseSess, collabs: [overlapStart, fresherStop] }, [], ctx, false, false)
  const stoppedStaleLinked = extractRemoteLinkedSessions({ ...baseSess, collabs: [overlapStart, fresherStop] }, ctx)
  assert.equal(stoppedStaleGraph.workers[0].status, 'done', 'fresher stop idle beats stale running set')
  assert.equal(stoppedStaleLinked[0].running, false)

  // P2-04: Historical timeout wording when target is no longer running does not claim still running
  const histTimeout = makeCollab({
    id: 'clb_hist_to',
    action: 'get_session',
    direction: 'inbound',
    status: 'done',
    targetSessionId: 'remote_sess_99',
    targetStatus: 'idle',
    timedOut: true,
  })
  assert.doesNotMatch(formatCollabActionText(histTimeout, false), /仍在运行/)
  assert.match(formatCollabActionText(histTimeout, false), /当时等待结果超时/)

  // Round 6 P2-01: Top bar derives directly from workflowWorkers and renders explicit offline status (never green check)
  const subagentBarSrc = readFileSync(
    new URL('../src/features/sessions/subagents/SessionSubagentBar.tsx', import.meta.url),
    'utf8',
  )
  assert.match(subagentBarSrc, /for \(const w of workflowWorkers\)/, 'top bar builds directly from workflowWorkers')
  assert.match(subagentBarSrc, /const offline = !w\.online \|\| w\.status === 'offline'/, 'top bar tracks offline status explicitly')
  assert.match(subagentBarSrc, /counts\.offline > 0/, 'top summary renders offline count instead of falling through to done check')
  assert.match(subagentBarSrc, /item\.offline \?/, 'drawer rows render offline badge instead of green check')
})

test('same-agent sub-agent model badges, native built-in sub-agent telemetry, archive filtering, and management UI contracts', () => {
  // 1) formatModelShortName handles Antigravity / Claude / Codex / effort suffixes cleanly
  assert.equal(formatModelShortName('gemini-4-hydrogen', 'xhigh'), 'Gemini Hydrogen · XHigh')
  assert.equal(formatModelShortName('Gemini Hydrogen (XHigh)'), 'Gemini Hydrogen · XHigh')
  assert.equal(formatModelShortName('gemini-4-neon', 'high'), 'Gemini Neon · High')
  assert.equal(formatModelShortName('claude-opus-5-6', 'max'), 'Claude Opus 5.6 · Max')
  assert.equal(formatModelShortName('kimi-code/k3.1-pro', 'high'), 'k3.1-pro · High')
  assert.equal(formatModelShortName('inherit'), '')
  assert.equal(formatModelShortName('default'), '')

  // 2) Same-agent different-model managed sub-agent + native built-in sub-agent + archived sub-agent
  const parentSession = {
    id: 'parent_ag',
    title: '重构 16 页课件',
    agentId: 'antigravity',
    modelId: 'gemini-4-neon',
    effort: 'high',
    permissionMode: 'full',
    createdAt: '2026-12-29T10:00:00.000Z',
    updatedAt: '2026-12-29T10:05:00.000Z',
    entries: [],
    collabs: [
      {
        id: 'clb_managed_hy',
        scope: 'agent',
        action: 'start_session',
        direction: 'outbound',
        status: 'done',
        targetStatus: 'running',
        dispatchAccepted: true,
        sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
        sourceAgentId: 'antigravity',
        targetAgentId: 'antigravity',
        targetModelId: 'gemini-4-hydrogen',
        targetEffort: 'xhigh',
        targetSessionId: 'child_hy_1',
        targetTitle: '去 AI 味文案精修',
        role: '文案润色',
        startedAt: '2026-12-29T10:01:00.000Z',
        finishedAt: '2026-12-29T10:01:02.000Z',
        durationMs: 2_000,
      },
      {
        id: 'clb_native_img',
        scope: 'agent',
        action: 'start_session',
        direction: 'outbound',
        status: 'running',
        targetStatus: 'running',
        dispatchAccepted: true,
        native: true,
        toolEntryId: 'tool_native_img',
        sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
        sourceAgentId: 'antigravity',
        targetAgentId: 'antigravity',
        targetModelId: 'Gemini Hydrogen (XHigh)',
        targetSessionId: null,
        targetTitle: '生成板书配图',
        role: 'image-generator',
        startedAt: '2026-12-29T10:02:00.000Z',
      },
      {
        id: 'clb_native_done',
        scope: 'agent',
        action: 'start_session',
        direction: 'outbound',
        status: 'done',
        targetStatus: 'idle',
        dispatchAccepted: true,
        native: true,
        toolEntryId: 'tool_native_done',
        sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
        sourceAgentId: 'antigravity',
        targetAgentId: 'antigravity',
        targetSessionId: null,
        targetTitle: '内置只读检索',
        role: 'research',
        startedAt: '2026-12-29T10:00:10.000Z',
        finishedAt: '2026-12-29T10:00:15.000Z',
        durationMs: 5_000,
      },
      {
        id: 'clb_archived_child',
        scope: 'agent',
        action: 'start_session',
        direction: 'outbound',
        status: 'done',
        targetStatus: 'idle',
        dispatchAccepted: true,
        sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
        sourceAgentId: 'antigravity',
        targetAgentId: 'antigravity',
        targetSessionId: 'child_archived_1',
        targetTitle: '已归档旧子代理',
        role: '旧任务',
        startedAt: '2026-12-29T09:50:00.000Z',
        finishedAt: '2026-12-29T09:51:00.000Z',
        durationMs: 60_000,
      },
    ],
  }

  const localSummaries = [
    {
      id: 'child_hy_1',
      title: '去 AI 味文案精修',
      agentId: 'antigravity',
      modelId: 'gemini-4-hydrogen',
      effort: 'xhigh',
      permissionMode: 'full',
      parentSessionId: 'parent_ag',
      delegateRole: '文案润色',
      createdAt: '2026-12-29T10:01:00.000Z',
      updatedAt: '2026-12-29T10:01:01.000Z',
      entryCount: 2,
    },
    {
      id: 'child_archived_1',
      title: '已归档旧子代理',
      agentId: 'antigravity',
      modelId: 'gemini-4-carbon',
      effort: 'high',
      permissionMode: 'full',
      parentSessionId: 'parent_ag',
      delegateRole: '旧任务',
      archived: true,
      createdAt: '2026-12-29T09:50:00.000Z',
      updatedAt: '2026-12-29T09:51:00.000Z',
      entryCount: 4,
    },
  ]

  const ctx = {
    executionHostId: 'local',
    localHost: { hostId: 'local', name: 'HONESTTAI', platform: 'win32', headless: false },
    localSessions: localSummaries,
    localRunningIds: new Set(['child_hy_1']),
  }

  const graph = buildSessionWorkflowGraph(parentSession, localSummaries, ctx, true, false)
  assert.equal(graph.root.modelLabel, 'Gemini Neon · High', 'root displays model + effort')
  assert.equal(graph.workers.length, 3, 'archived child excluded; managed + 2 distinct native sub-agents kept')

  const managedWorker = graph.workers.find((w) => w.sessionId === 'child_hy_1')
  assert.ok(managedWorker)
  assert.equal(managedWorker.agentId, 'antigravity')
  assert.equal(managedWorker.modelLabel, 'Gemini Hydrogen · XHigh')
  assert.equal(managedWorker.canFollowUp, true)
  assert.equal(managedWorker.native, undefined)

  const nativeRunning = graph.workers.find((w) => w.key === 'native:clb_native_img')
  assert.ok(nativeRunning)
  assert.equal(nativeRunning.sessionId, null)
  assert.equal(nativeRunning.native, true)
  assert.equal(nativeRunning.canFollowUp, false)
  assert.equal(nativeRunning.toolEntryId, 'tool_native_img')
  assert.equal(nativeRunning.modelLabel, 'Gemini Hydrogen · XHigh')
  assert.equal(resolveWorkflowVisualStatus(nativeRunning), 'running', 'running native sub-agent renders live, never queued')

  const nativeDone = graph.workers.find((w) => w.key === 'native:clb_native_done')
  assert.ok(nativeDone)
  assert.equal(nativeDone.native, true)
  assert.equal(resolveWorkflowVisualStatus(nativeDone), 'done')

  assert.equal(formatCollabActionText(parentSession.collabs[1], false), '内置子代理执行中')
  assert.equal(formatCollabActionText(parentSession.collabs[2], false), '内置子代理已完成')

  // 3) UI management contracts: stay on parent after delegate, pane has + Delegate, inspector has Stop/Archive + native card
  const appSrc = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const paneSrc = readFileSync(new URL('../src/features/sessions/workflow/WorkflowCollabPane.tsx', import.meta.url), 'utf8')
  const inspectorSrc = readFileSync(new URL('../src/features/sessions/workflow/WorkflowNodeInspector.tsx', import.meta.url), 'utf8')
  const delegateHandler = appSrc.slice(appSrc.indexOf('const handleDelegateSubAgent'), appSrc.indexOf('const handleArchiveWorkflowNode'))
  assert.doesNotMatch(delegateHandler, /setActiveSession\(firstCreated\)/, 'manual delegation stays on parent session to show live topology')
  assert.match(delegateHandler, /failedCount/, 'multi-copy delegation tracks partial failures without losing created sessions')
  assert.match(paneSrc, /onDelegateSubAgent &&/, 'topology pane exposes quick Delegate trigger')
  assert.match(inspectorSrc, /handleArchive/, 'inspector exposes Archive management action')
  assert.match(inspectorSrc, /node\.native \?/, 'inspector renders dedicated read-only native sub-agent card')
  assert.doesNotMatch(inspectorSrc, /nativeToolEntry\.output/, 'native inspector never renders raw unsanitized tool output')
  assert.match(inspectorSrc, /node\.canStop/, 'inspector gates stop action on explicit canStop capability')
  assert.match(inspectorSrc, /node\.canArchive/, 'inspector gates archive action on explicit canArchive capability')

  const sessionViewSrc = readFileSync(new URL('../src/views/SessionView.tsx', import.meta.url), 'utf8')
  assert.match(sessionViewSrc, /switchDelegationSession/, 'delegation invalidates prior visits on session switch')
  assert.match(sessionViewSrc, /beginDelegationRequest/, 'delegation tags requests with visitEpoch + reqId')
  assert.match(sessionViewSrc, /cancelPendingWorkflowSelection/, 'explicit user close/select cancels pending selection')
  assert.match(sessionViewSrc, /handleCollabCardJump[\s\S]*?handleUserSelectWorkflowNode\(matched\.key\)/, 'collab card jump cancels pending selection too')

  const relayCardSrc = readFileSync(new URL('../src/components/CollabRelayCard.tsx', import.meta.url), 'utf8')
  assert.match(relayCardSrc, /!collab\.native && collab\.targets && collab\.targets\.length > 0/, 'native collab cards never render clickable multi-target chips')

  // 3b) R2-P1-03 & R2-P2-04: Executable A -> B -> A delayed-return & user-intent cancellation checks
  const guard = createDelegationGuard('local:sess_A')
  const tokA1 = beginDelegationRequest(guard)
  assert.equal(isDelegationRequestCurrent(guard, tokA1), true)
  // User switches A -> B -> A while tokA1 is still in flight and types a new draft
  assert.equal(switchDelegationSession(guard, 'local:sess_B'), true)
  assert.equal(isDelegationRequestCurrent(guard, tokA1), false, 'A -> B invalidates tokA1')
  assert.equal(switchDelegationSession(guard, 'local:sess_A'), true)
  assert.equal(isDelegationRequestCurrent(guard, tokA1), false, 'A -> B -> A keeps tokA1 invalidated via visitEpoch')
  // New request in second visit to A succeeds and sets pending selection
  const tokA2 = beginDelegationRequest(guard)
  assert.equal(isDelegationRequestCurrent(guard, tokA2), true)
  setPendingWorkflowSelection(guard, 'local:child_new', 1_000)
  assert.deepEqual(consumePendingWorkflowSelection(guard, ['local:child_old'], 2_000), { matchedKey: null, stillWaiting: true })
  // User explicitly closes pane or picks another node -> pending selection cancelled, late arrival will NOT hijack
  cancelPendingWorkflowSelection(guard)
  assert.deepEqual(consumePendingWorkflowSelection(guard, ['local:child_old', 'local:child_new'], 2_500), { matchedKey: null, stillWaiting: false })
  // Pending selection expires cleanly after TTL
  setPendingWorkflowSelection(guard, 'local:child_never', 10_000)
  assert.deepEqual(consumePendingWorkflowSelection(guard, [], 30_000), { matchedKey: null, stillWaiting: false })

  // 3c) R2-P2-01 & R2-P2-02: Native timeline drops targets; explicit targetEffort:null is preserved on same-model update
  const forgedNativeWithTargets = {
    id: 'clb_native_targets',
    scope: 'agent',
    action: 'start_session',
    direction: 'outbound',
    status: 'done',
    native: true,
    sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
    targetAgentId: 'antigravity',
    targetSessionId: null,
    targets: [{ sessionId: 'evil_sess', title: 'Hijack' }],
    startedAt: '2026-12-29T10:00:00.000Z',
  }
  const mergedNativeTargets = mergeCollabTimeline([forgedNativeWithTargets], ctx)
  assert.equal(mergedNativeTargets[0].collab.targets, undefined, 'mergeCollabTimeline strips targets from native records')

  const sameModelClearEffort = mergeCollabTimeline(
    [
      {
        id: 'clb_sm_1',
        scope: 'agent',
        action: 'start_session',
        direction: 'outbound',
        status: 'done',
        targetStatus: 'idle',
        dispatchAccepted: true,
        sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
        targetAgentId: 'antigravity',
        targetModelId: 'gemini-4-hydrogen',
        targetEffort: 'xhigh',
        targetSessionId: 'child_sm_1',
        startedAt: '2026-12-29T10:00:00.000Z',
        finishedAt: '2026-12-29T10:00:05.000Z',
      },
      {
        id: 'clb_sm_2',
        scope: 'agent',
        action: 'send_message',
        direction: 'outbound',
        status: 'done',
        targetStatus: 'idle',
        dispatchAccepted: true,
        sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
        targetAgentId: 'antigravity',
        targetModelId: 'gemini-4-hydrogen',
        targetEffort: null,
        targetSessionId: 'child_sm_1',
        startedAt: '2026-12-29T10:01:00.000Z',
        finishedAt: '2026-12-29T10:01:05.000Z',
      },
    ],
    ctx,
  )
  assert.equal(sameModelClearEffort[0].collab.targetEffort, null, 'explicit null effort clears prior effort on same model')

  // 4) P1-03: Native collab records NEVER resolve sessionId or clickable jump (even forged or remoteOrigin-matching)
  const forgedNative = {
    id: 'clb_forged_native',
    scope: 'device',
    action: 'start_session',
    direction: 'outbound',
    status: 'done',
    native: true,
    sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
    targetHost: { hostId: 'peer_mac', hostName: 'Mac', platform: 'darwin' },
    targetAgentId: 'antigravity',
    targetSessionId: 'forged_sess_99',
    role: 'research',
    startedAt: '2026-12-29T10:00:00.000Z',
  }
  const peerCtx = {
    executionHostId: 'local',
    localHost: { hostId: 'local', name: 'HONESTTAI', platform: 'win32', headless: false },
    remotePeers: [makePeer('peer_mac', 'Mac', 'dev_mac')],
    peerSessionsByHost: {
      peer_mac: [
        {
          id: 'real_mac_sess',
          title: 'Mac Real',
          agentId: 'codex',
          modelId: 'gpt-6.3-astra',
          effort: null,
          permissionMode: 'full',
          createdAt: '2026-12-29T10:00:00.000Z',
          updatedAt: '2026-12-29T10:00:01.000Z',
          entryCount: 1,
          remoteOrigin: { hostId: 'local', hostName: 'HONESTTAI', sessionId: 'parent_ag', collabId: 'clb_forged_native' },
        },
      ],
    },
  }
  const forgedRes = resolveCollabTarget(forgedNative, peerCtx)
  assert.equal(forgedRes.sessionId, null, 'native record never exposes forged targetSessionId')
  assert.equal(forgedRes.jump, null, 'native record never creates a clickable session jump')
  const remoteOriginNative = { ...forgedNative, targetSessionId: null }
  const roRes = resolveCollabTarget(remoteOriginNative, peerCtx)
  assert.equal(roRes.sessionId, null, 'native record never reverse-matches remoteOrigin.collabId')
  assert.equal(roRes.jump, null, 'native record never emits remote jump')

  // 5) P1-06: Archived child with stale historical targetStatus:'running' stays excluded & non-running
  const archivedWithStaleRunning = {
    ...parentSession,
    collabs: [
      {
        id: 'clb_stale_archived',
        scope: 'agent',
        action: 'start_session',
        direction: 'outbound',
        status: 'done',
        targetStatus: 'running',
        dispatchAccepted: true,
        sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
        sourceAgentId: 'antigravity',
        targetAgentId: 'antigravity',
        targetSessionId: 'child_archived_1',
        targetTitle: '已归档旧子代理',
        role: '旧任务',
        startedAt: '2026-12-29T10:10:00.000Z',
        finishedAt: '2026-12-29T10:10:01.000Z',
      },
    ],
  }
  const staleRes = resolveCollabTarget(archivedWithStaleRunning.collabs[0], ctx)
  assert.equal(staleRes.liveRunning, false, 'archived session is not resurrected by stale targetStatus:running')
  const staleGraph = buildSessionWorkflowGraph(archivedWithStaleRunning, [localSummaries[1]], ctx, false, false)
  assert.equal(staleGraph.workers.length, 0, 'archived child with stale targetStatus:running stays out of active topology')

  // 6) P2-02: Model switch from effort-enabled model to effort-less model never inherits stale effort
  const switchEvents = [
    {
      id: 'clb_sw_1',
      scope: 'agent',
      action: 'start_session',
      direction: 'outbound',
      status: 'done',
      targetStatus: 'idle',
      dispatchAccepted: true,
      sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
      targetAgentId: 'antigravity',
      targetModelId: 'gemini-4-hydrogen',
      targetEffort: 'xhigh',
      targetSessionId: 'child_sw_1',
      startedAt: '2026-12-29T10:00:00.000Z',
      finishedAt: '2026-12-29T10:00:10.000Z',
    },
    {
      id: 'clb_sw_2',
      scope: 'agent',
      action: 'send_message',
      direction: 'outbound',
      status: 'done',
      targetStatus: 'idle',
      dispatchAccepted: true,
      sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
      targetAgentId: 'codex',
      targetModelId: 'gpt-6.3-astra',
      targetSessionId: 'child_sw_1',
      startedAt: '2026-12-29T10:01:00.000Z',
      finishedAt: '2026-12-29T10:01:10.000Z',
    },
  ]
  const mergedSwitch = mergeCollabTimeline(switchEvents, ctx)
  assert.equal(mergedSwitch[0].collab.targetModelId, 'gpt-6.3-astra')
  assert.equal(mergedSwitch[0].collab.targetEffort, undefined, 'effort is not inherited across model switch')
  const switchSummary = {
    id: 'child_sw_1',
    title: '模型切换子节点',
    agentId: 'codex',
    modelId: 'gpt-6.3-astra',
    effort: null,
    permissionMode: 'full',
    parentSessionId: 'parent_ag',
    createdAt: '2026-12-29T10:00:00.000Z',
    updatedAt: '2026-12-29T10:01:10.000Z',
    entryCount: 4,
  }
  const switchGraph = buildSessionWorkflowGraph(
    { ...parentSession, collabs: switchEvents },
    [switchSummary],
    { ...ctx, localSessions: [switchSummary] },
    false,
    false,
  )
  assert.equal(switchGraph.workers[0].effort, null)
  assert.equal(switchGraph.workers[0].modelLabel, 'gpt-6.3-astra', 'no stale XHigh appended to effort-less model')

  // 7) P2-04 & P2-05: Foreign contacted session cannot be archived; readonly remote peer cannot stop/archive
  const foreignSummary = {
    id: 'foreign_sess_1',
    title: '其他父会话的子节点',
    agentId: 'codex',
    modelId: 'gpt-6.3-astra',
    effort: null,
    permissionMode: 'full',
    parentSessionId: 'some_other_parent',
    createdAt: '2026-12-29T09:00:00.000Z',
    updatedAt: '2026-12-29T10:00:00.000Z',
    entryCount: 2,
  }
  const foreignGraph = buildSessionWorkflowGraph(
    {
      ...parentSession,
      collabs: [
        {
          id: 'clb_foreign_msg',
          scope: 'agent',
          action: 'send_message',
          direction: 'outbound',
          status: 'done',
          targetStatus: 'idle',
          dispatchAccepted: true,
          sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
          targetAgentId: 'codex',
          targetSessionId: 'foreign_sess_1',
          startedAt: '2026-12-29T10:00:00.000Z',
          finishedAt: '2026-12-29T10:00:05.000Z',
        },
      ],
    },
    [],
    { ...ctx, localSessions: [foreignSummary] },
    false,
    false,
  )
  assert.equal(foreignGraph.workers[0].owned, false)
  assert.equal(foreignGraph.workers[0].canFollowUp, true)
  assert.equal(foreignGraph.workers[0].canArchive, false, 'foreign contacted session cannot be archived as owned child')

  const roPeer = { ...makePeer('peer_ro', 'ReadonlyMac', 'dev_ro'), grant: 'readonly' }
  const roGraph = buildSessionWorkflowGraph(
    {
      ...parentSession,
      collabs: [
        {
          id: 'clb_ro_start',
          scope: 'device',
          action: 'start_session',
          direction: 'outbound',
          status: 'done',
          targetStatus: 'running',
          dispatchAccepted: true,
          sourceHost: { hostId: 'local', hostName: 'HONESTTAI', platform: 'win32' },
          targetHost: { hostId: 'peer_ro', hostName: 'ReadonlyMac', platform: 'darwin' },
          targetAgentId: 'codex',
          targetSessionId: 'ro_child_1',
          startedAt: '2026-12-29T10:00:00.000Z',
          finishedAt: '2026-12-29T10:00:01.000Z',
        },
      ],
    },
    [],
    { ...ctx, remotePeers: [roPeer], peerSessionsByHost: { peer_ro: [] }, peerRunningIdsByHost: { peer_ro: ['ro_child_1'] } },
    false,
    false,
  )
  assert.equal(roGraph.workers[0].canFollowUp, false)
  assert.equal(roGraph.workers[0].canStop, false, 'readonly remote peer disables stop action')
  assert.equal(roGraph.workers[0].canArchive, false, 'readonly remote peer disables archive action')
})

test('workflow-model groups workers by host with urgency ranking, honest convergence, and per-host folding', () => {
  const makeNode = (overrides) => ({
    key: overrides.key,
    kind: 'worker',
    scope: overrides.scope ?? 'device',
    hostId: overrides.hostId ?? 'host_win',
    hostName: overrides.hostName ?? 'HONESTTAI',
    platform: overrides.platform ?? 'win32',
    transportLabel: overrides.transportLabel ?? 'LAN 4ms',
    sessionId: overrides.sessionId ?? overrides.key,
    agentId: overrides.agentId ?? 'antigravity',
    agentLabel: overrides.agentLabel ?? 'Antigravity',
    title: overrides.title ?? overrides.key,
    role: overrides.role ?? overrides.key,
    status: overrides.status ?? 'done',
    online: overrides.online ?? true,
    owned: true,
    canFollowUp: true,
    canStop: true,
    canArchive: true,
  })

  // 1) Small single-host (<=4) triggers lightweight direct topology
  const smallLocal = [
    makeNode({ key: 'local:1', scope: 'local', hostId: 'local', hostName: 'MacBook Pro', status: 'done' }),
    makeNode({ key: 'local:2', scope: 'local', hostId: 'local', hostName: 'MacBook Pro', status: 'running' }),
    makeNode({ key: 'local:3', scope: 'local', hostId: 'local', hostName: 'MacBook Pro', status: 'done' }),
  ]
  const smallGroups = groupWorkflowWorkersByHost(smallLocal)
  assert.equal(smallGroups.length, 1)
  assert.equal(shouldUseDirectTopology(smallGroups, smallLocal), true)
  assert.equal(smallGroups[0].aggregateStatus, 'running')
  assert.equal(smallGroups[0].converged, false)

  // 2) Screenshot-scale multi-device 12-node topology (2 local done + 10 remote: 2 running, 8 done)
  const mixed12 = [
    makeNode({ key: 'local:d1', scope: 'local', hostId: 'local', hostName: 'MacBook Pro', status: 'done' }),
    makeNode({ key: 'local:d2', scope: 'local', hostId: 'local', hostName: 'MacBook Pro', status: 'done' }),
    makeNode({ key: 'win:r1', scope: 'device', hostId: 'host_win', hostName: 'HONESTTAI', status: 'running' }),
    makeNode({ key: 'win:r2', scope: 'device', hostId: 'host_win', hostName: 'HONESTTAI', status: 'running' }),
    ...Array.from({ length: 8 }, (_, i) =>
      makeNode({ key: `win:d${i + 1}`, scope: 'device', hostId: 'host_win', hostName: 'HONESTTAI', status: 'done' }),
    ),
  ]
  const grouped = groupWorkflowWorkersByHost(mixed12)
  assert.equal(grouped.length, 2)
  assert.equal(shouldUseDirectTopology(grouped, mixed12), false)
  // Running remote host lifts ahead of fully converged local sub-agent group
  assert.equal(grouped[0].id, 'device:host_win')
  assert.equal(grouped[0].runningCount, 2)
  assert.equal(grouped[0].doneCount, 8)
  assert.equal(grouped[0].aggregateStatus, 'running')
  assert.equal(grouped[0].converged, false)
  assert.equal(grouped[1].id, 'local:local')
  assert.equal(grouped[1].doneCount, 2)
  assert.equal(grouped[1].aggregateStatus, 'done')
  assert.equal(grouped[1].converged, true)

  // 3) Per-host folding keeps completed-only hosts visible, preserves selected done node, and honors expandedHostIds
  const folded = partitionHostGroupWorkers(mixed12, {
    collapseDone: true,
    selectedKey: 'win:d5',
  })
  assert.equal(folded.length, 2)
  assert.deepEqual(
    folded[0].visible.map((w) => w.key),
    ['win:r1', 'win:r2', 'win:d5'],
    'folded remote host preserves active nodes plus selected done node',
  )
  assert.equal(folded[0].foldedDone.length, 7)
  assert.equal(folded[1].visible.length, 2, 'completed-only host group stays visible without vanishing')
  assert.equal(folded[1].foldedDone.length, 0)

  const expanded = partitionHostGroupWorkers(mixed12, {
    collapseDone: true,
    selectedKey: 'win:d5',
    expandedHostIds: new Set(['device:host_win']),
  })
  assert.equal(expanded[0].visible.length, 10)
  assert.equal(expanded[0].foldedDone.length, 0)

  // 4) Canvas source contract: no hardcoded 4-branch cap or stretched preserveAspectRatio="none"
  const canvasSrc = readFileSync(new URL('../src/features/sessions/workflow/WorkflowGraphCanvas.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(canvasSrc, /preserveAspectRatio="none"/, 'topology SVG uses 1:1 pixel viewBox without stretching')
  assert.doesNotMatch(canvasSrc, /Math\.min\(branches\.length,\s*4\)/, 'topology removes legacy 4-branch hardcoded cap')
  assert.match(canvasSrc, /ks-wf-sq-spinner/, 'topology preserves MiniSquareSpinner loading indicator')
  assert.match(canvasSrc, /partitionHostGroupWorkers/, 'topology renders host-grouped partitions')
})
