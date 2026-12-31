import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { AcpHost } from '../bridge/acp-host.mjs'
import { readAgentFile } from '../bridge/agent-files.mjs'
import { planFromToolInput, sanitizePlan } from '../bridge/agent-telemetry.mjs'
import { galleryThumb, listGallery, probeTargets } from '../bridge/artifact-gallery.mjs'
import { isArtifactCall } from '../bridge/artifacts.mjs'
import { DashboardStore } from '../bridge/dashboard-store.mjs'
import { invalidatePreviewFileCache, PREVIEW_CHUNK_BYTES, readItemChunk, readPreviewFilePayload, resolvePreviewTarget } from '../bridge/file-preview.mjs'
import { COLLAB_ACTIONS } from '../bridge/sessions/collab.mjs'
import { summarizeOpaqueToolStep } from '../bridge/sessions/projection.mjs'
import { trimmedPreview } from '../bridge/sessions/text.mjs'
import { WorkbenchManager } from '../bridge/workbench-manager.mjs'
import { uniqueFileTargets } from '../src/lib/file-preview-utils.ts'
import { describeStep, extractPrimaryShellLine, groupSteps, summarizeTools, unwrapShellCommand } from '../src/lib/step-format.ts'
import { classifyLiveToolActivity, describeToolRuntime, detectRuntimeFromText } from '../src/lib/tool-runtime.ts'

async function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hsocial-gallery-')))
  const previous = process.env.HSOCIAL_HOME
  process.env.HSOCIAL_HOME = join(root, '.hsocial')
  for (const dir of ['.hsocial/workspace', 'a/exports', 'a/docs']) mkdirSync(join(root, dir), { recursive: true })
  const manager = new WorkbenchManager({ homeDir: join(root, 'state'), skillRoots: [] })
  await manager.init()
  const project = await manager.addProject({ path: join(root, 'a') })
  const store = new DashboardStore(() => {})
  const host = new AcpHost({ store, emitEvent: () => {}, workbenchManager: manager })
  host.workbenchManager = manager
  t.after(async () => {
    await host.dispose()
    store.saveNow()
    manager.dispose()
    invalidatePreviewFileCache()
    if (previous == null) delete process.env.HSOCIAL_HOME
    else process.env.HSOCIAL_HOME = previous
    rmSync(root, { recursive: true, force: true })
  })
  const session = host.createSession({ permissionMode: 'confirm_writes', agentId: 'codex', projectId: project.id })
  host.activeRuns.set(session.id, { turnId: 'one', permissionMode: 'confirm_writes' })
  return { root, manager, project, store, host, session }
}

test('Step lists are read from every form agents report them in', () => {
  const steps = [{ status: 'done', title: 'A' }, { status: 'in_progress', title: 'B' }, { status: 'pending', title: 'C' }]
  const expected = ['completed', 'in_progress', 'pending']
  const statuses = (name, input) => sanitizePlan(planFromToolInput(name, input))?.entries.map((e) => e.status)
  assert.deepEqual(statuses('Run update_steps', { steps }), expected)
  assert.deepEqual(statuses('update_steps', JSON.stringify({ steps })), expected)
  assert.deepEqual(statuses('TodoWrite', { todos: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'in_progress' }, { content: 'C', status: 'pending' }] }), expected)
  // The browser and computer tools take `steps` too.
  assert.equal(planFromToolInput('computer', { steps: [{ action: 'click_text', text: 'Send' }] }), null)
  assert.equal(planFromToolInput('update_steps', null), null)
})

test('Agents without a step tool report through ours, without an approval', async (t) => {
  const { host, store, session } = await setup(t)
  const call = (args) => host._handleCollabCall({ callerSessionId: session.id, tool: 'update_steps', args })
  await call({ steps: [{ title: 'A', status: 'completed' }, { title: 'B', status: 'in_progress' }] })
  assert.deepEqual(session.plan.entries.map((e) => e.status), ['completed', 'in_progress'])
  assert.equal(store.listSessions().find((s) => s.id === session.id).plan.entries.length, 2)
  await assert.rejects(call({ steps: [] }))
  host.activeRuns.get(session.id).permissionMode = session.permissionMode = 'readonly'
  const options = [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }]
  const ask = async (title, rawInput = {}) => (await host._handleAcpPermissionRequest(session, { options, toolCall: { title, kind: 'other', rawInput } })).outcome.optionId
  assert.equal(await ask('mcp__workbench_agents__update_steps'), 'yes')
  assert.equal(await ask('mcp__workbench_agents__update_steps', { command: 'rm x' }), 'no')
  assert.equal(await ask('mcp__workbench_agents__publish_artifact'), 'no')
  host.activeRuns.delete(session.id)
  await assert.rejects(call({ steps: [{ title: 'A', status: 'completed' }] }))
  assert.ok(isArtifactCall({ title: 'mcp__workbench_agents__update_steps', kind: 'other', rawInput: {} }, 'update_steps'))
  assert.equal(isArtifactCall({ title: 'mcp__workbench_agents__update_steps', kind: 'other', rawInput: { command: 'x' } }, 'update_steps'), false)
  assert.equal(isArtifactCall({ title: 'mcp__workbench_agents__update_steps', kind: 'other', rawInput: {} }), false)
})

