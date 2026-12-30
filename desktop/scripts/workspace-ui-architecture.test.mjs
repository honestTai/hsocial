import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { ACP_HARNESSES } from '../bridge/acp-harnesses.mjs'
import { AGENT_LIFECYCLE_CATALOG } from '../bridge/agent-manager.mjs'
import { HARNESS_VECTOR_MARKS } from '../src/components/agent-marks/harness-icons.ts'
import {
  exitSettingsNavigation,
  pushNavigationTab,
  resolveSettingsBackLabel,
  toggleSettingsNavigation,
} from '../src/app/settings-navigation.ts'
import {
  CHAT_TAB_ID,
  EMPTY_SESSION_TAB_STATE,
  MAX_SESSION_WORKSPACE_TABS,
  closeAllWorkspaceTabs,
  closeWorkspaceTab,
  cycleWorkspaceTab,
  openArtifactTab,
  openPendingArtifactTab,
  reconcileWorkspaceTabs,
  selectWorkspaceTab,
  setBoundedSessionTabState,
  updateWorkspaceTabTarget,
} from '../src/features/sessions/tabs/session-tabs.ts'
import {
  appendInMemoryPromptHistory,
  composerHistoryScopeKey,
  DEFAULT_SLASH_COMMANDS,
  deriveNextReplySuggestions,
  isHistorySafePrompt,
  mergePromptHistory,
  purgeLegacyComposerHistoryStorage,
  readScopedPromptHistory,
  recordScopedPromptHistory,
  resolveComposerTabCompletion,
} from '../src/features/sessions/composer/composer-tab.ts'
import {
  filterSubagentSessions,
  partitionSubagentBar,
  selectVisibleSidebarChildren,
} from '../src/features/sessions/subagents/subagent-bar-model.ts'
import { WORKBENCH_VIEW_REGISTRY } from '../src/app/workbench-descriptors.ts'
import {
  WORKSPACE_APP_IFRAME_SANDBOX,
  filterEnabledSidebarWorkspaceApps,
  formatWorkspaceAppPermissionLabel,
  hasWorkspaceAppPermission,
  parsePluginRpcMessage,
  resolveWorkspaceAppSidebarMode,
} from '../src/lib/workspace-apps.ts'

const DESKTOP_ROOT = fileURLToPath(new URL('../', import.meta.url))

test('pluggable 29-agent brand mark registry covers every core agent and ACP harness with valid vector specs', async () => {
  const harnessIds = Object.keys(ACP_HARNESSES).sort()
  assert.deepEqual(
    Object.keys(HARNESS_VECTOR_MARKS).sort(),
    harnessIds,
    'every ACP harness in acp-harnesses.json must have a declarative vector logo',
  )

  for (const [id, mark] of Object.entries(HARNESS_VECTOR_MARKS)) {
    assert.equal(mark.id, id)
    assert.ok(mark.viewBox && mark.viewBox.split(/\s+/).length === 4, `${id} viewBox must have 4 coordinates`)
    assert.ok(mark.source.length > 0, `${id} must declare attribution source`)
    assert.ok(Array.isArray(mark.paths) && mark.paths.length > 0, `${id} must contain at least one SVG path`)
    const gradIds = new Set((mark.gradients ?? []).map((g) => g.id))
    for (const p of mark.paths) {
      assert.ok(typeof p.d === 'string' && p.d.length > 4, `${id} path data must be non-empty`)
      if (p.fill?.startsWith('grad:')) {
        assert.ok(gradIds.has(p.fill.slice(5)), `${id} gradient ref ${p.fill} must exist in mark.gradients`)
      }
    }
  }

  // Verify the runtime registry (7 core + 22 harnesses = 29 agents + aliases)
  const { outputFiles } = await build({
    entryPoints: [join(DESKTOP_ROOT, 'src/components/agent-marks/registry.tsx')],
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'transform',
    jsxFactory: '__h',
    jsxFragment: '__F',
    banner: { js: 'const __h = () => null, __F = () => null;' },
  })
  const mod = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
  const catalogIds = Object.keys(AGENT_LIFECYCLE_CATALOG)
  assert.equal(catalogIds.length, 29)
  for (const id of catalogIds) {
    assert.equal(mod.hasRegisteredAgentMark(id), true, `missing registered brand mark for agent ${id}`)
  }
  assert.equal(mod.hasRegisteredAgentMark('agy'), true, 'alias agy should resolve to antigravity')
  assert.equal(mod.hasRegisteredAgentMark('claude'), true, 'alias claude should resolve to claude-code')
  assert.equal(mod.hasRegisteredAgentMark('unknown-custom-agent'), false)
})

