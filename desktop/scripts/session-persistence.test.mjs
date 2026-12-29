import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { DashboardStore } from '../bridge/dashboard-store.mjs'
import { AcpHost } from '../bridge/acp-host.mjs'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/lib/session-organize.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const {
  getTimeBucket,
  matchesSessionQuery,
  buildSessionTree,
  sliceVisibleRoots,
  groupByTimeBucket,
  isScheduledSession,
  collectScheduledSessionIds,
  getScheduleGroupInfo,
  stripScheduleTitlePrefix,
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)

function withTempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hsocial-session-persist-'))
  const prev = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = dir
  t.after(() => {
    if (prev === undefined) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = prev
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })
  return dir
}

test('Split per-session storage retains >30 sessions without eviction and keeps store.json slim', (t) => {
  const home = withTempHome(t)
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent: () => {} })

  for (let i = 0; i < 45; i++) {
    const s = host.createSession({ title: `会话 #${i + 1}`, agentId: 'codex' })
    s.entries.push({ id: `u_${i}`, kind: 'user', text: `第 ${i + 1} 个任务`, at: new Date(Date.now() + i * 1000).toISOString() })
    store.upsertSession(s)
  }
  assert.equal(store.state.acpSessions.length, 45, '超过 30 条时不得截断会话')
  assert.equal(store.saveNow(), true)

  const sessionsDir = join(home, 'dashboard', 'sessions')
  const indexPath = join(sessionsDir, 'index.json')
  assert.ok(existsSync(indexPath), '应写入轻量会话索引 sessions/index.json')
  const storeRaw = JSON.parse(readFileSync(join(home, 'dashboard', 'store.json'), 'utf8'))
  assert.equal(storeRaw.version, 4)
  assert.equal(storeRaw.acpSessions, undefined, 'store.json v4 不应再内嵌巨量 acpSessions 正文')

  const perFiles = readdirSync(sessionsDir).filter((f) => f.endsWith('.json') && f !== 'index.json')
  assert.equal(perFiles.length, 45, '每个会话应单独落盘为 sessions/<id>.json')
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(sessionsDir, perFiles[0])).mode & 0o777, 0o600)
  }

  const reloaded = new DashboardStore(() => {})
  assert.equal(reloaded.state.acpSessions.length, 45, '重启重载后全部 45 个会话都必须完整保留')
  assert.equal(reloaded.listSessions().length, 45)
})