test('Steps read as what was done, and the step list itself is not a step', () => {
  const tool = (id, title, command = title, category) => ({ id, kind: 'tool', toolCallId: id, title, command, category, status: 'done', at: '' })
  const entries = [
    { id: 't', kind: 'thought', text: 'hm' },
    tool('1', 'File desktop/src/App.tsx'), tool('2', 'File desktop/src/App.tsx'), tool('3', 'Run update_steps'),
    tool('4', 'cd /tmp/x && git status'), { id: 'e', kind: 'thought', text: '  ' }, tool('5', 'edit /a/b/c.ts'),
  ]
  const groups = groupSteps(entries)
  assert.deepEqual(groups.map((g) => g.kind), ['text', 'tools'])
  assert.deepEqual(groups[1].tools.map((x) => x.id), ['1', '2', '4', '5'])
  assert.equal(summarizeTools(groups[1].tools, false), '读取 1 个文件，运行 1 条命令，修改 1 个文件')
  assert.deepEqual(describeStep(entries[4]), { kind: 'shell', target: 'git status' })
  assert.deepEqual(describeStep(entries[1]), { kind: 'read', target: 'App.tsx' })
})

test('PowerShell wrappers expose searches without treating file arguments as runtimes', () => {
  const search = "rg -n 'foo' desktop/bridge/workbench-manager.mjs"
  for (const command of [
    String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -Command "${search}"`,
    String.raw`pwsh -NoProfile -Command "Set-Location -LiteralPath \"C:\\my repo\" ; ${search}"`,
    `powershell.exe -Command '${search.replaceAll("'", "''")}'`,
    String.raw`powershell -NoProfile -NonInteractive -Command "sl 'C:\my repo'; ${search}"`,
    `pwsh -c "Set-Location ./desktop;${search}"`,
    `bash -lc "cd /tmp && ${search}"`,
  ]) {
    const step = { title: '执行命令', command, category: 'shell' }
    assert.deepEqual(describeStep(step), { kind: 'search', target: search })
    assert.equal(describeToolRuntime(step, false).runtime, 'search')
    assert.equal(detectRuntimeFromText(step.title, command, 'shell'), 'search')
  }
  assert.equal(unwrapShellCommand(String.raw`pwsh -Command "rg \"abc\" C:\\foo\\bar"`), String.raw`rg "abc" C:\foo\bar`)
  assert.equal(unwrapShellCommand('pwsh -File script.ps1'), 'pwsh -File script.ps1')
  assert.equal(unwrapShellCommand('echo pwsh -Command "rg foo"'), 'echo pwsh -Command "rg foo"')
})

test('PowerShell release scripts show the first real operation, including destructive commands', () => {
  const remove = 'Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $stage'
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "$stage = Resolve-Path . | ForEach-Object { Join-Path $_.Path 'release-v0.8.2' }",
    remove,
    'New-Item -ItemType Directory -Force -Path $stage | Out-Null',
    "$tmpWin = Join-Path $stage '_win_raw'",
    'gh run download 52914601185 -n hsocial-release-windows_x64 -D $tmpWin',
  ].join('\r\n')
  const meta = describeToolRuntime({ title: command, command, category: 'shell' }, false)
  assert.deepEqual([meta.target, meta.runtime, meta.verb], [remove, 'shell', '运行脚本'])
  assert.equal(extractPrimaryShellLine(command.replace(remove, '')), 'New-Item -ItemType Directory -Force -Path $stage | Out-Null')
})

test('PowerShell and cmd preambles can span lines and chained commands inside a wrapper', () => {
  const command = [
    ':: git status && ignored', 'REM node build.mjs; ignored', '# setup',
    '$ProgressPreference = "SilentlyContinue"; $VerbosePreference = "Continue"',
    '$PSNativeCommandUseErrorActionPreference = $true',
    'Set-StrictMode -Version Latest; chcp 65001 | Out-Null',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8', '$OutputEncoding = [Console]::OutputEncoding',
    "$stage = 'C:\\temp; dir'; $tmp = Join-Path $stage 'bin'",
    "pushd 'C:\\my repo' && sl .; Set-Location -Path $tmp; git status",
  ].join('\n')
  const step = { title: '执行命令', command: `pwsh -NoProfile -Command '${command.replaceAll("'", "''")}'`, category: 'shell' }
  assert.deepEqual(describeStep(step), { kind: 'shell', target: 'git status' })
  assert.equal(describeToolRuntime(step, false).runtime, 'git')
})

