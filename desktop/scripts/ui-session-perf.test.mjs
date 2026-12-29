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
import { extractIslandAttentionEntries } from '../src/lib/island-queue.ts'
import {
  getSidePanelDescriptor,
  getWorkbenchViewDescriptor,
  SIDE_PANEL_REGISTRY,
  WORKBENCH_VIEW_REGISTRY,
} from '../src/app/workbench-descriptors.ts'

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

