import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildLiveTopologySnapshot, computeRelatedNodeKeys, isHiddenMonitorSession,
  selectAutoSplitCandidates, toWorkflowInspectorNode,
} from '../src/features/sessions/split/live-topology-model.ts'
import {
  CARD_GAP, CARD_H, CARD_W, COLUMN_GAP, DEVICE_GAP_X, DEVICE_GAP_Y, FLAT_COL_GAP, HEADER_H, PAD_X, PAD_Y, WAITING_CARD_H,
  layoutLiveTopology, resolveTopologyGeometry, computeTopologyEdges, computeFitViewport,
} from '../src/features/sessions/split/live-topology-layout.ts'
import { buildSessionWorkflowGraph } from '../src/features/sessions/workflow/workflow-model.ts'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createSplitSlots, reduceSplitSlots, selectSplitSyncCandidates, useSplitMonitor } from '../src/app/useSplitMonitor.ts'

function session(id, minute = 0, extra = {}) {
  const time = new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
  return {
    id, title: id, agentId: 'codex', modelId: 'gpt', effort: null, permissionMode: 'full',
    entryCount: 1, createdAt: time, updatedAt: time, ...extra,
  }
}

function peer(hostId, extra = {}) {
  return {
    hostId, name: hostId, deviceId: `alias-${hostId}`, platform: 'linux', headless: true,
    online: true, transport: 'lan', latencyMs: 12, grant: 'full', ...extra,
  }
}

function snapshot(extra = {}) {
  return buildLiveTopologySnapshot({
    localHost: { hostId: 'desktop', name: 'My PC', platform: 'win32' },
    localSessions: [], localRunningIds: new Set(), localAgents: [], remotePeers: [],
    peerSessionsByHost: {}, peerRunningIdsByHost: {}, peerAgentsByHost: {},
    scope: 'live', deviceFilter: 'all', agentFilter: 'all', isEn: true, ...extra,
  })
}

const keys = s => s.nodes.map(n => n.key)
const candidate = (sessionId, hostId = 'local') => ({ hostId, sessionId })
const slotIds = state => state.slots.map(slot => slot.sessionId)

test('live scope hides archived, bot, identity, offline and revoked sessions even when running', () => {
  const hidden = [session('archived', 1, { archived: true }), session('bot'), session('origin', 0, { origin: 'bot' }),
    session('a', 1, { title: '  [个人 Agent 身份] old' }), session('b', 2, { title: '[数字员工身份] test' })]
  const botSessionIds = new Set(['bot'])
  for (const s of hidden) assert.ok(isHiddenMonitorSession(s, botSessionIds))
  const s = snapshot({
    localSessions: [...hidden, session('idle', 8), session('failed', 7, { failed: true }), session('busy'),
      session('pending', 2, { pendingCount: 1, questionCount: 2 }), session('question', 1, { questionCount: 1 })],
    localRunningIds: new Set([...hidden.map(h => h.id), 'busy', 'pending', 'not-listed']), botSessionIds,
    remotePeers: [peer('off', { online: false }), peer('revoked', { revoked: true }), peer('online')],
    peerSessionsByHost: { off: [session('x')], revoked: [session('x')], online: [session('bot'), hidden[3]] },
    peerRunningIdsByHost: { off: ['x'], revoked: ['x'], online: ['bot', 'a'] },
  })
  assert.deepEqual(keys(s), ['local:pending', 'local:question', 'local:busy', 'online:bot'])
  assert.equal(s.nodes[0].waitingCount, 2)
  assert.equal(s.nodes[0].running, true)
  assert.deepEqual([s.runningCount, s.waitingCount, s.activeDeviceCount, s.liveTotalBeforeFilters], [2, 2, 2, 4])
  assert.equal(s.fallbackToRecent, false)
})

test('questions already included in pendingCount count only once, even with partial summaries', () => {
  for (const [fields, expected] of [
    [{ pendingCount: 1, questionCount: 1 }, 1],
    [{ pendingCount: 2, questionCount: 1 }, 2],
    [{ questionCount: 1 }, 1],
  ]) {
    const s = snapshot({ localSessions: [session('waiting', 0, fields)] })
    assert.equal(s.nodes[0].waitingCount, expected)
    assert.equal(s.waitingCount, 1, 'the summary counts waiting sessions')
  }
})