test('POSIX setup and quoted separators leave the primary command intact', () => {
  const setup = [
    '#!/usr/bin/env bash', '# git status; ignored', 'set -e; set -u && set -x', 'set -o pipefail',
    'set -euo pipefail # stop on errors', 'shopt -s nullglob', 'umask 077', 'FOO=bar',
    'export BUILD="a && b; c"; cd "dir && another; dir" && pushd .',
  ].join('\n')
  const search = "rg 'foo; bar && baz #tag' src/main.ts"
  const step = { title: '执行命令', command: `${setup} && ${search} && git status`, category: 'shell' }
  assert.deepEqual(describeStep(step), { kind: 'search', target: search })
  assert.equal(describeToolRuntime(step, false).runtime, 'search')
  assert.equal(extractPrimaryShellLine('  \n  set -e; cd repo\nFOO=bar\n'), 'set -e; cd repo')
  assert.equal(extractPrimaryShellLine('\n  # comment\nset -u'), '# comment')
  assert.equal(extractPrimaryShellLine(' \r\n '), '')
})

test('Assignments containing actual commands and pipelines stay visible', () => {
  for (const run of [
    '$files = git ls-files | Sort-Object', '$data = python build.py', '$files = Get-ChildItem',
    'FOO=bar npm test', 'rev=$(git rev-parse HEAD)', 'export TAG="$(git describe)"',
  ]) {
    assert.equal(extractPrimaryShellLine(`set -e\n${run}\necho done`), run)
    assert.equal(extractPrimaryShellLine(`set -e\n${run}`), run)
  }
})

test('Shell runtimes follow the displayed executable, ignoring later commands, comments and file arguments', () => {
  for (const [command, target, runtime] of [
    ['set -euo pipefail\nnpx tauri build\nnode notarize-macos.mjs\ngit status', 'npx tauri build', 'node'],
    ['set -e; echo "git status; notarize.macos.mjs" && node build.mjs', 'echo "git status; notarize.macos.mjs"', 'shell'],
    ['set -e\nmake build # git status\npython build.py', 'make build', 'shell'],
    ['Remove-Item old.mjs\ngh run download 123', 'Remove-Item old.mjs', 'shell'],
    ['gh run download 123\ngit status', 'gh run download 123', 'shell'],
    ['gh pr view', 'gh pr view', 'shell'],
    ['gh api repos/example/main.py', 'gh api repos/example/main.py', 'shell'],
    ['cd repo && git diff -- app.py; python build.py', 'git diff -- app.py', 'git'],
    ['set -e; rev=$(git rev-parse HEAD)', 'rev=$(git rev-parse HEAD)', 'git'],
    ['set -u; GIT_TRACE=1 git status', 'GIT_TRACE=1 git status', 'git'],
    ['$files = git ls-files | Sort-Object', '$files = git ls-files | Sort-Object', 'git'],
    ['set -e\npython3 build.py\nnode test.mjs', 'python3 build.py', 'python'],
    ['set -euo pipefail\n# node notarize-macos.mjs', 'set -euo pipefail', 'shell'],
  ]) {
    const step = { title: 'shell', command, category: 'shell' }
    const meta = describeToolRuntime(step, false)
    assert.deepEqual([meta.kind, meta.target, meta.runtime], ['shell', target, runtime], command)
    assert.equal(detectRuntimeFromText('git status', command, 'shell'), runtime, command)
  }
})

test('localized MCP steps use tool verbs even with a shell category', () => {
  for (const category of ['analyze', 'verify', 'shell']) {
    for (const command of ['MCP Tool get_session', 'workbench_agents__get_session', 'mcp__workbench_agents__get_session',
      'MCP · workbench_agents / get_session', 'MCP: get_session', 'cd repo && MCP Tool get_session']) {
      const step = { title: '获取子智能体结果', command, category }
      const meta = describeToolRuntime(step, false)
      assert.equal(meta.kind, 'tool')
      assert.equal(meta.runtime, 'mcp')
      assert.equal(detectRuntimeFromText(step.title, command, 'shell', category), 'mcp')
      assert.match(meta.target, /^(?:workbench_agents · )?get_session$/)
      assert.equal(meta.verb, '调用工具')
      assert.equal(describeToolRuntime(step, true).verb, 'Call tool')
    }
  }
  assert.equal(describeStep({ title: '运行命令', command: 'echo MCP Tool get_session' }).kind, 'shell')
})