test('Migrates legacy v3 inline store.json and recovers orphaned .ndjson sessions into Archived without resurrecting deleted ones', (t) => {
  const home = withTempHome(t)
  const dashDir = join(home, 'dashboard')
  const sessionsDir = join(dashDir, 'sessions')
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })

  // Legacy v3 store.json with one inline session
  writeFileSync(
    join(dashDir, 'store.json'),
    JSON.stringify({
      version: 3,
      hotSnapshots: {},
      datasets: [],
      operations: [],
      acpSessions: [
        {
          id: 'acp_legacy_01',
          title: '旧版内嵌会话',
          agentId: 'antigravity',
          modelId: 'gemini-neon',
          permissionMode: 'full',
          createdAt: '2026-12-24T08:00:00.000Z',
          updatedAt: '2026-12-24T08:05:00.000Z',
          entries: [{ id: 'u1', kind: 'user', text: '旧版消息', at: '2026-12-24T08:00:00.000Z' }],
          queuedPrompts: [],
        },
      ],
    }),
    { mode: 0o600 },
  )

  // Orphaned .ndjson file evicted by the legacy 30-session cap
  const ndjsonLines = [
    { seq: 1, id: 'ev_1', type: 'turn.start', at: '2026-12-22T10:00:00.000Z', payload: { turnId: 't1', agentId: 'claude-code', modelId: 'claude-opus', permissionMode: 'confirm_writes' } },
    { seq: 2, id: 'ev_2', type: 'entry.user', at: '2026-12-22T10:00:01.000Z', payload: { turnId: 't1', entryId: 'u_lost', text: '帮我排查 indie-site 部署脚本\n第二行详情' } },
    { seq: 3, id: 'ev_3', type: 'step.status', at: '2026-12-22T10:00:02.000Z', payload: { stepId: 'st_1', category: 'shell', label: '检查配置', status: 'running' } },
    { seq: 4, id: 'ev_4', type: 'step.status', at: '2026-12-22T10:00:05.000Z', payload: { stepId: 'st_1', category: 'shell', label: '检查配置', status: 'done' } },
    { seq: 5, id: 'ev_5', type: 'assistant.final', at: '2026-12-22T10:00:10.000Z', payload: { turnId: 't1', entryId: 'a_lost', text: '已定位到端口映射问题。' } },
    { seq: 6, id: 'ev_6', type: 'turn.end', at: '2026-12-22T10:00:10.500Z', payload: { turnId: 't1', status: 'completed' } },
  ]
  writeFileSync(
    join(sessionsDir, 'acp_evicted_99.ndjson'),
    `${ndjsonLines.map((l) => JSON.stringify(l)).join('\n')}\n`,
    { mode: 0o600 },
  )

  const store = new DashboardStore(() => {})
  assert.equal(store.recoveredSessionCount, 1)
  const legacy = store.getSession('acp_legacy_01')
  assert.ok(legacy, '旧版内嵌会话应自动迁移')
  assert.equal(legacy.archived, undefined)

  const recovered = store.getSession('acp_evicted_99')
  assert.ok(recovered, '被旧 30 条上限挤掉的 .ndjson 会话应自动找回')
  assert.equal(recovered.archived, true, '找回的历史会话应默认放入归档')
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.title, '帮我排查 indie-site 部署脚本')
  assert.equal(recovered.agentId, 'claude-code')
  assert.equal(recovered.entries.filter((e) => e.kind === 'tool').length, 1, '同一 stepId 的 running/done 应去重合并')
  assert.equal(recovered.entries.find((e) => e.kind === 'assistant')?.text, '已定位到端口映射问题。')

  // Deleting a recovered session removes both .json and .ndjson so it never resurrects
  const host = new AcpHost({ store, emitEvent: () => {} })
  assert.equal(host.deleteSession('acp_evicted_99'), true)
  assert.equal(existsSync(join(sessionsDir, 'acp_evicted_99.json')), false)
  assert.equal(existsSync(join(sessionsDir, 'acp_evicted_99.ndjson')), false)

  const afterReload = new DashboardStore(() => {})
  assert.equal(afterReload.getSession('acp_evicted_99'), null, '用户显式删除的会话不得再次复活')
  assert.ok(afterReload.getSession('acp_legacy_01'))
})

test('Corrupt store.json or index.json is backed up instead of wiping persisted sessions', (t) => {
  const home = withTempHome(t)
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent: () => {} })
  const safe = host.createSession({ title: '不能丢失的重要会话', agentId: 'codex' })
  store.saveNow()

  const dashDir = join(home, 'dashboard')
  const sessionsDir = join(dashDir, 'sessions')
  writeFileSync(join(dashDir, 'store.json'), '{broken json!!!', { mode: 0o600 })
  writeFileSync(join(sessionsDir, 'index.json'), '<<<corrupt', { mode: 0o600 })

  const warnings = []
  const recoveredStore = new DashboardStore((ev) => warnings.push(ev))
  assert.ok(recoveredStore.getSession(safe.id), 'store.json 与 index.json 损坏时单会话文件仍须完整保留')
  assert.ok(readdirSync(dashDir).some((f) => f.startsWith('store.json.corrupt.')), '损坏的 store.json 必须留下备份文件')
  assert.ok(readdirSync(sessionsDir).some((f) => f.startsWith('index.json.corrupt.')), '损坏的 index.json 必须留下备份文件')
  assert.ok(warnings.some((w) => w.reason === 'persist_warning'))
})