test('no live sessions falls back globally, with a bounded extra generation of parents', () => {
  const input = {
    localSessions: [session('grand'), session('parent', 1, { parentSessionId: 'grand' }),
      session('child', 9, { parentSessionId: 'parent' }), session('old', 7), session('hidden', 11, { archived: true })],
    remotePeers: [peer('r')], peerSessionsByHost: { r: [session('new', 10)] }, recentLimit: 2,
  }
  const s = snapshot(input)
  assert.equal(s.fallbackToRecent, true)
  assert.equal(s.liveTotalBeforeFilters, 0)
  assert.deepEqual(keys(s), ['local:child', 'local:parent', 'r:new'])
  assert.equal(s.nodes[0].parentKey, 'local:parent')
  assert.deepEqual(keys(snapshot({ ...input, recentLimit: 0 })), [])
  assert.equal(snapshot({ localSessions: Array.from({ length: 12 }, (_, i) => session(String(i), i)) }).nodes.length, 8)
  const recent = snapshot({ ...input, scope: 'recent', localRunningIds: new Set(['old']) })
  assert.equal(recent.fallbackToRecent, false)
  assert.deepEqual(keys(recent), ['local:old', 'local:child', 'local:parent', 'r:new'])
})

function chain(extra = {}) {
  return snapshot({
    localSessions: [session('root'), session('sub', 3, { parentSessionId: 'root', delegateRole: 'Review',
      activeCollab: { targetHostId: 'alias-r', targetSessionId: 'job', scope: 'device' } })],
    remotePeers: [peer('r', { grant: 'readonly', system: { cpuPercent: 32 } })],
    peerSessionsByHost: { r: [session('job', 4, { agentId: 'gemini', modelId: 'gemini-4-neon', effort: 'high',
      remoteOrigin: { hostId: 'desktop', sessionId: 'sub' }, activeCollab: { targetSessionId: 'sub', targetHostId: 'desktop' } })] },
    peerRunningIdsByHost: { r: ['job'] }, peerAgentsByHost: { r: [{ id: 'gemini', name: 'Neon' }] }, ...extra,
  })
}

test('live ancestry follows local and cross-device parents, with no duplicate or reverse collaboration links', () => {
  const s = chain()
  assert.deepEqual(keys(s), ['local:sub', 'local:root', 'r:job'])
  assert.deepEqual(s.nodes.map(n => n.contextParent), [true, true, false])
  assert.deepEqual(s.nodes.map(n => n.parentKey), ['local:root', null, 'local:sub'])
  assert.deepEqual(s.edges.map(e => [e.id, e.kind, e.status]).sort(), [
    ['local:root->local:sub', 'local_delegate', 'done'], ['local:sub->r:job', 'cross_device', 'running'],
  ])
  assert.ok(s.devices[0].hasLocalHierarchy)
  assert.equal(s.devices[1].hasLocalHierarchy, false)
  assert.equal(s.devices[1].cpuPercent, 32)
  assert.equal(s.nodes[2].agentLabel, 'Neon')
  assert.equal(s.nodes[2].modelLabel, 'Gemini Neon · High')
  assert.equal(s.nodes[0].roleLabel, 'Review')
  assert.equal(s.activeDeviceCount, 1)
})

test('live local child keeps four ancestors at most, and parent lookup resolves peer device aliases', () => {
  const localSessions = Array.from({ length: 6 }, (_, i) => session(`${i}`, i, { parentSessionId: `${i + 1}` }))
  const s = snapshot({ localSessions, localRunningIds: new Set(['0']) })
  assert.deepEqual(keys(s), ['local:0', 'local:4', 'local:3', 'local:2', 'local:1'])
  assert.equal(s.nodes[1].parentKey, null)
  assert.equal(s.edges.length, 4)
  const cross = snapshot({ localSessions: [session('x', 0, { remoteOrigin: { hostId: 'alias-r', sessionId: 'x' } })],
    localRunningIds: new Set(['x']), remotePeers: [peer('r')], peerSessionsByHost: { r: [session('x')] } })
  assert.equal(cross.nodes[0].parentKey, 'r:x')
  assert.equal(cross.nodes[1].contextParent, true)
})