test('Command boundaries respect shell dialect, multiline strings, continuations and fallback chains', () => {
  const windows = String.raw`Set-Location "C:\work\"; git status`
  for (const command of [windows, `pwsh -Command '${windows}'`, String.raw`pwsh -c 'cd "C:\work\"; git status'`]) {
    assert.equal(extractPrimaryShellLine(command), 'git status')
    assert.equal(detectRuntimeFromText('', command, 'shell'), 'git')
  }
  for (const command of ['set -e && \\\n  rg foo', 'cd repo; \\\r\nrg foo', 'pwsh -c "Set-Location .; `\nrg foo"']) {
    assert.deepEqual(describeStep({ command, category: 'shell' }), { kind: 'search', target: 'rg foo' })
  }
  for (const text of ['echo "a\n# b; c || d"', "printf 'a\nb && c'", String.raw`echo "a\";b"`]) {
    assert.equal(extractPrimaryShellLine(`set -e; ${text}; git status`), text)
  }
  assert.equal(extractPrimaryShellLine('cd repo || git clone example\nnpm test'), 'git clone example')
  assert.equal(extractPrimaryShellLine('cd repo|git status\nnpm test'), 'cd repo|git status')
  assert.equal(extractPrimaryShellLine('Set-Location . | Get-ChildItem; git status'), 'Set-Location . | Get-ChildItem')
})

test('Closed shell wrappers end before chained commands, including escaped inner quotes', () => {
  for (const [wrapper, expected] of [
    ["bash -lc 'git status'", 'git status'],
    ['pwsh -Command "git status"', 'git status'],
    [String.raw`bash -lc 'git log --grep='\''a; b'\'''`, "git log --grep='a; b'"],
    [String.raw`bash -lc "git log --grep=\"a; b\""`, 'git log --grep="a; b"'],
    ["pwsh -c 'git log --grep=''a; b'''", "git log --grep='a; b'"],
    ['pwsh -Command "git log --grep=`"a; b`""', 'git log --grep="a; b"'],
  ]) {
    assert.equal(unwrapShellCommand(`${wrapper}  `), expected)
    for (const suffix of [' && npm test', '; echo "done"', " || echo 'fallback'"]) {
      const command = wrapper + suffix
      assert.equal(unwrapShellCommand(command), command)
      assert.equal(extractPrimaryShellLine(command), expected, command)
      assert.equal(detectRuntimeFromText('', command, 'shell'), 'git')
    }
  }
})

test('Explicit POSIX shells preserve multiline backtick substitutions', () => {
  const run = 'echo `\ndate; git status`'
  for (const launcher of ['bash -lc', 'sh -c', '/bin/zsh -c']) {
    assert.equal(extractPrimaryShellLine(`${launcher} '${run}'`), run)
    assert.equal(extractPrimaryShellLine(`${launcher} 'set -e; ${run} && npm test'`), run)
  }
  assert.equal(extractPrimaryShellLine('cd repo; `\n  git status'), 'git status')
})

test('Truncated shell previews recover a quoted inner command without decoding ordinary tool arguments', () => {
  for (const [prefix, target, runtime] of [
    ['powershell.exe -NoProfile -Command "$ErrorActionPreference = \'Stop\'; ', 'git status', 'git'],
    ["pwsh -c 'Set-Location .; ", 'rg foo', 'search'],
    ['bash -lc "set -e; ', 'git diff', 'git'],
    ["/bin/zsh -c 'cd repo && ", 'rg foo', 'search'],
    ['fish -c "', 'npm test', 'node'],
    ["sh -lc '", 'git status', 'git'],
  ]) {
    const long = `${prefix}${target}\n# ${'x'.repeat(550)}`
    for (const command of [long.slice(0, 500), long.slice(0, 499) + '…']) {
      assert.ok(!unwrapShellCommand(command).endsWith('…'))
      const meta = describeToolRuntime({ title: 'shell', command, category: 'shell' }, false)
      assert.deepEqual([meta.target, meta.runtime], [target, runtime])
    }
  }
  for (const text of ['pwsh -File script.ps1', 'echo pwsh -Command "rg foo…', 'bash -lc "short']) {
    assert.equal(unwrapShellCommand(text), text)
  }
})