test('Pin, Archive, Restore, and Batch Archive preserve updatedAt and protect pinned/running/pending sessions', (t) => {
  withTempHome(t)
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent: () => {} })

  const baseMs = Date.now() - 10 * 86_400_000
  const mk = (title, daysAgo, extra = {}) => {
    const iso = new Date(Date.now() - daysAgo * 86_400_000).toISOString()
    const s = host.createSession({ title, agentId: 'codex' })
    s.createdAt = iso
    s.updatedAt = iso
    Object.assign(s, extra)
    store.upsertSession(s, { touchUpdatedAt: false })
    return s
  }

  const pinnedOld = mk('置顶旧会话', 8, { projectId: 'p1', projectName: 'proj1' })
  const runningOld = mk('运行中旧会话', 7, { projectId: 'p1', projectName: 'proj1' })
  const pendingOld = mk('待确认旧会话', 6, {
    projectId: 'p1',
    projectName: 'proj1',
    entries: [{ id: 'perm_1', kind: 'permission', command: 'rm', status: 'pending', at: new Date(baseMs).toISOString() }],
  })
  const idleOld1 = mk('空闲旧会话1', 5, { projectId: 'p1', projectName: 'proj1' })
  const idleOld2 = mk('空闲旧会话2', 4, { projectId: 'p1', projectName: 'proj1' })
  const idleNew1 = mk('近期会话1', 1, { projectId: 'p1', projectName: 'proj1' })
  const idleNew2 = mk('近期会话2', 0.2, { projectId: 'p1', projectName: 'proj1' })
  const botSess = mk('助理会话', 9)

  // Pinning & renaming must NOT falsely overwrite updatedAt
  const beforePinTs = pinnedOld.updatedAt
  host.updateSessionConfig({ sessionId: pinnedOld.id, pinned: true })
  assert.equal(pinnedOld.pinned, true)
  assert.equal(pinnedOld.updatedAt, beforePinTs, '置顶操作不得篡改 updatedAt')

  // Archiving a running session must be rejected
  host.activeRuns.set(runningOld.id, { turnId: 't_live', permissionMode: 'readonly' })
  assert.throws(() => host.updateSessionConfig({ sessionId: runningOld.id, archived: true }), /正在执行中/)

  // Archiving a normal session sets archived + archivedAt without altering updatedAt
  const beforeArchiveTs = idleOld1.updatedAt
  host.updateSessionConfig({ sessionId: idleOld1.id, archived: true })
  assert.equal(idleOld1.archived, true)
  assert.ok(idleOld1.archivedAt)
  assert.equal(idleOld1.updatedAt, beforeArchiveTs, '归档操作不得篡改 updatedAt')

  // Restoring unarchives cleanly
  host.updateSessionConfig({ sessionId: idleOld1.id, archived: false })
  assert.equal(idleOld1.archived, undefined)

  // Batch archive: keepRecentPerProject = 2 should archive idleOld1 & idleOld2 while protecting pinned, running, pending, bot
  const batch = host.archiveSessions({ keepRecentPerProject: 2, excludeIds: [botSess.id] })
  assert.deepEqual(new Set(batch.archivedIds), new Set([idleOld1.id, idleOld2.id]))
  assert.equal(pinnedOld.archived, undefined, '置顶会话受保护')
  assert.equal(runningOld.archived, undefined, '运行中会话受保护')
  assert.equal(pendingOld.archived, undefined, '待确认会话受保护')
  assert.equal(botSess.archived, undefined, '助理排除列表受保护')
  assert.equal(idleNew1.archived, undefined)
  assert.equal(idleNew2.archived, undefined)

  // Survives restart
  const reloaded = new DashboardStore(() => {})
  assert.equal(reloaded.getSession(pinnedOld.id)?.pinned, true)
  assert.equal(reloaded.getSession(idleOld1.id)?.archived, true)
  assert.equal(reloaded.getSession(idleNew1.id)?.archived, undefined)
})