test('filter choices and fallback use the unfiltered scope, while dangling edges and parent keys disappear', () => {
  const s = chain({ agentFilter: 'gemini' })
  assert.deepEqual(keys(s), ['r:job'])
  assert.deepEqual(s.edges, [])
  assert.equal(s.nodes[0].parentKey, null)
  assert.deepEqual(s.availableAgents.map(a => [a.agentId, a.count]).sort(), [['codex', 2], ['gemini', 1]])
  assert.deepEqual(s.availableDevices.map(d => [d.hostId, d.count]).sort(), [['local', 2], ['r', 1]])
  const none = chain({ deviceFilter: 'local', agentFilter: 'gemini' })
  assert.deepEqual(none.devices, [])
  assert.equal(none.liveTotalBeforeFilters, 1)
  assert.equal(none.fallbackToRecent, false)
})

test('active collaboration resolves visible targets without assigning ownership', () => {
  const s = snapshot({ localSessions: [session('a', 1, { activeCollab: { targetSessionId: 'b', scope: 'local' } }),
    session('b', 3, { activeCollab: { targetHostId: 'alias-r', targetSessionId: 'x', scope: 'device' } })],
    remotePeers: [peer('r')], peerSessionsByHost: { r: [session('x')] } })
  assert.deepEqual(s.edges.map(e => e.id).sort(), ['local:a->local:b', 'local:b->r:x'])
  assert.ok(s.nodes.every(n => n.parentKey === null))
})

test('lineage follows ancestors and descendants, terminates on cycles and skips unrelated branches', () => {
  const { nodes, edges } = chain()
  assert.equal(computeRelatedNodeKeys(null, nodes, edges), null)
  const extended = [...nodes, { key: 'sibling' }, { key: 'unrelated' }]
  const links = [...edges, { fromKey: 'local:root', toKey: 'sibling' }, { fromKey: 'local:sub', toKey: 'gone' }]
  assert.deepEqual(computeRelatedNodeKeys('local:sub', extended, links), new Set(nodes.map(n => n.key)))
  assert.equal(computeRelatedNodeKeys('r:job', nodes, [...edges, { fromKey: 'r:job', toKey: 'local:root' }]).size, 3)
})

test('automatic split ranks globally, ties by update time, and fills with context only last', () => {
  const s = snapshot({ scope: 'recent', recentLimit: 2, localRunningIds: new Set(['busy', 'new']),
    localSessions: [session('parent', 0, { failed: true }), session('busy', 1, { parentSessionId: 'parent' }),
      session('new', 5), session('error', 8, { failed: true }), session('done', 10)],
    remotePeers: [peer('r')], peerSessionsByHost: { r: [session('wait', 0, { pendingCount: 1 })] } })
  const before = keys(s)
  assert.deepEqual(selectAutoSplitCandidates(s), [candidate('wait', 'r'), candidate('new'), candidate('busy'), candidate('error')])
  assert.deepEqual(selectAutoSplitCandidates(s, 6).slice(-2), [candidate('done'), candidate('parent')])
  assert.deepEqual(selectAutoSplitCandidates(s, 0), [])
  assert.deepEqual(keys(s), before)
})

test('inspector uses real session ids, online follow-up and grant-aware stop, never archive', () => {
  const [sub, , job] = chain().nodes
  const worker = toWorkflowInspectorNode(job, true)
  assert.equal(worker.scope, 'device')
  assert.equal(worker.sessionId, 'job')
  assert.equal(worker.status, 'running')
  assert.equal(worker.startedAt, job.updatedAt)
  assert.equal(worker.role, null)
  assert.deepEqual([worker.canFollowUp, worker.canStop, worker.canArchive, worker.owned, worker.native], [true, false, false, false, false])
  const local = toWorkflowInspectorNode(sub, false)
  assert.deepEqual([local.scope, local.role, local.canStop], ['local', 'Review', true])
  const offline = toWorkflowInspectorNode({ ...sub, online: false }, false)
  assert.ok(!offline.canFollowUp && !offline.canStop)
})

