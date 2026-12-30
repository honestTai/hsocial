import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { createBridgeEventHub } from '../src/infrastructure/bridge-events.ts'
import {
  addBoundedSet,
  createSingleFlightRefresher,
  setBoundedRecord,
  updateStringArraySet,
  updateStringSet,
  upsertSessionSummaryStable,
} from '../src/lib/session-refresh.ts'
import {
  createSessionDetailCache,
  createSessionSelectionCoordinator,
  makeSessionKey,
} from '../src/features/sessions/store/session-detail-cache.ts'
import {
  clearMarkdownCache,
  getMarkdownCacheStats,
  parseMarkdownDocument,
} from '../src/features/sessions/markdown/parser.ts'
import { computeTableLayout } from '../src/features/sessions/markdown/table-layout.ts'
import { tokenizeInlineMarkdown } from '../src/lib/markdown-inline.ts'
import { computeThreadWindow } from '../src/features/sessions/thread/windowing.ts'
import { buildSidebarSessionIndex } from '../src/features/sidebar/sidebar-index.ts'
import { computeSessionTelemetry, estimateTokens } from '../src/lib/session-telemetry.ts'
import { extractIslandAttentionEntries, islandItemFor } from '../src/lib/island-queue.ts'
import { computeForceGraphLayout, filterGraphSubgraph, relaxDraggedGraph } from '../src/features/wiki/graph-layout.ts'
import {
  formatCanvasAnnotationsQuote,
  panViewportBy,
  screenToWorld,
  worldToScreen,
  zoomViewportAtPoint,
} from '../src/features/canvas/canvas-engine.ts'
import { canonicalFileKey, resolveChatFileTarget, uniqueFileTargets } from '../src/lib/file-preview-utils.ts'
import { collectSessionImages, publishedFile } from '../src/lib/session-artifacts.ts'
import {
  addCanvasAnnotation,
  canvasAnnotationScopeKey,
  clearSessionCanvasAnnotations,
  flushCanvasAnnotationsForTest,
  getCanvasAnnotationError,
  getCanvasAnnotations,
  resetCanvasAnnotationHotCacheForTest,
  setCanvasAnnotationLockForTest,
  setCanvasAnnotationStorageForTest,
  subscribeCanvasAnnotationsForTest,
  updateCanvasAnnotation,
} from '../src/features/canvas/canvas-annotations-store.ts'
import { buildPeerSyncToast, classifyPeerSyncResults } from '../src/features/wiki/peer-sync-summary.ts'
import {
  pushSelectionQuote,
  setActiveQuoteTargetScope,
  subscribeSelectionQuotes,
} from '../src/lib/selection-quote.ts'
import {
  getSidePanelDescriptor,
  getWorkbenchViewDescriptor,
  SIDE_PANEL_REGISTRY,
  WORKBENCH_VIEW_REGISTRY,
} from '../src/app/workbench-descriptors.ts'
import {
  buildPlaceholderSessionFromSummary,
  sessionSummaryFromDetail,
  sessionSummaryFromPeerDigest,
} from '../src/app/session-summary.ts'
import { inspectPermissionDetails } from '../src/lib/approval-guard.ts'

test('BridgeEventHub shares one transport, filters channels, isolates throws, and handles StrictMode remounts', () => {
  let connectCount = 0
  let closeCount = 0
  let emitEvent = () => {}
  let emitError = () => {}

  const hub = createBridgeEventHub(({ onEvent, onError }) => {
    connectCount++
    emitEvent = onEvent
    emitError = onError
    return {
      close: () => {
        closeCount++
      },
    }
  })

  const allReceived = []
  const providerOnly = []
  let errorsSeen = 0

  const unsub1 = hub.subscribe((ev) => {
    allReceived.push(ev.channel)
  }, () => { errorsSeen++ })
  const unsub2 = hub.subscribeChannels(['providers:changed'], (ev) => {
    providerOnly.push(ev.channel)
  })
  const unsubThrowing = hub.subscribe(() => {
    throw new Error('boom')
  })

  assert.equal(connectCount, 1, 'multiple subscribers share a single underlying connection')
  assert.equal(hub.getSubscriberCount(), 3)
  assert.equal(hub.isConnected(), true)

  emitEvent({ channel: 'acp:session', sessionId: 's1' })
  emitEvent({ channel: 'providers:changed' })
  emitError()

  assert.deepEqual(allReceived, ['acp:session', 'providers:changed'])
  assert.deepEqual(providerOnly, ['providers:changed'], 'channel subscriber ignores unrelated acp:session traffic')
  assert.equal(errorsSeen, 1)

  // Unsubscribe idempotency + disconnect when count reaches zero
  unsub1()
  unsub1()
  unsub2()
  assert.equal(closeCount, 0)
  unsubThrowing()
  assert.equal(closeCount, 1)
  assert.equal(hub.isConnected(), false)

  // StrictMode remount reconnects cleanly
  const unsubRemount = hub.subscribe(() => {})
  assert.equal(connectCount, 2)
  unsubRemount()
  assert.equal(closeCount, 2)
})

test('createSingleFlightRefresher collapses 100 burst triggers into constant refreshes plus one trailing pass', async () => {
  let runs = 0
  let releaseFirst = () => {}

  const refresher = createSingleFlightRefresher(async () => {
    runs++
    if (runs === 1) {
      await new Promise((resolve) => { releaseFirst = resolve })
    }
  })

  // Simulate 100 concurrent archive events arriving while first refresh is in flight
  const promises = []
  for (let i = 0; i < 100; i++) {
    promises.push(refresher.trigger())
  }
  assert.equal(runs, 1)
  assert.equal(refresher.isInFlight(), true)

  releaseFirst()
  await Promise.all(promises)
  assert.equal(runs, 2, 'runs initial request + exactly one trailing follow-up for in-flight invalidations')
  assert.equal(refresher.isInFlight(), false)
})

test('reference stabilization preserves Set/Array/Summary references when nothing visible changed', () => {
  const s0 = new Set(['a', 'b'])
  assert.equal(updateStringSet(s0, 'a', true), s0)
  assert.equal(updateStringSet(s0, 'c', false), s0)
  const s1 = updateStringSet(s0, 'c', true)
  assert.notEqual(s1, s0)
  assert.equal(s1.has('c'), true)

  const arr0 = ['a', 'b']
  assert.equal(updateStringArraySet(arr0, 'a', true), arr0)
  assert.equal(updateStringArraySet(arr0, 'z', false), arr0)
  assert.deepEqual(updateStringArraySet(arr0, 'b', false), ['a'])

  const base = (id, updatedAt, extra = {}) => ({
    id,
    title: `Title ${id}`,
    agentId: 'codex',
    modelId: 'gpt-6.3-astra',
    effort: 'high',
    permissionMode: 'confirm_writes',
    projectId: 'p1',
    projectName: 'hsocial',
    parentSessionId: null,
    delegateRole: null,
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt,
    pendingCount: 0,
    questionCount: 0,
    failed: false,
    entryCount: 10,
    ...extra,
  })

  const list = [base('s2', '2026-12-26T10:00:00.000Z'), base('s1', '2026-12-26T09:00:00.000Z')]
  // Identical summary during pure text streaming returns exact same array reference
  assert.equal(upsertSessionSummaryStable(list, base('s2', '2026-12-26T10:00:00.000Z')), list)
  // Entry count change at same timestamp updates in place without changing order
  const list2 = upsertSessionSummaryStable(list, base('s2', '2026-12-26T10:00:00.000Z', { entryCount: 11 }))
  assert.notEqual(list2, list)
  assert.deepEqual(list2.map((x) => x.id), ['s2', 's1'])
  // Newer update promotes older session to top
  const list3 = upsertSessionSummaryStable(list2, base('s1', '2026-12-26T11:00:00.000Z'))
  assert.deepEqual(list3.map((x) => x.id), ['s1', 's2'])

  // Bounded sets & records never grow unbounded
  const boundedSet = new Set()
  for (let i = 0; i < 20; i++) addBoundedSet(boundedSet, `k${i}`, 5)
  assert.equal(boundedSet.size, 5)
  assert.equal(boundedSet.has('k0'), false)
  assert.equal(boundedSet.has('k19'), true)

  let rec = {}
  for (let i = 0; i < 10; i++) rec = setBoundedRecord(rec, `r${i}`, i, 4)
  assert.equal(Object.keys(rec).length, 4)
  assert.equal(rec.r9, 9)
  assert.equal('r0' in rec, false)
})

test('SessionDetailCache enforces LRU + byte caps, protects pinned key, and tombstones deleted sessions', () => {
  const cache = createSessionDetailCache({ maxEntries: 3, maxEstimatedBytes: 1024 * 1024 })
  const mk = (id, textLen = 100) => ({
    id,
    title: id,
    agentId: 'codex',
    modelId: 'm',
    effort: null,
    permissionMode: 'readonly',
    createdAt: '2026-12-26T00:00:00Z',
    updatedAt: '2026-12-26T00:00:00Z',
    entries: [{ id: 'e1', kind: 'assistant', text: 'x'.repeat(textLen), at: '2026-12-26T00:00:00Z' }],
  })

  const k1 = makeSessionKey('local', 's1')
  const k2 = makeSessionKey('local', 's2')
  const k3 = makeSessionKey('local', 's3')
  const k4 = makeSessionKey('local', 's4')

  cache.set(k1, mk('s1'), { pinnedKey: k1 })
  cache.set(k2, mk('s2'), { pinnedKey: k1 })
  cache.set(k3, mk('s3'), { pinnedKey: k1 })
  // Inserting s4 must evict LRU non-pinned s2, keeping pinned s1 intact
  cache.set(k4, mk('s4'), { pinnedKey: k1 })

  assert.ok(cache.peek(k1), 'pinned active session is never evicted')
  assert.equal(cache.peek(k2), null, 'oldest unpinned session is evicted')
  assert.ok(cache.peek(k3))
  assert.ok(cache.peek(k4))

  // Deleted tombstone blocks late responses from resurrecting deleted sessions
  cache.markDeleted(k3)
  assert.equal(cache.peek(k3), null)
  assert.equal(cache.isDeleted(k3), true)
})