test('full-page Settings navigation integrates with workspace history stack and has no modal overlay', () => {
  const s0 = { stack: ['new-session', 'session'], index: 1 }
  const s1 = pushNavigationTab(s0, 'settings')
  assert.deepEqual(s1, { stack: ['new-session', 'session', 'settings'], index: 2 })
  assert.equal(pushNavigationTab(s1, 'settings'), s1, 'pushing already-active settings is a no-op')
  assert.equal(resolveSettingsBackLabel(s1, '修复移动端同步', false), '修复移动端同步')

  // Cmd/Ctrl+, toggles back out to previous session
  const s2 = toggleSettingsNavigation(s1, true)
  assert.deepEqual(s2, { stack: ['new-session', 'session', 'settings'], index: 1 })
  // Cmd/Ctrl+, toggles back into settings
  const s3 = toggleSettingsNavigation(s2, true)
  assert.deepEqual(s3, { stack: ['new-session', 'session', 'settings'], index: 2 })

  // Exiting settings when opened directly with no prior non-settings view falls back cleanly
  const direct = { stack: ['settings'], index: 0 }
  assert.equal(exitSettingsNavigation(direct, true).stack.at(-1), 'session')
  assert.equal(exitSettingsNavigation(direct, false).stack.at(-1), 'new-session')
  assert.equal(resolveSettingsBackLabel({ stack: ['marketplace', 'settings'], index: 1 }, null, false), '市场')
  assert.equal(resolveSettingsBackLabel({ stack: ['marketplace', 'settings'], index: 1 }, null, true), 'Marketplace')

  // Guard: centered settings modal overlay is retired in favor of full-page workspace view
  const appSrc = readFileSync(join(DESKTOP_ROOT, 'src/App.tsx'), 'utf8')
  assert.ok(!appSrc.includes('settingsModalOpen'), 'App.tsx must not reintroduce settingsModalOpen modal state')
  assert.ok(appSrc.includes("activeTab === 'settings'"), 'App.tsx must mount SettingsView on the main workspace sheet')
})

test('session workspace tabs support opening, deduplicating, switching, closing, pending resolution, and bounded caps', () => {
  const artifacts = [
    {
      id: 'art_1',
      title: '设计稿 v1',
      kind: 'html',
      relPath: 'exports/design.html',
      target: 'project-exports/prj_1/design.html',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'art_2',
      title: '周报数据',
      kind: 'xlsx',
      relPath: 'exports/report.xlsx',
      target: 'project-exports/prj_1/report.xlsx',
      createdAt: 200,
      updatedAt: 200,
    },
  ]

  // Open first artifact tab
  let st = openArtifactTab(EMPTY_SESSION_TAB_STATE, {
    target: artifacts[0].target,
    artifacts,
  })
  assert.equal(st.tabs.length, 1)
  assert.equal(st.tabs[0].title, '设计稿 v1')
  assert.equal(st.tabs[0].fileKind, 'html')
  assert.equal(st.activeTabId, st.tabs[0].id)

  // Re-opening same target focuses existing tab without duplicating
  const stDup = openArtifactTab(st, { target: artifacts[0].target, artifacts })
  assert.equal(stDup, st)

  // Open second artifact, then switch back to Chat while keeping both artifact tabs alive
  st = openArtifactTab(st, { target: artifacts[1].target, artifacts })
  assert.equal(st.tabs.length, 2)
  st = selectWorkspaceTab(st, CHAT_TAB_ID)
  assert.equal(st.activeTabId, CHAT_TAB_ID)
  assert.equal(st.tabs.length, 2)

  // Closing an inactive tab keeps Chat active
  st = closeWorkspaceTab(st, st.tabs[1].id)
  assert.equal(st.activeTabId, CHAT_TAB_ID)
  assert.equal(st.tabs.length, 1)

  // Activate remaining artifact, then close it -> resets to EMPTY_SESSION_TAB_STATE
  st = selectWorkspaceTab(st, st.tabs[0].id)
  st = closeWorkspaceTab(st, st.tabs[0].id)
  assert.equal(st, EMPTY_SESSION_TAB_STATE)

  // Bounded cap: opening > MAX_SESSION_WORKSPACE_TABS evicts oldest inactive tab
  let many = EMPTY_SESSION_TAB_STATE
  for (let i = 0; i < MAX_SESSION_WORKSPACE_TABS + 3; i++) {
    many = openArtifactTab(many, { target: `exports/file-${i}.html`, title: `File ${i}` })
  }
  assert.equal(many.tabs.length, MAX_SESSION_WORKSPACE_TABS)
  assert.equal(many.tabs.at(-1)?.title, `File ${MAX_SESSION_WORKSPACE_TABS + 2}`)

  // Switching target inside an active tab deduplicates or updates cleanly
  const firstId = many.tabs[0].id
  const secondTarget = many.tabs[1].target
  const deduped = updateWorkspaceTabTarget(many, firstId, secondTarget, [])
  assert.equal(deduped.activeTabId, many.tabs[1].id)
  const renamed = updateWorkspaceTabTarget(many, firstId, 'exports/fresh.md', [])
  assert.equal(renamed.tabs[0].target, 'exports/fresh.md')
  assert.equal(renamed.tabs[0].fileKind, 'markdown')

  assert.equal(closeAllWorkspaceTabs(many), EMPTY_SESSION_TAB_STATE)

  // Pending artifact tab resolves automatically on publish, and reconciler is referentially stable when idle
  let pend = openPendingArtifactTab(EMPTY_SESSION_TAB_STATE, 150, '正在生成 Artifact…')
  assert.equal(pend.tabs.length, 1)
  assert.equal(reconcileWorkspaceTabs(pend, [artifacts[0]], true), pend, 'no-op while older artifact only')

  const resolved = reconcileWorkspaceTabs(pend, artifacts, false)
  assert.equal(resolved.tabs.length, 1)
  assert.equal(resolved.tabs[0].target, artifacts[1].target)
  assert.equal(resolved.tabs[0].title, '周报数据')
  assert.equal(resolved.activeTabId, resolved.tabs[0].id)
  assert.equal(reconcileWorkspaceTabs(resolved, artifacts, false), resolved, 'referential stability on unchanged state')

  // Generation ending without publishing marks tab empty cleanly
  const endedEmpty = reconcileWorkspaceTabs(pend, [artifacts[0]], false)
  assert.equal(endedEmpty.tabs[0].empty, true)
  assert.equal(endedEmpty.tabs[0].pendingAfter, undefined)

  // Bounded per-session tab store evicts oldest sessions and prunes empty entries
  let store = {}
  for (let i = 0; i < 6; i++) {
    store = setBoundedSessionTabState(
      store,
      `local:s${i}`,
      openArtifactTab(EMPTY_SESSION_TAB_STATE, { target: `exports/${i}.html` }),
      4,
    )
  }
  assert.deepEqual(Object.keys(store), ['local:s2', 'local:s3', 'local:s4', 'local:s5'])
  store = setBoundedSessionTabState(store, 'local:s5', EMPTY_SESSION_TAB_STATE, 4)
  assert.deepEqual(Object.keys(store), ['local:s2', 'local:s3', 'local:s4'])

  // Keyboard Ctrl+Tab cycling across Chat <-> Artifacts
  let cyc = openArtifactTab(EMPTY_SESSION_TAB_STATE, { target: 'exports/a.html', title: 'A' })
  cyc = openArtifactTab(cyc, { target: 'exports/b.html', title: 'B' })
  assert.equal(cyc.activeTabId, cyc.tabs[1].id)
  cyc = cycleWorkspaceTab(cyc, 1)
  assert.equal(cyc.activeTabId, CHAT_TAB_ID)
  cyc = cycleWorkspaceTab(cyc, 1)
  assert.equal(cyc.activeTabId, cyc.tabs[0].id)
  cyc = cycleWorkspaceTab(cyc, -1)
  assert.equal(cyc.activeTabId, CHAT_TAB_ID)
})