test('monitor inspector allows approvals only on an online local or write-enabled host', () => {
  const [local, , remote] = chain().nodes
  assert.equal(toWorkflowInspectorNode(local, true).canApprove, true)
  assert.equal(toWorkflowInspectorNode(remote, true).canApprove, false)
  for (const grant of ['confirm_writes', 'full']) {
    assert.equal(toWorkflowInspectorNode({ ...remote, grant }, true).canApprove, true)
    assert.equal(toWorkflowInspectorNode({ ...remote, grant, online: false }, true).canApprove, false)
  }
  assert.equal(toWorkflowInspectorNode({ ...local, online: false }, true).canApprove, false)
})

test('workflow root, local children and remote sessions expose explicit approval permissions', () => {
  const remotePeers = [peer('ro', { grant: 'readonly' }), peer('confirm', { grant: 'confirm_writes' }),
    peer('full'), peer('off', { online: false })]
  const peerSessionsByHost = Object.fromEntries(remotePeers.map(({ hostId }) => [hostId, [
    session('job', 0, { remoteOrigin: { hostId: 'desktop', sessionId: 'root' } }),
  ]]))
  const graph = buildSessionWorkflowGraph(session('root'), [session('child', 1, { parentSessionId: 'root' })], {
    executionHostId: 'local', localHost: { hostId: 'desktop' }, remotePeers, peerSessionsByHost,
  }, true, true)
  assert.equal(graph.root.canApprove, true)
  assert.deepEqual(Object.fromEntries(graph.workers.map(n => [n.hostId, n.canApprove])), {
    local: true, ro: false, confirm: true, full: true, off: false,
  })
})

function checkDisjoint(rects) {
  for (const [i, a] of rects.entries()) {
    for (const b of rects.slice(i + 1)) {
      assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y)
    }
  }
}

function checkWrapped(geometry) {
  const world = geometry.worldBounds
  for (const frame of geometry.devices) {
    assert.ok(world.x < frame.x && world.y < frame.y)
    assert.ok(world.x + world.width > frame.x + frame.width && world.y + world.height > frame.y + frame.height)
    const { nodes } = frame
    assert.equal(frame.x, Math.min(...nodes.map(n => n.x)) - 14)
    assert.equal(frame.y, Math.min(...nodes.map(n => n.y)) - 44 - 14)
    assert.equal(frame.x + frame.width, Math.max(...nodes.map(n => n.x + n.width)) + 14)
    assert.equal(frame.y + frame.height, Math.max(...nodes.map(n => n.y + n.height)) + 14)
  }
}

test('deterministic layout stacks variable heights in three depth columns and a disjoint remote grid', () => {
  const ids = ['z', 'b', 'c', 'a', 'd']
  const s = snapshot({ scope: 'recent', recentLimit: 30,
    localSessions: [session('root'), session('one', 1, { parentSessionId: 'root' }),
      session('two', 2, { parentSessionId: 'one', pendingCount: 1 }), session('three', 3, { parentSessionId: 'two' })],
    remotePeers: ids.map(id => peer(id)), peerRunningIdsByHost: { z: ['1'], c: ['1', '2'] },
    peerSessionsByHost: Object.fromEntries(ids.map(id => [id, [session('1', 1, { questionCount: Number(id === 'b') }),
      session('2', 2, { parentSessionId: id === 'a' ? '1' : null })]])),
  })
  assert.deepEqual(s.devices.map(d => d.hostId), ['local', 'b', 'c', 'z', 'a', 'd'])
  const base = layoutLiveTopology(s)
  assert.deepEqual(base, layoutLiveTopology(s))
  const g = resolveTopologyGeometry(base, {}, {})
  checkDisjoint(g.devices)
  checkDisjoint(g.nodes)
  checkWrapped(g)
  assert.equal(g.devices[1].x, g.devices[0].width + DEVICE_GAP_X)
  const node = id => g.nodeByKey.get(`local:${id}`)
  assert.equal(node('root').width, CARD_W)
  assert.equal(node('one').x - node('root').x, CARD_W + COLUMN_GAP)
  assert.equal(node('two').x - node('one').x, CARD_W + COLUMN_GAP)
  assert.equal(node('three').x, node('two').x)
  assert.equal(node('three').y - node('two').y, WAITING_CARD_H + CARD_GAP)
  assert.equal(node('three').height, CARD_H)
})