test('A bridge preview cut on whitespace retains the wrapped primary command', () => {
  for (const [prefix, target, runtime, cut] of [
    ['bash -lc "set -e; ', 'rg needle src', 'search', ' '],
    ['powershell -Command "Set-Location .; ', 'git status', 'git', '\n'],
  ]) {
    const full = `${prefix}${target}\n#`.padEnd(480, 'x') + ' '.repeat(19) + cut + 'echo more"'
    const preview = trimmedPreview(full, 500)
    assert.equal(preview.at(499), cut)
    assert.equal(preview.trimEnd().length, 480)
    for (const command of [preview, preview.trimEnd(), `${preview.trimEnd()}…  `]) {
      assert.equal(unwrapShellCommand(command), preview.slice(prefix.indexOf('"') + 1).trimEnd())
      assert.equal(extractPrimaryShellLine(command), target)
      const step = { title: 'shell', command, category: 'shell' }
      assert.equal(describeStep(step).target, target)
      assert.equal(detectRuntimeFromText(step.title, command, 'shell'), runtime)
      assert.equal(classifyLiveToolActivity(step)?.runtime, runtime)
    }
  }
})

test('PowerShell continuations and nested shell groups preserve the full primary command', () => {
  for (const command of ['cd repo; `\n  git status', 'cd repo; `\r\n  git status', 'pwsh -c "cd repo; `\ngit status"']) {
    assert.equal(extractPrimaryShellLine(command), 'git status')
  }
  for (const run of [
    'echo $(date; git status)', 'echo $(date && (git status || echo fallback); pwd)',
    'echo "$(printf "%s" "$(date; whoami)")"', 'echo `date; git status`',
    'echo $(echo "# )"; git status)', 'echo $(date # note\n git status)',
    '(date; git status)', "echo 'one`\ntwo'",
  ]) {
    assert.equal(extractPrimaryShellLine(`set -e\n${run} && npm test`), run)
  }
})

test('Git needs no subcommand, but GitHub CLI and command lookups stay shell commands', () => {
  for (const [runtime, commands] of [
    ['git', ['git', 'command -p git', "bash -lc 'command -p git'", 'sh -c "command -p git"', 'command -p git|cat', 'Git.EXE']],
    ['shell', ['gh run download', 'command -v git', 'command -V git']],
  ]) {
    for (const command of commands) {
      const step = { title: '执行命令', command, category: 'shell' }
      assert.equal(detectRuntimeFromText(step.title, command, 'shell'), runtime, command)
      assert.equal(describeToolRuntime(step, false).runtime, runtime, command)
      assert.equal(classifyLiveToolActivity(step)?.runtime, runtime, command)
    }
  }
  assert.equal(detectRuntimeFromText('', 'git grep needle', 'shell'), 'search')
  assert.equal(describeToolRuntime({ title: 'File /bin/git', category: 'read' }, false).runtime, 'read')
})

test('Wrapper options distinguish sudo values, attached values and command lookups', () => {
  for (const prefix of ['sudo -iu foo', 'sudo -D /project', 'sudo -nEg staff', 'sudo -uroot',
    'sudo --chdir /project --user foo', 'sudo --user=foo', 'command -p', 'env -i sudo -iu foo --']) {
    assert.equal(detectRuntimeFromText('', `${prefix} git status`, 'shell'), 'git', prefix)
  }
  for (const command of ['command -v python', 'command -V node', 'command -pv python', 'command -pV node', 'sudo -iu foo command -p -v git']) {
    assert.equal(detectRuntimeFromText('', command, 'shell'), 'shell', command)
  }
})

test('Only internal collaboration actions are hidden when MCP servers share action names', () => {
  const tool = (command, title = '调用工具') => ({ title, command, category: 'mcp' })
  for (const command of ['mcp__workbench_agents__send_message', 'workbench_agents__get_session',
    'MCP · workbench_agents / send_message', 'MCP Tool get_session', 'watch_sessions', '启动子智能体会话']) {
    assert.equal(classifyLiveToolActivity(tool(command)), null, command)
  }
  assert.equal(classifyLiveToolActivity(tool('{}', '向子智能体发送消息')), null)
  assert.equal(classifyLiveToolActivity({ ...tool('mcp__example__inspect'), collab: { id: 'c' } }), null)
  for (const command of ['mcp__hsocial_google__send_message', 'mcp__example__get_session',
    'MCP · example / get_session', 'mcp__example__workbench_agents__send_message']) {
    for (const step of [tool(command), tool(command, '获取子智能体结果'), tool('{}', command)]) {
      const live = classifyLiveToolActivity(step)
      assert.deepEqual([live?.kind, live?.runtime], ['tool', 'mcp'], command)
    }
  }
})