test('desktop composer Tab completion enforces strict Shift+Tab guard, session-scoped privacy, and side-effect-free Tab', () => {
  // P1-10: Secret/PII filter blocks API keys, tokens, quoted JSON password fields, and Chinese natural-language passwords
  assert.equal(isHistorySafePrompt('排查一下非局域网断连问题'), true)
  assert.equal(isHistorySafePrompt('sk-1234567890abcdef1234567890'), false)
  assert.equal(isHistorySafePrompt('Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc'), false)
  assert.equal(isHistorySafePrompt('api_key=supersecretvalue123'), false)
  assert.equal(isHistorySafePrompt('{"password": "my-secret-pass-99"}'), false)
  assert.equal(isHistorySafePrompt('数据库密码是 Admin#2026! 请帮我排查'), false)
  assert.equal(isHistorySafePrompt('登录密钥：xyz_987654321'), false)
  assert.equal(isHistorySafePrompt('postgres://admin:topsecret@db.internal:5432/app'), false)

  // Default in-memory history + legacy cross-host storage purge
  const bag = new Map([['hsocial:composer-prompt-history:v1', '["leaked-from-other-host"]']])
  const storage = {
    getItem: (k) => (bag.has(k) ? bag.get(k) : null),
    setItem: (k, v) => bag.set(k, String(v)),
    removeItem: (k) => bag.delete(k),
  }
  purgeLegacyComposerHistoryStorage(storage)
  assert.equal(bag.has('hsocial:composer-prompt-history:v1'), false, 'legacy global cross-host history must be purged')

  // Opt-in scoped history isolates strictly by host + project
  const scopeA = composerHistoryScopeKey('host-a', 'proj-1')
  const scopeB = composerHistoryScopeKey('host-b', 'proj-1')
  recordScopedPromptHistory(scopeA, '检查主机 A 的重连逻辑', storage)
  assert.deepEqual(readScopedPromptHistory(scopeA, storage), ['检查主机 A 的重连逻辑'])
  assert.deepEqual(readScopedPromptHistory(scopeB, storage), [])

  // In-memory session ring
  let mem = appendInMemoryPromptHistory([], '检查移动端重连逻辑')
  mem = appendInMemoryPromptHistory(mem, '运行全部桌面测试')
  assert.deepEqual(mem, ['运行全部桌面测试', '检查移动端重连逻辑'])
  const merged = mergePromptHistory(['查看最新 diff'], mem)
  assert.deepEqual(merged, ['查看最新 diff', '运行全部桌面测试', '检查移动端重连逻辑'])

  // Empty composer MUST NEVER recall past user history or dump /fix when no next-reply suggestion exists
  const emptyNoSuggestion = resolveComposerTabCompletion({
    input: '',
    isEn: false,
    commands: DEFAULT_SLASH_COMMANDS,
    history: merged,
    cycleIndex: 0,
  })
  assert.equal(emptyNoSuggestion, null, 'empty composer Tab must not repeat past user prompts or presets')

  // Empty composer ONLY offers predicted next-reply suggestions and cycles through them on repeated Tab
  const nextReplies = ['好，直接修复并补上单元测试', '先跑一遍桌面端全部测试']
  const empty0 = resolveComposerTabCompletion({
    input: '',
    isEn: false,
    commands: DEFAULT_SLASH_COMMANDS,
    history: merged,
    nextReplySuggestions: nextReplies,
    cycleIndex: 0,
  })
  assert.equal(empty0?.text, '好，直接修复并补上单元测试')
  assert.equal(empty0?.source, 'suggestion')
  assert.equal(empty0?.matchCount, 2)
  const empty1 = resolveComposerTabCompletion({
    input: '',
    isEn: false,
    commands: DEFAULT_SLASH_COMMANDS,
    history: merged,
    nextReplySuggestions: nextReplies,
    cycleIndex: 1,
  })
  assert.equal(empty1?.text, '先跑一遍桌面端全部测试')
  assert.equal(empty1?.source, 'suggestion')

  // Non-empty prefix completion prioritizes matching next-reply suggestions first, then history (>= 2 chars)
  const suggestionPrefix = resolveComposerTabCompletion({
    input: '好，',
    isEn: false,
    commands: DEFAULT_SLASH_COMMANDS,
    history: merged,
    nextReplySuggestions: nextReplies,
  })
  assert.equal(suggestionPrefix?.source, 'suggestion')
  assert.equal(suggestionPrefix?.suffix, '直接修复并补上单元测试')

  const prefix = resolveComposerTabCompletion({
    input: '检查移',
    isEn: false,
    commands: DEFAULT_SLASH_COMMANDS,
    history: merged,
  })
  assert.equal(prefix?.text, '检查移动端重连逻辑')
  assert.equal(prefix?.suffix, '动端重连逻辑')
  assert.equal(
    resolveComposerTabCompletion({ input: '请', isEn: false, commands: DEFAULT_SLASH_COMMANDS, history: merged }),
    null,
    'single-character typing must not dump slash preset prose or noisy history',
  )

  // deriveNextReplySuggestions: Chinese explicit offers, bare continuations, and open-question/A-or-B guards
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '看看这个 tab 逻辑有什么问题' },
        { kind: 'assistant', text: '已经定位到问题在 `composer-tab.ts`。需要我直接帮你修复并补上单元测试吗？' },
      ],
    }),
    ['好，直接修复并补上单元测试'],
  )
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '开始处理' },
        { kind: 'assistant', text: '方案已确认，是否继续？' },
      ],
    }),
    ['好，继续'],
  )
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '帮我分析一下架构' },
        { kind: 'assistant', text: '架构已经梳理完成。如果你愿意，我可以顺手把回归测试也补齐。' },
      ],
    }),
    ['好，顺手把回归测试也补齐'],
  )
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '报了个错' },
        { kind: 'assistant', text: '请问报错出现在哪个环境？要不要先改前端还是先改后端？' },
      ],
    }),
    [],
    'open questions and A-or-B questions must not produce broken yes-replies',
  )

  // deriveNextReplySuggestions: explicit next-step option lists prioritize (推荐) and ignore completed summaries & code blocks
  const optionSuggestions = deriveNextReplySuggestions({
    entries: [
      { kind: 'user', text: '给个改造方案' },
      {
        kind: 'assistant',
        text: [
          '```ts',
          '// Next steps:',
          '// 1. Should never be parsed from code block',
          '```',
          '接下来你可以选择：',
          '1. 方案 A：接入模型异步预测',
          '2. 方案 B：纯前端上下文推导（推荐）',
          '3. 先补充单元测试',
        ].join('\n'),
      },
    ],
  })
  assert.equal(optionSuggestions.length, 3)
  assert.equal(optionSuggestions[0], '按方案 B 继续：纯前端上下文推导')
  assert.equal(optionSuggestions[1], '按方案 A 继续：接入模型异步预测')
  assert.equal(optionSuggestions[2], '先补充单元测试')

  // Completed summary list must NOT be misparsed as next steps; write-without-verify falls back to running tests
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '修一下这个 bug' },
        { kind: 'tool', category: 'edit', title: 'Edit App.tsx', status: 'done' },
        { kind: 'assistant', text: '已完成以下修改：\n1. 修复了状态同步问题\n2. 清理了多余事件监听' },
      ],
    }),
    ['运行相关测试并检查 git diff'],
  )

  // English closing offers & next steps
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: 'Check the failing composer tab logic' },
        { kind: 'assistant', text: 'The root cause is in composer-tab.ts. Would you like me to run the full desktop test suite for you?' },
      ],
      isEn: false,
    }),
    ['Yes, run the full desktop test suite'],
  )
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: 'What next?' },
        { kind: 'assistant', text: 'Root cause confirmed. Next steps:\n1. Remove history fallback\n2. Add regression tests' },
      ],
      isEn: true,
    }),
    ['Remove history fallback', 'Add regression tests'],
  )

  // Error recovery, unfinished plan, and strict gating while running / awaiting approval / pending question / casual chat
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '跑一下测试' },
        { kind: 'tool', category: 'verify', command: 'npm test', status: 'error' },
      ],
    }),
    ['修复失败的检查并重新验证'],
  )
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '继续重构' },
        { kind: 'assistant', text: '第一步已经整理好了。' },
      ],
      planEntries: [
        { content: '梳理现状', status: 'completed' },
        { content: '更新 HsocialComposer 与回归测试', status: 'pending' },
      ],
    }),
    ['继续下一步：更新 HsocialComposer 与回归测试'],
  )
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '你好' },
        { kind: 'assistant', text: '你好！有什么可以帮你的？' },
      ],
    }),
    [],
    'casual small talk must not invent bogus follow-up suggestions',
  )
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '继续' },
        { kind: 'assistant', text: '需要我跑一下测试吗？' },
      ],
      running: true,
    }),
    [],
    'must not show stale next-reply suggestion while agent is running',
  )
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '继续' },
        { kind: 'assistant', text: '需要我跑一下测试吗？' },
        { kind: 'question', status: 'pending' },
      ],
    }),
    [],
    'must not suggest Tab reply while a structured question card is pending',
  )
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '好，直接修复' },
        { kind: 'assistant', text: '需要我直接修复吗？' },
      ],
    }),
    [],
    'must never suggest repeating the exact message the user just sent',
  )
  assert.deepEqual(
    deriveNextReplySuggestions({
      entries: [
        { kind: 'user', text: '帮我配置密钥' },
        { kind: 'assistant', text: '需要我写入 api_key=sk-1234567890abcdef1234567890 吗？' },
      ],
    }),
    [],
    'secret-bearing assistant offers must never leak into composer Tab suggestions',
  )

  // Slash command completion & /compact gating
  const slashFix = resolveComposerTabCompletion({
    input: '/fi',
    isEn: false,
    commands: DEFAULT_SLASH_COMMANDS,
    history: merged,
  })
  assert.equal(slashFix?.source, 'slash')
  assert.equal(slashFix?.suffix, 'x')
  assert.ok(slashFix?.text.includes('复现失败'))

  const compactBlocked = resolveComposerTabCompletion({
    input: '/compact',
    isEn: false,
    commands: DEFAULT_SLASH_COMMANDS,
    canCompact: false,
  })
  assert.equal(compactBlocked, null)
  const compactAllowed = resolveComposerTabCompletion({
    input: '/compact',
    isEn: false,
    commands: DEFAULT_SLASH_COMMANDS,
    canCompact: true,
  })
  assert.equal(compactAllowed?.text, '/compact')

  // P0-05 & P2-01 & P2-02 source contract guards:
  // 1) HsocialComposer restricts permission cycling strictly to bare Shift+Tab (never Ctrl+Shift+Tab)
  // 2) HsocialComposer Tab never invokes onCompactContext directly (draft edit only; submit runs it)
  // 3) SessionView global keydown respects e.defaultPrevented and focuses composer via layout effect
  const composerSrc = readFileSync(join(DESKTOP_ROOT, 'src/components/HsocialComposer.tsx'), 'utf8')
  assert.ok(
    composerSrc.includes("e.key === 'Tab' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey"),
    'Shift+Tab permission cycling must explicitly exclude Ctrl/Meta/Alt modifiers',
  )
  assert.ok(!composerSrc.includes('recordComposerPromptHistory'), 'composer must not persist cross-host history by default')
  const tabHandlerStart = composerSrc.indexOf("e.key === 'Tab' && !e.shiftKey")
  const tabHandlerEnd = composerSrc.indexOf("e.key.toLowerCase() === 'u'", tabHandlerStart)
  assert.ok(tabHandlerStart > 0 && tabHandlerEnd > tabHandlerStart)
  const tabHandlerSlice = composerSrc.slice(tabHandlerStart, tabHandlerEnd)
  assert.ok(!tabHandlerSlice.includes('onCompactContext('), 'pressing Tab must never execute compaction side effect')

  const sessionViewSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/SessionView.tsx'), 'utf8')
  assert.ok(sessionViewSrc.includes('if (e.isComposing || e.defaultPrevented) return'), 'SessionView keydown must honor defaultPrevented')
  assert.ok(sessionViewSrc.includes('prevActiveWorkspaceTabRef'), 'SessionView must focus composer via layout effect on tab transition')
  assert.ok(sessionViewSrc.includes('session.suggestedReplies'), 'SessionView must feed AI-predicted session.suggestedReplies into composer Tab')
  assert.ok(sessionViewSrc.includes('promptSuggestionsEnabled'), 'SessionView must gate Tab next-reply suggestions behind promptSuggestionsEnabled')
  assert.ok(sessionViewSrc.includes('nextReplySuggestions={nextReplySuggestions}'), 'SessionView must pass nextReplySuggestions into HsocialComposer')

  const settingsViewSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/SettingsView.tsx'), 'utf8')
  assert.ok(settingsViewSrc.includes('promptSuggestionsEnabled'), 'SettingsView must expose the opt-in promptSuggestionsEnabled toggle')
})

