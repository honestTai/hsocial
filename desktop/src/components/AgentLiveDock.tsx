import { ArrowUpRight, Eye, Hand, Smartphone, Square, Undo2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { rpc } from '../lib/api'
import {
  collabMergeKey,
  formatAgentShortName,
  formatCollabActionText,
  resolveCollabTarget,
  type CollabHostContext,
  type CollabJumpTarget,
} from '../lib/collab-view'
import { stopComputer, useComputerStatus } from '../lib/computer'
import { useDesktopI18n } from '../lib/i18n'
import { useSharedSecondTick } from '../lib/live-clock'
import { describeStep, unwrapShellCommand } from '../lib/step-format'
import { notifyToolActivity } from '../lib/tool-activity'
import { detectRuntimeFromText, runtimeTone, type ToolRuntimeId } from '../lib/tool-runtime'
import type { AcpSessionDetail, CollabMeta } from '../types'
import { AgentMark } from './AgentMark'
import { BrandOrbitLoader } from './BrandOrbitLoader'
import { CollabSignalConduit } from './CollabRelayCard'
import { OsGlyph } from './OsGlyph'
import type { SidePanelTab } from './SidePanel'
import { RuntimeIconTile } from './ToolRuntimeBadge'

type Activity =
  | { kind: 'computer'; name: string; held: boolean; idle: boolean }
  | { kind: 'collab'; collab: CollabMeta; parallelCount: number; since: number }
  | { kind: 'browser'; label: string }
  | { kind: 'simulator'; platform: 'ios' | 'android' }
  | { kind: 'edit'; label: string; runtime: ToolRuntimeId; since: number }
  | { kind: 'tool'; label: string; runtime: ToolRuntimeId; since: number }
  | { kind: 'terminal'; label: string; runtime: ToolRuntimeId; since: number }

const IOS_SIMULATOR_RE = /DeviceInteraction|\bsimctl\b/
const ANDROID_SIMULATOR_RE = /\badb\b.*\b(install|shell|exec-out|emu|reverse)\b|\bemulator(?:\.exe)?\b.*-avd\b/i
const BROWSER_RE = /\b(browser|navigate|playwright|chrome|page\.|snapshot|screenshot)\b/i
const EDIT_TOOL_RE = /^(?:write|create|edit|multiedit|notebookedit|apply_patch|str_replace_editor|preparing file)\b/i
const PLACEHOLDER_LABEL_RE = /^(?:terminal|preparing file(?:\.\.\.|…)?|tool|执行工具)$/i
const COLLAB_TOOL_RE = /(?:workbench_agents|启动子智能体会话|向子智能体发送消息|获取子智能体结果|查看在线设备|跨设备发送附件|等待子智能体完成|\b(?:start_session|send_message|get_session|watch_sessions|list_targets|send_attachment)\b)/i

function pickToolLabel(title: string, command: string): string {
  const cleanTitle = unwrapShellCommand((title || '').trim()).replace(/\s+/g, ' ').trim()
  const cleanCmd = unwrapShellCommand((command || '').trim()).replace(/\s+/g, ' ').trim()
  if (cleanTitle && !PLACEHOLDER_LABEL_RE.test(cleanTitle)) return cleanTitle
  if (cleanCmd && !PLACEHOLDER_LABEL_RE.test(cleanCmd)) return cleanCmd
  return cleanTitle || cleanCmd
}

const SETTLE_MS = 1500

function useSettled(activity: Activity | null, running: boolean): Activity | null {
  const last = useRef(activity)
  if (activity) last.current = activity
  const present = activity !== null
  const atOnce = last.current?.kind === 'computer' || last.current?.kind === 'collab' || !running
  const [open, setOpen] = useState(present && atOnce)
  useEffect(() => {
    if (present === open) return
    if (atOnce) {
      setOpen(present)
      return
    }
    const timer = window.setTimeout(() => setOpen(present), SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [present, open, atOnce])
  return open ? last.current : null
}

function liveVerbForRuntime(runtime: ToolRuntimeId, kind: 'terminal' | 'edit' | 'tool', isEn: boolean): string {
  if (kind === 'edit') return isEn ? 'Writing file' : '正在写入文件'
  switch (runtime) {
    case 'python': return isEn ? 'Running Python' : '正在运行 Python'
    case 'ts': return isEn ? 'Building TypeScript' : '正在构建前端'
    case 'node': return isEn ? 'Running Node' : '正在运行 Node'
    case 'rust': return isEn ? 'Running Cargo' : '正在编译 Rust'
    case 'swift': return isEn ? 'Running Swift' : '正在运行 Swift'
    case 'go': return isEn ? 'Running Go' : '正在运行 Go'
    case 'git': return isEn ? 'Running Git' : '正在执行 Git'
    case 'docker': return isEn ? 'Running Docker' : '正在检查容器'
    case 'mcp': return isEn ? 'Calling tool' : '正在调用工具'
    case 'search': return isEn ? 'Searching' : '正在搜索'
    default: return kind === 'tool' ? (isEn ? 'Calling tool' : '正在调用工具') : (isEn ? 'Running script' : '正在运行脚本')
  }
}

/**
 * Minimalist pure-white hairline live strip above the composer with semantic brand logos
 * (Python, TS, Node, Rust, Git, Docker, MCP, Browser, Computer) and GPU-composited orbital loading.
 */
export function AgentLiveDock({
  session,
  running,
  local,
  hostCtx,
  suppressedCollabKeys,
  onJumpCollab,
  onOpenPanel,
}: {
  session: AcpSessionDetail
  running: boolean
  local: boolean
  hostCtx?: CollabHostContext
  suppressedCollabKeys?: ReadonlySet<string>
  onJumpCollab?: (target: CollabJumpTarget, collab: CollabMeta) => void
  onOpenPanel?: (tab: SidePanelTab, opts?: { focusAgent?: boolean }) => void
}) {
  const { isEn, t } = useDesktopI18n()
  const computer = useComputerStatus()
  const [busy, setBusy] = useState(false)

  const current = useMemo<Activity | null>(() => {
    const active = local ? computer?.active : null
    if (active && active.session === session.id) return { kind: 'computer', name: active.name, held: active.held, idle: active.whole && !running }
    if (!running) return null

    const runningCollabs: CollabMeta[] = []
    const seenIds = new Set<string>()
    const isSuppressedCollab = (c: CollabMeta): boolean => {
      if (!suppressedCollabKeys || suppressedCollabKeys.size === 0) return false
      if (suppressedCollabKeys.has(c.id)) return true
      return Boolean(hostCtx && suppressedCollabKeys.has(collabMergeKey(c, hostCtx)))
    }
    for (const c of session.collabs ?? []) {
      if (c.status === 'running' && !seenIds.has(c.id) && !isSuppressedCollab(c)) {
        seenIds.add(c.id)
        runningCollabs.push(c)
      }
    }
    for (let i = session.entries.length - 1; i >= 0; i--) {
      const e = session.entries[i]
      if (e.kind === 'user') break
      if (e.kind === 'tool' && e.collab?.status === 'running' && !seenIds.has(e.collab.id) && !isSuppressedCollab(e.collab)) {
        seenIds.add(e.collab.id)
        runningCollabs.push(e.collab)
      }
    }
    if (runningCollabs.length > 0) {
      const lead =
        [...runningCollabs].reverse().find((c) => c.scope === 'device') ??
        runningCollabs[runningCollabs.length - 1]
      const since = Date.parse(lead.startedAt) || Date.now()
      return { kind: 'collab', collab: lead, parallelCount: runningCollabs.length, since }
    }

    for (let i = session.entries.length - 1; i >= 0; i--) {
      const e = session.entries[i]
      if (e.kind === 'user') break
      if (e.kind !== 'tool' || e.status !== 'running') continue
      const step = describeStep(e)
      const label = step.target || pickToolLabel(e.title, e.command)
      const text = `${e.title} ${e.command}`
      if (e.collab) continue
      const isFileOrSearch = step.kind === 'search' || step.kind === 'read' || step.kind === 'edit'
      if (!isFileOrSearch && COLLAB_TOOL_RE.test(text)) continue
      if (IOS_SIMULATOR_RE.test(text)) return { kind: 'simulator', platform: 'ios' }
      if (ANDROID_SIMULATOR_RE.test(text)) return { kind: 'simulator', platform: 'android' }
      if (step.kind === 'web' || (!isFileOrSearch && BROWSER_RE.test(text))) return { kind: 'browser', label }
      const since = Date.parse(e.at) || Date.now()
      if (step.kind === 'edit' || e.category === 'edit' || EDIT_TOOL_RE.test(label) || EDIT_TOOL_RE.test(e.command || '')) {
        const runtime = detectRuntimeFromText(e.title, e.command, 'edit', e.category)
        return { kind: 'edit', label, runtime, since }
      }
      if (step.kind === 'tool' || e.category === 'mcp' || e.category === 'task') {
        const runtime = detectRuntimeFromText(e.title, e.command, 'tool', e.category)
        return { kind: 'tool', label: label.replace(/^mcp__/, '').replace(/__/g, ' · '), runtime, since }
      }
      const runtime = detectRuntimeFromText(e.title, e.command, step.kind, e.category)
      return { kind: 'terminal', label, runtime, since }
    }
    return null
  }, [computer?.active, hostCtx, local, running, session.collabs, session.entries, session.id, suppressedCollabKeys])

  const activity = useSettled(current, running)
  const hasTimer =
    activity?.kind === 'terminal' ||
    activity?.kind === 'edit' ||
    activity?.kind === 'tool' ||
    activity?.kind === 'collab'
  const now = useSharedSecondTick(hasTimer)

  if (!activity) return null

  if (activity.kind === 'collab') {
    const { collab, parallelCount, since } = activity
    const isDevice = collab.scope === 'device'
    const elapsed = Math.max(0, Math.round((now - since) / 1000))
    const resolved = hostCtx ? resolveCollabTarget(collab, hostCtx) : null
    const sourceLabel = isDevice
      ? collab.sourceHost.hostName || t('本机', 'This device')
      : formatAgentShortName(collab.sourceAgentId)
    const targetLabel = isDevice
      ? collab.targetHost?.hostName || t('远端设备', 'Remote device')
      : (resolved?.agentId ? formatAgentShortName(resolved.agentId) : null) || collab.role || resolved?.title || t('子智能体', 'Sub-agent')
    const detailText =
      collab.role && (isDevice || collab.role !== targetLabel)
        ? collab.role
        : resolved?.title && resolved.title !== targetLabel
          ? resolved.title
          : formatCollabActionText(collab, isEn)
    const jumpLabel =
      resolved?.jump?.kind === 'schedules'
        ? t('查看定时', 'Schedules')
        : resolved?.jump?.kind === 'transfers'
          ? t('查看传输', 'Transfers')
          : isDevice
            ? t('前往查看', 'Watch live')
            : t('实时查看', 'Watch live')

    return (
      <div
        className="relative mb-1 flex min-h-[30px] w-full items-center gap-2 overflow-hidden rounded-[8px] px-2 py-1 text-[12px]"
        role="status"
      >
        <span className="inline-flex shrink-0 items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
          {isDevice ? (
            <OsGlyph platform={collab.sourceHost.platform} headless={collab.sourceHost.headless} size={12.5} style={{ color: 'var(--text-tertiary)' }} />
          ) : (
            <AgentMark agentId={collab.sourceAgentId || session.agentId} size={13} />
          )}
          <span className="hidden max-w-[96px] truncate sm:inline">{sourceLabel}</span>
        </span>

        <CollabSignalConduit scope={collab.scope} direction={collab.direction} status="running" compact />

        <span className="inline-flex shrink-0 items-center gap-1.5 font-medium" style={{ color: 'var(--text-primary)' }}>
          {isDevice ? (
            <OsGlyph platform={collab.targetHost?.platform} headless={collab.targetHost?.headless} size={12.5} style={{ color: 'var(--text-secondary)' }} />
          ) : (
            <AgentMark agentId={resolved?.agentId || 'codex'} size={13} />
          )}
          <span className="max-w-[130px] truncate">{targetLabel}</span>
        </span>

        <span className="min-w-0 flex-1 truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
          · {detailText}
        </span>

        {parallelCount > 1 && (
          <span
            className="shrink-0 rounded-full px-1.5 py-0.2 text-[10.5px] font-medium"
            style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
          >
            +{parallelCount - 1} {t('并行', 'more')}
          </span>
        )}

        <BrandOrbitLoader size={14} tone={isDevice ? 'remote' : 'fox'} />

        <span className="tabular shrink-0 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
          {elapsed}s
        </span>

        {resolved?.jump && onJumpCollab && (
          <DockButton onClick={() => onJumpCollab(resolved.jump!, collab)}>
            <span>{jumpLabel}</span>
            <ArrowUpRight size={11.5} />
          </DockButton>
        )}

        <span className={`ks-shimmer-bar ${isDevice ? 'ks-shimmer-cool' : 'ks-shimmer-warm'}`} aria-hidden="true" />
      </div>
    )
  }

  const control = async (action: 'take' | 'release') => {
    setBusy(true)
    try {
      await rpc('workspace.computer', { action, sessionId: session.id, projectId: session.projectId ?? null })
      window.dispatchEvent(new Event('hsocial:computer-changed'))
      notifyToolActivity()
    } catch {
      /* status poll will reflect the real state */
    } finally {
      setBusy(false)
    }
  }

  const runtime: ToolRuntimeId =
    activity.kind === 'computer'
      ? 'computer'
      : activity.kind === 'browser'
        ? 'browser'
        : activity.kind === 'simulator'
          ? 'swift'
          : activity.runtime
  const tone = activity.kind === 'computer' && activity.held ? 'cool' : runtimeTone(runtime)

  const elapsed =
    activity.kind === 'terminal' || activity.kind === 'edit' || activity.kind === 'tool'
      ? Math.max(0, Math.round((now - activity.since) / 1000))
      : 0

  return (
    <div
      className="relative mb-1 flex min-h-[30px] w-full items-center gap-2 overflow-hidden rounded-[8px] px-2 py-1 text-[12px]"
      role="status"
    >
      {activity.kind === 'simulator' ? (
        <span className="ks-runtime-tile ks-runtime-tile-sm" aria-hidden="true">
          <Smartphone size={13} style={{ color: 'var(--text-secondary)' }} />
        </span>
      ) : (
        <RuntimeIconTile runtime={runtime} loading sm />
      )}

      <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        {activity.kind === 'computer' ? (
          <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
            {activity.held
              ? t(`你正在控制「${activity.name}」`, `You have control of "${activity.name}"`)
              : activity.idle
                ? t('Agent 可以控制这台电脑', 'Agent can control this computer')
                : t(`Agent 正在使用「${activity.name}」`, `Agent is using "${activity.name}"`)}
          </span>
        ) : activity.kind === 'simulator' ? (
          <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
            {activity.platform === 'android' ? t('正在操作 Android 模拟器', 'Driving Android Emulator') : t('正在操作 iOS 模拟器', 'Driving iOS Simulator')}
          </span>
        ) : activity.kind === 'browser' ? (
          <>
            <span className="shrink-0 font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t('正在操作浏览器', 'Using browser')}
            </span>
            <span className="min-w-0 truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              · {activity.label}
            </span>
          </>
        ) : (
          <>
            <span className="shrink-0 font-medium" style={{ color: 'var(--text-secondary)' }}>
              {liveVerbForRuntime(activity.runtime, activity.kind, isEn)}
            </span>
            <code
              className="font-mono-code min-w-0 truncate text-[11.5px]"
              style={{ color: 'var(--text-tertiary)' }}
              title={activity.label}
            >
              {activity.label}
            </code>
          </>
        )}
      </span>

      {hasTimer && (
        <span className="tabular inline-flex shrink-0 items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
          <BrandOrbitLoader size={14} tone={tone === 'cool' ? 'remote' : 'fox'} />
          <span>{elapsed}s</span>
        </span>
      )}

      {onOpenPanel && local && activity.kind === 'computer' && (
        <DockButton onClick={() => onOpenPanel('computer')} title={t('在右侧实时观看 Agent 操作软件的过程', 'Watch live app projection in the side panel')}>
          <Eye size={11.5} />
          <span>{t('观看', 'Watch')}</span>
        </DockButton>
      )}

      {onOpenPanel && local && activity.kind !== 'computer' && (
        <DockButton
          onClick={() => {
            if (activity.kind === 'browser' || activity.kind === 'simulator') onOpenPanel(activity.kind)
            else onOpenPanel('terminal', { focusAgent: true })
          }}
        >
          <span>{activity.kind === 'terminal' ? t('查看终端', 'Terminal') : t('查看', 'View')}</span>
          <ArrowUpRight size={11.5} />
        </DockButton>
      )}

      {activity.kind === 'computer' && (
        activity.held ? (
          <DockButton disabled={busy} onClick={() => void control('release')}>
            <Undo2 size={11} />
            <span>{t('交还给 Agent', 'Hand back')}</span>
          </DockButton>
        ) : (
          <DockButton disabled={busy} onClick={() => void control('take')}>
            <Hand size={11} />
            <span>{t('接管', 'Take over')}</span>
          </DockButton>
        )
      )}

      {activity.kind === 'computer' && (
        <DockButton strong onClick={() => void stopComputer().catch(() => {})} title={t('停止电脑控制', 'Stop computer control')}>
          <Square size={10} />
          <span>{t('停止', 'Stop')}</span>
        </DockButton>
      )}

      <span className={`ks-shimmer-bar ks-shimmer-${tone}`} aria-hidden="true" />
    </div>
  )
}

function DockButton({
  children,
  onClick,
  disabled,
  strong,
  title,
}: {
  children: React.ReactNode
  onClick: () => void
  disabled?: boolean
  strong?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={
        strong
          ? 'inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:brightness-95 disabled:opacity-50'
          : 'inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-1.5 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50'
      }
      style={
        strong
          ? { background: 'var(--fill-ink)', color: 'var(--on-fill)' }
          : { color: 'var(--text-secondary)' }
      }
    >
      {children}
    </button>
  )
}