test('SessionSelectionCoordinator aborts superseded A -> B -> C switches immediately', () => {
  const coord = createSessionSelectionCoordinator()
  const a = coord.begin('local', 'sA')
  assert.equal(a.isCurrent(), true)
  assert.equal(a.signal.aborted, false)

  const b = coord.begin('local', 'sB')
  assert.equal(a.signal.aborted, true, 'switching to B aborts A')
  assert.equal(a.isCurrent(), false)
  assert.equal(b.isCurrent(), true)

  const c = coord.begin('peer-1', 'sA')
  assert.equal(b.signal.aborted, true)
  assert.equal(c.isCurrent(), true)
  assert.equal(c.key, 'peer-1:sA', 'same sessionId on different host gets distinct composite key')

  coord.cancelCurrent()
  assert.equal(c.signal.aborted, true)
  assert.equal(c.isCurrent(), false)
})

test('dense Markdown tables retain every cell but cannot monopolize the parse cache', () => {
  clearMarkdownCache()
  const source = (n) => `|A${n}|B|C|D|\n|--|--|--|--|\n` + '|x|**y**|z|`a`|\n'.repeat(600)
  const first = parseMarkdownDocument(source(0))
  for (let i = 1; i < 15; i++) {
    const doc = parseMarkdownDocument(source(i))
    assert.equal(doc.blocks[0].rows.length, 600)
    assert.equal(doc.blocks[0].rows.at(-1)[1][0].children[0].value, 'y')
  }
  assert.ok(getMarkdownCacheStats().docs < 15)
  assert.deepEqual(parseMarkdownDocument(source(0)), first)
  assert.equal(getMarkdownCacheStats().hits, 0)
  clearMarkdownCache()
})

test('parseMarkdownDocument caches finalized docs and preserves tables, alerts, and unclosed fences', () => {
  clearMarkdownCache()
  const sample = [
    '# Title',
    '> [!WARNING] Watch out',
    '| Col A | Col B |',
    '| --- | --- |',
    '| **bold** | `exports/a.png` |',
    '- [x] done item',
    '```ts',
    'const x = 1',
    '```',
  ].join('\n')

  const doc1 = parseMarkdownDocument(sample)
  const doc2 = parseMarkdownDocument(sample)
  assert.equal(doc1, doc2, 'finalized markdown hits LRU cache and returns identical AST')
  const stats = getMarkdownCacheStats()
  assert.equal(stats.hits, 1)
  assert.equal(stats.misses, 1)
  assert.deepEqual(
    doc1.blocks.map((b) => b.kind),
    ['heading', 'blockquote', 'table', 'task', 'code'],
  )
  assert.equal(doc1.blocks[1].kind === 'blockquote' && doc1.blocks[1].alertType, 'WARNING')

  // Unclosed streaming code fence does not pollute cache when cacheable=false
  const streaming = parseMarkdownDocument('hello\n```bash\necho hi', { cacheable: false })
  assert.equal(streaming.blocks.at(-1)?.kind, 'code')
  assert.equal(streaming.blocks.at(-1)?.kind === 'code' && streaming.blocks.at(-1).closed, false)
})

test('inline markdown converts <br> variants into br nodes (while preserving `<br>` inside code) and computeTableLayout protects CJK columns', () => {
  const inline = tokenizeInlineMarkdown('`netdisk_service`<br>`~/Library/LaunchAgents/netdisk_service.plist` 和 `<br/>` <br /> 尾行')
  assert.deepEqual(
    inline.filter((n) => n.kind === 'br').length,
    2,
    'only <br> tags outside inline code become line breaks',
  )
  assert.ok(inline.some((n) => n.kind === 'code' && n.value === '<br/>'))

  const tableMd = [
    '| 级别 | 标识 / 配置文件 | 指向路径 |',
    '| --- | --- | --- |',
    '| 用户态（可操作） | `netdisk_service`<br>`~/Library/LaunchAgents/netdisk_service.plist` | `/Applications/BaiduNetdisk.app/Contents/MacOS/BaiduNetdisk` |',
    '| 系统级（只读） | `us.zoom.updater.login.check`<br>`/Library/LaunchAgents/us.zoom.updater.login.check.plist` | `/Applications/zoom.us.app/Contents/Frameworks/ZoomUpdater.app/Contents/MacOS/ZoomUpdater` |',
    '| 【额外发现】系统级关联残留 | `us.zoom.ZoomDaemon`<br>`/Library/LaunchDaemons/us.zoom.ZoomDaemon.plist` | `/Library/PrivilegedHelperTools/us.zoom.ZoomDaemon` |',
  ].join('\n')

  const doc = parseMarkdownDocument(tableMd, { cacheable: false })
  assert.equal(doc.blocks.length, 1)
  assert.equal(doc.blocks[0].kind, 'table')
  const table = doc.blocks[0]
  assert.ok(table.rows[0][1].some((n) => n.kind === 'br'), 'table cell splits <br> into a real break node')

  const layout = computeTableLayout(table.headers, table.rows)
  assert.equal(layout.fixedLayout, true, '3-column table uses fixed layout to prevent right-edge clipping')
  assert.equal(layout.columns.length, 3)
  assert.ok(layout.columns[0].minWidthPx >= 100, `CJK label column protected from crushing (got ${layout.columns[0].minWidthPx}px)`)
  assert.ok((layout.columns[0].widthPct ?? 0) >= 15, `CJK label column keeps readable width share (got ${layout.columns[0].widthPct}%)`)
  assert.ok((layout.columns[2].widthPct ?? 0) >= 32, `Right path column keeps ample room without clipping (got ${layout.columns[2].widthPct}%)`)
  assert.equal(layout.columns[0].headerNoWrap, true)

  // 5-column multi-device summary table: short tag column stays trim while rich summary & file pill column breathes
  const fiveColMd = [
    '| 目标设备 / 链路 | Agent / 模型 | 会话 ID / 轮次 | 权限模式 | 执行结果摘要 |',
    '| --- | --- | --- | --- | --- |',
    '| **HONESTTAI**<br>Windows · `local` (0ms) | **Google Antigravity**<br>`gemini-4-neon` | `acp_313bcd7a-9`<br>2 轮（`start` + `send`） | `full` | Git `e52d238` · Node `v26.2.0`<br>`CollabRelayCard.tsx` 存在（657 行） |',
    '| **Zhou的MacBook Pro**<br>macOS · `lan` (5ms) | **Codex (GPT)**<br>`hrouter-gpt-pro/gpt-6.3-astra` | `acp_0f5695ef-0`<br>2 轮（`start` + `get` + `send`） | `readonly` | macOS 27.0.1 arm64 · `master@e52d238` 干净<br>`CollabRelayCard.tsx` 657 行 / `ToolRuntimeBadge.tsx` 213 行 |',
  ].join('\n')
  const fiveDoc = parseMarkdownDocument(fiveColMd, { cacheable: false })
  assert.equal(fiveDoc.blocks[0].kind, 'table')
  const fiveLayout = computeTableLayout(fiveDoc.blocks[0].headers, fiveDoc.blocks[0].rows)
  assert.equal(fiveLayout.columns.length, 5)
  assert.ok((fiveLayout.columns[3].widthPct ?? 99) <= 14, `Short tag column stays compact (got ${fiveLayout.columns[3].widthPct}%)`)
  assert.ok(fiveLayout.columns[3].minWidthPx <= 108, `Short tag minWidth stays tight (got ${fiveLayout.columns[3].minWidthPx}px)`)
  assert.ok((fiveLayout.columns[4].widthPct ?? 0) >= 24, `Rich summary column keeps generous width (got ${fiveLayout.columns[4].widthPct}%)`)
  assert.ok(fiveLayout.columns[4].minWidthPx >= 210, `File pill summary column resists crushing (got ${fiveLayout.columns[4].minWidthPx}px)`)
})

test('computeThreadWindow keeps recent complete turns and never hides pending approvals or questions', () => {
  const blocks = []
  for (let i = 0; i < 20; i++) {
    blocks.push({ kind: 'single', entry: { kind: 'user' } })
    blocks.push({ kind: 'steps' })
    blocks.push({ kind: 'single', entry: { kind: 'assistant' } })
  }

  const win = computeThreadWindow(blocks, 8)
  assert.equal(win.totalTurns, 20)
  assert.equal(win.hiddenTurnCount, 12)
  assert.equal(win.startBlockIndex, 36, 'starts cleanly on turn 12 user block')

  // Pending permission in early turn 3 forces window to include turn 3
  blocks.splice(10, 0, { kind: 'single', entry: { kind: 'permission', status: 'pending' } })
  const winWithPending = computeThreadWindow(blocks, 8)
  assert.equal(winWithPending.hiddenTurnCount, 3, 'expands window to keep early pending approval visible')
  assert.equal(blocks[winWithPending.startBlockIndex].entry?.kind, 'user')
})

test('buildSidebarSessionIndex partitions active, archived, running, and pinned sessions in one pass', () => {
  const mk = (id, updatedAt, extra = {}) => ({
    id,
    title: id,
    agentId: 'codex',
    modelId: 'm',
    effort: null,
    permissionMode: 'readonly',
    createdAt: updatedAt,
    updatedAt,
    entryCount: 1,
    ...extra,
  })
  const res = buildSidebarSessionIndex({
    allDevices: [{ hostId: 'local', name: '本机', online: true, grant: 'full' }],
    acpSessions: [
      mk('s1', '2026-12-26T10:00:00Z', { pinned: true }),
      mk('s2', '2026-12-26T09:00:00Z'),
      mk('s3', '2026-12-26T08:00:00Z', { archived: true }),
    ],
    peerSessionsByHost: {},
    runningSessionIds: new Set(['s2']),
    peerRunningIdsByHost: {},
    pinSet: new Set(['local:s2']),
    showAll: false,
    scopeHost: 'local',
    searchQuery: '',
  })
  assert.equal(res.activeScopedRows.length, 2)
  assert.equal(res.archivedScopedRows.length, 1)
  assert.equal(res.runningScopedRows.length, 1)
  assert.deepEqual(res.pinnedSessions.map((r) => r.s.id), ['s1', 's2'])

  // Scheduled sessions (direct metadata, legacy title prefix, and delegated subtasks) stay separated from normal active rows
  const resWithSchedule = buildSidebarSessionIndex({
    allDevices: [{ hostId: 'local', name: '本机', online: true, grant: 'full' }],
    acpSessions: [
      mk('normal1', '2026-12-26T10:00:00Z'),
      mk('sched1', '2026-12-26T10:05:00Z', { origin: 'schedule', scheduleId: 'sch_1', scheduleName: '巡检', pinned: true }),
      mk('sched1_sub', '2026-12-26T10:06:00Z', { parentSessionId: 'sched1', delegateRole: 'Worker' }),
      mk('sched2', '2026-12-26T10:04:00Z', { title: '[定时] 每日热榜' }),
      mk('sched_arch', '2026-12-26T08:00:00Z', { origin: 'schedule', scheduleId: 'sch_1', archived: true }),
    ],
    peerSessionsByHost: {},
    runningSessionIds: new Set(['sched2']),
    peerRunningIdsByHost: {},
    pinSet: new Set(),
    showAll: false,
    scopeHost: 'local',
    searchQuery: '',
  })
  assert.deepEqual(resWithSchedule.activeScopedRows.map((r) => r.s.id), ['normal1'])
  assert.deepEqual(resWithSchedule.scheduledScopedRows.map((r) => r.s.id), ['sched1', 'sched1_sub', 'sched2'])
  assert.equal(resWithSchedule.runningScheduledCount, 1)
  assert.deepEqual(resWithSchedule.pinnedSessions.map((r) => r.s.id), [])
  assert.deepEqual(resWithSchedule.pinnedScheduledSessions.map((r) => r.s.id), ['sched1'])
  assert.deepEqual(resWithSchedule.archivedScopedRows.map((r) => r.s.id), ['sched_arch'])
})