test('Frontend session-organize helpers: date buckets, search, collapsible tree, and smart 5-item cap', () => {
  const now = new Date(2026, 11, 25, 22, 0, 0) // local 2026-12-25 22:00
  const isoAt = (daysAgo, hour = 12) => new Date(2026, 11, 25 - daysAgo, hour, 0, 0).toISOString()

  assert.equal(getTimeBucket(isoAt(0, 9), now), 'today')
  assert.equal(getTimeBucket(isoAt(1, 23), now), 'yesterday')
  assert.equal(getTimeBucket(isoAt(4, 10), now), 'week')
  assert.equal(getTimeBucket(isoAt(10, 10), now), 'older')

  const mkSummary = (id, daysAgo, extra = {}) => ({
    id,
    title: `Task ${id}`,
    agentId: 'antigravity',
    modelId: 'gemini-neon',
    effort: null,
    permissionMode: 'full',
    createdAt: isoAt(daysAgo),
    updatedAt: isoAt(daysAgo),
    entryCount: 4,
    ...extra,
  })

  assert.equal(matchesSessionQuery(mkSummary('a', 0, { title: '修复登录跳转', projectName: 'sub2api' }), 'sub2api 登录'), true)
  assert.equal(matchesSessionQuery(mkSummary('a', 0, { title: '修复登录跳转', projectName: 'sub2api' }), 'hsocial'), false)

  // Tree with parent + 2 children
  const list = [
    mkSummary('p1', 0),
    mkSummary('c1', 0, { parentSessionId: 'p1', delegateRole: 'iOS 开发' }),
    mkSummary('c2', 0, { parentSessionId: 'p1', delegateRole: '后端' }),
    mkSummary('p2', 0),
    mkSummary('p3', 1),
    mkSummary('p4', 1),
    mkSummary('p5', 2),
    mkSummary('p6', 3),
    mkSummary('p7', 8),
  ]
  const roots = buildSessionTree(list)
  assert.equal(roots.length, 7, '两个子会话应归拢到 p1 下，根列表为 7 条')
  assert.equal(roots[0].descendantCount, 2)

  // Collapsed cap=5 must still surface p7 if p7 is currently running
  const sliced = sliceVisibleRoots(roots, {
    limit: 5,
    expanded: false,
    runningIds: new Set(['p7']),
    selectedId: null,
  })
  assert.deepEqual(
    sliced.visible.map((n) => n.session.id),
    ['p1', 'p2', 'p3', 'p4', 'p5', 'p7'],
  )
  assert.equal(sliced.hiddenCount, 1)

  const buckets = groupByTimeBucket(roots, (n) => n.session.updatedAt, now)
  assert.deepEqual(
    buckets.map((b) => b.key),
    ['today', 'yesterday', 'week', 'older'],
  )
})

test('Scheduled session metadata survives index reload and scoped batch archive isolates normal vs scheduled sessions', (t) => {
  withTempHome(t)
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent: () => {} })

  const mkAt = (minsAgo) => new Date(Date.now() - minsAgo * 60_000).toISOString()
  const normal1 = host.createSession({ title: '正常会话 1', agentId: 'codex' })
  normal1.projectId = 'p1'
  normal1.projectName = 'hsocial'
  normal1.createdAt = normal1.updatedAt = mkAt(120)
  store.upsertSession(normal1, { touchUpdatedAt: false })

  const normal2 = host.createSession({ title: '正常会话 2', agentId: 'codex' })
  normal2.projectId = 'p1'
  normal2.projectName = 'hsocial'
  normal2.createdAt = normal2.updatedAt = mkAt(100)
  store.upsertSession(normal2, { touchUpdatedAt: false })

  const schedRuns = []
  for (let i = 0; i < 4; i++) {
    const s = host.createSession({
      title: `[定时] 每日巡检`,
      agentId: 'codex',
      origin: 'schedule',
      scheduleId: 'sch_daily',
      scheduleName: '每日巡检',
      scheduleRunId: `run_${i}`,
    })
    s.projectId = 'p1'
    s.projectName = 'hsocial'
    s.createdAt = s.updatedAt = mkAt(40 - i * 10)
    store.upsertSession(s, { touchUpdatedAt: false })
    schedRuns.push(s)
  }

  const otherSched = host.createSession({
    title: '[定时] 节点探活',
    agentId: 'codex',
    origin: 'schedule',
    scheduleId: 'sch_health',
    scheduleName: '节点探活',
    scheduleRunId: 'run_h1',
  })
  otherSched.createdAt = otherSched.updatedAt = mkAt(5)
  store.upsertSession(otherSched, { touchUpdatedAt: false })

  assert.equal(store.saveNow(), true)

  // Reload cold from index.json v3 and verify summary preserves schedule metadata
  const reloaded = new DashboardStore(() => {})
  assert.equal(reloaded.repository.fromIndex, true)
  const summaryRun = reloaded.listSessions().find((s) => s.id === schedRuns[0].id)
  assert.equal(summaryRun?.origin, 'schedule')
  assert.equal(summaryRun?.scheduleId, 'sch_daily')
  assert.equal(summaryRun?.scheduleName, '每日巡检')
  assert.equal(summaryRun?.scheduleRunId, 'run_0')

  const host2 = new AcpHost({ store: reloaded, emitEvent: () => {} })

  // Archiving normal sessions with keepRecentPerProject=2 must NOT count newer scheduled runs against normal sessions
  const normalBatch = host2.archiveSessions({ scope: 'normal', keepRecentPerProject: 2 })
  assert.equal(normalBatch.count, 0, '2 条正常会话在 scope=normal 下不应被更新的定时会话挤出保留名额')
  assert.equal(reloaded.getSession(normal1.id)?.archived, undefined)
  assert.equal(reloaded.getSession(normal2.id)?.archived, undefined)

  // Archiving scheduled sessions with keepRecentPerSchedule=2 keeps 2 latest per schedule and never touches normal sessions
  const schedBatch = host2.archiveSessions({ scope: 'schedule', keepRecentPerSchedule: 2 })
  assert.equal(schedBatch.count, 2)
  assert.deepEqual(new Set(schedBatch.archivedIds), new Set([schedRuns[0].id, schedRuns[1].id]))
  assert.equal(reloaded.getSession(schedRuns[2].id)?.archived, undefined)
  assert.equal(reloaded.getSession(schedRuns[3].id)?.archived, undefined)
  assert.equal(reloaded.getSession(otherSched.id)?.archived, undefined)
  assert.equal(reloaded.getSession(normal1.id)?.archived, undefined)

  // Archiving by specific scheduleId leaves other schedules and normal sessions untouched
  const byJob = host2.archiveSessions({ scope: 'schedule', scheduleId: 'sch_health', keepRecent: 0 })
  assert.deepEqual(byJob.archivedIds, [otherSched.id])
  assert.equal(reloaded.getSession(schedRuns[3].id)?.archived, undefined)
  assert.equal(reloaded.getSession(normal2.id)?.archived, undefined)
})