test('subagent bar & sidebar tree models prevent 25+ sub-agents from overflowing into multi-row walls', () => {
  const many = Array.from({ length: 26 }, (_, i) => ({
    id: `sub_${i}`,
    title: `Subagent ${i}`,
    agentId: 'codex',
    modelId: 'gpt-5.4',
    updatedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    pendingCount: i === 5 ? 1 : 0,
    delegateRole: i === 12 ? 'Reviewer' : undefined,
    failed: i === 3,
  }))

  // Active case: waiting (sub_5) + running (sub_12) prioritized first, capped to 3 inline + 23 overflow
  const activeSummary = partitionSubagentBar(many, new Set(['sub_12']))
  assert.equal(activeSummary.inline.length, 3)
  assert.equal(activeSummary.inline[0].id, 'sub_5', 'waiting sub-agent must appear first')
  assert.equal(activeSummary.inline[1].id, 'sub_12', 'running sub-agent must appear second')
  assert.equal(activeSummary.overflowCount, 23)
  assert.equal(activeSummary.attentionCount, 1)
  assert.equal(activeSummary.runningCount, 1)

  // All-done case: collapses to at most 2 inline chips so the single-row bar stays ultra compact
  const doneSummary = partitionSubagentBar(
    many.map((m) => ({ ...m, pendingCount: 0 })),
    new Set(),
  )
  assert.equal(doneSummary.inline.length, 2)
  assert.equal(doneSummary.overflowCount, 24)

  // Filter & search inside popover drawer
  assert.equal(filterSubagentSessions(activeSummary.ordered, 'active', '', new Set(['sub_12'])).length, 2)
  assert.equal(filterSubagentSessions(activeSummary.ordered, 'all', 'reviewer', new Set(['sub_12'])).length, 1)

  // Sidebar expanded parent caps visible children to 4 while never hiding active/running/waiting child
  const nodes = many.map((session) => ({ session }))
  const sidebarSlice = selectVisibleSidebarChildren(nodes, {
    expandedAll: false,
    isSearching: false,
    activeSessionId: 'sub_20',
    runningSet: new Set(['sub_12']),
  })
  assert.equal(sidebarSlice.visible.length, 4)
  assert.equal(sidebarSlice.hiddenCount, 22)
  const visibleIds = new Set(sidebarSlice.visible.map((n) => n.session.id))
  assert.ok(visibleIds.has('sub_5') && visibleIds.has('sub_12') && visibleIds.has('sub_20'))
})