test('up to three remote frames stack cleanly, including when there is no local frame', () => {
  const s = snapshot({ remotePeers: [peer('a'), peer('b'), peer('c')],
    peerSessionsByHost: { a: [session('1')], b: [session('2')], c: [session('3')] } })
  const g = resolveTopologyGeometry(layoutLiveTopology(s), {}, {})
  assert.deepEqual(g.devices.map(d => d.x), [0, 0, 0])
  assert.equal(g.devices[1].y, g.devices[0].height + DEVICE_GAP_Y)
  checkDisjoint(g.devices)
})

test('flat multi-session devices wrap into balanced landscape columns and keep cross-device labels in the channel', () => {
  const s = snapshot({
    localSessions: [
      session('a', 4),
      session('b', 3),
      session('c', 2, { activeCollab: { targetHostId: 'alias-r', targetSessionId: 'job', scope: 'device', role: 'Win Android UI Engineer' } }),
      session('d', 1),
    ],
    localRunningIds: new Set(['a', 'b', 'c', 'd']),
    remotePeers: [peer('r')],
    peerSessionsByHost: { r: [session('job', 5)] },
    peerRunningIdsByHost: { r: ['job'] },
  })
  const g = resolveTopologyGeometry(layoutLiveTopology(s), {}, {})
  checkDisjoint(g.devices)
  checkDisjoint(g.nodes)
  checkWrapped(g)
  const localFrame = g.devices[0]
  const remoteFrame = g.devices[1]
  assert.equal(localFrame.width, 2 * PAD_X + 2 * CARD_W + FLAT_COL_GAP)
  assert.equal(localFrame.height, HEADER_H + 2 * PAD_Y + 2 * CARD_H + CARD_GAP)
  // Cross-device label from column-0 card `c` must sit cleanly in the open gutter between device frames, never over card `d`
  const paths = computeTopologyEdges(s.edges, g)
  assert.equal(paths.length, 1)
  assert.ok(paths[0].labelX > localFrame.x + localFrame.width)
  assert.ok(paths[0].labelX < remoteFrame.x)
})

test('a single card translates its frame 1:1 with no empty stretch, even with simultaneous header drag', () => {
  const base = layoutLiveTopology(chain())
  const before = base.devices[1]
  const g = resolveTopologyGeometry(base, { r: { dx: 20, dy: 10 } }, { 'r:job': { dx: -1000, dy: 230 } })
  const frame = g.devices[1]
  assert.deepEqual(
    [frame.x, frame.y, frame.width, frame.height],
    [before.baseX - 980, before.baseY + 240, CARD_W + 2 * PAD_X, HEADER_H + CARD_H + 2 * PAD_Y],
  )
  assert.equal(frame.nodes[0].x, frame.x + PAD_X)
  assert.equal(frame.nodes[0].y, frame.y + HEADER_H + PAD_Y)
  checkWrapped(g)
  assert.deepEqual(base, layoutLiveTopology(chain()))
})

test('multi-card frame expands and shrinks on any side without shifting untouched siblings', () => {
  const base = layoutLiveTopology(chain())
  const initial = resolveTopologyGeometry(base, {}, {})
  for (const [dx, dy] of [[-1200, -300], [540, 700], [-100, 0], [40, -70]]) {
    const g = resolveTopologyGeometry(base, {}, { 'local:sub': { dx, dy } })
    checkWrapped(g)
    assert.deepEqual(g.nodeByKey.get('local:root'), initial.nodeByKey.get('local:root'))
    assert.equal(g.nodeByKey.get('local:sub').x, initial.nodeByKey.get('local:sub').x + dx)
    assert.equal(g.nodeByKey.get('local:sub').y, initial.nodeByKey.get('local:sub').y + dy)
  }
})