test('Shell executables sharing collaboration names stay visible unless the call identifies a tool', () => {
  for (const command of ['./schedule --dry-run', './bin/list_sessions --help', './send_message --help',
    'schedule', 'list_sessions --help', 'sudo -u foo ./send_message', String.raw`C:\bin\schedule.exe --help`]) {
    const step = { title: command, command, category: 'shell' }
    const live = classifyLiveToolActivity(step)
    assert.deepEqual([live?.kind, live?.runtime, live?.label], ['terminal', 'shell', command], command)
    assert.equal(describeToolRuntime(step, false).runtime, 'shell', command)
    assert.equal(detectRuntimeFromText('', command, 'shell'), 'shell', command)
  }
  for (const action of ['schedule', 'list_sessions', 'send_message']) {
    const step = { title: '执行命令', category: 'shell', command: `workbench_agents__${action}` }
    assert.equal(classifyLiveToolActivity(step), null, action)
    assert.equal(classifyLiveToolActivity({ ...step, command: action, collab: { id: 'c' } }), null, action)
  }
})

test('Live dock hides all bridge collab actions and localized titles only for the workbench', () => {
  for (const action of COLLAB_ACTIONS) {
    const internal = `mcp__workbench_agents__${action}`
    const { label, category } = summarizeOpaqueToolStep(internal)
    for (const command of [internal, action, label, `workbench_agents__${action}`, `MCP · workbench_agents / ${label}`]) {
      assert.equal(classifyLiveToolActivity({ command, category, title: '调用工具' }), null, command)
    }
    assert.equal(classifyLiveToolActivity({ command: '{}', title: label, category }), null, label)
    assert.equal(classifyLiveToolActivity({ title: label }), null, label)
    assert.equal(classifyLiveToolActivity({ command: '{}', title: label }), null, label)
    for (const command of [`mcp__example__${action}`, `MCP · example / ${label}`]) {
      const live = classifyLiveToolActivity({ command, title: label, category: 'mcp' })
      assert.deepEqual([live?.kind, live?.runtime], ['tool', 'mcp'], command)
    }
  }
  for (const name of ['browser', 'terminal', 'computer', 'publish_artifact', 'update_steps', 'wiki_read', 'wiki_upsert', 'memory']) {
    const command = `mcp__workbench_agents__${name}`
    assert.ok(classifyLiveToolActivity({ command, title: '查看工作区', category: 'mcp' }), name)
  }
})

test('Only the first executable counts, including when launchers consume flags or values', () => {
  for (const command of ['echo|python script.py', 'echo|node app.js', 'echo>node', 'echo<python', 'echo&git status', 'echo(node)', 'echo)node']) {
    assert.equal(detectRuntimeFromText('', command, 'shell'), 'shell', command)
  }
  for (const prefix of ['sudo -u foo', 'sudo -g staff -E -H -n -s', 'env -i -u HOME KEY=VAL',
    'command -p', 'nohup', 'time', 'time sudo -u "user name" env KEY="a|b" command -p', '/usr/bin/env --']) {
    assert.equal(detectRuntimeFromText('', `${prefix} git status|node`, 'shell'), 'git', prefix)
  }
  assert.equal(detectRuntimeFromText('', 'sudo -u foo gh pr view', 'shell'), 'shell')
  assert.equal(detectRuntimeFromText('', 'sudo -u', 'shell'), 'shell')
})

test('Live dock and step list agree on the primary action even with misleading filenames and comments', () => {
  for (const [command, runtime] of [
    ['npm test\n# playwright', 'node'], ['rg simctl src', 'search'], ['git diff -- browser.ts', 'git'],
    ['gh pr view\n# send_message', 'shell'], ['git status -- terminal.ts', 'git'], ['echo adb shell', 'shell'],
    ['rg DeviceInteraction src', 'search'], ['git diff -- workbench_agents.ts', 'git'], ['pwd', 'shell'],
    ['whoami', 'shell'], ['date', 'shell'], ['uname', 'shell'], ['echo browser_navigate', 'shell'],
  ]) {
    const step = { title: command, command, category: 'shell' }
    const meta = describeToolRuntime(step, false)
    const live = classifyLiveToolActivity(step)
    assert.equal(meta.runtime, runtime, command)
    assert.equal(meta.kind, runtime === 'search' ? 'search' : 'shell')
    assert.notEqual(meta.verb, '启动终端')
    assert.deepEqual([live?.kind, live?.runtime, live?.label], ['terminal', runtime, meta.target], command)
  }
  assert.equal(describeToolRuntime({ title: 'terminal', command: 'git status', category: 'shell' }, false).verb, 'Git 操作')
  assert.equal(describeToolRuntime({ title: 'terminal', command: 'pwd', category: 'shell' }, false).verb, '启动终端')
})