test('desktop composer and App wire cross-device live steer, queue jump-in actions, and deliveryUncertain state', () => {
  const composerSrc = readFileSync(join(DESKTOP_ROOT, 'src/components/HsocialComposer.tsx'), 'utf8')
  const appSrc = readFileSync(join(DESKTOP_ROOT, 'src/App.tsx'), 'utf8')
  const typesSrc = readFileSync(join(DESKTOP_ROOT, 'src/types.ts'), 'utf8')

  assert.ok(typesSrc.includes('deliveryUncertain?: boolean'), 'AcpQueuedPrompt must include deliveryUncertain')
  assert.ok(composerSrc.includes('q.deliveryUncertain'), 'HsocialComposer must surface unconfirmed steer delivery state')
  assert.ok(composerSrc.includes("runQueueAction(q.id, 'front')"), 'HsocialComposer must support front promotion')
  assert.ok(composerSrc.includes("runQueueAction(q.id, 'interrupt')"), 'HsocialComposer must support interrupt jump-in')
  assert.ok(composerSrc.includes("canSteerQueuedNow ? 'steer' : 'interrupt'"), 'HsocialComposer must steer when live steer is eligible')
  assert.ok(appSrc.includes("isRemote ? 'peers.queueAction' : 'acp.queueAction'"), 'App.tsx must route local and peer queueAction RPCs')
  assert.ok(appSrc.includes('expectedHostId: activeSessionHostId'), 'App.tsx must pass expectedHostId on peers.queueAction')
  assert.ok(appSrc.includes("res.queueReason === 'permission_mismatch'"), 'App.tsx must handle permission_mismatch queueReason')
})