test('Frontend schedule session classification handles metadata, legacy prefixes, subtasks, and group keys', () => {
  const mk = (id, extra = {}) => ({
    id,
    title: `Session ${id}`,
    agentId: 'codex',
    modelId: 'm',
    effort: null,
    permissionMode: 'readonly',
    createdAt: '2026-12-27T00:00:00Z',
    updatedAt: '2026-12-27T00:00:00Z',
    entryCount: 1,
    ...extra,
  })

  const normal = mk('n1', { title: '帮我写一个定时任务脚本' })
  const byMeta = mk('s1', { title: '自定义名称', origin: 'schedule', scheduleId: 'sch_1', scheduleName: '早报巡检' })
  const childOfSched = mk('s1_child', { title: '子研究任务', parentSessionId: 's1', delegateRole: 'Researcher' })
  const legacyPrefix = mk('s2', { title: '[定时] 每日热榜巡检' })
  const legacyBotRoutine = mk('s3', { title: '[小助] [定时：晚报汇总] 帮我总结' })
  const diagPrefix = mk('s4', { title: '[定时诊断] 节点探活' })

  assert.equal(isScheduledSession(normal), false)
  assert.equal(isScheduledSession(byMeta), true)
  assert.equal(isScheduledSession(legacyPrefix), true)
  assert.equal(isScheduledSession(legacyBotRoutine), true)
  assert.equal(isScheduledSession(diagPrefix), true)

  const ids = collectScheduledSessionIds([normal, byMeta, childOfSched, legacyPrefix, legacyBotRoutine, diagPrefix])
  assert.equal(ids.has('n1'), false)
  assert.equal(ids.has('s1'), true)
  assert.equal(ids.has('s1_child'), true, '定时会话派生的子会话应归入定时分组')
  assert.equal(ids.has('s2'), true)
  assert.equal(ids.has('s3'), true)
  assert.equal(ids.has('s4'), true)

  assert.equal(stripScheduleTitlePrefix('[定时] 每日热榜巡检'), '每日热榜巡检')
  assert.equal(stripScheduleTitlePrefix('[定时诊断] 节点探活'), '节点探活')
  assert.equal(stripScheduleTitlePrefix('[小助] [定时：晚报汇总] 帮我总结'), '晚报汇总')

  assert.deepEqual(getScheduleGroupInfo(byMeta), { key: 'id:sch_1', label: '早报巡检', scheduleId: 'sch_1' })
  assert.deepEqual(getScheduleGroupInfo(legacyPrefix), { key: 'title:每日热榜巡检', label: '每日热榜巡检', scheduleId: null })
  assert.equal(matchesSessionQuery(byMeta, '早报'), true)
})