test('Actual simulator, browser, terminal and collaboration identities still route to their tools', () => {
  for (const [command, platform] of [['xcrun simctl list', 'ios'], ['simctl boot dev', 'ios'], ['adb shell', 'android'], ['emulator.exe -avd dev', 'android'], ['mcp__ios__DeviceInteraction', 'ios']]) {
    const step = { title: command, command, category: 'shell' }
    assert.deepEqual(classifyLiveToolActivity(step), { kind: 'simulator', platform })
    assert.match(describeToolRuntime(step, false).verb, /模拟器/)
  }
  for (const command of ['playwright test', 'mcp__hsocial_chrome__click', 'mcp__workbench_agents__browser']) {
    const step = { title: command, command, category: 'shell' }
    assert.equal(classifyLiveToolActivity(step)?.kind, 'browser')
    assert.equal(describeToolRuntime(step, false).runtime, 'browser')
  }
  const tool = command => ({ title: '调用工具', category: 'mcp', command })
  assert.equal(classifyLiveToolActivity(tool('mcp__workbench_agents__send_message')), null)
  assert.equal(describeToolRuntime(tool('mcp__workbench_agents__terminal'), false).verb, '启动终端')
  assert.equal(describeToolRuntime(tool('mcp__example__inspect browser.ts terminal.ts'), false).verb, '调用工具')
  assert.equal(classifyLiveToolActivity({ title: 'edit browser.ts', command: 'edit browser.ts' }).kind, 'edit')
  assert.equal(classifyLiveToolActivity({ title: 'Preparing file...', command: 'browser.ts', category: 'edit' }).kind, 'edit')
})