test('zero-allocation estimateTokens matches CJK + Latin weighting and computeSessionTelemetry exposes live.startedAtMs', () => {
  const cjk = '测试中文混合 English code 123'
  const cjkMatches = cjk.trim().match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/g)
  const expected = Math.max(1, Math.round((cjkMatches?.length ?? 0) * 0.72 + (cjk.trim().length - (cjkMatches?.length ?? 0)) * 0.27))
  assert.equal(estimateTokens(cjk), expected)
  assert.equal(estimateTokens('   '), 0)

  const startedAt = Date.parse('2026-12-26T12:00:00.000Z')
  const snap = computeSessionTelemetry(
    {
      id: 's-live',
      title: 'live',
      agentId: 'codex',
      modelId: 'gpt-6.3-astra',
      effort: 'high',
      permissionMode: 'readonly',
      createdAt: '2026-12-26T12:00:00.000Z',
      updatedAt: '2026-12-26T12:00:05.000Z',
      entries: [
        { id: 'u1', kind: 'user', text: 'hello', at: '2026-12-26T12:00:00.000Z' },
        { id: 'a1', kind: 'assistant', text: 'working on it', streaming: true, at: '2026-12-26T12:00:02.000Z' },
      ],
    },
    true,
    startedAt + 5000,
  )
  assert.equal(snap?.live?.startedAtMs, startedAt)
  assert.equal(snap?.live?.elapsedMs, 5000)
})

test('extractIslandAttentionEntries drops historical messages and keeps only actionable entries', () => {
  const entries = []
  for (let i = 0; i < 400; i++) {
    entries.push({ id: `t_${i}`, kind: 'tool', output: 'x'.repeat(2000), status: 'done', at: '2026-12-26T00:00:00Z' })
  }
  entries.push({ id: 'p_done', kind: 'permission', status: 'approved', command: 'ls', at: '2026-12-26T00:00:01Z' })
  entries.push({ id: 'p_wait', kind: 'permission', status: 'pending', command: 'rm -rf tmp', at: '2026-12-26T00:00:02Z' })
  entries.push({ id: 'q_wait', kind: 'question', status: 'pending', questions: [], at: '2026-12-26T00:00:03Z' })
  entries.push({ id: 'err_last', kind: 'error', text: 'failed', at: '2026-12-26T00:00:04Z' })

  const compact = extractIslandAttentionEntries(entries)
  assert.deepEqual(compact.map((e) => e.id), ['p_wait', 'q_wait', 'err_last'])
})

test('pluggable workbench view and side-panel registries expose complete descriptors', () => {
  const expectedTabs = [
    'new-session',
    'session',
    'bots',
    'schedules',
    'wiki',
    'artifacts',
    'mcp',
    'workspace-app',
    'projects',
    'marketplace',
    'usage',
    'mobile',
    'settings',
  ]
  assert.deepEqual(Object.keys(WORKBENCH_VIEW_REGISTRY).sort(), [...expectedTabs].sort())
  assert.equal(getWorkbenchViewDescriptor('session').fixedViewport, true)
  assert.equal(getWorkbenchViewDescriptor('wiki').fixedViewport, true)
  assert.equal(getWorkbenchViewDescriptor('marketplace').supportsRightRail, undefined)
  assert.deepEqual(
    SIDE_PANEL_REGISTRY.map((p) => p.id),
    ['code', 'preview', 'browser', 'computer', 'simulator', 'terminal'],
  )
  assert.equal(getSidePanelDescriptor('browser')?.localOnly, true)
  assert.equal(getSidePanelDescriptor('terminal')?.retention, 'keep-alive')
})