test('workspace-app plugin host enforces sidebar modes, strict sandbox isolation, and JSON-RPC validation', () => {
  // View registry contains workspace-app descriptor with fixed viewport
  assert.equal(WORKBENCH_VIEW_REGISTRY['workspace-app'].id, 'workspace-app')
  assert.equal(WORKBENCH_VIEW_REGISTRY['workspace-app'].fixedViewport, true)

  // Sandbox MUST NOT allow same-origin or top-navigation
  assert.ok(WORKSPACE_APP_IFRAME_SANDBOX.includes('allow-scripts'))
  assert.ok(!WORKSPACE_APP_IFRAME_SANDBOX.includes('allow-same-origin'), 'plugin iframe must never enable allow-same-origin')
  assert.ok(!WORKSPACE_APP_IFRAME_SANDBOX.includes('allow-top-navigation'), 'plugin iframe must never enable allow-top-navigation')

  // Sidebar display modes: 0 -> empty market prompt, 1..3 -> flat buttons, 4+ -> collapsible group
  assert.equal(resolveWorkspaceAppSidebarMode(0), 'empty')
  assert.equal(resolveWorkspaceAppSidebarMode(1), 'flat')
  assert.equal(resolveWorkspaceAppSidebarMode(3), 'flat')
  assert.equal(resolveWorkspaceAppSidebarMode(4), 'collapsible')

  // Filtering & ordering of enabled sidebar apps
  const sampleApps = [
    {
      id: 'video-studio',
      kind: 'workspace-app',
      protocolVersion: '1',
      name: '视频工作台',
      enName: 'Video Studio',
      version: '1.0.0',
      description: '',
      enDescription: '',
      author: 'hsocial',
      enabled: true,
      sidebar: { label: '视频工作台', order: 20 },
      ui: { entry: 'ui/index.html' },
      permissions: ['media.stream'],
    },
    {
      id: 'creator-studio',
      kind: 'workspace-app',
      protocolVersion: '1',
      name: '自媒体工作台',
      enName: 'Creator Studio',
      version: '1.0.0',
      description: '',
      enDescription: '',
      author: 'hsocial',
      enabled: true,
      sidebar: { label: '自媒体', order: 10 },
      ui: { entry: 'ui/index.html' },
      permissions: ['platforms.read', 'schedules.manage'],
    },
    {
      id: 'disabled-app',
      kind: 'workspace-app',
      protocolVersion: '1',
      name: '已停用',
      enName: 'Disabled',
      version: '1.0.0',
      description: '',
      enDescription: '',
      author: 'hsocial',
      enabled: false,
      sidebar: { label: '停用', order: 1 },
      ui: { entry: 'ui/index.html' },
      permissions: [],
    },
    {
      id: 'headless-only',
      kind: 'workspace-app',
      protocolVersion: '1',
      name: '无界面插件',
      enName: 'Headless',
      version: '1.0.0',
      description: '',
      enDescription: '',
      author: 'hsocial',
      enabled: true,
      sidebar: null,
      ui: null,
      permissions: [],
    },
  ]
  const visible = filterEnabledSidebarWorkspaceApps(sampleApps)
  assert.deepEqual(
    visible.map((a) => a.id),
    ['creator-studio', 'video-studio'],
  )

  // Permission guard & human-readable labels
  assert.equal(hasWorkspaceAppPermission(sampleApps[1], 'schedules.manage'), true)
  assert.equal(hasWorkspaceAppPermission(sampleApps[1], 'agents.launch'), false)
  assert.equal(formatWorkspaceAppPermissionLabel('platforms.write_confirm', false), '写操作（需审批）')
  assert.equal(formatWorkspaceAppPermissionLabel('schedules.manage', true), 'Manage schedules')

  // JSON-RPC 2.0 request parser rejects malformed / prototype-pollution payloads
  assert.deepEqual(parsePluginRpcMessage({ jsonrpc: '2.0', id: 'req_1', method: 'platforms.list', params: { scope: 'all' } }), {
    id: 'req_1',
    method: 'platforms.list',
    params: { scope: 'all' },
  })
  assert.equal(parsePluginRpcMessage({ jsonrpc: '1.0', id: 1, method: 'platforms.list' }), null)
  assert.equal(parsePluginRpcMessage({ jsonrpc: '2.0', id: 1, method: '__proto__' }), null)
  assert.equal(parsePluginRpcMessage({ jsonrpc: '2.0', id: 1, method: 'platforms.list', params: ['bad'] }), null)

  // Source contract guards for PluginAppHost & Sidebar & SchedulesView
  const hostSrc = readFileSync(join(DESKTOP_ROOT, 'src/components/PluginAppHost.tsx'), 'utf8')
  assert.ok(hostSrc.includes('event.source !== iframeWin'), 'PluginAppHost must strictly verify event.source === iframe window')
  assert.ok(hostSrc.includes('sandbox={WORKSPACE_APP_IFRAME_SANDBOX}'), 'PluginAppHost must apply WORKSPACE_APP_IFRAME_SANDBOX')
  assert.ok(!/sandbox\s*=\s*["'][^"']*allow-same-origin/i.test(hostSrc), 'PluginAppHost sandbox attribute must never enable allow-same-origin')
  assert.ok(hostSrc.includes("err.code === 'CONFIRM_REQUIRED'"), 'PluginAppHost must intercept CONFIRM_REQUIRED via ConfirmModal')
  assert.ok(hostSrc.includes("'value' in params ? params.value : params.count"), 'PluginAppHost ui.setBadge must match injected SDK { value } payload and { count } alias')
  assert.ok(hostSrc.includes("method === 'plugin.getRuntime'"), 'PluginAppHost must enrich plugin.getRuntime with theme/lang/hostPlatform')
  assert.ok(hostSrc.includes('useLayoutEffect('), 'PluginAppHost must register message listener synchronously in useLayoutEffect to prevent early iframe postMessage race')
  assert.ok(hostSrc.includes("method: 'host:ready'"), 'PluginAppHost must emit host:ready handshake on iframe load')

  const sidebarSrc = readFileSync(join(DESKTOP_ROOT, 'src/components/Sidebar.tsx'), 'utf8')
  const artifactIdx = sidebarSrc.indexOf("id: 'artifacts'")
  const slotIdx = sidebarSrc.indexOf('Workspace App Plugins Slot')
  const devicePickerIdx = sidebarSrc.indexOf('<DeviceScopePicker')
  assert.ok(artifactIdx > 0 && slotIdx > artifactIdx && devicePickerIdx > slotIdx, 'Sidebar plugin slot must sit below Artifact and above All Devices')

  const schedulesSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/SchedulesView.tsx'), 'utf8')
  assert.ok(schedulesSrc.includes('item.job.sourcePlugin'), 'SchedulesView must surface sourcePlugin attribution badge')
})

test('wiki UI keeps pane headers aligned, prevents sync/action button wrapping, and formats global vault labels cleanly', async () => {
  const { outputFiles } = await build({
    entryPoints: [join(DESKTOP_ROOT, 'src/features/wiki/WikiControls.tsx')],
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'transform',
    jsxFactory: '__h',
    jsxFragment: '__F',
    external: ['lucide-react', 'react'],
    banner: { js: 'const __h = () => null, __F = () => null, ChevronDown = () => null;' },
  })
  const stripped = Buffer.from(outputFiles[0].contents)
    .toString('utf8')
    .replace(/^import .*?;\r?\n/gm, '')
  const mod = await import(`data:text/javascript;base64,${Buffer.from(stripped).toString('base64')}`)
  const zh = (z, _e) => z
  const en = (_z, e) => e

  assert.equal(mod.formatWikiVaultName({ kind: 'global', name: '全局知识库' }, zh), '全局知识库')
  assert.equal(mod.formatWikiVaultName({ kind: 'global', name: '全局知识库' }, en), 'Global Wiki')
  assert.equal(mod.formatWikiVaultOption({ kind: 'global', name: '全局知识库', pageCount: 0 }, zh), '全局知识库 (0)')
  assert.equal(mod.formatWikiVaultOption({ kind: 'global', name: '全局知识库', pageCount: 5 }, en), 'Global Wiki (5)')
  assert.equal(mod.formatWikiVaultOption({ kind: 'project', name: 'hsocial', pageCount: 3 }, zh), '项目 · hsocial (3)')
  assert.equal(mod.formatWikiVaultOption({ kind: 'custom', name: 'Obsidian', pageCount: 12 }, en), 'Vault · Obsidian (12)')

  const wikiViewSrc = readFileSync(join(DESKTOP_ROOT, 'src/views/WikiView.tsx'), 'utf8')
  const sidebarSrc = readFileSync(join(DESKTOP_ROOT, 'src/features/wiki/WikiSidebarPane.tsx'), 'utf8')
  const docSrc = readFileSync(join(DESKTOP_ROOT, 'src/features/wiki/WikiDocumentPane.tsx'), 'utf8')
  const syncSrc = readFileSync(join(DESKTOP_ROOT, 'src/features/wiki/WikiSyncModal.tsx'), 'utf8')
  const graphSrc = readFileSync(join(DESKTOP_ROOT, 'src/features/wiki/WikiGraphModal.tsx'), 'utf8')

  assert.ok(wikiViewSrc.includes('@container/wiki'), 'WikiView must establish a container query context for responsive inspector visibility')
  assert.ok(sidebarSrc.includes('h-[42px]'), 'WikiSidebarPane header must use fixed 42px height')
  assert.equal((docSrc.match(/h-\[42px\]/g) || []).length, 2, 'WikiDocumentPane center and right inspector headers must match 42px height')
  assert.ok(sidebarSrc.includes('whitespace-nowrap rounded-[7px] border px-2'), 'WikiSidebarPane Sync button must enforce whitespace-nowrap and shrink-0')
  assert.ok(!sidebarSrc.includes("t('共享知识库', 'Shared Wiki')"), 'WikiSidebarPane header must not cram redundant Shared Wiki title beside host selector')
  assert.ok(docSrc.includes('@[920px]/wiki:flex') && docSrc.includes('@[920px]/wiki:inline-flex'), 'WikiDocumentPane inspector and its toggle must share the same container breakpoint')
  assert.ok(docSrc.includes('ks-split-handle') && docSrc.includes('hsocial:wiki-inspector-width'), 'WikiDocumentPane right inspector must be drag-resizable')
  assert.ok(!syncSrc.includes('accent-neutral-900') && !graphSrc.includes('accent-neutral-800'), 'Wiki modals must use theme-adaptive checkbox accent colors')
  assert.ok(graphSrc.includes('WikiLiveGraphCanvas') && graphSrc.includes('motionPaused'), 'WikiGraphModal must render the live flowing graph canvas with motion controls')
})

test('live wiki graph simulation steps smoothly, computes trimmed Bezier curves, and fits viewport', async () => {
  const { outputFiles } = await build({
    entryPoints: [join(DESKTOP_ROOT, 'src/features/wiki/wiki-graph-sim.ts')],
    bundle: true,
    write: false,
    format: 'esm',
  })
  const simMod = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
  const sample = {
    vaultId: 'global',
    nodes: [
      { id: 'arch', title: 'Architecture', tags: ['架构'], degree: 3 },
      { id: 'sync', title: 'Sync', tags: ['同步'], degree: 2 },
      { id: 'wiki', title: 'Wiki', tags: ['规范'], degree: 2 },
      { id: 'draft', title: 'Draft', tags: [], degree: 1, missing: true },
    ],
    edges: [
      { source: 'arch', target: 'sync' },
      { source: 'sync', target: 'arch' },
      { source: 'arch', target: 'wiki' },
      { source: 'wiki', target: 'draft' },
    ],
  }
  const sim = simMod.createLiveGraphSim(sample, { activeSlug: 'arch', bloom: true })
  assert.equal(sim.nodes.length, 4)
  assert.equal(sim.edges.length, 4)
  assert.ok(sim.alpha > 0.5, 'bloom simulation starts energized for opening animation')
  assert.equal(sim.edges.filter((e) => e.bidirectional).length, 2, 'bidirectional pair should curve oppositely')

  // Step physics forward and verify finite coordinates and cooling alpha
  const initialAlpha = sim.alpha
  for (let i = 0; i < 40; i++) simMod.stepLiveGraphSim(sim, 1 / 60)
  assert.ok(sim.alpha < initialAlpha, 'simulation alpha must cool smoothly over frames')
  for (const n of sim.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y))
  }

  // Curved Bezier edge geometry & sampling
  const curve = simMod.computeCurvedEdgeGeometry(0, 0, 8, 120, 0, 8, 0.14)
  assert.ok(curve && curve.sx > 8 && curve.tx < 112, 'curve must trim cleanly outside node radii')
  const mid = simMod.sampleQuadraticBezier(curve, 0.5)
  assert.ok(Math.abs(mid.y) > 2, 'curved edge midpoint must bend off the straight axis')

  // Viewport auto-fit framing
  const cam = simMod.computeGraphFitTransform(sim.nodes, 1200, 720, { rightInset: 280 })
  assert.ok(cam.zoom >= 0.35 && cam.zoom <= 1.48)
  assert.ok(Number.isFinite(cam.x) && Number.isFinite(cam.y))
})