test('One terminal focus request waits for entries and uses the latest committed filter and running row', async (t) => {
  const { JSDOM } = await import('jsdom')
  const { window } = new JSDOM('<main></main>', { runScripts: 'outside-only', url: 'http://localhost' })
  t.after(() => window.close())
  // Bundle the private pane in memory. Control animation frames separately from React commits.
  const dir = fileURLToPath(new URL('../src/components/', import.meta.url))
  const bundle = buildSync({
    stdin: { resolveDir: dir, loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { act } from 'react'
      window.IS_REACT_ACT_ENVIRONMENT = true
      ${readFileSync(join(dir, 'TerminalDock.tsx'), 'utf8')}
      const root = createRoot(document.querySelector('main'))
      window.draw = (entries, pulseSeq) => act(() => root.render(
        <AgentExecutionPane entries={entries} running={true} pulseSeq={pulseSeq} onStartShell={() => {}} />))
      window.flush = act
    ` },
    bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"test"' },
  })
  window.HTMLCanvasElement.prototype.getContext = () => null // xterm probes canvas support at import time
  window.eval(bundle.outputFiles[0].text)
  const frames = new Map(), calls = []
  let id = 0
  window.requestAnimationFrame = fn => { frames.set(++id, fn); return id }
  window.cancelAnimationFrame = key => frames.delete(key)
  const tick = () => window.flush(() => {
    for (const [key, fn] of [...frames]) { frames.delete(key); fn() }
  })
  window.HTMLElement.prototype.scrollIntoView = function (options) {
    assert.equal(options.block, 'center')
    calls.push(this.textContent.match(/cmd-\d+/)?.[0])
  }
  window.HTMLElement.prototype.scrollTo = () => calls.push('bottom')
  const entry = (n, status = 'done', category = 'shell') => ({ id: String(n), command: `cmd-${n}`, status, category })
  const active = entry(282, 'running')
  window.draw([], 1)
  tick()
  window.draw([active], 1)
  window.draw([active, entry(283)], 1)
  tick()
  assert.deepEqual(calls, ['cmd-282'])
  window.draw([active, entry(283), entry(285)], 1)
  tick()
  assert.deepEqual(calls, ['cmd-282'], 'streaming must not replay a consumed request')
  const viewport = window.document.querySelector('.overflow-y-auto')
  Object.defineProperty(viewport, 'scrollHeight', { value: 500 })
  viewport.scrollTop = 500
  window.flush(() => viewport.dispatchEvent(new window.Event('wheel', { bubbles: true })))
  window.flush(() => viewport.dispatchEvent(new window.Event('scroll')))
  assert.ok(viewport.firstChild.classList.contains('ring-1'), 'the highlight is still visible')
  assert.ok(!viewport.nextElementSibling, 'manual scrolling restored follow mode during the highlight')
  window.flush(() => window.document.querySelectorAll('button')[1].click())
  window.draw([active, entry(283)], 2)
  const hidden = entry(285, 'running', 'read')
  window.draw([entry(282), hidden, entry(287)], 2)
  tick()
  window.draw([entry(282), entry(285), entry(287, 'running'), entry(288)], 2)
  tick()
  assert.deepEqual(calls, ['cmd-282', 'cmd-287'])
  window.draw([entry(282), entry(288)], 3)
  tick()
  assert.equal(calls.at(-1), 'bottom')
  window.draw([active, entry(288)], 4)
  window.draw([entry(282), entry(288, 'running')], 4)
  tick()
  assert.deepEqual(calls.slice(-2), ['bottom', 'bottom'])
})

test('A reply lists a file once however it is written', () => {
  const project = { id: 'prj_1', path: '/w/app' }
  const refs = ['file:///w/app/exports/a.mp4', 'exports/a.mp4', './exports/a.mp4', 'exports/b.mp4']
  assert.deepEqual(uniqueFileTargets(refs, project, 's').map((f) => f.target), ['project-exports/prj_1/a.mp4', 'project-exports/prj_1/b.mp4'])
  assert.deepEqual(uniqueFileTargets(refs, project, 's', ['/w/app/exports/b.mp4']).length, 1)
})

test('Files over the message limit arrive in pieces, and long tables show their beginning', async (t) => {
  const { root, project, manager, store } = await setup(t)
  const video = join(root, 'a/exports/v.mp4')
  writeFileSync(video, 'head')
  truncateSync(video, 11 * 1024 * 1024)
  const target = `project-exports/${project.id}/v.mp4`
  const projects = manager.projects
  await assert.rejects(readPreviewFilePayload(target, { projects }), /10 MB/)
  const first = await readPreviewFilePayload(target, { projects, stream: true })
  assert.equal(first.encoding, 'stream')
  assert.equal((await readAgentFile({ target: `project-files/${project.id}/exports/v.mp4`, stream: true }, { manager, store })).encoding, 'stream')
  await assert.rejects(readAgentFile({ target: `project-files/${project.id}/exports/v.mp4`, stream: true }, { manager, store, remote: true }))
  const { item } = await resolvePreviewTarget(target, { projects })
  const version = `${first.file.updatedAt}:${first.file.size}`
  let size = 0
  while (size < first.file.size) size += Buffer.from((await readItemChunk(item, size, version)).data, 'base64').length
  assert.equal(size, first.file.size)
  assert.ok(size > PREVIEW_CHUNK_BYTES)
  await assert.rejects(readItemChunk(item, 0, 'other'), /已变更/)
  await assert.rejects(readItemChunk(item, -1, version))

  writeFileSync(join(root, 'a/exports/big.csv'), '用户,金额\n'.repeat(900_000))
  const csv = await readPreviewFilePayload(`project-exports/${project.id}/big.csv`, { projects })
  assert.equal(csv.truncated, true)
  assert.ok(csv.text.endsWith('金额\n') && !csv.text.includes('\uFFFD'))
})

test('The gallery shows each finished file once, with the conversation it came from', async (t) => {
  const { root, project, manager, store, host, session } = await setup(t)
  writeFileSync(join(root, 'a/exports/page.html'), '<h1>x</h1>')
  writeFileSync(join(root, 'a/exports/table.csv'), 'a,b\n')
  writeFileSync(join(root, 'a/exports/data.json'), '{}')
  writeFileSync(join(root, 'a/docs/plan.html'), 'plan')
  const publish = (path, title) => host._handleCollabCall({ callerSessionId: session.id, tool: 'publish_artifact', args: { action: 'publish', path, title } })
  await publish('exports/page.html', '首页')
  await publish('docs/plan.html', '方案')
  session.entries.push({ id: 'x', kind: 'assistant', text: '见 `exports/table.csv`', at: new Date().toISOString() })
  const { items, total } = await listGallery({ manager, store, forceRefresh: true })
  assert.equal(total, 3)
  const by = Object.fromEntries(items.map((i) => [i.name, i]))
  assert.deepEqual([by['page.html'].title, by['page.html'].published, by['page.html'].target], ['首页', true, `project-exports/${project.id}/page.html`])
  assert.deepEqual([by['plan.html'].title, by['plan.html'].target], ['方案', `project-files/${project.id}/docs/plan.html`])
  assert.deepEqual([by['table.csv'].published, by['table.csv'].sessionId, by['table.csv'].agentId], [false, session.id, 'codex'])
  assert.equal(JSON.stringify(items).includes(root), false)
  assert.deepEqual(await galleryThumb(by['page.html'].target, { manager, store }), { html: '<h1>x</h1>' })
  assert.deepEqual(await galleryThumb(by['table.csv'].target, { manager, store }), { text: 'a,b\n' })
  await assert.rejects(galleryThumb('/etc/hosts', { manager, store }))
  const gone = `project-exports/${project.id}/gone.html`
  assert.deepEqual(await probeTargets([by['page.html'].target, gone], { manager, store }), { missing: [gone] })
})