test('header drag translates every child and the frame, preserving existing card offsets', () => {
  const base = layoutLiveTopology(chain())
  const cards = { 'local:root': { dx: 70, dy: 242 } }
  const before = resolveTopologyGeometry(base, {}, cards)
  const after = resolveTopologyGeometry(base, { local: { dx: -451, dy: 70 } }, cards)
  checkWrapped(after)
  const a = before.devices[0], b = after.devices[0]
  for (const [i, rect] of [b, ...b.nodes].entries()) {
    const old = [a, ...a.nodes][i]
    assert.deepEqual([rect.x, rect.y, rect.width, rect.height], [old.x - 451, old.y + 70, old.width, old.height])
  }
  assert.deepEqual(before.devices[1], after.devices[1])
})

test('Bezier endpoints and midpoint follow horizontal, stacked and reversed cards, ignoring missing nodes', () => {
  const s = chain()
  const base = layoutLiveTopology(s)
  const edge = s.edges.find(e => e.kind === 'local_delegate')
  for (const [dx, dy, side] of [[0, 0, 'right'], [-900, 0, 'left'], [-(CARD_W + COLUMN_GAP), 260, 'bottom'], [-(CARD_W + COLUMN_GAP), -240, 'top']]) {
    const g = resolveTopologyGeometry(base, {}, { 'local:sub': { dx, dy } })
    const paths = computeTopologyEdges([edge, { ...edge, toKey: 'gone' }], g)
    assert.equal(paths.length, 1)
    const { d, fromPort: start, toPort: end, labelX, labelY } = paths[0]
    assert.match(d, /^M [-\d. ]+ C [-\d. ]+$/)
    assert.equal(labelX, (start.x + end.x) / 2)
    assert.equal(labelY, (start.y + end.y) / 2)
    const a = g.nodeByKey.get(edge.fromKey), b = g.nodeByKey.get(edge.toKey)
    if (side === 'right') assert.deepEqual([start.x, end.x], [a.x + a.width, b.x])
    if (side === 'left') assert.deepEqual([start.x, end.x], [a.x, b.x + b.width])
    if (side === 'top') assert.deepEqual([start.y, end.y], [a.y, b.y + b.height])
    if (side === 'bottom') assert.deepEqual([start.y, end.y], [a.y + a.height, b.y])
  }
})

test('fit centers negative world origins, obeys padding and scale limits and handles empty snapshots', () => {
  const rect = { x: -300, y: -100, width: 1000, height: 400 }
  assert.deepEqual(computeFitViewport(rect, 520, 320, { padding: 10 }), { scale: 0.5, x: 160, y: 110 })
  assert.equal(computeFitViewport(rect, 100, 50, { minScale: 0.25 }).scale, 0.25)
  assert.equal(computeFitViewport(rect, 4000, 4000, { maxScale: 2 }).scale, 2)
  const g = resolveTopologyGeometry(layoutLiveTopology(snapshot()), {}, {})
  assert.ok(Object.values(computeFitViewport(g.worldBounds, 0, 0)).every(Number.isFinite))
})

const sync = (state, candidates, forceReplace = true, visibleCount, retainKeys) =>
  reduceSplitSlots(state, { type: 'sync', candidates, forceReplace, visibleCount, retainKeys })

test('opening or syncing replaces four stale auto slots, reserves manual choices, and clears leftovers', () => {
  const old = sync(createSplitSlots(), ['a', 'b', 'c', 'd'].map(id => candidate(id)))
  const live = [candidate('waiting'), candidate('busy', 'r'), candidate('waiting'), candidate('busy')]
  assert.deepEqual(slotIds(sync(old, live)), ['waiting', 'busy', 'busy', null])
  const manual = reduceSplitSlots(old, { type: 'assign', index: 2, ...candidate('busy', 'r') })
  const updated = sync(manual, live)
  assert.deepEqual(slotIds(updated), ['waiting', 'busy', 'busy', null])
  assert.equal(updated.slots[1].hostId, 'local')
  assert.equal(updated.slots[2].hostId, 'r')
  assert.deepEqual(updated.manualSlots, [false, false, true, false])
  assert.equal(sync(updated, live), updated)
  assert.deepEqual(slotIds(sync(updated, [])), [null, null, 'busy', null])
  assert.deepEqual(reduceSplitSlots(updated, { type: 'close' }), createSplitSlots())
  assert.deepEqual(slotIds(old), ['a', 'b', 'c', 'd'])
})