test('all desktop React components obey Rules of Hooks (no hooks after early returns or in conditionals)', () => {
  const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../src')
  const walk = (dir) => {
    const out = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) out.push(...walk(full))
      else if (/\.(tsx|ts)$/.test(entry.name)) out.push(full)
    }
    return out
  }

  const hookRe = /^use[A-Z0-9_]/
  const violations = []

  for (const file of walk(srcRoot)) {
    const source = readFileSync(file, 'utf8')
    const sf = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    )
    const rel = relative(srcRoot, file)

    const hasTopLevelReturn = (node) => {
      if (ts.isFunctionLike(node)) return false
      if (ts.isReturnStatement(node)) return true
      let found = false
      ts.forEachChild(node, (child) => {
        if (hasTopLevelReturn(child)) found = true
      })
      return found
    }

    const checkBlock = (fnName, body) => {
      if (!body || !ts.isBlock(body)) return
      let firstReturnLine = null
      const scanNode = (node, condDepth) => {
        if (ts.isFunctionLike(node)) return
        if (ts.isCallExpression(node)) {
          let callee = ''
          if (ts.isIdentifier(node.expression)) callee = node.expression.text
          else if (
            ts.isPropertyAccessExpression(node.expression) &&
            ts.isIdentifier(node.expression.expression) &&
            node.expression.expression.text === 'React' &&
            ts.isIdentifier(node.expression.name)
          ) {
            callee = node.expression.name.text
          }
          if (hookRe.test(callee)) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1
            if (firstReturnLine !== null) {
              violations.push(`${rel}:${line} (${fnName}) calls ${callee} after early return at line ${firstReturnLine}`)
            } else if (condDepth > 0) {
              violations.push(`${rel}:${line} (${fnName}) calls ${callee} inside conditional/loop`)
            }
          }
        }
        const isBranch =
          ts.isIfStatement(node) ||
          ts.isConditionalExpression(node) ||
          ts.isSwitchStatement(node) ||
          ts.isForStatement(node) ||
          ts.isForOfStatement(node) ||
          ts.isForInStatement(node) ||
          ts.isWhileStatement(node) ||
          ts.isDoStatement(node) ||
          (ts.isBinaryExpression(node) &&
            (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
              node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
              node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken))
        ts.forEachChild(node, (child) => scanNode(child, isBranch ? condDepth + 1 : condDepth))
      }

      for (const stmt of body.statements) {
        scanNode(stmt, 0)
        if (firstReturnLine === null && hasTopLevelReturn(stmt)) {
          firstReturnLine = sf.getLineAndCharacterOfPosition(stmt.getStart()).line + 1
        }
      }
    }

    const visit = (node) => {
      if (ts.isFunctionLike(node) && node.body && ts.isBlock(node.body)) {
        const name =
          node.name && ts.isIdentifier(node.name)
            ? node.name.text
            : `fn@${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
        checkBlock(name, node.body)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  assert.deepEqual(violations, [], `React Rules of Hooks violations detected:\n${violations.join('\n')}`)
})

test('canonical session summary mappers & stable upsert preserve worktree and import metadata', () => {
  const detail = {
    id: 'acp_wt_1',
    title: 'Worktree task',
    agentId: 'codex',
    modelId: 'gpt-6.3-astra',
    effort: 'high',
    permissionMode: 'full',
    projectId: 'proj_1',
    projectName: 'hsocial',
    projectPath: '/repo',
    worktreePath: '/home/.hsocial/worktrees/proj_1/wt-1',
    worktreeBranch: 'hsocial/wt-1',
    worktreeRemoved: false,
    importedExternalId: 'codex:abc123',
    createdAt: '2026-12-30T00:00:00Z',
    updatedAt: '2026-12-30T00:01:00Z',
    entries: [],
  }
  const summary = sessionSummaryFromDetail(detail, false, false)
  assert.equal(summary.worktreePath, detail.worktreePath)
  assert.equal(summary.worktreeBranch, detail.worktreeBranch)
  assert.equal(summary.importedExternalId, detail.importedExternalId)

  const list0 = [summary]
  const same = upsertSessionSummaryStable(list0, { ...summary })
  assert.equal(same, list0, 'unchanged summary must preserve array reference')

  const removed = sessionSummaryFromDetail({ ...detail, worktreeRemoved: true }, false, false)
  const list1 = upsertSessionSummaryStable(list0, removed)
  assert.notEqual(list1, list0, 'worktreeRemoved toggle must update summary')
  assert.equal(list1[0].worktreeRemoved, true)

  const peerSummary = sessionSummaryFromPeerDigest(
    {
      id: 'acp_wt_2',
      title: 'Remote worktree',
      agentId: 'codex',
      modelId: 'gpt-6.3-astra',
      permissionMode: 'full',
      worktreePath: '/remote/wt-2',
      worktreeBranch: 'hsocial/wt-2',
      worktreeRemoved: true,
      importedExternalId: 'claude-code:xyz',
      createdAt: '2026-12-30T00:00:00Z',
      updatedAt: '2026-12-30T00:02:00Z',
      entryCount: 4,
    },
    false,
  )
  const placeholder = buildPlaceholderSessionFromSummary(peerSummary)
  assert.equal(placeholder.worktreePath, '/remote/wt-2')
  assert.equal(placeholder.worktreeBranch, 'hsocial/wt-2')
  assert.equal(placeholder.worktreeRemoved, true)
  assert.equal(placeholder.importedExternalId, 'claude-code:xyz')
})

test('inspectPermissionDetails blocks empty, generic placeholder, legacy truncated, and truncated commands', () => {
  const base = { id: 'p1', kind: 'permission', status: 'pending', at: '2026-12-30T00:00:00Z' }
  assert.equal(inspectPermissionDetails({ ...base, command: 'npm test', detailsAvailable: true }).verifiable, true)
  assert.equal(
    inspectPermissionDetails({
      ...base,
      command: 'wiki_upsert [vault_id="global", slug="arch", title="Architecture"]',
      detailsAvailable: true,
    }).verifiable,
    true,
  )
  assert.equal(inspectPermissionDetails({ ...base, command: '', detailsAvailable: false }).verifiable, false)
  assert.equal(inspectPermissionDetails({ ...base, command: '请求执行写入或敏感操作' }).verifiable, false)
  assert.equal(inspectPermissionDetails({ ...base, command: '请求执行写入或敏感操作（需您确认后继续）' }).verifiable, false)
  assert.equal(inspectPermissionDetails({ ...base, command: '请求执行：允许写入知识库页面？' }).verifiable, false)
  assert.equal(inspectPermissionDetails({ ...base, command: 'Approval required to continue this write action' }).verifiable, false)
  assert.equal(inspectPermissionDetails({ ...base, command: 'Approve to continue' }).verifiable, false)
  assert.equal(inspectPermissionDetails({ ...base, command: 'Request to execute: Write to wiki page (approval required).' }).verifiable, false)
  assert.equal(inspectPermissionDetails({ ...base, command: '请在执行设备上查看此操作' }).verifiable, false)
  assert.equal(
    inspectPermissionDetails({ ...base, command: 'rm -rf foo', detailsAvailable: true, commandTruncated: true }).verifiable,
    false,
  )
  assert.equal(
    inspectPermissionDetails({ ...base, command: 'run script ...(已截断)' }).verifiable,
    false,
  )
  assert.equal(
    inspectPermissionDetails({ ...base, command: 'run script …（共 5000 字，后面的内容没有显示）' }).verifiable,
    false,
  )
  assert.equal(
    inspectPermissionDetails({ ...base, command: 'x'.repeat(4000) }).verifiable,
    false,
  )
  assert.equal(
    inspectPermissionDetails({ ...base, command: 'x'.repeat(4001), detailsAvailable: true }).verifiable,
    false,
  )
  assert.equal(
    inspectPermissionDetails({ ...base, command: '请求执行：' + 'x'.repeat(4000), detailsAvailable: true }).verifiable,
    true,
  )

  const need = {
    key: 'local:s1',
    kind: 'approval',
    hostId: 'local',
    hostName: 'Local',
    sessionId: 's1',
    agentId: 'codex',
    title: 'Test',
    updatedAt: '2026-12-30T00:00:00Z',
  }
  const islandBlocked = islandItemFor(
    need,
    [{ id: 'p1', kind: 'permission', status: 'pending', command: 'Approval required to continue this write action' }],
    { agentName: 'Codex', hostLabel: 'Local', inlineApprovals: true },
  )
  assert.equal(islandBlocked?.kind, 'approval')
  assert.equal(islandBlocked?.inline, false)
})

test('wiki force-directed graph layout filters neighborhoods deterministically and relaxes dragged nodes within bounds', () => {
  const sample = {
    vaultId: 'global',
    nodes: [
      { id: 'arch', title: 'Architecture', tags: ['core'], degree: 3 },
      { id: 'sync', title: 'Peer Sync', tags: ['core', 'network'], degree: 2 },
      { id: 'wiki', title: 'Wiki Store', tags: ['core'], degree: 2 },
      { id: 'future', title: 'Future Idea', tags: [], degree: 1, missing: true },
      { id: 'isolated', title: 'Scratch', tags: ['misc'], degree: 0 },
    ],
    edges: [
      { source: 'arch', target: 'sync' },
      { source: 'arch', target: 'wiki' },
      { source: 'sync', target: 'wiki' },
      { source: 'arch', target: 'future' },
    ],
  }

  const noMissing = filterGraphSubgraph(sample, { showMissing: false })
  assert.equal(noMissing?.nodes.some((n) => n.id === 'future'), false)

  const oneHop = filterGraphSubgraph(sample, { focusSlug: 'sync', hopLimit: 1 })
  assert.deepEqual(
    oneHop?.nodes.map((n) => n.id).sort(),
    ['arch', 'sync', 'wiki'],
  )

  const byTag = filterGraphSubgraph(sample, { tag: 'network' })
  assert.deepEqual(byTag?.nodes.map((n) => n.id), ['sync'])

  const layoutA = computeForceGraphLayout(sample, { width: 960, height: 600, activeSlug: 'arch' })
  const layoutB = computeForceGraphLayout(sample, { width: 960, height: 600, activeSlug: 'arch' })
  assert.equal(layoutA.nodes.length, 5)
  assert.deepEqual(
    layoutA.nodes.map((n) => [n.id, Math.round(n.x), Math.round(n.y)]),
    layoutB.nodes.map((n) => [n.id, Math.round(n.x), Math.round(n.y)]),
    'force layout must be deterministic across renders',
  )
  for (const n of layoutA.nodes) {
    assert.ok(n.x >= 44 && n.x <= 916 && n.y >= 44 && n.y <= 556)
  }

  const relaxed = relaxDraggedGraph(
    layoutA.nodes,
    layoutA.edges,
    'arch',
    { x: 9999, y: -50 },
    { width: 960, height: 600 },
  )
  const moved = relaxed.find((n) => n.id === 'arch')
  assert.ok(moved && moved.x <= 932 && moved.y >= 28)
})

test('infinite canvas viewport preserves cursor anchor on zoom, round-trips coordinates, and formats annotation quotes', () => {
  const start = { scale: 1, offsetX: 0, offsetY: 0 }
  const anchorX = 320
  const anchorY = 180
  const w = 800
  const h = 600
  const worldBefore = screenToWorld(start, anchorX, anchorY, w, h)
  const zoomed = zoomViewportAtPoint(start, 2.5, anchorX, anchorY, w, h)
  const screenAfter = worldToScreen(zoomed, worldBefore.x, worldBefore.y, w, h)
  assert.ok(Math.abs(screenAfter.x - anchorX) < 0.01)
  assert.ok(Math.abs(screenAfter.y - anchorY) < 0.01)
  const panned = panViewportBy(zoomed, 25, -15)
  assert.equal(panned.offsetX, zoomed.offsetX + 25)
  assert.equal(panned.offsetY, zoomed.offsetY - 15)

  const quoted = formatCanvasAnnotationsQuote('hero.png', 'project-exports/prj_1/hero.png', [
    { id: 'p1', nx: 0.25, ny: 0.5, note: '调整标题字号', createdAt: '2026-12-30T00:00:00Z' },
  ])
  assert.match(quoted, /hero\.png/)
  assert.match(quoted, /25%, 50%/)
  assert.match(quoted, /调整标题字号/)
})

test('canonicalFileKey and collectSessionImages deduplicate cross-path session files and images', () => {
  const proj = { id: 'prj_demo', path: 'C:\\proj\\app', worktreePath: 'C:\\proj\\wt1' }
  const k1 = canonicalFileKey('exports/chart.png', proj)
  const k2 = canonicalFileKey('project-exports/prj_demo/chart.png', proj)
  const k3 = canonicalFileKey('project-files/prj_demo/exports/chart.png', proj)
  const k4 = canonicalFileKey('session-files/s1/C:/proj/wt1/exports/chart.png', proj)
  assert.equal(k1, k2)
  assert.equal(k2, k3)
  assert.equal(k3, k4)

  const deduped = uniqueFileTargets(
    ['exports/chart.png', 'C:\\proj\\wt1\\exports\\chart.png', 'project-exports/prj_demo/chart.png'],
    proj,
    's1',
  )
  assert.equal(deduped.length, 1)

  const imgs = collectSessionImages(
    {
      id: 's1',
      projectId: 'prj_demo',
      projectPath: 'C:\\proj\\app',
      worktreePath: 'C:\\proj\\wt1',
      entries: [
        {
          id: 'u1',
          kind: 'user',
          text: 'check',
          at: '2026-12-30T00:00:00Z',
          attachments: [{ id: 'ft_11111111-1111-1111-1111-111111111111', name: 'ref.png', mime: 'image/png', size: 100 }],
        },
        {
          id: 'a1',
          kind: 'assistant',
          text: 'Generated `exports/chart.png` and `exports/chart.png` and `exports/summary.svg`.',
          at: '2026-12-30T00:00:05Z',
        },
      ],
    },
    [
      {
        id: 'art_1',
        title: 'Chart',
        kind: 'image',
        relPath: 'exports/chart.png',
        projectId: 'prj_demo',
        createdAt: 1,
        updatedAt: 2,
        target: 'project-exports/prj_demo/chart.png',
      },
    ],
  )
  assert.equal(imgs.length, 3, 'should keep 1 attachment + 2 unique generated images without duplicating chart.png')

  // Linux POSIX case sensitivity must NOT merge distinct A.png vs a.png or Exports/ vs exports/,
  // must keep main-checkout vs worktree distinct, and must keep POSIX /tmp/a.png vs tmp/a.png distinct
  const linuxProj = { id: 'prj_linux', path: '/srv/app', worktreePath: '/srv/wt1' }
  assert.notEqual(
    canonicalFileKey('/srv/app/exports/A.png', linuxProj),
    canonicalFileKey('/srv/app/exports/a.png', linuxProj),
  )
  assert.notEqual(
    canonicalFileKey('Exports/A.png', linuxProj),
    canonicalFileKey('exports/A.png', linuxProj),
    'POSIX Exports/A.png and exports/A.png must stay distinct',
  )
  assert.deepEqual(resolveChatFileTarget('Exports/A.png', linuxProj, 's1'), {
    mode: 'preview',
    target: 'project-files/prj_linux/Exports/A.png',
  })
  assert.deepEqual(resolveChatFileTarget('exports/A.png', linuxProj, 's1'), {
    mode: 'preview',
    target: 'project-exports/prj_linux/A.png',
  })
  assert.equal(
    uniqueFileTargets(['Exports/A.png', 'exports/A.png'], linuxProj, 's1').length,
    2,
  )
  assert.notEqual(
    canonicalFileKey('/srv/app/exports/A.png', linuxProj),
    canonicalFileKey('/srv/wt1/exports/A.png', linuxProj),
    'main checkout and active worktree files must not collide',
  )
  assert.notEqual(
    canonicalFileKey('/tmp/a.png', null),
    canonicalFileKey('tmp/a.png', null),
    'POSIX absolute /tmp/a.png must not collide with relative tmp/a.png',
  )
  // Wrapped session-files targets MUST preserve POSIX leading `/` across all consumers
  const wrappedAbs = resolveChatFileTarget('/tmp/a.png', null, 's1')
  const wrappedRel = resolveChatFileTarget('tmp/a.png', null, 's1')
  assert.equal(wrappedAbs.mode, 'preview')
  assert.equal(wrappedRel.mode, 'preview')
  assert.notEqual(
    canonicalFileKey(wrappedAbs.target, null),
    canonicalFileKey(wrappedRel.target, null),
    'session-files/s1//tmp/a.png must not collapse into tmp/a.png',
  )
  assert.equal(uniqueFileTargets(['/tmp/a.png', 'tmp/a.png'], null, 's1').length, 2)
  const posixImgs = collectSessionImages(
    {
      id: 's_posix_abs',
      projectId: null,
      projectPath: null,
      worktreePath: null,
      entries: [
        {
          id: 'a1',
          kind: 'assistant',
          text: 'Compare `/tmp/a.png` and `tmp/a.png`.',
          at: '2026-12-30T00:00:00Z',
        },
      ],
    },
    [],
  )
  assert.equal(posixImgs.length, 2, 'collectSessionImages must keep /tmp/a.png and tmp/a.png distinct')
  assert.notEqual(
    canvasAnnotationScopeKey('local', 's1', wrappedAbs.target, null),
    canvasAnnotationScopeKey('local', 's1', wrappedRel.target, null),
    'canvas annotation scope keys for /tmp/a.png and tmp/a.png must stay distinct',
  )
  const wtArtifact = {
    id: 'art_wt',
    title: 'A',
    kind: 'image',
    relPath: 'exports/A.png',
    projectId: 'prj_linux',
    createdAt: 1,
    updatedAt: 2,
    target: 'session-files/s1/exports/A.png',
  }
  assert.equal(
    publishedFile('/srv/app/exports/A.png', [wtArtifact], linuxProj, 's1'),
    undefined,
    'main checkout /srv/app/exports/A.png must not match active worktree artifact',
  )
  assert.equal(
    publishedFile('/srv/wt1/exports/A.png', [wtArtifact], linuxProj, 's1')?.id,
    'art_wt',
    'active worktree /srv/wt1/exports/A.png must match worktree artifact',
  )
  const linuxImgs = collectSessionImages(
    {
      id: 's_linux',
      projectId: 'prj_linux',
      projectPath: '/srv/app',
      worktreePath: '/srv/wt1',
      entries: [
        {
          id: 'a1',
          kind: 'assistant',
          text: 'Saved `Exports/A.png` and `exports/A.png`.',
          at: '2026-12-30T00:00:00Z',
        },
      ],
    },
    [],
  )
  assert.equal(linuxImgs.length, 2, 'Linux session image carousel must keep both Exports/A.png and exports/A.png')
  assert.equal(
    canonicalFileKey('/srv/wt1/exports/A.png', linuxProj),
    canonicalFileKey('session-files/s1//srv/wt1/exports/A.png', linuxProj),
  )
  assert.equal(
    canonicalFileKey('project-exports/prj_linux/A.png', linuxProj),
    canonicalFileKey('session-files/s1/exports/A.png', linuxProj),
  )
})

test('canvas annotations persist across cold reloads and >400 images while quotes report deliveryStatus accurately', async () => {
  const backing = new Map()
  const mockStorage = {
    get length() {
      return backing.size
    },
    key(index) {
      return Array.from(backing.keys())[index] ?? null
    },
    getItem(k) {
      return backing.has(k) ? backing.get(k) : null
    },
    setItem(k, v) {
      backing.set(k, String(v))
    },
    removeItem(k) {
      backing.delete(k)
    },
  }
  setCanvasAnnotationStorageForTest(mockStorage)
  try {
    const keyA = canvasAnnotationScopeKey('local', 's_canvas', 'exports/one.png', { id: 'prj_1' })
    const keyAAlias = canvasAnnotationScopeKey('local', 's_canvas', 'project-exports/prj_1/one.png', { id: 'prj_1' })
    assert.equal(keyA, keyAAlias)
    await addCanvasAnnotation(keyA, { id: 'pin1', nx: 0.3, ny: 0.4, note: 'check header', createdAt: '2026-12-30T00:00:00Z' })
    await updateCanvasAnnotation(keyAAlias, 'pin1', 'updated note')

    // Cold reload: wipe RAM hot cache and verify annotations reload cleanly from persistent storage
    resetCanvasAnnotationHotCacheForTest()
    assert.equal(getCanvasAnnotations(keyAAlias).length, 1)
    assert.equal(getCanvasAnnotations(keyAAlias)[0].note, 'updated note')

    // Annotate 405 additional images across sessions to overflow the 400-entry RAM hot cache
    for (let i = 0; i < 405; i++) {
      const k = canvasAnnotationScopeKey('local', `s_bulk_${i}`, `exports/img_${i}.png`, { id: 'prj_1' })
      await addCanvasAnnotation(k, { id: `p_${i}`, nx: 0.5, ny: 0.5, note: `note ${i}`, createdAt: '2026-12-30T00:00:00Z' })
    }
    // Image #1 must still be durably preserved on disk and rehydrated on read
    assert.equal(getCanvasAnnotations(keyA).length, 1)
    assert.equal(getCanvasAnnotations(keyA)[0].note, 'updated note')

    // Storage write failure (QuotaExceededError): surface persistError and protect unsaved edits from hot-cache eviction
    let failWrites = true
    const quotaStorage = {
      getItem(k) {
        return backing.has(k) ? backing.get(k) : null
      },
      setItem(k, v) {
        if (failWrites) throw new Error('QuotaExceededError')
        backing.set(k, String(v))
      },
      removeItem(k) {
        backing.delete(k)
      },
    }
    setCanvasAnnotationStorageForTest(quotaStorage)
    const keyQuota = canvasAnnotationScopeKey('local', 's_quota', 'exports/q.png', { id: 'prj_1' })
    await addCanvasAnnotation(keyQuota, { id: 'pq1', nx: 0.2, ny: 0.3, note: 'unsaved draft', createdAt: '2026-12-30T00:00:00Z' })
    assert.equal(getCanvasAnnotationError(keyQuota)?.kind, 'write_failed')
    // Churn hotCache with 405 clean images (temporarily allow writes on other buckets)
    failWrites = false
    for (let i = 0; i < 405; i++) {
      const k = canvasAnnotationScopeKey('local', `s_other_${i}`, `exports/o_${i}.png`, { id: 'prj_1' })
      await addCanvasAnnotation(k, { id: `po_${i}`, nx: 0.4, ny: 0.4, note: `ok ${i}`, createdAt: '2026-12-30T00:00:00Z' })
    }
    // Unsaved dirty entry must NEVER be evicted from RAM cache while still unpersisted
    assert.equal(getCanvasAnnotations(keyQuota).length, 1)
    assert.equal(getCanvasAnnotations(keyQuota)[0].note, 'unsaved draft')
    assert.equal(getCanvasAnnotationError(keyQuota)?.kind, 'write_failed')

    // Storage read failure / corrupt bucket: NEVER overwrite existing persisted payload on subsequent saves
    let rawWritten = false
    const corruptReadStorage = {
      getItem() {
        throw new Error('SecurityError: storage read blocked')
      },
      setItem() {
        rawWritten = true
      },
      removeItem() {
        rawWritten = true
      },
    }
    setCanvasAnnotationStorageForTest(corruptReadStorage)
    const keyBlocked = canvasAnnotationScopeKey('local', 's_existing', 'exports/new.png', { id: 'prj_1' })
    await addCanvasAnnotation(keyBlocked, { id: 'pnew', nx: 0.5, ny: 0.5, note: 'new pin', createdAt: '2026-12-30T00:00:00Z' })
    assert.equal(rawWritten, false, 'read failure must NEVER overwrite existing bucket in storage')
    assert.equal(getCanvasAnnotationError(keyBlocked)?.kind, 'read_failed')
    assert.equal(getCanvasAnnotations(keyBlocked).length, 1)

    // Cold-start read failure -> user adds pin on image A -> storage recovers -> save image B -> BOTH old + new pins on A MUST survive!
    const recoveryBacking = new Map()
    let failReads = false
    const recoveryStorage = {
      getItem(k) {
        if (failReads) throw new Error('Transient read error')
        return recoveryBacking.has(k) ? recoveryBacking.get(k) : null
      },
      setItem(k, v) {
        recoveryBacking.set(k, String(v))
      },
      removeItem(k) {
        recoveryBacking.delete(k)
      },
    }
    setCanvasAnnotationStorageForTest(recoveryStorage)
    const keyRecA = canvasAnnotationScopeKey('local', 's_rec', 'exports/a.png', { id: 'prj_1' })
    const keyRecB = canvasAnnotationScopeKey('local', 's_rec', 'exports/b.png', { id: 'prj_1' })
    await addCanvasAnnotation(keyRecA, { id: 'old_pin', nx: 0.1, ny: 0.1, note: 'original pin', createdAt: '2026-12-30T00:00:00Z' })
    // Simulate cold start + read failure when user adds new pin to A
    resetCanvasAnnotationHotCacheForTest()
    failReads = true
    assert.equal(getCanvasAnnotations(keyRecA).length, 0)
    await addCanvasAnnotation(keyRecA, { id: 'new_pin', nx: 0.8, ny: 0.8, note: 'added offline', createdAt: '2026-12-30T00:01:00Z' })
    assert.equal(getCanvasAnnotationError(keyRecA)?.kind, 'read_failed')
    // Storage recovers, user saves image B in same session -> flushes pending delta onto disk's old_pin!
    failReads = false
    await addCanvasAnnotation(keyRecB, { id: 'b_pin', nx: 0.5, ny: 0.5, note: 'on B', createdAt: '2026-12-30T00:02:00Z' })
    // Simulate cold reload and verify BOTH old_pin AND new_pin survived on image A
    resetCanvasAnnotationHotCacheForTest()
    assert.deepEqual(
      getCanvasAnnotations(keyRecA).map((p) => p.id),
      ['old_pin', 'new_pin'],
      'recovery after cold-start read failure must merge pending pins without overwriting original disk pins',
    )
    assert.equal(getCanvasAnnotationError(keyRecA), null)

    // Only first read fails, second read (inside addCanvasAnnotation) succeeds -> must still keep old_pin!
    resetCanvasAnnotationHotCacheForTest()
    let failOnce = true
    const failOnceStorage = {
      getItem(k) {
        if (failOnce) {
          failOnce = false
          throw new Error('First read glitch')
        }
        return recoveryBacking.has(k) ? recoveryBacking.get(k) : null
      },
      setItem(k, v) {
        recoveryBacking.set(k, String(v))
      },
      removeItem(k) {
        recoveryBacking.delete(k)
      },
    }
    setCanvasAnnotationStorageForTest(failOnceStorage)
    assert.equal(getCanvasAnnotations(keyRecA).length, 0)
    await addCanvasAnnotation(keyRecA, { id: 'third_pin', nx: 0.3, ny: 0.3, note: 'third', createdAt: '2026-12-30T00:03:00Z' })
    resetCanvasAnnotationHotCacheForTest()
    assert.deepEqual(
      getCanvasAnnotations(keyRecA).map((p) => p.id),
      ['old_pin', 'new_pin', 'third_pin'],
    )

    // Partial corruption in bucket must NOT be silently overwritten when saving another image
    const partialBacking = new Map()
    const partialBucketKey = Array.from(recoveryBacking.keys())[0]
    const corruptRaw = '{"project-exports/prj_1/good.png":[{"id":"g1","nx":0.1,"ny":0.1,"note":"ok","createdAt":"2026-12-30T00:00:00Z"}],"project-exports/prj_1/bad.png":"corrupt"}'
    partialBacking.set(partialBucketKey, corruptRaw)
    setCanvasAnnotationStorageForTest({
      getItem: (k) => (partialBacking.has(k) ? partialBacking.get(k) : null),
      setItem: (k, v) => partialBacking.set(k, String(v)),
      removeItem: (k) => partialBacking.delete(k),
    })
    await addCanvasAnnotation(keyRecB, { id: 'b2', nx: 0.2, ny: 0.2, note: 'touch', createdAt: '2026-12-30T00:04:00Z' })
    assert.equal(partialBacking.get(partialBucketKey), corruptRaw, 'partially corrupt bucket must not be silently overwritten')
    assert.equal(getCanvasAnnotationError(keyRecB)?.kind, 'read_failed')

    // Two-window concurrent storage test: Window 1 read fails -> read recovers -> quota write fails ->
    // Window 2 frees space & saves pinW2 on image A -> Window 1 saves image B -> ALL 3 pins MUST survive!
    const sharedBacking = new Map()
    let w1FailReads = false
    let w1FailWrites = false
    const w1Storage = {
      getItem(k) {
        if (w1FailReads) throw new Error('W1 read error')
        return sharedBacking.has(k) ? sharedBacking.get(k) : null
      },
      setItem(k, v) {
        if (w1FailWrites) throw new Error('QuotaExceededError')
        sharedBacking.set(k, String(v))
      },
      removeItem(k) {
        sharedBacking.delete(k)
      },
    }
    setCanvasAnnotationStorageForTest(w1Storage)
    const key2wA = canvasAnnotationScopeKey('local', 's_2w', 'exports/a.png', { id: 'prj_1' })
    const key2wB = canvasAnnotationScopeKey('local', 's_2w', 'exports/b.png', { id: 'prj_1' })
    await addCanvasAnnotation(key2wA, { id: 'orig', nx: 0.1, ny: 0.1, note: 'orig', createdAt: '2026-12-30T00:00:00Z' })
    // Cold start on Window 1, read fails, add offline pinW1
    resetCanvasAnnotationHotCacheForTest()
    w1FailReads = true
    await addCanvasAnnotation(key2wA, { id: 'w1_off', nx: 0.2, ny: 0.2, note: 'w1 offline', createdAt: '2026-12-30T00:01:00Z' })
    assert.equal(getCanvasAnnotationError(key2wA)?.kind, 'read_failed')
    // Read recovers on Window 1, but write fails with QuotaExceededError -> MUST keep pendingOps, NOT freeze snapshot
    w1FailReads = false
    w1FailWrites = true
    await updateCanvasAnnotation(key2wA, 'w1_off', 'w1 offline edited')
    assert.equal(getCanvasAnnotationError(key2wA)?.kind, 'write_failed')
    // Window 2 writes another pin directly to shared storage (simulating second window freeing space and saving)
    const sharedBucketKey = Array.from(sharedBacking.keys())[0]
    const w2Bucket = JSON.parse(sharedBacking.get(sharedBucketKey))
    const aFileKey = Object.keys(w2Bucket)[0]
    w2Bucket[aFileKey].push({ id: 'w2_saved', nx: 0.9, ny: 0.9, note: 'from window 2', createdAt: '2026-12-30T00:02:00Z' })
    sharedBacking.set(sharedBucketKey, JSON.stringify(w2Bucket))
    // Space is now free: Window 1 saves image B -> replays pendingOps onto FRESH disk containing orig + w2_saved
    w1FailWrites = false
    await addCanvasAnnotation(key2wB, { id: 'b1', nx: 0.5, ny: 0.5, note: 'on B', createdAt: '2026-12-30T00:03:00Z' })
    assert.equal(getCanvasAnnotationError(key2wA), null)
    // Reload from disk and verify orig, w2_saved, AND w1_off (edited) ALL survived!
    resetCanvasAnnotationHotCacheForTest()
    const reloadedA = getCanvasAnnotations(key2wA)
    assert.deepEqual(
      reloadedA.map((p) => [p.id, p.note]),
      [
        ['orig', 'orig'],
        ['w2_saved', 'from window 2'],
        ['w1_off', 'w1 offline edited'],
      ],
      'two-window recovery after read+quota failure must preserve Window 2 saved pins alongside Window 1 edits',
    )

    // Fail-closed when Web Locks is unavailable OR throws: NEVER perform unlocked whole-bucket overwrite!
    const noLockBacking = new Map()
    let noLockWrites = 0
    const keyNoLock = canvasAnnotationScopeKey('local', 's_nolock', 'exports/a.png', { id: 'prj_1' })
    setCanvasAnnotationStorageForTest({
      getItem: (k) => (noLockBacking.has(k) ? noLockBacking.get(k) : null),
      setItem: (k, v) => {
        noLockWrites++
        noLockBacking.set(k, String(v))
      },
      removeItem: (k) => noLockBacking.delete(k),
    })
    // Seed existing pin from another window under normal lock
    await addCanvasAnnotation(keyNoLock, { id: 'orig', nx: 0.1, ny: 0.1, note: 'orig', createdAt: '2026-12-30T00:00:00Z' })
    const savedBeforeNoLock = noLockBacking.get(Array.from(noLockBacking.keys())[0])
    noLockWrites = 0
    // Simulate environment with NO Web Locks -> must fail closed, zero writes, surface lock_unavailable, preserve RAM edits
    setCanvasAnnotationLockForTest(null)
    await addCanvasAnnotation(keyNoLock, { id: 'w1_nolock', nx: 0.3, ny: 0.3, note: 'memory only', createdAt: '2026-12-30T00:01:00Z' })
    assert.equal(noLockWrites, 0, 'unlocked environment must NEVER overwrite disk bucket')
    assert.equal(noLockBacking.get(Array.from(noLockBacking.keys())[0]), savedBeforeNoLock)
    assert.equal(getCanvasAnnotationError(keyNoLock)?.kind, 'lock_unavailable')
    assert.equal(getCanvasAnnotations(keyNoLock).length, 2)
    // Simulate Web Locks throwing SecurityError -> must ALSO fail closed without unlocked overwrite
    setCanvasAnnotationLockForTest(async () => {
      throw new Error('SecurityError: locks blocked')
    })
    await addCanvasAnnotation(keyNoLock, { id: 'w1_lockerr', nx: 0.4, ny: 0.4, note: 'lock err', createdAt: '2026-12-30T00:02:00Z' })
    assert.equal(noLockWrites, 0, 'throwing Web Locks must NEVER fall back to unlocked overwrite')
    assert.equal(getCanvasAnnotationError(keyNoLock)?.kind, 'lock_unavailable')
    // Once Web Locks recovers, pending ops flush cleanly onto disk!
    setCanvasAnnotationLockForTest(undefined)
    await addCanvasAnnotation(keyNoLock, { id: 'w1_rec', nx: 0.5, ny: 0.5, note: 'recovered', createdAt: '2026-12-30T00:03:00Z' })
    assert.equal(getCanvasAnnotationError(keyNoLock), null)
    resetCanvasAnnotationHotCacheForTest()
    assert.deepEqual(
      getCanvasAnnotations(keyNoLock).map((p) => p.id),
      ['orig', 'w1_nolock', 'w1_lockerr', 'w1_rec'],
    )

    // Clear epoch fence: add(before) -> clear() -> add(after) without awaiting in between MUST keep `after` on disk!
    const clearBacking = new Map()
    setCanvasAnnotationStorageForTest({
      getItem: (k) => (clearBacking.has(k) ? clearBacking.get(k) : null),
      setItem: (k, v) => clearBacking.set(k, String(v)),
      removeItem: (k) => clearBacking.delete(k),
    })
    const keyFence = canvasAnnotationScopeKey('local', 's_fence', 'exports/a.png', { id: 'prj_1' })
    const p1 = addCanvasAnnotation(keyFence, { id: 'before', nx: 0.1, ny: 0.1, note: 'before', createdAt: '2026-12-30T00:00:00Z' })
    const p2 = clearSessionCanvasAnnotations('local', 's_fence')
    const p3 = addCanvasAnnotation(keyFence, { id: 'after', nx: 0.8, ny: 0.8, note: 'after', createdAt: '2026-12-30T00:01:00Z' })
    await Promise.all([p1, p2, p3])
    await flushCanvasAnnotationsForTest()
    resetCanvasAnnotationHotCacheForTest()
    assert.deepEqual(
      getCanvasAnnotations(keyFence).map((p) => p.id),
      ['after'],
      'clear() epoch fence must never delete pins added after clear()',
    )
    assert.equal(getCanvasAnnotationError(keyFence), null)

    // Cross-window storage event must notify blank canvases (0 pins previously -> not in hotCache)
    const blankBacking = new Map()
    setCanvasAnnotationStorageForTest({
      getItem: (k) => (blankBacking.has(k) ? blankBacking.get(k) : null),
      setItem: (k, v) => blankBacking.set(k, String(v)),
      removeItem: (k) => blankBacking.delete(k),
    })
    const keyBlank = canvasAnnotationScopeKey('local', 's_blank', 'exports/fresh.png', { id: 'prj_1' })
    assert.equal(getCanvasAnnotations(keyBlank).length, 0)
    const eventBus = new EventTarget()
    const origAdd = globalThis.addEventListener
    const origRemove = globalThis.removeEventListener
    const origDispatch = globalThis.dispatchEvent
    globalThis.addEventListener = eventBus.addEventListener.bind(eventBus)
    globalThis.removeEventListener = eventBus.removeEventListener.bind(eventBus)
    globalThis.dispatchEvent = eventBus.dispatchEvent.bind(eventBus)
    let notifyCount = 0
    const unsubBlank = subscribeCanvasAnnotationsForTest(() => {
      notifyCount++
    })
    try {
      const blankBucketKey = 'hsocial:canvas-pins:v1:local:s_blank'
      blankBacking.set(
        blankBucketKey,
        JSON.stringify({
          'project-exports/prj_1/fresh.png': [
            { id: 'from_w2', nx: 0.5, ny: 0.5, note: 'first pin from w2', createdAt: '2026-12-30T00:00:00Z' },
          ],
        }),
      )
      const ev = new Event('storage')
      Object.defineProperty(ev, 'key', { value: blankBucketKey })
      globalThis.dispatchEvent(ev)
      assert.equal(notifyCount, 1, 'matching storage event must notify blank subscribed canvas')
      assert.deepEqual(
        getCanvasAnnotations(keyBlank).map((p) => p.id),
        ['from_w2'],
      )
    } finally {
      unsubBlank()
      globalThis.addEventListener = origAdd
      globalThis.removeEventListener = origRemove
      globalThis.dispatchEvent = origDispatch
    }

    // Cross-window Web Locks serialization: ops appended during async lock wait are preserved and flushed
    const lockBacking = new Map()
    const lockQueue = new Map()
    const fakeWebLock = async (name, fn) => {
      const prev = lockQueue.get(name) ?? Promise.resolve()
      let release = () => {}
      const gate = new Promise((r) => {
        release = r
      })
      lockQueue.set(name, prev.then(() => gate))
      await prev
      try {
        return await fn()
      } finally {
        release()
      }
    }
    setCanvasAnnotationLockForTest(fakeWebLock)
    setCanvasAnnotationStorageForTest({
      getItem: (k) => (lockBacking.has(k) ? lockBacking.get(k) : null),
      setItem: (k, v) => lockBacking.set(k, String(v)),
      removeItem: (k) => lockBacking.delete(k),
    })
    const keyLockA = canvasAnnotationScopeKey('local', 's_lock', 'exports/a.png', { id: 'prj_1' })
    void addCanvasAnnotation(keyLockA, { id: 'lk1', nx: 0.1, ny: 0.1, note: 'one', createdAt: '2026-12-30T00:00:00Z' })
    void addCanvasAnnotation(keyLockA, { id: 'lk2', nx: 0.2, ny: 0.2, note: 'two', createdAt: '2026-12-30T00:01:00Z' })
    await flushCanvasAnnotationsForTest()
    resetCanvasAnnotationHotCacheForTest()
    assert.deepEqual(
      getCanvasAnnotations(keyLockA).map((p) => p.id),
      ['lk1', 'lk2'],
      'Web Locks serialized flush must preserve concurrent ops queued during async lock wait',
    )
    setCanvasAnnotationLockForTest(undefined)

    // Completely unavailable localStorage (null / getter throws) must report storage_unavailable & survive >405 image writes
    setCanvasAnnotationStorageForTest(null)
    const keyNoSt0 = canvasAnnotationScopeKey('local', 's_nost_0', 'exports/n0.png', { id: 'prj_1' })
    await addCanvasAnnotation(keyNoSt0, { id: 'n0', nx: 0.5, ny: 0.5, note: 'keep me', createdAt: '2026-12-30T00:00:00Z' })
    assert.equal(getCanvasAnnotationError(keyNoSt0)?.kind, 'storage_unavailable')
    for (let i = 1; i <= 405; i++) {
      const k = canvasAnnotationScopeKey('local', `s_nost_${i}`, `exports/n_${i}.png`, { id: 'prj_1' })
      await addCanvasAnnotation(k, { id: `n_${i}`, nx: 0.5, ny: 0.5, note: `p ${i}`, createdAt: '2026-12-30T00:00:00Z' })
    }
    assert.equal(getCanvasAnnotations(keyNoSt0).length, 1, 'earliest pin must survive >405 writes when storage is unavailable')
    assert.equal(getCanvasAnnotationError(keyNoSt0)?.kind, 'storage_unavailable')

    setCanvasAnnotationStorageForTest(mockStorage)
    await clearSessionCanvasAnnotations('local', 's_canvas')
    resetCanvasAnnotationHotCacheForTest()
    assert.equal(getCanvasAnnotations(keyA).length, 0)
  } finally {
    setCanvasAnnotationLockForTest(undefined)
    setCanvasAnnotationStorageForTest(undefined)
    resetCanvasAnnotationHotCacheForTest()
  }

  // Peer sync result classification must trust backend attemptedDomains/succeededDomains/staleDomains instead of local toggles
  const mkRes = (patch) => ({
    hostId: 'peer1',
    ok: true,
    wikiPulled: 0,
    wikiPushed: 0,
    memoryPulled: 0,
    memoryPushed: 0,
    conflicts: 0,
    ...patch,
  })
  assert.equal(
    classifyPeerSyncResults([
      mkRes({ ok: false, attemptedDomains: ['wiki'], succeededDomains: [], staleDomains: ['wiki'], needsResync: true, errors: [] }),
    ]).kind,
    'needs_resync',
    'concurrent stale batch rejection must surface needs_resync instead of up_to_date or synced',
  )
  // Same-peer mixed wiki stale + memory hard error must count resyncCount=1 AND keep hard error detail
  const mixedSamePeer = classifyPeerSyncResults([
    mkRes({
      ok: false,
      attemptedDomains: ['wiki', 'memory'],
      succeededDomains: [],
      staleDomains: ['wiki'],
      needsResync: true,
      errors: [{ domain: 'memory', message: 'memory failed' }],
      domainErrors: { memory: 'memory failed' },
    }),
  ])
  assert.equal(mixedSamePeer.kind, 'all_failed')
  assert.equal(mixedSamePeer.failedCount, 1)
  assert.equal(mixedSamePeer.resyncCount, 1)
  assert.match(mixedSamePeer.firstFailureDetail || '', /memory failed/)

  // Cross-peer peer A stale + peer B hard error must surface partial_failed with failedCount=1 AND resyncCount=1
  const mixedTwoPeers = classifyPeerSyncResults([
    mkRes({
      hostId: 'peerA',
      ok: false,
      attemptedDomains: ['wiki'],
      succeededDomains: [],
      staleDomains: ['wiki'],
      needsResync: true,
      errors: [],
    }),
    mkRes({
      hostId: 'peerB',
      ok: false,
      attemptedDomains: ['memory'],
      succeededDomains: [],
      staleDomains: [],
      errors: [{ domain: 'memory', message: 'peerB error' }],
      domainErrors: { memory: 'peerB error' },
    }),
  ])
  assert.equal(mixedTwoPeers.kind, 'partial_failed')
  assert.equal(mixedTwoPeers.okCount, 0)
  assert.equal(mixedTwoPeers.failedCount, 1)
  assert.equal(mixedTwoPeers.resyncCount, 1)
  assert.match(mixedTwoPeers.firstFailureDetail || '', /peerB error/)

  // Subset-domain round (Memory up-to-date) while Wiki still has unresolved peer error MUST NOT report up_to_date!
  const subsetWithUnresolved = classifyPeerSyncResults(
    [
      mkRes({
        hostId: 'peer1',
        ok: true,
        attemptedDomains: ['memory'],
        succeededDomains: ['memory'],
        staleDomains: [],
        errors: [],
      }),
    ],
    [
      {
        hostId: 'peer1',
        name: 'Peer 1',
        online: true,
        revoked: false,
        grant: 'full',
        mode: 'auto',
        state: 'error',
        lastSyncAt: '2026-12-30T00:00:00Z',
        lastError: '检测到并发修改，需要重新同步',
        wikiPulled: 0,
        wikiPushed: 0,
        memoryPulled: 0,
        memoryPushed: 0,
        conflictCount: 0,
      },
    ],
  )
  assert.equal(subsetWithUnresolved.kind, 'partial_unresolved')
  assert.equal(subsetWithUnresolved.unresolvedCount, 1)
  assert.deepEqual(subsetWithUnresolved.completedDomains, ['memory'])
  assert.equal(subsetWithUnresolved.unresolvedErrorDetail, '检测到并发修改，需要重新同步')

  // Multi-peer mixed: Peer A synced memory with historical unresolved Wiki error + Peer B failed memory ->
  // toast MUST surface BOTH Peer B's failure AND Peer A's unresolved historical error!
  const mixedUnresolvedAndFailed = classifyPeerSyncResults(
    [
      mkRes({
        hostId: 'peerA',
        ok: true,
        attemptedDomains: ['memory'],
        succeededDomains: ['memory'],
        staleDomains: [],
        errors: [],
      }),
      mkRes({
        hostId: 'peerB',
        ok: false,
        attemptedDomains: ['memory'],
        succeededDomains: [],
        staleDomains: [],
        errors: [{ domain: 'memory', message: 'memory failed on B' }],
        domainErrors: { memory: 'memory failed on B' },
      }),
    ],
    [
      {
        hostId: 'peerA',
        name: 'Peer A',
        online: true,
        revoked: false,
        grant: 'full',
        mode: 'auto',
        state: 'error',
        lastSyncAt: '2026-12-30T00:00:00Z',
        lastError: '检测到并发修改，需要重新同步',
        wikiPulled: 0,
        wikiPushed: 0,
        memoryPulled: 0,
        memoryPushed: 0,
        conflictCount: 0,
      },
      {
        hostId: 'peerB',
        name: 'Peer B',
        online: true,
        revoked: false,
        grant: 'full',
        mode: 'auto',
        state: 'error',
        lastSyncAt: null,
        lastError: 'memory failed on B',
        wikiPulled: 0,
        wikiPushed: 0,
        memoryPulled: 0,
        memoryPushed: 0,
        conflictCount: 0,
      },
    ],
  )
  assert.equal(mixedUnresolvedAndFailed.kind, 'partial_failed')
  assert.equal(mixedUnresolvedAndFailed.failedCount, 1)
  assert.equal(mixedUnresolvedAndFailed.unresolvedCount, 1)
  const mixedToast = buildPeerSyncToast(mixedUnresolvedAndFailed, (zh) => zh)
  assert.match(mixedToast.title, /异常 1 台/)
  assert.match(mixedToast.title, /1 台有历史未解决异常/)
  assert.match(mixedToast.detail || '', /memory failed on B/)
  assert.match(mixedToast.detail || '', /记忆/)
  assert.match(mixedToast.detail || '', /检测到并发修改，需要重新同步/)

  // Multi-peer needs_resync + historical unresolved peer must ALSO surface both in toast
  const resyncPlusUnresolved = classifyPeerSyncResults(
    [
      mkRes({
        hostId: 'peerA',
        ok: true,
        attemptedDomains: ['memory'],
        succeededDomains: ['memory'],
        staleDomains: [],
        errors: [],
      }),
      mkRes({
        hostId: 'peerC',
        ok: false,
        attemptedDomains: ['wiki'],
        succeededDomains: [],
        staleDomains: ['wiki'],
        needsResync: true,
        errors: [],
      }),
    ],
    [
      {
        hostId: 'peerA',
        name: 'Peer A',
        online: true,
        revoked: false,
        grant: 'full',
        mode: 'auto',
        state: 'error',
        lastSyncAt: '2026-12-30T00:00:00Z',
        lastError: '历史 Wiki 同步异常',
        wikiPulled: 0,
        wikiPushed: 0,
        memoryPulled: 0,
        memoryPushed: 0,
        conflictCount: 0,
      },
    ],
  )
  assert.equal(resyncPlusUnresolved.kind, 'needs_resync')
  assert.equal(resyncPlusUnresolved.unresolvedCount, 1)
  const resyncToast = buildPeerSyncToast(resyncPlusUnresolved, (zh) => zh)
  assert.match(resyncToast.title, /检测到并发修改，需要重新同步/)
  assert.match(resyncToast.title, /1 台已完成 记忆/)
  assert.match(resyncToast.detail || '', /历史 Wiki 同步异常/)
  assert.equal(
    classifyPeerSyncResults([
      mkRes({
        ok: false,
        attemptedDomains: ['wiki'],
        succeededDomains: [],
        errors: [{ domain: 'wiki', message: 'boom' }],
        domainErrors: { wiki: 'boom' },
      }),
    ]).kind,
    'all_failed',
    'when only wiki was actually attempted and failed, must report all_failed (never partial_failed)',
  )
  assert.equal(
    classifyPeerSyncResults([
      mkRes({ ok: false, attemptedDomains: ['wiki', 'memory'], succeededDomains: ['memory'], domainErrors: { wiki: 'boom' } }),
    ]).kind,
    'partial_failed',
    'when memory succeeded and wiki failed, must report partial_failed',
  )
  assert.equal(
    classifyPeerSyncResults([mkRes({ ok: true, skipped: 'no_common_domains', attemptedDomains: [], succeededDomains: [] })]).kind,
    'all_skipped',
  )
  assert.equal(
    classifyPeerSyncResults([
      mkRes({ hostId: 'p1', ok: true, attemptedDomains: ['wiki'], succeededDomains: ['wiki'] }),
      mkRes({ hostId: 'p2', ok: true, skipped: true, attemptedDomains: [], succeededDomains: [] }),
    ]).kind,
    'up_to_date_with_skipped',
  )

  // Quote with no active scope and no composer listener must report deliveryStatus === 'no_target'
  setActiveQuoteTargetScope(null)
  const dropped = pushSelectionQuote({ text: 'orphan quote', sourceLabel: 'Doc', sourceKind: 'file' })
  assert.equal(dropped.deliveryStatus, 'no_target')

  // Scoped quote queue must never leak across hosts or unrelated sessions
  setActiveQuoteTargetScope('hostA:s1')
  const queued = pushSelectionQuote({ text: 'secret note for s1', sourceLabel: 'Doc', sourceKind: 'file' })
  assert.equal(queued.deliveryStatus, 'queued')
  const receivedOther = []
  const unsubOther = subscribeSelectionQuotes((q) => receivedOther.push(q.text), 'hostB:s2')
  assert.equal(receivedOther.length, 0, 'quote bound to hostA:s1 must not leak to hostB:s2')
  unsubOther()

  const receivedS1 = []
  const unsubS1 = subscribeSelectionQuotes((q) => receivedS1.push(q.text), 'hostA:s1')
  assert.deepEqual(receivedS1, ['secret note for s1'])
  const delivered = pushSelectionQuote({ text: 'live note for s1', sourceLabel: 'Doc', sourceKind: 'file' })
  assert.equal(delivered.deliveryStatus, 'delivered')
  assert.deepEqual(receivedS1, ['secret note for s1', 'live note for s1'])
  unsubS1()
  setActiveQuoteTargetScope(null)
})

test('spatial-grid force layout handles 1200-node Wiki graphs swiftly and deterministically', () => {
  const nodes = Array.from({ length: 1200 }, (_, i) => ({
    id: `p_${i}`,
    title: `Page ${i}`,
    tags: i % 5 === 0 ? ['arch'] : [],
    degree: 2,
  }))
  const edges = Array.from({ length: 1199 }, (_, i) => ({ source: `p_${i}`, target: `p_${i + 1}` }))
  const t0 = performance.now()
  const layout = computeForceGraphLayout({ vaultId: 'global', nodes, edges }, { width: 1120, height: 680 })
  const elapsed = performance.now() - t0
  assert.equal(layout.nodes.length, 1200)
  assert.ok(elapsed < 400, `expected spatial-grid 1200-node layout < 400ms, got ${elapsed.toFixed(1)}ms`)
})


const annotationPin = id => ({ id, nx: 0.2, ny: 0.5, note: id, createdAt: '2026-12-30T00:00:00Z' })

async function annotationClearFixture(t, session) {
  const disk = new Map()
  const storage = {
    getItem: key => disk.get(key) ?? null,
    setItem: (key, value) => disk.set(key, value),
    removeItem: key => disk.delete(key),
  }
  const lock = async (_, task) => task()
  setCanvasAnnotationStorageForTest(storage)
  setCanvasAnnotationLockForTest(lock)
  t.after(async () => {
    await flushCanvasAnnotationsForTest()
    setCanvasAnnotationLockForTest(undefined)
    setCanvasAnnotationStorageForTest(undefined)
  })
  const key = canvasAnnotationScopeKey('local', session, 'exports/a.png')
  const other = canvasAnnotationScopeKey('local', session, 'exports/b.png')
  const ids = scope => getCanvasAnnotations(scope).map(pin => pin.id)
  await addCanvasAnnotation(key, annotationPin('before'))
  assert.deepEqual(ids(key), ['before'])
  return { key, other, ids, storage, disk, lock, clear: () => clearSessionCanvasAnnotations('local', session) }
}

test('round9 subscribed canvas never reloads stale pins while the clear lock is pending', async t => {
  const { key, ids, disk, clear } = await annotationClearFixture(t, 'pending-clear')
  const seen = []
  const stop = subscribeCanvasAnnotationsForTest(() => seen.push(ids(key)))
  t.after(stop)
  const pending = clear()
  const during = ids(key)
  assert.equal(disk.size, 1)
  await pending
  assert.equal(disk.size, 0)
  assert.deepEqual(during, [])
  assert.deepEqual(seen, [[], []])
  assert.deepEqual(ids(key), [])
  assert.equal(getCanvasAnnotationError(key), null)
})

test('round9 consecutive clears isolate newer pins including an add from a synchronous subscriber', async t => {
  const { key, ids, clear } = await annotationClearFixture(t, 'two-clears')
  const first = clear()
  const stop = subscribeCanvasAnnotationsForTest(() => {
    stop()
    void addCanvasAnnotation(key, annotationPin('after'))
  })
  t.after(stop)
  const second = clear()
  const during = ids(key)
  await Promise.all([first, second])
  await flushCanvasAnnotationsForTest()
  assert.deepEqual(during, ['after'])
  resetCanvasAnnotationHotCacheForTest()
  assert.deepEqual(ids(key), ['after'])
})

for (const mode of ['no-lock', 'lock-rejected', 'remove-failed']) {
  test(`round9 canvas clear reports ${mode} and keeps later edits`, async t => {
    const { key, other, storage, lock, ids, clear } = await annotationClearFixture(t, mode)
    const remove = storage.removeItem
    if (mode === 'remove-failed') storage.removeItem = () => { throw new Error('cannot delete') }
    else setCanvasAnnotationLockForTest(mode === 'no-lock' ? null : async () => { throw new Error('lock refused') })
    const errors = []
    const stop = subscribeCanvasAnnotationsForTest(() => errors.push(getCanvasAnnotationError(key)?.kind))
    t.after(stop)
    const pending = clear()
    const added = addCanvasAnnotation(other, annotationPin('after'))
    assert.deepEqual(ids(other), ['after'])
    await Promise.all([pending, added])
    const kind = mode === 'remove-failed' ? 'write_failed' : 'lock_unavailable'
    assert.equal(getCanvasAnnotationError(key)?.kind, kind)
    assert.ok(errors.includes(kind))
    assert.deepEqual(ids(key), ['before'])
    assert.deepEqual(ids(other), ['after'])
    storage.removeItem = remove
    setCanvasAnnotationLockForTest(lock)
    await updateCanvasAnnotation(other, 'after', 'saved')
    resetCanvasAnnotationHotCacheForTest()
    assert.equal(getCanvasAnnotations(other)[0].note, 'saved')
    assert.equal(getCanvasAnnotationError(key)?.kind, kind)
    await clear()
    assert.equal(getCanvasAnnotationError(key), null)
    assert.deepEqual(ids(key), [])
    assert.deepEqual(ids(other), [])
  })
}

test('round9 resync toast distinguishes two concurrent peers from one unresolved Memory-only peer', () => {
  const summary = classifyPeerSyncResults([
    { hostId: 'a', ok: true, attemptedDomains: ['memory'], succeededDomains: ['memory'] },
    ...['b', 'c'].map(hostId => ({ hostId, ok: false, attemptedDomains: ['wiki'], succeededDomains: [],
      staleDomains: ['wiki'], needsResync: true })),
  ], [{ hostId: 'a', state: 'error', lastError: 'Wiki' }])
  assert.equal(summary.kind, 'needs_resync')
  assert.equal(summary.resyncCount, 2)
  assert.equal(summary.unresolvedCount, 1)
  const zh = buildPeerSyncToast(summary, zh => zh).title
  const en = buildPeerSyncToast(summary, (_, en) => en).title
  assert.match(zh, /2 台.*并发修改/)
  assert.match(zh, /1 台已完成 记忆/)
  assert.match(en, /2 devices.*concurrent edits/i)
  assert.match(en, /1 .*synced Memory/)
})