test('manual picks swap without duplicates and pruning only releases invalid pins for hydrated hosts', () => {
  const initial = sync(createSplitSlots(), [candidate('one'), candidate('two', 'r')])
  const swapped = reduceSplitSlots(initial, { type: 'assign', index: 0, ...candidate('two', 'r') })
  assert.deepEqual(slotIds(swapped), ['two', 'one', null, null])
  assert.deepEqual(swapped.slots.map(s => s.slotId), ['slot-1', 'slot-2', 'slot-3', 'slot-4'])
  const pruned = reduceSplitSlots(swapped, { type: 'prune', validKeys: new Set(), hydratedHosts: new Set(['local']) })
  assert.deepEqual(slotIds(pruned), ['two', null, null, null])
  assert.equal(pruned.manualSlots[0], true)
  assert.deepEqual(reduceSplitSlots(pruned, { type: 'prune', validKeys: new Set(), hydratedHosts: new Set(['r']) }), createSplitSlots())
  assert.deepEqual(reduceSplitSlots(pruned, { type: 'assign', index: 0, hostId: 'local', sessionId: null }), createSplitSlots())
})


test('monitor initializes from layout and view preferences but never restores stale session ids', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const preferences = new Map()
  const storage = { getItem: key => preferences.get(key) ?? null }
  let monitor
  function Probe() {
    monitor = useSplitMonitor()
    return null
  }
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
    renderToStaticMarkup(createElement(Probe))
    assert.deepEqual([monitor.open, monitor.layout, monitor.viewMode, monitor.scope], [false, 1, 'topology', 'live'])
    preferences.set('hsocial-monitor-view-mode', 'split')
    preferences.set('hsocial-split-monitor-layout', '4')
    preferences.set('hsocial-split-monitor-slots', JSON.stringify(['a', 'b', 'c', 'd'].map(id => candidate(id))))
    renderToStaticMarkup(createElement(Probe))
    assert.deepEqual([monitor.open, monitor.layout, monitor.viewMode], [true, 4, 'split'])
    assert.deepEqual(slotIds(monitor), [null, null, null, null])
    assert.deepEqual(monitor.manualSlots, [false, false, false, false])
  } finally {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('soft sync retains eligible slots, force sync restores priority, and pruning frees a pane for immediate refill', () => {
  const priorities = [candidate('wait'), candidate('busy')]
  const initial = sync(createSplitSlots(), [candidate('busy'), candidate('old')])
  assert.deepEqual(slotIds(sync(initial, priorities, false)), ['busy', 'wait', null, null])
  assert.deepEqual(slotIds(sync(initial, priorities)), ['wait', 'busy', null, null])
  const pinned = reduceSplitSlots(initial, { type: 'assign', index: 0, ...candidate('hidden') })
  const cleared = reduceSplitSlots(pinned, { type: 'prune', validKeys: new Set(['local:busy', 'local:wait']) })
  assert.deepEqual(slotIds(sync(cleared, priorities)), ['wait', 'busy', null, null])
})

function syncSnapshot(state, sessions, running, visibleCount, forceReplace = false) {
  const s = snapshot({ scope: 'recent', localSessions: sessions, localRunningIds: new Set(running) })
  const { candidates, retainKeys } = selectSplitSyncCandidates(s)
  return sync(state, candidates, forceReplace, visibleCount, retainKeys)
}

test('soft sync keeps running A and B in place as B becomes newer, then replaces ended A with C', () => {
  const first = syncSnapshot(createSplitSlots(), [session('A', 2), session('B', 1)], ['A', 'B'], 2, true)
  assert.deepEqual(slotIds(first), ['A', 'B', null, null])
  const stable = syncSnapshot(first, [session('A', 2), session('B', 3)], ['A', 'B'], 2)
  assert.equal(stable, first, 'a timestamp change must not remount the focused pane')
  const replaced = syncSnapshot(stable, [session('A', 5), session('B', 3), session('C', 4)], ['B', 'C'], 2)
  assert.deepEqual(slotIds(replaced), ['C', 'B', null, null])
  assert.equal(replaced.slots[1], stable.slots[1])
})

test('shrinking a grid never lets hidden C and D reserve the two visible panes', () => {
  const ids = ['A', 'B', 'C', 'D']
  const grid = sync(createSplitSlots(), ids.map(id => candidate(id)))
  const newest = [session('A', 2), session('B', 1), session('C', 4), session('D', 3)]
  const stable = syncSnapshot(grid, newest, ids, 2)
  assert.deepEqual(slotIds(stable), ['A', 'B', null, null])
  const replaced = syncSnapshot(grid, newest, ['C', 'D'], 2)
  assert.deepEqual(slotIds(replaced), ['C', 'D', null, null])
  assert.deepEqual(slotIds(sync(grid, [candidate('C'), candidate('D')], false, 2)), ['C', 'D', null, null])
  assert.deepEqual(slotIds(syncSnapshot(replaced, newest, ids, 4)), ['C', 'D', 'A', 'B'])
})

test('soft sync retains A and B when a third running session C becomes newest, then replaces only ended A', () => {
  const running = ['A', 'B', 'C']
  const initial = syncSnapshot(createSplitSlots(), [session('A', 3), session('B', 2), session('C', 1)], running, 2, true)
  assert.deepEqual(slotIds(initial), ['A', 'B', null, null])
  const updated = [session('A', 3), session('B', 4), session('C', 5)]
  const stable = syncSnapshot(initial, updated, running, 2)
  assert.equal(stable, initial, 'changing rank must preserve both editors and the entire slot state')
  const replaced = syncSnapshot(stable, updated, ['B', 'C'], 2)
  assert.deepEqual(slotIds(replaced), ['C', 'B', null, null])
  assert.equal(replaced.slots[1], initial.slots[1])
})

test('sync keeps recent panes when idle, prioritizes waiting sessions and can retain beyond the first four', () => {
  const pair = sync(createSplitSlots(), [candidate('A'), candidate('B')], true, 2)
  const sessions = ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => session(id, i))
  assert.equal(syncSnapshot(pair, sessions, [], 2), pair)
  assert.equal(syncSnapshot(pair, sessions, sessions.map(s => s.id), 2), pair)
  const waiting = session('W', 0, { questionCount: 1 })
  const switched = syncSnapshot(pair, [...sessions, waiting], ['C'], 2)
  assert.deepEqual(slotIds(switched), ['W', 'C', null, null])
  assert.equal(syncSnapshot(switched, [...sessions, waiting], ['C', 'F'], 2), switched)
})

test('manual pins in hidden panes cannot starve visible panes or duplicate a session on expansion', () => {
  const pinned = reduceSplitSlots(createSplitSlots(), { type: 'assign', index: 3, ...candidate('C') })
  const two = sync(pinned, [candidate('A'), candidate('B'), candidate('C')], false, 2)
  assert.deepEqual(slotIds(two), ['A', 'B', null, 'C'])
  const moved = sync(two, [candidate('C'), candidate('B')], false, 2)
  assert.deepEqual(slotIds(moved), ['C', 'B', null, null])
  assert.deepEqual(moved.manualSlots, [true, false, false, false])
  assert.deepEqual(slotIds(sync(moved, [candidate('A'), candidate('B'), candidate('C')], false, 4)), ['C', 'B', 'A', null])
})

test('visible count defaults to four and clamps to the available pane range', () => {
  const candidates = ['A', 'B', 'C', 'D', 'E'].map(id => candidate(id))
  for (const count of [undefined, 4, 10]) {
    assert.deepEqual(slotIds(sync(createSplitSlots(), candidates, true, count)), ['A', 'B', 'C', 'D'])
  }
  assert.deepEqual(slotIds(sync(createSplitSlots(), candidates, true, 0)), ['A', null, null, null])
})
