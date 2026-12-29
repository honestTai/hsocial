import { GitBranchPicker } from '../components/GitBranchPicker'
import type { SendPrompt } from '../lib/execution'
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpLeft,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Globe,
  GitBranch,
  Link2,
  Folder,
  Monitor,
  Paperclip,
  LayoutGrid,
  Layers,
  Loader2,
  PanelRightOpen,
  Send,
  ShieldAlert,
  Table,
  Clock,
} from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, useLayoutEffect } from 'react'
import { coverImageSrc, exportDatasetFull, openExternalUrl, rpc } from '../lib/api'
import { useDesktopI18n } from '../lib/i18n'
import { formatCount, getPlatformVisual } from '../lib/platform-meta'
import type {
  AcpAgentInfo,
  AcpCompactionEntry,
  AcpEntry,
  AcpPermissionMode,
  AcpSessionDetail,
  AcpSessionSummary,
  CollectedDataset,
  DashboardSnapshotResponse,
  PromptAttachment,
  WorkbenchProject,
} from '../types'
import { AgentLiveDock } from '../components/AgentLiveDock'
import { BackgroundTasks } from '../components/BackgroundTasks'
import { AgentQuestionCard } from '../components/AgentQuestionCard'
import {
  CollabProbePill,
  CollabRelayGroup,
  DeviceHopBanner,
  type DeviceHopNotice,
} from '../components/CollabRelayCard'
import { ArtifactCard, ChatImage } from '../components/SessionPreviews'
import {
  beginDelegationRequest,
  cancelPendingWorkflowSelection,
  collabMergeKey,
  consumePendingWorkflowSelection,
  createDelegationGuard,
  extractRemoteLinkedSessions,
  isDelegationRequestCurrent,
  isRichCollabAction,
  mergeCollabTimeline,
  resolveRemoteOriginJump,
  setPendingWorkflowSelection,
  switchDelegationSession,
  type CollabHostContext,
  type CollabJumpTarget,
} from '../lib/collab-view'
import {
  CHAT_TAB_ID,
  closeAllWorkspaceTabs,
  closeWorkspaceTab,
  cycleWorkspaceTab,
  EMPTY_SESSION_TAB_STATE,
  openArtifactTab,
  openPendingArtifactTab,
  reconcileWorkspaceTabs,
  selectWorkspaceTab,
  setBoundedSessionTabState,
  updateWorkspaceTabTarget,
  type SessionWorkspaceTabState,
} from '../features/sessions/tabs/session-tabs'
import { SessionWorkspaceTabBar } from '../features/sessions/tabs/SessionWorkspaceTabBar'
import { SessionArtifactPane } from '../features/sessions/tabs/SessionArtifactPane'
import { SessionSubagentBar } from '../features/sessions/subagents/SessionSubagentBar'
import { SubAgentDelegateComposer } from '../features/sessions/subagents/SubAgentDelegateComposer'
import { WorkflowCollabPane } from '../features/sessions/workflow/WorkflowCollabPane'
import { buildSessionWorkflowGraph, pickDefaultWorkflowNodeKey } from '../features/sessions/workflow/workflow-model'
import { SmoothCollapse } from '../components/SmoothCollapse'
import { indexTurnArtifacts, publishedFile, type ChatArtifact } from '../lib/session-artifacts'
import type { SidePanelTab } from '../components/SidePanel'
import { AgentMark } from '../components/AgentMark'
import { getModelEffortInfo } from '../components/AgentModelPicker'
import {
  attachmentTarget,
  isDeliverableArtifactReference,
  isImageFile,
  isPreviewableFileReference,
  resolveChatFileTarget,
} from '../lib/file-preview-utils'
import { groupSteps, summarizeTools, unwrapShellCommand } from '../lib/step-format'
import { PlanBar, ThinkingBars, ThoughtText, ToolGroup } from '../components/TurnSteps'
import { extractLinksFromText, splitTextWithLinks } from '../lib/link-utils'
import { tokenizeInlineMarkdown, type InlineMarkdownNode } from '../lib/markdown-inline'
import { parseQuotedUserMessage } from '../lib/selection-quote'
import {
  formatCompactTokens,
  type SessionTelemetrySnapshot,
} from '../lib/session-telemetry'
import { stripBotActionTags, stripBotContextHeader } from '../lib/bot-text'
import { HsocialComposer } from '../components/HsocialComposer'
import { isHistorySafePrompt } from '../features/sessions/composer/composer-tab'
import { draftKey } from '../lib/composer-drafts'
import { HsocialMarkdownProse } from '../features/sessions/markdown/MarkdownDocument'
import { AssistantMessageCard, ReplyFiles } from '../features/sessions/thread/AssistantMessageCard'
import { LiveTurnElapsed } from '../features/sessions/thread/LiveTurnElapsed'
import {
  computeThreadWindow,
  INITIAL_VISIBLE_TURNS,
  LOAD_MORE_TURNS_STEP,
} from '../features/sessions/thread/windowing'

export { HsocialMarkdownProse }

export interface DelegateSubAgentPayload {
  parentSessionId: string
  agentId: string
  modelId: string
  effort: string | null
  title?: string
  delegateRole?: string
  prompt: string
  copies: number
}

export interface DelegateSubAgentResult {
  created: AcpSessionDetail[]
  failedCount: number
  firstError?: string
}

interface SessionViewProps {
  session: AcpSessionDetail
  artifacts: ChatArtifact[]
  allSessions?: AcpSessionSummary[]
  runningSessionIds?: Set<string>
  agents: AcpAgentInfo[]
  selectedAgentId: string
  selectedModelId: string
  selectedEffort: string | null
  permissionMode: AcpPermissionMode
  agentPermissionMode?: string | null
  running: boolean
  promptSuggestionsEnabled?: boolean
  draftPrompt?: string
  onConsumeDraftPrompt?: () => void
  snapshot: DashboardSnapshotResponse | null
  onSelectSession?: (sessionId: string) => void
  onJumpCollabTarget?: (target: CollabJumpTarget, collab: import('../types').CollabMeta) => void
  onOpenHostSession?: (hostId: string, sessionId: string, meta?: { hostName?: string; platform?: string }) => void
  collabHostCtx?: CollabHostContext
  deviceHopNotice?: DeviceHopNotice | null
  onDismissDeviceHop?: () => void
  onDelegateSubAgent?: (payload: DelegateSubAgentPayload) => Promise<DelegateSubAgentResult | void>
  onArchiveWorkflowNode?: (hostId: string, sessionId: string) => Promise<void>
  onReportToParentSession?: (parentSessionId: string, summaryText: string) => Promise<void>
  onSelectAgentModel: (agentId: string, modelId: string, effort?: string | null) => void
  onChangeEffort: (effort: string | null) => void
  onChangeFastMode?: (fastMode: boolean) => void
  onChangePermissionMode: (mode: AcpPermissionMode, nativeModeId?: string) => void
  onOpenUsage?: () => void
  onOpenAgentSettings?: (hostId: string, agentId: string) => void
  onSendPrompt: SendPrompt
  executionHostId: string
  executionHostName: string
  permissionCeiling: AcpPermissionMode
  executionOffline?: boolean
  deniedFolder?: WorkbenchProject['deniedFolder']
  onCancelPrompt: () => void
  /** Open a side-panel tool (browser / computer / terminal) from the live dock. */
  onOpenPanel?: (tab: SidePanelTab, opts?: { focusAgent?: boolean }) => void
  onRemoveQueuedPrompt?: (queueId?: string) => void
  onQueueAction?: (queueId: string, action: 'steer' | 'front' | 'interrupt') => Promise<void> | void
  onRespondPermission: (permissionId: string, decision: 'allow_once' | 'allow_always' | 'reject') => void
  onAnswerQuestion?: (questionId: string, action: 'accept' | 'decline' | 'cancel', answers?: Record<string, unknown>) => void
  onInspectDatasetInBoard: (datasetId: string) => void
  onOpenFullDataset?: (datasetId: string) => void
  onSelectItem?: (item: Record<string, unknown>, platformId: string) => void
  onPreviewFile?: (target: string) => void
  /** Runs a command from a reply in the workbench terminal. Absent where there is no local terminal. */
  onRunCommand?: (command: string) => Promise<boolean>
  onOpenTerminal?: (id: string) => void
  onRefreshAgents: (discoverModels?: boolean | string) => Promise<void> | void
  onInstallAgent?: (agentId: string) => void
  onUpdateAgent?: (agentId: string) => void
  onCancelAgentJob?: (agentId: string) => void
  onCopyInstallCmd: (cmd: string) => void
  onCopyText: (text: string, label: string) => void
  onCompactContext?: () => Promise<void> | void
  compacting?: boolean
  loadingDetail?: boolean
  telemetry?: SessionTelemetrySnapshot | null
}

type ThoughtEntry = {
  id: string
  kind: 'thought'
  text: string
  at: string
  streaming?: boolean
  startedAt?: number
  durationMs?: number
}
type AssistantStepEntry = {
  id: string
  kind: 'assistant'
  text: string
  at: string
  streaming?: boolean
  startedAt?: number
  durationMs?: number
}
type ToolEntry = Extract<AcpEntry, { kind: 'tool' }>
type StepEntry = ThoughtEntry | ToolEntry | AssistantStepEntry
type SingleEntry =
  | {
      id: string
      kind: 'user' | 'assistant' | 'error'
      text: string
      at: string
      streaming?: boolean
      startedAt?: number
      durationMs?: number
      attachments?: PromptAttachment[]
      auto?: 'update' | 'background'
    }
  | Extract<AcpEntry, { kind: 'permission' }>
  | Extract<AcpEntry, { kind: 'question' }>

type ThreadBlock =
  | { kind: 'single'; entry: SingleEntry }
  | { kind: 'steps'; id: string; entries: StepEntry[]; turnFinished: boolean }

export type TurnPhase = 'idle' | 'thinking' | 'tool' | 'writing' | 'approval' | 'working'

/**
 * Turn phase derivation from the active turn's entries:
 * 1. Any pending permission in the active turn takes top priority (`approval`).
 * 2. Aggregates ALL concurrent running tools in the active turn (never early-exiting on a completed sibling tool).
 * 3. Checks active streaming thought / streaming assistant message cleanly.
 */
export function deriveTurnPhase(entries: AcpEntry[], running: boolean): TurnPhase {
  if (!running) return 'idle'
  // Find start of latest user turn (capped to last 64 entries for O(1) streaming perf)
  let turnStart = Math.max(0, entries.length - 64)
  for (let i = entries.length - 1; i >= turnStart; i--) {
    if (entries[i]?.kind === 'user') {
      turnStart = i + 1
      break
    }
  }
  if (turnStart >= entries.length) return 'thinking'

  let hasRunningTool = false
  let hasStreamingThought = false
  let hasStreamingAssistant = false
  for (let i = entries.length - 1; i >= turnStart; i--) {
    const entry = entries[i]
    if (!entry) continue
    if ((entry.kind === 'permission' || entry.kind === 'question') && entry.status === 'pending') return 'approval'
    if (entry.kind === 'tool' && entry.status === 'running') hasRunningTool = true
    if (entry.kind === 'thought' && entry.streaming === true) hasStreamingThought = true
    if (entry.kind === 'assistant' && entry.streaming === true) hasStreamingAssistant = true
  }
  if (hasRunningTool) return 'tool'
  if (hasStreamingAssistant) return 'writing'
  if (hasStreamingThought) return 'thinking'
  return 'working'
}

/**
 * Turn-aware entry grouping:
 * - Splits history into turns anchored by `user` messages.
 * - Within each turn, folds thoughts, tool executions, AND pre-final intermediate assistant notes
 *   (assistant text followed by later thoughts/tools in the same turn) into one collapsible Steps rail.
 * - Only the trailing post-step assistant response renders as the main final answer block.
 */
export function groupEntriesIntoBlocks(entries: AcpEntry[], running = false): ThreadBlock[] {
  const blocks: ThreadBlock[] = []

  // Split entries into turn slices (each starting at a `user` entry, or index 0)
  const turns: AcpEntry[][] = []
  let curTurn: AcpEntry[] = []
  for (const e of entries) {
    if (e.kind === 'compaction') continue
    if (e.kind === 'user' && curTurn.length > 0) {
      turns.push(curTurn)
      curTurn = [e]
    } else {
      curTurn.push(e)
    }
  }
  if (curTurn.length > 0) turns.push(curTurn)

  for (let tIdx = 0; tIdx < turns.length; tIdx++) {
    const turn = turns[tIdx]
    const isLatestTurn = tIdx === turns.length - 1
    const turnFinished = !(isLatestTurn && running)

    // Find the last non-user step (`thought` or `tool`) in this turn.
    // Any `assistant` entry that appears BEFORE a later `thought` or `tool` is intermediate
    // narration (not the final reply), so it folds into the steps rail cleanly!
    let lastWorkStepIdx = -1
    for (let i = turn.length - 1; i >= 0; i--) {
      if (turn[i].kind === 'thought' || turn[i].kind === 'tool') {
        lastWorkStepIdx = i
        break
      }
    }

    let pendingSteps: StepEntry[] = []
    const flushSteps = () => {
      if (pendingSteps.length > 0) {
        blocks.push({
          kind: 'steps',
          id: pendingSteps[0].id,
          entries: pendingSteps,
          turnFinished,
        })
        pendingSteps = []
      }
    }

    for (let i = 0; i < turn.length; i++) {
      const entry = turn[i]
      if (entry.kind === 'thought') {
        pendingSteps.push(entry as ThoughtEntry)
      } else if (entry.kind === 'tool') {
        pendingSteps.push(entry)
      } else if (entry.kind === 'assistant' && i < lastWorkStepIdx) {
        // Pre-final narration before later thought/tool steps stays inside the process rail!
        pendingSteps.push(entry as AssistantStepEntry)
      } else if (entry.kind === 'permission' || entry.kind === 'question') {
        flushSteps()
        blocks.push({ kind: 'single', entry })
      } else {
        flushSteps()
        blocks.push({
          kind: 'single',
          entry: entry as SingleEntry,
        })
      }
    }
    flushSteps()
  }

  return blocks
}

function handleExternalLinkClick(e: ReactMouseEvent<HTMLAnchorElement>, href: string) {
  e.preventDefault()
  const sel = window.getSelection()
  if (e.detail && sel?.rangeCount && !sel.isCollapsed && sel.getRangeAt(0).intersectsNode(e.currentTarget)) return
  void openExternalUrl(href)
}

export function ExternalLinkText({ text, linkColor = 'var(--send)' }: { text: string; linkColor?: string }) {
  const { t } = useDesktopI18n()
  const segments = useMemo(() => splitTextWithLinks(text), [text])
  if (!text) return null
  if (segments.length === 1 && segments[0].kind === 'text') return <>{text}</>
  return (
    <>
      {segments.map((seg, idx) =>
        seg.kind === 'link' && seg.link ? (
          <a
            key={idx}
            href={seg.link.url}
            target="_blank"
            rel="noopener noreferrer"
            title={t(`在外部浏览器打开 ${seg.link.url}`, `Open ${seg.link.url} in external browser`)}
            onClick={(e) => handleExternalLinkClick(e, seg.link!.url)}
            className="cursor-pointer underline decoration-1 underline-offset-2 transition hover:opacity-80 [overflow-wrap:anywhere]"
            style={{ color: linkColor }}
          >
            {seg.value}
            <ExternalLink size={11} aria-hidden="true" className="ml-0.5 inline-block align-[-1.5px] opacity-70" />
          </a>
        ) : (
          <span key={idx}>{seg.value}</span>
        ),
      )}
    </>
  )
}

function extractRowInfo(raw: Record<string, unknown>, fallbackPlatform: string, idx: number) {
  const st = (raw._structured && typeof raw._structured === 'object' ? raw._structured : null) as
    | {
        title?: string
        summary?: string
        authorName?: string | null
        platformId?: string
        url?: string | null
        cover?: string | null
        metrics?: Record<string, number | null>
      }
    | null

  const stats = (raw.stats && typeof raw.stats === 'object' ? raw.stats : {}) as Record<string, unknown>
  const authorObj = (raw.author && typeof raw.author === 'object' ? raw.author : null) as
    | { name?: string; nickname?: string }
    | null

  const title = String(
    st?.title ||
      raw.title ||
      raw.word ||
      raw.name ||
      raw.train_code ||
      raw.text ||
      `条目 #${idx + 1}`,
  )
  const author = String(st?.authorName || authorObj?.name || authorObj?.nickname || '—')
  const likes = Number(st?.metrics?.likes ?? stats.likes ?? 0)
  const comments = Number(st?.metrics?.comments ?? stats.comments ?? 0)
  const collects = Number(st?.metrics?.collects ?? stats.collects ?? 0)
  const heat = Number(st?.metrics?.heat ?? raw.hot ?? raw.heat ?? 0)
  const views = Number(st?.metrics?.views ?? stats.views ?? 0)
  const score = typeof raw._score === 'number' ? raw._score : null
  const url = typeof (st?.url || raw.url) === 'string' ? String(st?.url || raw.url) : null
  const cover =
    (typeof st?.cover === 'string' && st.cover) ||
    (typeof raw.cover === 'string' && raw.cover) ||
    null

  let metricText = '—'
  if (likes > 0 || comments > 0 || collects > 0) {
    const parts = []
    if (likes > 0) parts.push(`${formatCount(likes)} 赞`)
    if (comments > 0) parts.push(`${formatCount(comments)} 评`)
    if (collects > 0) parts.push(`${formatCount(collects)} 藏`)
    metricText = parts.join(' · ')
  } else if (heat > 0) {
    metricText = `热度 ${formatCount(heat)}`
  } else if (views > 0) {
    metricText = `${formatCount(views)} 播放`
  } else if (raw.member_count != null) {
    metricText = `${String(raw.member_count)} 成员`
  }

  return {
    rank: typeof raw._rank === 'number' ? raw._rank : idx + 1,
    platformId: st?.platformId || fallbackPlatform,
    title,
    author,
    metricText,
    score,
    url,
    cover,
  }
}

function InlineDatasetDeliveryCard({
  dataset,
  onInspect,
  onOpenFullDataset,
  onSelectItem,
}: {
  dataset: CollectedDataset
  onInspect: (datasetId: string) => void
  onOpenFullDataset?: (datasetId: string) => void
  onSelectItem?: (item: Record<string, unknown>, platformId: string) => void
}) {
  const [mode, setMode] = useState<'table' | 'cards'>('table')
  const vis = getPlatformVisual(dataset.platformId)
  const summary = dataset.summary
  const rows = useMemo(
    () =>
      dataset.items.slice(0, 8).map((it, idx) => ({
        ...extractRowInfo(it, dataset.platformId, idx),
        raw: it,
      })),
    [dataset.items, dataset.platformId],
  )

  const handleRowClick = (rawItem: Record<string, unknown>, platformId: string) => {
    if (onSelectItem) {
      onSelectItem(rawItem, platformId)
    } else {
      onInspect(dataset.id)
    }
  }

  return (
    <div
      className="mt-2.5 overflow-hidden rounded-[12px]"
      style={{
        background: 'var(--bg-card)',
        boxShadow: 'var(--shadow-card)',
      }}
    >
      {/* Header Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[10.5px] font-bold"
            style={{ background: vis.tileBg, color: vis.tileFg }}
          >
            {vis.glyph.slice(0, 2)}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                结构化采集结果 · {dataset.title}
              </span>
              <span
                className="tabular shrink-0 rounded-full px-1.5 py-0.2 text-[10.5px] font-medium"
                style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
              >
                {dataset.count} 条
              </span>
            </div>
            <div className="truncate text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
              {vis.short} · {dataset.source === 'routine' ? '定时采集' : '智能数据采集'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="hs-seg">
            <button
              type="button"
              onClick={() => setMode('table')}
              className={`hs-seg-btn !h-6 !px-1.5 !text-[11px] ${mode === 'table' ? 'hs-seg-btn-active' : ''}`}
              title="结构化表格回显"
            >
              <Table size={11.5} />
              <span>表格</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('cards')}
              className={`hs-seg-btn !h-6 !px-1.5 !text-[11px] ${mode === 'cards' ? 'hs-seg-btn-active' : ''}`}
              title="图文卡片回显"
            >
              <LayoutGrid size={11.5} />
              <span>卡片</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => void exportDatasetFull(dataset, 'csv')}
            className="hs-btn-ghost flex h-6.5 items-center gap-1 px-2 text-[11px]"
          >
            <Download size={11.5} />
            <span>CSV</span>
          </button>
          <button
            type="button"
            onClick={() => onInspect(dataset.id)}
            className="hs-btn-surface flex h-6.5 items-center gap-1 px-2 text-[11px]"
          >
            <PanelRightOpen size={12} style={{ color: 'var(--control-on)' }} />
            <span>在看板打开</span>
          </button>
        </div>
      </div>

      {/* Structured Statistical KPI Strip */}
      {summary && (
        <div
          className="grid grid-cols-2 gap-2 border-b px-3.5 py-2 text-[11.5px] sm:grid-cols-4"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-app)' }}
        >
          <div>
            <span style={{ color: 'var(--text-tertiary)' }}>累计互动：</span>
            <strong className="tabular font-semibold" style={{ color: 'var(--text-primary)' }}>
              {summary.totals.likes > 0
                ? `${formatCount(summary.totals.likes)} 赞`
                : summary.totals.heat > 0
                  ? `热度 ${formatCount(summary.totals.heat)}`
                  : `${dataset.count} 条记录`}
            </strong>
          </div>
          <div>
            <span style={{ color: 'var(--text-tertiary)' }}>单条均赞/评：</span>
            <strong className="tabular font-semibold" style={{ color: 'var(--text-primary)' }}>
              {formatCount(summary.averages.likes)} / {formatCount(summary.averages.comments)}
            </strong>
          </div>
          <div>
            <span style={{ color: 'var(--text-tertiary)' }}>质量打分均值/峰值：</span>
            <strong className="tabular font-semibold" style={{ color: 'var(--send)' }}>
              {summary.averages.score} / {summary.maxScore} 分
            </strong>
          </div>
          <div className="truncate">
            <span style={{ color: 'var(--text-tertiary)' }}>头部来源：</span>
            <strong className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {summary.topAuthors[0]?.name || vis.short}
            </strong>
          </div>
        </div>
      )}

      {/* Structured Table Echo */}
      {mode === 'table' && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr
                className="border-b text-[11px]"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
              >
                <th className="w-9 px-3 py-1.5 font-medium">#</th>
                <th className="px-2.5 py-1.5 font-medium">结构化标题 / 摘要</th>
                <th className="w-28 px-2.5 py-1.5 font-medium">作者 / 来源</th>
                <th className="w-36 px-2.5 py-1.5 font-medium">核心指标</th>
                <th className="w-16 px-3 py-1.5 text-right font-medium">综合分</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {rows.map((r, idx) => (
                <tr
                  key={idx}
                  onClick={() => handleRowClick(r.raw, r.platformId)}
                  title="点击打开该条目的完整详情抽屉"
                  className="cursor-pointer transition hover:bg-[var(--bg-hover)]"
                >
                  <td className="tabular px-3 py-1.5 font-semibold" style={{ color: idx < 3 ? 'var(--send)' : 'var(--text-tertiary)' }}>
                    {r.rank}
                  </td>
                  <td className="max-w-[290px] truncate px-2.5 py-1.5 font-medium" style={{ color: 'var(--text-primary)' }}>
                    <span className="flex items-center gap-1.5">
                      <span className="truncate">{r.title}</span>
                      {r.url && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            openExternalUrl(r.url!)
                          }}
                          title="打开原始链接"
                          className="shrink-0 opacity-60 hover:opacity-100"
                        >
                          <ExternalLink size={11} />
                        </button>
                      )}
                    </span>
                  </td>
                  <td className="max-w-[110px] truncate px-2.5 py-1.5" style={{ color: 'var(--text-secondary)' }}>
                    {r.author}
                  </td>
                  <td className="tabular truncate px-2.5 py-1.5" style={{ color: 'var(--text-secondary)' }}>
                    {r.metricText}
                  </td>
                  <td className="tabular px-3 py-1.5 text-right font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {r.score ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {dataset.count > 0 && (
            <button
              type="button"
              onClick={() => (onOpenFullDataset ? onOpenFullDataset(dataset.id) : onInspect(dataset.id))}
              className="flex w-full items-center justify-center gap-1 border-t py-1.5 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--control-on)' }}
            >
              <BarChart3 size={12} />
              <span>查看全部 {dataset.count} 条结构化数据与完整字段 →</span>
            </button>
          )}
        </div>
      )}

      {/* Cards Echo */}
      {mode === 'cards' && rows.length > 0 && (
        <div className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-2">
          {rows.slice(0, 6).map((r, idx) => {
            const cover = coverImageSrc(r.cover, r.platformId)
            return (
              <button
                key={idx}
                type="button"
                onClick={() => handleRowClick(r.raw, r.platformId)}
                className="flex items-center gap-2.5 rounded-[9px] p-2 text-left transition hover:bg-[var(--bg-hover)]"
                style={{ background: 'var(--bg-card-soft)', boxShadow: '0 0 0 0.5px var(--border-subtle)' }}
              >
                {cover ? (
                  <img
                    src={cover}
                    alt=""
                    loading="lazy"
                    className="h-11 w-11 shrink-0 rounded-[6px] object-cover"
                  />
                ) : (
                  <div
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[6px]"
                    style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                  >
                    <Layers size={14} />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="line-clamp-1 text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                    {r.title}
                  </div>
                  <div className="mt-0.5 flex items-center justify-between text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    <span className="truncate">{r.author} · {r.metricText}</span>
                    {r.score != null && (
                      <span className="tabular shrink-0 font-semibold" style={{ color: 'var(--send)' }}>
                        {r.score}分
                      </span>
                    )}
                  </div>
                </div>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function formatDurationSec(ms: number | undefined, isEn: boolean): string {
  if (!ms || ms < 1000) return ''
  const sec = Math.round(ms / 1000)
  if (sec < 60) return isEn ? `${sec}s` : `${sec} 秒`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return isEn ? `${min}m ${rem}s` : `${min} 分 ${rem} 秒`
}

/** Rows shown while a turn runs. Older ones stay behind a button, so the thread stops growing. */
const LIVE_STEPS = 6

const TurnStepsBlock = memo(function TurnStepsBlock({
  entries,
  isLatestActive,
  turnFinished,
  turnPhase,
  datasetsById,
  collabHostCtx,
  onJumpCollabTarget,
  onOpenHostSession,
  onInspectDataset,
  onOpenFullDataset,
  onSelectItem,
  onCopyCode,
  onRunCommand,
  live,
}: {
  entries: StepEntry[]
  /** Time and tokens of the running turn, shown here while this block is the newest one. */
  live?: ReactNode
  onCopyCode?: (code: string) => void
  onRunCommand?: (command: string) => Promise<boolean>
  isLatestActive: boolean
  turnFinished: boolean
  turnPhase: TurnPhase
  datasetsById: Map<string, CollectedDataset>
  collabHostCtx: CollabHostContext
  onJumpCollabTarget?: (target: CollabJumpTarget, collab: import('../types').CollabMeta) => void
  onOpenHostSession?: (hostId: string, sessionId: string, meta?: { hostName?: string; platform?: string }) => void
  onInspectDataset: (datasetId: string) => void
  onOpenFullDataset?: (datasetId: string) => void
  onSelectItem?: (item: Record<string, unknown>, platformId: string) => void
}) {
  const { isEn, t } = useDesktopI18n()
  const activeStreamingThought = entries.some((e) => e.kind === 'thought' && Boolean(e.streaming))
  const toolEntries = entries.filter((e): e is ToolEntry => e.kind === 'tool')
  const steps = useMemo(() => groupSteps(entries), [entries])
  const toolSteps = steps.flatMap((step) => (step.kind === 'tools' ? step.tools : []))
  const collabSteps = useMemo(
    () => steps.filter((step): step is Extract<typeof step, { kind: 'collab' }> => step.kind === 'collab'),
    [steps],
  )
  const surfacedRichCollabs = useMemo(
    () => collabSteps.map((s) => s.collab).filter(isRichCollabAction),
    [collabSteps],
  )
  const hasRunningCollab = collabSteps.some((s) => s.collab.status === 'running')
  const hasRunningTool = toolSteps.some((e) => e.status === 'running') || hasRunningCollab
  const isActivelyWorking = !turnFinished && turnPhase !== 'writing' && (isLatestActive || hasRunningTool || activeStreamingThought)

  const [manualOpen, setManualOpen] = useState<boolean | null>(null)
  // First step on screen while the turn runs. Null follows the newest steps.
  const [firstShown, setFirstShown] = useState<number | null>(null)
  const [showLiveDatasets, setShowLiveDatasets] = useState(false)

  // Open for the whole turn and folded once when it ends. Folding for every note the agent writes
  // between two tools would make the thread jump each time.
  const isOpen = manualOpen ?? !turnFinished
  const firstStep = turnFinished ? 0 : Math.min(firstShown ?? Infinity, Math.max(0, steps.length - LIVE_STEPS))

  const visibleSteps = useMemo(() => {
    type RenderedStep =
      | Exclude<(typeof steps)[number], { kind: 'collab' }>
      | { kind: 'collab-probe'; id: string; collab: import('../types').CollabMeta }
      | { kind: 'collab-group'; id: string; collabs: import('../types').CollabMeta[] }

    const slice = steps.slice(firstStep)
    const out: RenderedStep[] = []
    for (const step of slice) {
      if (step.kind !== 'collab') {
        out.push(step)
        continue
      }
      if (!isRichCollabAction(step.collab)) {
        out.push({ kind: 'collab-probe', id: step.id, collab: step.collab })
        continue
      }
      const prev = out[out.length - 1]
      if (prev?.kind === 'collab-group') {
        prev.collabs.push(step.collab)
      } else {
        out.push({ kind: 'collab-group', id: step.id, collabs: [step.collab] })
      }
    }
    return out
  }, [steps, firstStep])

  const hasVisibleNarrative = steps.length > 0

  const deliveredDatasets = useMemo(() => {
    const list: CollectedDataset[] = []
    const seen = new Set<string>()
    for (const dTool of toolEntries) {
      for (const dsId of dTool.datasetIds ?? []) {
        if (!seen.has(dsId)) {
          seen.add(dsId)
          const ds = datasetsById.get(dsId)
          if (ds) list.push(ds)
        }
      }
    }
    return list
  }, [toolEntries, datasetsById])

  const thoughtMs = entries.reduce((sum, e) => sum + (e.kind === 'thought' ? e.durationMs || 0 : 0), 0)
  const thoughtDurStr = formatDurationSec(thoughtMs, isEn)
  const activeLabel = turnPhase === 'approval' ? t('等你确认', 'Waiting for you')
    : hasRunningTool || turnPhase === 'tool' ? t('正在执行', 'Working')
    : activeStreamingThought || turnPhase === 'thinking' ? t('正在思考', 'Thinking') : t('正在处理', 'Working')

  const summaryParts: string[] = []
  if (!isActivelyWorking && entries.some((e) => e.kind === 'thought')) {
    summaryParts.push(thoughtDurStr ? t(`思考了 ${thoughtDurStr}`, `Thought for ${thoughtDurStr}`) : t('已思考', 'Thought'))
  }
  if (collabSteps.length > 0) {
    const devCount = collabSteps.filter((s) => s.collab.scope === 'device').length
    const agCount = collabSteps.length - devCount
    if (devCount > 0) summaryParts.push(t(`跨设备协作 ${devCount} 次`, `${devCount} cross-device`))
    if (agCount > 0) summaryParts.push(t(`子智能体协作 ${agCount} 次`, `${agCount} sub-agent`))
  }
  if (toolSteps.length > 0) {
    summaryParts.push(isActivelyWorking
      ? t(`已完成 ${toolSteps.filter((e) => e.status !== 'running').length} 步`, `${toolSteps.filter((e) => e.status !== 'running').length} steps done`)
      : summarizeTools(toolSteps, isEn))
  }
  if (deliveredDatasets.length > 0) {
    const totalRows = deliveredDatasets.reduce((s, d) => s + d.count, 0)
    summaryParts.push(t(`入库 ${totalRows} 条数据`, `${totalRows} items collected`))
  }

  // While the agent is still actively thinking/working in this turn, keep raw dataset cards
  // collapsed behind a compact live progress chip so intermediate data never looks like the final answer!
  const shouldShowInlineCards = turnFinished || turnPhase === 'writing' || showLiveDatasets

  return (
    <div className="my-3">
      <button
        type="button"
        aria-expanded={hasVisibleNarrative ? isOpen : undefined}
        onClick={() => hasVisibleNarrative && setManualOpen(!isOpen)}
        className={`group inline-flex max-w-full items-center gap-1.5 rounded-[7px] px-2 py-1 text-left text-[12.5px] transition ${
          hasVisibleNarrative ? 'hover:bg-[var(--bg-hover)]' : 'cursor-default'
        }`}
        style={{ color: 'var(--thread-muted)' }}
      >
        <span className="flex w-3.5 shrink-0 items-center justify-center">
          {isActivelyWorking ? <ThinkingBars /> : !hasVisibleNarrative ? (
            <CheckCircle2 size={13} style={{ color: 'var(--success)' }} />
          ) : (
            <ChevronRight size={13.5} className={`transition-transform duration-200 ease-out ${isOpen ? 'rotate-90' : ''}`} />
          )}
        </span>
        {isActivelyWorking && <span className="ks-think-shimmer shrink-0 font-medium" role="status">{activeLabel}</span>}
        <span className="truncate" style={{ fontWeight: isActivelyWorking ? 400 : 500 }}>
          {summaryParts.join(' · ') || (isActivelyWorking ? '' : t('处理完成', 'Completed'))}
        </span>
        {isActivelyWorking && live}
      </button>

      {hasVisibleNarrative && (
        <SmoothCollapse open={isOpen} unmountOnExit>
          <div
            data-quotable-source={t('AI 执行过程', 'AI Execution Step')}
            data-quotable-kind="tool"
            className="ks-step-rail mt-1.5 space-y-2"
          >
            {firstStep > 0 && (
              <button
                type="button"
                onClick={() => setFirstShown(0)}
                className="rounded-[7px] px-2 py-1 text-[11.5px] transition hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {t(`显示之前的 ${firstStep} 步`, `Show ${firstStep} earlier step${firstStep > 1 ? 's' : ''}`)}
              </button>
            )}
            {visibleSteps.map((step) => {
              // Reading one step keeps it on screen while newer ones arrive.
              const hold = () => { if (!turnFinished) setFirstShown(firstStep) }
              if (step.kind === 'tools') return <ToolGroup key={step.id} tools={step.tools} onOpen={hold} />
              if (step.kind === 'collab-group') {
                return (
                  <CollabRelayGroup
                    key={step.id}
                    collabs={step.collabs}
                    hostCtx={collabHostCtx}
                    onJump={onJumpCollabTarget}
                    onOpenSession={onOpenHostSession}
                  />
                )
              }
              if (step.kind === 'collab-probe') {
                return <CollabProbePill key={step.id} collab={step.collab} />
              }
              const e = step.entry
              if (e.kind === 'thought') {
                return (
                  <ThoughtText key={e.id} streaming={Boolean(e.streaming)} length={e.text.length}>
                    <InlineEmphasis text={e.text.trim().replace(/\n{2,}/g, '\n')} />
                  </ThoughtText>
                )
              }
              return (
                <div key={e.id} className="min-w-0 max-w-full px-1.5 py-1 text-[13px] leading-[1.6] break-words [overflow-wrap:anywhere]" style={{ color: 'var(--text-primary)' }}>
                  {e.text.includes('```')
                    ? <HsocialMarkdownProse text={e.text} onCopy={onCopyCode} onRunCommand={onRunCommand} />
                    : <InlineEmphasis text={e.text.trim()} />}
                </div>
              )
            })}
          </div>
        </SmoothCollapse>
      )}

      {/* Keep rich cross-device / multi-agent handoff cards accessible even when completed steps fold */}
      {surfacedRichCollabs.length > 0 && (
        <SmoothCollapse open={!isOpen}>
          <div className="mt-1.5">
            <CollabRelayGroup
              collabs={surfacedRichCollabs}
              hostCtx={collabHostCtx}
              compact
              onJump={onJumpCollabTarget}
              onOpenSession={onOpenHostSession}
            />
          </div>
        </SmoothCollapse>
      )}

      {/* Structured Dataset Echo: hold full card expansion until agent finishes thinking or user peeks */}
      {deliveredDatasets.length > 0 &&
        (shouldShowInlineCards ? (
          deliveredDatasets.map((ds) => (
            <InlineDatasetDeliveryCard
              key={ds.id}
              dataset={ds}
              onInspect={onInspectDataset}
              onOpenFullDataset={onOpenFullDataset}
              onSelectItem={onSelectItem}
            />
          ))
        ) : (
          <button
            type="button"
            onClick={() => setShowLiveDatasets(true)}
            className="mt-2 inline-flex items-center gap-2 rounded-[9px] border px-3 py-1.5 text-[12px] transition hover:bg-[var(--bg-hover)]"
            style={{
              background: 'var(--bg-card-soft)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <Layers size={13} style={{ color: 'var(--control-on)' }} />
            <span>
              {t(
                `已实时入库 ${deliveredDatasets.reduce((s, d) => s + d.count, 0)} 条数据（Agent 仍在思考整合，点击提前展开）`,
                `${deliveredDatasets.reduce((s, d) => s + d.count, 0)} items staged (Agent still analyzing — click to preview)`,
              )}
            </span>
          </button>
        ))}
    </div>
  )
})

export function SessionView({
  session,
  artifacts,
  allSessions = [],
  runningSessionIds,
  agents,
  selectedAgentId,
  selectedModelId,
  selectedEffort,
  permissionMode,
  agentPermissionMode,
  running,
  promptSuggestionsEnabled = true,
  draftPrompt,
  onConsumeDraftPrompt,
  snapshot,
  onSelectSession,
  onJumpCollabTarget,
  onOpenHostSession,
  collabHostCtx,
  deviceHopNotice = null,
  onDismissDeviceHop,
  onDelegateSubAgent,
  onArchiveWorkflowNode,
  onReportToParentSession,
  onSelectAgentModel,
  onChangeEffort,
  onChangeFastMode,
  onChangePermissionMode,
  onOpenUsage,
  onOpenAgentSettings,
  onSendPrompt,
  executionHostId,
  executionHostName,
  permissionCeiling,
  executionOffline,
  deniedFolder,
  onCancelPrompt,
  onOpenPanel,
  onRemoveQueuedPrompt,
  onQueueAction,
  onRespondPermission,
  onAnswerQuestion,
  onInspectDatasetInBoard,
  onOpenFullDataset,
  onSelectItem,
  onPreviewFile,
  onRunCommand,
  onOpenTerminal,
  onRefreshAgents,
  onInstallAgent,
  onUpdateAgent,
  onCancelAgentJob,
  onCopyInstallCmd,
  onCopyText,
  onCompactContext,
  compacting = false,
  loadingDetail = false,
  telemetry = null,
}: SessionViewProps) {
  const { isEn, t } = useDesktopI18n()
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const threadInnerRef = useRef<HTMLDivElement | null>(null)
  const stickBottomRef = useRef(true)
  const prependAnchorRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null)
  const [showFollowBtn, setShowFollowBtn] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [visibleTurns, setVisibleTurns] = useState<number>(INITIAL_VISIBLE_TURNS)

  useEffect(() => {
    setVisibleTurns(INITIAL_VISIBLE_TURNS)
    prependAnchorRef.current = null
  }, [session.id])

  const datasetsById = useMemo(() => {
    const map = new Map<string, CollectedDataset>()
    for (const d of snapshot?.datasets ?? []) {
      map.set(d.id, d)
    }
    return map
  }, [snapshot?.datasets])

  const { archivedEntries, compactionEntry, activeEntries, previousCliId } = useMemo(() => {
    const all = session.entries ?? []
    let lastCmpIdx = -1
    let prevCli: string | null = null
    for (let i = all.length - 1; i >= 0; i--) {
      const e = all[i]
      if (e?.kind === 'compaction') {
        if (lastCmpIdx < 0) lastCmpIdx = i
        if (!prevCli && e.previousRemoteSessionId) prevCli = e.previousRemoteSessionId
      }
    }
    if (lastCmpIdx < 0) {
      return { archivedEntries: [] as AcpEntry[], compactionEntry: null as AcpCompactionEntry | null, activeEntries: all, previousCliId: null }
    }
    const cmp = all[lastCmpIdx] as AcpCompactionEntry
    return {
      archivedEntries: all.slice(0, lastCmpIdx).filter((e) => e.kind !== 'compaction'),
      compactionEntry: cmp,
      activeEntries: all.slice(lastCmpIdx + 1),
      previousCliId: prevCli,
    }
  }, [session.entries])

  const turnPhase = useMemo(() => deriveTurnPhase(activeEntries, running), [activeEntries, running])
  const blocks = useMemo(() => groupEntriesIntoBlocks(activeEntries, running), [activeEntries, running])
  const turns = useMemo(() => indexTurnArtifacts(blocks, artifacts), [blocks, artifacts])
  const windowInfo = useMemo(() => computeThreadWindow(blocks, visibleTurns), [blocks, visibleTurns])
  const visibleBlocks = useMemo(
    () => (windowInfo.startBlockIndex > 0 ? blocks.slice(windowInfo.startBlockIndex) : blocks),
    [blocks, windowInfo.startBlockIndex],
  )
  const project = useMemo(
    () => (session.projectId ? { id: session.projectId, path: session.projectPath } : null),
    [session.projectId, session.projectPath],
  )
  const pending = running && Boolean(session.artifactPending)
  const sessionTabKey = `${executionHostId}:${session.id}`
  const [workspaceTabStore, setWorkspaceTabStore] = useState<Record<string, SessionWorkspaceTabState>>({})
  const workspaceTabState = workspaceTabStore[sessionTabKey] ?? EMPTY_SESSION_TAB_STATE
  const composerDockRef = useRef<HTMLDivElement>(null)
  const artifactsRef = useRef(artifacts)
  artifactsRef.current = artifacts

  const focusComposerInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      const textarea = composerDockRef.current?.querySelector('textarea')
      if (textarea instanceof HTMLTextAreaElement) textarea.focus()
    })
  }, [])

  const updateCurrentTabState = useCallback(
    (key: string, updater: (cur: SessionWorkspaceTabState) => SessionWorkspaceTabState) => {
      setWorkspaceTabStore((store) => {
        const cur = store[key] ?? EMPTY_SESSION_TAB_STATE
        const next = updater(cur)
        return setBoundedSessionTabState(store, key, next)
      })
    },
    [],
  )

  const openPreview = useCallback(
    (target: string, meta?: { title?: string; fileKind?: string }) => {
      updateCurrentTabState(sessionTabKey, (cur) =>
        openArtifactTab(cur, { target, title: meta?.title, fileKind: meta?.fileKind, artifacts: artifactsRef.current }),
      )
    },
    [sessionTabKey, updateCurrentTabState],
  )

  const openPendingArtifact = useCallback(
    (after: number) => {
      updateCurrentTabState(sessionTabKey, (cur) =>
        openPendingArtifactTab(cur, after, tRef.current('正在生成 Artifact…', 'Generating artifact…')),
      )
    },
    [sessionTabKey, updateCurrentTabState],
  )

  const handleSelectWorkspaceTab = useCallback(
    (tabId: string) => {
      updateCurrentTabState(sessionTabKey, (cur) => selectWorkspaceTab(cur, tabId))
    },
    [sessionTabKey, updateCurrentTabState],
  )

  // P2-02: Focus composer reliably via layout effect whenever activeTabId transitions from an artifact tab back to Chat.
  const prevActiveWorkspaceTabRef = useRef<string>(workspaceTabState.activeTabId)
  useLayoutEffect(() => {
    const prev = prevActiveWorkspaceTabRef.current
    prevActiveWorkspaceTabRef.current = workspaceTabState.activeTabId
    if (prev !== CHAT_TAB_ID && workspaceTabState.activeTabId === CHAT_TAB_ID) {
      focusComposerInput()
    }
  }, [focusComposerInput, workspaceTabState.activeTabId])

  // Keyboard shortcuts for session workspace tabs: Ctrl+Tab / Ctrl+Shift+Tab cycles Chat ↔ Artifacts,
  // Escape while viewing an artifact returns to Chat & focuses composer.
  useEffect(() => {
    if (workspaceTabState.tabs.length === 0) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Tab') {
        e.preventDefault()
        const dir: 1 | -1 = e.shiftKey ? -1 : 1
        setWorkspaceTabStore((store) => {
          const cur = store[sessionTabKey] ?? EMPTY_SESSION_TAB_STATE
          const next = cycleWorkspaceTab(cur, dir)
          return setBoundedSessionTabState(store, sessionTabKey, next)
        })
        return
      }
      if (e.key === 'Escape' && workspaceTabState.activeTabId !== CHAT_TAB_ID) {
        const target = e.target as HTMLElement | null
        const editing = Boolean(
          target &&
            (target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.tagName === 'SELECT' ||
              target.isContentEditable),
        )
        if (!editing) {
          e.preventDefault()
          handleSelectWorkspaceTab(CHAT_TAB_ID)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleSelectWorkspaceTab, sessionTabKey, workspaceTabState.activeTabId, workspaceTabState.tabs.length])

  const recentSessionPrompts = useMemo(() => {
    const out: string[] = []
    for (let i = session.entries.length - 1; i >= 0 && out.length < 16; i--) {
      const entry = session.entries[i]
      if (entry?.kind === 'user' && entry.text) {
        const cleaned = stripBotContextHeader(entry.text).trim()
        if (cleaned) out.push(cleaned)
      }
    }
    return out
  }, [session.entries])

  const nextReplySuggestions = useMemo(() => {
    if (!promptSuggestionsEnabled || running || turnPhase === 'approval') return []
    const hasPendingAction = activeEntries.some(
      (e) => (e?.kind === 'permission' || e?.kind === 'question') && e.status === 'pending',
    )
    if (hasPendingAction) return []
    const raw = session.suggestedReplies
    if (!Array.isArray(raw) || raw.length === 0) return []
    const out: string[] = []
    const seen = new Set<string>()
    for (const item of raw) {
      const clean = typeof item === 'string' ? item.trim() : ''
      if (!clean || !isHistorySafePrompt(clean)) continue
      const key = clean.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(clean)
      if (out.length >= 3) break
    }
    return out
  }, [activeEntries, promptSuggestionsEnabled, running, session.suggestedReplies, turnPhase])

  const handleCloseWorkspaceTab = useCallback(
    (tabId: string) => {
      updateCurrentTabState(sessionTabKey, (cur) => closeWorkspaceTab(cur, tabId))
    },
    [sessionTabKey, updateCurrentTabState],
  )

  const handleCloseAllWorkspaceTabs = useCallback(() => {
    updateCurrentTabState(sessionTabKey, (cur) => closeAllWorkspaceTabs(cur))
  }, [sessionTabKey, updateCurrentTabState])

  const handleUpdateWorkspaceTabTarget = useCallback(
    (tabId: string, nextTarget: string) => {
      updateCurrentTabState(sessionTabKey, (cur) =>
        updateWorkspaceTabTarget(cur, tabId, nextTarget, artifactsRef.current),
      )
    },
    [sessionTabKey, updateCurrentTabState],
  )

  const previewCtxRef = useRef({ artifacts, project, sessionId: session.id, sessionTabKey, onPreviewFile })
  previewCtxRef.current = { artifacts, project, sessionId: session.id, sessionTabKey, onPreviewFile }
  const previewFile = useCallback((ref: string) => {
    const ctx = previewCtxRef.current
    const file = publishedFile(ref, ctx.artifacts, ctx.project, ctx.sessionId)
    if (file) {
      updateCurrentTabState(ctx.sessionTabKey, (cur) =>
        openArtifactTab(cur, { target: file.target, title: file.title, fileKind: file.kind, artifacts: ctx.artifacts }),
      )
      return
    }
    const resolved = resolveChatFileTarget(ref, ctx.project, ctx.sessionId)
    if (resolved.mode === 'preview' && isDeliverableArtifactReference(ref)) {
      updateCurrentTabState(ctx.sessionTabKey, (cur) =>
        openArtifactTab(cur, { target: resolved.target, artifacts: ctx.artifacts }),
      )
      return
    }
    ctx.onPreviewFile?.(ref)
  }, [updateCurrentTabState])
  const onCopyTextRef = useRef(onCopyText)
  onCopyTextRef.current = onCopyText
  const tRef = useRef(t)
  tRef.current = t
  const handleCopyCode = useCallback((code: string) => {
    onCopyTextRef.current(code, tRef.current('已复制代码块', 'Code copied'))
  }, [])
  const handleCopyReply = useCallback((text: string) => {
    onCopyTextRef.current(text, tRef.current('已复制内容', 'Copied'))
  }, [])

  const loadEarlierTurns = useCallback((expandAll = false) => {
    const el = scrollRef.current
    if (el) {
      prependAnchorRef.current = { prevScrollHeight: el.scrollHeight, prevScrollTop: el.scrollTop }
    }
    stickBottomRef.current = false
    setVisibleTurns((cur) => (expandAll ? Math.max(cur, windowInfo.totalTurns + 1) : cur + LOAD_MORE_TURNS_STEP))
  }, [windowInfo.totalTurns])
  // Pin the first file published after opening a generating tab and keep artifact titles synced.
  useLayoutEffect(() => {
    setWorkspaceTabStore((store) => {
      const cur = store[sessionTabKey]
      if (!cur || cur.tabs.length === 0) return store
      const next = reconcileWorkspaceTabs(cur, artifacts, pending)
      return setBoundedSessionTabState(store, sessionTabKey, next)
    })
  }, [artifacts, pending, sessionTabKey])

  const latestVoiceReply = useMemo(() => {
    if (running || !session.entries.length) return null
    let lastUserIdx = -1
    for (let i = session.entries.length - 1; i >= 0; i--) {
      if (session.entries[i]?.kind === 'user') {
        lastUserIdx = i
        break
      }
    }
    if (lastUserIdx < 0) return null
    const parts: string[] = []
    let lastId = ''
    let isError = false
    for (let i = lastUserIdx + 1; i < session.entries.length; i++) {
      const entry = session.entries[i]
      if (!entry) continue
      if (entry.kind === 'assistant' && entry.text.trim()) {
        parts.push(entry.text.trim())
        lastId = entry.id
      } else if (entry.kind === 'error' && entry.text.trim() && parts.length === 0) {
        parts.push(entry.text.trim())
        lastId = entry.id
        isError = true
      }
    }
    return parts.length > 0 && lastId ? { id: lastId, text: parts.join('\n\n'), isError } : null
  }, [running, session.entries])

  useEffect(() => {
    stickBottomRef.current = true
    setShowFollowBtn(false)
    setDelegateOpen(false)
  }, [session.id])

  // Smart Streaming Auto-Scroll: ResizeObserver tracks text, thoughts, tool blocks & code growth seamlessly
  useEffect(() => {
    const scroller = scrollRef.current
    const inner = threadInnerRef.current
    if (!scroller || !inner) return
    let rafId = 0
    const syncBottom = () => {
      if (!stickBottomRef.current) return
      cancelAnimationFrame(rafId)
      const top = scroller.scrollTop
      rafId = requestAnimationFrame(() => {
        // The viewport can move before its scroll event clears the follow flag.
        if (!stickBottomRef.current || scroller.scrollTop < top) return
        scroller.scrollTop = scroller.scrollHeight
      })
    }
    const ro = new ResizeObserver(syncBottom)
    ro.observe(inner)
    syncBottom()
    return () => {
      cancelAnimationFrame(rafId)
      ro.disconnect()
    }
  }, [session.id])

  // Opening a session lands on its latest message before the first paint (no top-then-jump flash);
  // streaming growth is handled asynchronously by ResizeObserver + single rAF to avoid forced reflows.
  const lastSessionIdRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (prependAnchorRef.current) {
      const { prevScrollHeight, prevScrollTop } = prependAnchorRef.current
      prependAnchorRef.current = null
      const delta = el.scrollHeight - prevScrollHeight
      if (delta > 0) el.scrollTop = prevScrollTop + delta
      return
    }
    if (lastSessionIdRef.current !== session.id) {
      lastSessionIdRef.current = session.id
      stickBottomRef.current = true
      el.scrollTop = el.scrollHeight
    }
  }, [session.id, windowInfo.startBlockIndex])

  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = distFromBottom < 48
    stickBottomRef.current = nearBottom
    setShowFollowBtn(!nearBottom && distFromBottom > 64)
    if (!nearBottom && windowInfo.hiddenTurnCount > 0 && el.scrollTop < 120 && !prependAnchorRef.current) {
      loadEarlierTurns(false)
    }
  }

  function scrollToLatest() {
    const el = scrollRef.current
    if (!el) return
    stickBottomRef.current = true
    setShowFollowBtn(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  function handleCopy(id: string, text: string) {
    onCopyText(text, t('已复制内容', 'Copied'))
    setCopiedId(id)
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500)
  }

  const [delegateOpen, setDelegateOpen] = useState(false)
  const [delegateAgentId, setDelegateAgentId] = useState(() => selectedAgentId || agents.find((a) => !a.fullOnly)?.id || 'codex')
  const [delegateModelId, setDelegateModelId] = useState(() => selectedModelId || '')
  const [delegateEffort, setDelegateEffort] = useState<string | null>(() => selectedEffort ?? null)
  const [delegateRole, setDelegateRole] = useState('')
  const [delegatePrompt, setDelegatePrompt] = useState('')
  const [delegateCopies, setDelegateCopies] = useState<number>(1)
  const [includeLastContext, setIncludeLastContext] = useState(true)
  const [delegating, setDelegating] = useState(false)
  const delegationGuardRef = useRef(createDelegationGuard(`${executionHostId}:${session.id}`))
  if (delegationGuardRef.current.activeSessionKey !== `${executionHostId}:${session.id}`) {
    switchDelegationSession(delegationGuardRef.current, `${executionHostId}:${session.id}`)
  }

  useEffect(() => {
    setDelegating(false)
  }, [executionHostId, session.id])

  const parentSession = useMemo(
    () => (session.parentSessionId ? allSessions.find((s) => s.id === session.parentSessionId) ?? null : null),
    [allSessions, session.parentSessionId],
  )
  const childSessions = useMemo(
    () => allSessions.filter((s) => s.parentSessionId === session.id && !s.archived),
    [allSessions, session.id],
  )
  const latestAssistantText = useMemo(() => {
    for (let i = session.entries.length - 1; i >= 0; i--) {
      const e = session.entries[i]
      if (e.kind === 'assistant' && e.text.trim()) return e.text.trim()
    }
    return ''
  }, [session.entries])

  const openDelegateDrawer = () => {
    const installed = agents.filter((a) => a.installed && !a.fullOnly)
    const hasValidSelected = installed.some((a) => a.id === delegateAgentId)
    if (!delegatePrompt.trim() || !hasValidSelected) {
      // Prefer the current session's agent so users can delegate same-agent / different-model
      // sub-agents cleanly (and switch to any other installed agent in 1 click via AgentModelPicker).
      const currentAgent = installed.find((a) => a.id === session.agentId)
      const picked = currentAgent || installed[0] || agents.find((a) => !a.fullOnly)
      if (picked) {
        const mid =
          picked.id === session.agentId && session.modelId
            ? session.modelId
            : picked.defaultModel || picked.models[0]?.id || ''
        const eff = getModelEffortInfo(picked, mid)
        const nextEffort =
          picked.id === session.agentId && selectedEffort && eff.efforts.includes(selectedEffort)
            ? selectedEffort
            : eff.efforts.length > 0
              ? eff.defaultEffort
              : null
        setDelegateAgentId(picked.id)
        setDelegateModelId(mid)
        setDelegateEffort(nextEffort)
      }
    }
    setDelegateOpen(true)
  }

  const handleSubmitDelegate = async () => {
    if (!onDelegateSubAgent || !delegatePrompt.trim() || delegating) return
    const submitHostId = executionHostId
    const token = beginDelegationRequest(delegationGuardRef.current)
    setDelegating(true)
    try {
      const promptWithCtx =
        includeLastContext && latestAssistantText
          ? `${delegatePrompt.trim()}\n\n---\n【来自上游会话「${session.title}」的最新结论参考】\n${latestAssistantText.slice(0, 3200)}`
          : delegatePrompt.trim()
      const res = await onDelegateSubAgent({
        parentSessionId: session.id,
        agentId: delegateAgentId,
        modelId: delegateModelId,
        effort: delegateEffort,
        delegateRole: delegateRole.trim() || undefined,
        title: delegateRole.trim()
          ? `${delegateRole.trim()} · ${delegatePrompt.trim().slice(0, 26)}`
          : delegatePrompt.trim().slice(0, 38),
        prompt: promptWithCtx,
        copies: delegateCopies,
      })
      if (!isDelegationRequestCurrent(delegationGuardRef.current, token)) {
        return
      }
      const created = res?.created ?? []
      const failedCount = res?.failedCount ?? 0
      if (created.length === 0 && failedCount > 0) {
        throw new Error(res?.firstError || t('派发子智能体失败', 'Failed to dispatch sub-agent'))
      }
      setDelegatePrompt('')
      setDelegateRole('')
      setDelegateCopies(1)
      setDelegateOpen(false)
      if (created[0]?.id) {
        const targetNodeKey = `${submitHostId}:${created[0].id}`
        dismissedWorkflowSessionsRef.current.delete(token.sessionKey)
        setPendingWorkflowSelection(delegationGuardRef.current, targetNodeKey)
        setSelectedWorkflowNodeKey(targetNodeKey)
        setWorkflowSplitOpen(true)
      }
    } finally {
      if (isDelegationRequestCurrent(delegationGuardRef.current, token)) {
        setDelegating(false)
      }
    }
  }

  const phaseLabel: Record<TurnPhase, string> = {
    idle: '',
    thinking: t('思考中…', 'Thinking…'),
    tool: t('正在执行工具…', 'Running tools…'),
    writing: t('正在撰写回复…', 'Writing…'),
    approval: t('等待你确认敏感操作…', 'Waiting for your approval…'),
    working: t('处理中…', 'Working…'),
  }
  const retry = running && turnPhase !== 'approval' ? session.retry : undefined
  const retryCode = retry?.status ? ` (HTTP ${retry.status})` : ''
  /** Files the same turn already lists above its reply. */
  const listedFiles = (at: number) => {
    const paths = turns[at].files.map((file) => file.relPath)
    for (let i = at - 1; i >= 0; i--) {
      const block = blocks[i]
      if (block.kind === 'steps') paths.push(...touchedFilesFromSteps(block.entries).map((f) => f.path))
      else if (block.entry.kind === 'user') break
    }
    return paths
  }
  // The newest steps block carries the status itself; a second line below would say the same.
  const lastBlock = blocks[blocks.length - 1]
  const stepsAreLive = lastBlock?.kind === 'steps' && turnPhase !== 'writing'
  const liveInfo = telemetry?.live ? (
    <LiveTurnElapsed
      startedAtMs={telemetry.live.startedAtMs}
      outputTokens={telemetry.live.outputTokens}
      running={running}
    />
  ) : null
  const lastUserAt = Date.parse([...session.entries].reverse().find((e) => e.kind === 'user')?.at ?? '') || 0
  // Steps of an earlier request say nothing about this one.
  const currentPlan = session.plan && (!session.plan.updatedAt || session.plan.updatedAt >= lastUserAt) ? session.plan : null
  const effectiveCollabHostCtx = useMemo<CollabHostContext>(
    () =>
      collabHostCtx ?? {
        executionHostId,
        localSessions: executionHostId === 'local' ? allSessions : [],
        localRunningIds: executionHostId === 'local' ? runningSessionIds : undefined,
      },
    [collabHostCtx, executionHostId, allSessions, runningSessionIds],
  )
  const remoteLinkedSessions = useMemo(
    () => extractRemoteLinkedSessions(session, effectiveCollabHostCtx),
    [session, effectiveCollabHostCtx],
  )
  const remoteOriginJump = useMemo(
    () => resolveRemoteOriginJump(session.remoteOrigin, effectiveCollabHostCtx),
    [session.remoteOrigin, effectiveCollabHostCtx],
  )
  const unboundLiveCollabs = useMemo(() => {
    if (!session.collabs?.length) return []
    const boundIds = new Set<string>()
    const boundTurnKeys = new Set<string>()
    for (const e of activeEntries) {
      if (e.kind === 'tool' && e.collab?.id) {
        boundIds.add(e.collab.id)
        if ((Date.parse(e.collab.startedAt) || 0) >= lastUserAt - 2000) {
          boundTurnKeys.add(collabMergeKey(e.collab, effectiveCollabHostCtx))
        }
      }
    }
    const candidates = session.collabs.filter(
      (c) =>
        !boundIds.has(c.id) &&
        isRichCollabAction(c) &&
        (Date.parse(c.startedAt) || 0) >= lastUserAt - 2000 &&
        (!boundTurnKeys.has(collabMergeKey(c, effectiveCollabHostCtx)) || c.status === 'running'),
    )
    return mergeCollabTimeline(candidates, effectiveCollabHostCtx).map((item) => item.collab)
  }, [session.collabs, activeEntries, lastUserAt, effectiveCollabHostCtx])

  // ==================== Reusable Multi-Agent & Multi-Device Split Workflow Base ====================
  const sessionCompositeKey = `${executionHostId}:${session.id}`
  const workflowGraph = useMemo(
    () => buildSessionWorkflowGraph(session, childSessions, effectiveCollabHostCtx, running, isEn),
    [session, childSessions, effectiveCollabHostCtx, running, isEn],
  )
  const hasWorkflowNodes = workflowGraph.workers.length > 0
  const [workflowSplitOpen, setWorkflowSplitOpen] = useState(false)
  const [selectedWorkflowNodeKey, setSelectedWorkflowNodeKey] = useState<string | null>(null)
  const [workflowSplitRatio, setWorkflowSplitRatio] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('hsocial-workflow-split-ratio'))
      return Number.isFinite(saved) && saved >= 0.3 && saved <= 0.62 ? saved : 0.45
    } catch {
      return 0.45
    }
  })
  const [draggingWorkflowSplit, setDraggingWorkflowSplit] = useState(false)
  const [splitContainerWidth, setSplitContainerWidth] = useState(1100)
  const splitContainerRef = useRef<HTMLDivElement | null>(null)
  const dismissedWorkflowSessionsRef = useRef<Set<string>>(new Set())
  const lastWorkflowSessionRef = useRef<string>(sessionCompositeKey)

  useEffect(() => {
    const el = splitContainerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const sync = () => setSplitContainerWidth(el.clientWidth || 1100)
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Auto-open Left | Right workflow split on desktop widths when multi-agent / multi-device nodes appear,
  // unless the user explicitly closed it for this session. Reset cleanly when switching sessions on the same host.
  useEffect(() => {
    const switchedSession = lastWorkflowSessionRef.current !== sessionCompositeKey
    lastWorkflowSessionRef.current = sessionCompositeKey
    const pendingCheck = consumePendingWorkflowSelection(
      delegationGuardRef.current,
      workflowGraph.workers.map((w) => w.key),
    )
    if (!hasWorkflowNodes) {
      if (!pendingCheck.stillWaiting) {
        setWorkflowSplitOpen(false)
        setSelectedWorkflowNodeKey(null)
      }
      return
    }
    if (pendingCheck.matchedKey) {
      dismissedWorkflowSessionsRef.current.delete(sessionCompositeKey)
      setSelectedWorkflowNodeKey(pendingCheck.matchedKey)
      setWorkflowSplitOpen(true)
      return
    }
    setSelectedWorkflowNodeKey((cur) =>
      pickDefaultWorkflowNodeKey(workflowGraph.workers, switchedSession ? null : cur),
    )
    const dismissed = dismissedWorkflowSessionsRef.current.has(sessionCompositeKey)
    if (dismissed) {
      if (switchedSession) setWorkflowSplitOpen(false)
    } else if (splitContainerWidth >= 900) {
      setWorkflowSplitOpen(true)
    } else if (switchedSession) {
      setWorkflowSplitOpen(false)
    }
  }, [hasWorkflowNodes, sessionCompositeKey, splitContainerWidth, workflowGraph.workers])

  const handleCloseWorkflowSplit = useCallback(() => {
    cancelPendingWorkflowSelection(delegationGuardRef.current)
    dismissedWorkflowSessionsRef.current.add(sessionCompositeKey)
    setWorkflowSplitOpen(false)
  }, [sessionCompositeKey])

  const handleToggleWorkflowSplit = useCallback(() => {
    cancelPendingWorkflowSelection(delegationGuardRef.current)
    setWorkflowSplitOpen((prev) => {
      const next = !prev
      if (next) {
        dismissedWorkflowSessionsRef.current.delete(sessionCompositeKey)
        setSelectedWorkflowNodeKey((cur) => pickDefaultWorkflowNodeKey(workflowGraph.workers, cur))
      } else {
        dismissedWorkflowSessionsRef.current.add(sessionCompositeKey)
      }
      return next
    })
  }, [sessionCompositeKey, workflowGraph.workers])

  const handleUserSelectWorkflowNode = useCallback((nodeKey: string) => {
    cancelPendingWorkflowSelection(delegationGuardRef.current)
    setSelectedWorkflowNodeKey(nodeKey)
  }, [])

  const handleInspectWorkflowNode = useCallback(
    (hostId: string, sessionId: string) => {
      cancelPendingWorkflowSelection(delegationGuardRef.current)
      const targetKey = `${hostId}:${sessionId}`
      const matched = workflowGraph.workers.find(
        (w) => w.key === targetKey || (w.hostId === hostId && w.sessionId === sessionId),
      )
      if (!matched) {
        if (hostId === executionHostId) onSelectSession?.(sessionId)
        else onOpenHostSession?.(hostId, sessionId)
        return
      }
      dismissedWorkflowSessionsRef.current.delete(sessionCompositeKey)
      setSelectedWorkflowNodeKey(matched.key)
      setWorkflowSplitOpen(true)
    },
    [executionHostId, onOpenHostSession, onSelectSession, sessionCompositeKey, workflowGraph.workers],
  )

  const handleSelectWorkflowNodeKey = useCallback(
    (nodeKey: string) => {
      cancelPendingWorkflowSelection(delegationGuardRef.current)
      if (!workflowGraph.workers.some((w) => w.key === nodeKey)) return
      dismissedWorkflowSessionsRef.current.delete(sessionCompositeKey)
      setSelectedWorkflowNodeKey(nodeKey)
      setWorkflowSplitOpen(true)
    },
    [sessionCompositeKey, workflowGraph.workers],
  )

  const handleCollabCardJump = useCallback(
    (target: CollabJumpTarget, collab: import('../types').CollabMeta) => {
      if (collab.native === true) return
      if (target.kind === 'session') {
        const key = `${target.hostId}:${target.sessionId}`
        const matched = workflowGraph.workers.find(
          (w) => w.key === key || (w.hostId === target.hostId && w.sessionId === target.sessionId),
        )
        if (matched) {
          dismissedWorkflowSessionsRef.current.delete(sessionCompositeKey)
          handleUserSelectWorkflowNode(matched.key)
          setWorkflowSplitOpen(true)
          return
        }
      }
      onJumpCollabTarget?.(target, collab)
    },
    [handleUserSelectWorkflowNode, onJumpCollabTarget, sessionCompositeKey, workflowGraph.workers],
  )

  const handleStartWorkflowSplitDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const container = splitContainerRef.current
      if (!container) return
      e.preventDefault()
      const rect = container.getBoundingClientRect()
      if (rect.width <= 0) return
      setDraggingWorkflowSplit(true)
      const el = e.currentTarget
      el.setPointerCapture(e.pointerId)

      const onMove = (ev: PointerEvent) => {
        const rightWidth = rect.right - ev.clientX
        const ratio = Math.max(0.3, Math.min(0.62, rightWidth / rect.width))
        setWorkflowSplitRatio(ratio)
      }
      const onUp = () => {
        setDraggingWorkflowSplit(false)
        el.removeEventListener('pointermove', onMove)
        el.removeEventListener('pointerup', onUp)
        el.removeEventListener('pointercancel', onUp)
        setWorkflowSplitRatio((latest) => {
          try { localStorage.setItem('hsocial-workflow-split-ratio', String(Number(latest.toFixed(3)))) } catch {}
          return latest
        })
      }
      el.addEventListener('pointermove', onMove)
      el.addEventListener('pointerup', onUp)
      el.addEventListener('pointercancel', onUp)
    },
    [],
  )

  const showWorkflowSplit = hasWorkflowNodes && workflowSplitOpen
  const workflowRightPaneWidth = Math.max(
    360,
    Math.min(
      Math.round(splitContainerWidth * workflowSplitRatio),
      Math.max(360, splitContainerWidth - 380),
    ),
  )

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <SessionWorkspaceTabBar
        tabs={workspaceTabState.tabs}
        activeTabId={workspaceTabState.activeTabId}
        chatRunning={running}
        onSelectTab={handleSelectWorkspaceTab}
        onCloseTab={handleCloseWorkspaceTab}
        onCloseAllTabs={handleCloseAllWorkspaceTabs}
      />
      <SessionArtifactPane
        tabs={workspaceTabState.tabs}
        activeTabId={workspaceTabState.activeTabId}
        artifacts={artifacts}
        projectId={session.projectId}
        hostId={executionHostId}
        hostName={executionHostName}
        onUpdateTabTarget={handleUpdateWorkspaceTabTarget}
        onBackToChat={() => handleSelectWorkspaceTab(CHAT_TAB_ID)}
        onCloseTab={handleCloseWorkspaceTab}
      />
      <div className={workspaceTabState.activeTabId === CHAT_TAB_ID ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
      {/* Cross-device jump arrival transition banner */}
      {deviceHopNotice && deviceHopNotice.toHostId === executionHostId && (
        <DeviceHopBanner
          notice={deviceHopNotice}
          onReturn={
            deviceHopNotice.fromSessionId && onOpenHostSession
              ? () => {
                  onDismissDeviceHop?.()
                  onOpenHostSession(deviceHopNotice.fromHostId, deviceHopNotice.fromSessionId!, {
                    hostName: deviceHopNotice.fromHostName,
                    platform: deviceHopNotice.fromPlatform,
                  })
                }
              : undefined
          }
          onDismiss={() => onDismissDeviceHop?.()}
        />
      )}

      {/* Compact single-row information aggregation & view control bar (read/nav/split only) */}
      <SessionSubagentBar
        executionHostId={executionHostId}
        parentSession={parentSession}
        childSessions={childSessions}
        remoteOrigin={session.remoteOrigin ?? null}
        canJumpToRemoteOrigin={Boolean(remoteOriginJump && onOpenHostSession)}
        onJumpToRemoteOrigin={
          remoteOriginJump && onOpenHostSession
            ? () =>
                onOpenHostSession(remoteOriginJump.hostId, remoteOriginJump.sessionId, {
                  hostName: session.remoteOrigin?.hostName,
                  platform: session.remoteOrigin?.platform,
                })
            : undefined
        }
        remoteLinkedSessions={remoteLinkedSessions}
        onOpenRemoteSession={onOpenHostSession}
        runningSessionIds={runningSessionIds}
        onSelectSession={onSelectSession}
        workflowSplitOpen={showWorkflowSplit}
        workflowWorkers={workflowGraph.workers}
        workflowNodeCount={workflowGraph.workers.length}
        workflowRunningCount={workflowGraph.runningCount}
        onToggleWorkflowSplit={hasWorkflowNodes ? handleToggleWorkflowSplit : undefined}
        onInspectWorkflowNode={hasWorkflowNodes ? handleInspectWorkflowNode : undefined}
        onSelectWorkflowNodeKey={hasWorkflowNodes ? handleSelectWorkflowNodeKey : undefined}
      />
      <div ref={splitContainerRef} className="flex min-h-0 flex-1 overflow-hidden">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {currentPlan && <PlanBar key={session.id} plan={currentPlan} running={running} />}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={(e) => {
          if (e.deltaY < -2) {
            const el = scrollRef.current
            if (el && el.scrollHeight - el.scrollTop - el.clientHeight > 24) {
              stickBottomRef.current = false
              setShowFollowBtn(true)
            }
          }
        }}
        data-select-scope="thread"
        className="min-h-0 flex-1 overflow-y-auto px-6 pt-6 pb-5"
      >
        <div ref={threadInnerRef} className="mx-auto w-full max-w-[var(--thread-max-w)] space-y-6">
          {/* Compact Session Status & Dual Session ID Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
            {telemetry && telemetry.turnCount > 0 ? (
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="h-px flex-1" style={{ background: 'var(--border-subtle)' }} />
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium"
                  style={{ background: 'var(--accent-soft)', borderColor: 'var(--accent-border)', color: 'var(--accent)' }}
                >
                  <span>
                    {compactionEntry
                      ? t(
                          `新上下文起点 · 已连续 ${telemetry.turnCount} 轮 · ${formatCompactTokens(telemetry.totalTokens)} tok (${telemetry.contextPct}%)`,
                          `Fresh context · ${telemetry.turnCount} turns · ${formatCompactTokens(telemetry.totalTokens)} tok (${telemetry.contextPct}%)`,
                        )
                      : t(
                          `对话上下文连续继承中 · ${telemetry.turnCount} 轮 · ${formatCompactTokens(telemetry.totalTokens)} tok (${telemetry.contextPct}%)`,
                          `Context linked · ${telemetry.turnCount} turns · ${formatCompactTokens(telemetry.totalTokens)} tok (${telemetry.contextPct}%)`,
                        )}
                  </span>
                </span>
                <span className="h-px flex-1" style={{ background: 'var(--border-subtle)' }} />
              </div>
            ) : (
              <span className="flex-1" />
            )}
            <SessionIdInspector
              session={session}
              previousCliId={previousCliId}
              telemetry={telemetry}
              onCopyText={onCopyText}
            />
          </div>

          {compactionEntry && (
            <CompactionArchiveCard
              compaction={compactionEntry}
              archivedEntries={archivedEntries}
              onCopyText={onCopyText}
            />
          )}

          {loadingDetail && blocks.length === 0 && !compactionEntry ? (
            <div className="space-y-4 py-10" aria-busy="true">
              <div className="flex items-center justify-center gap-2 text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
                <Loader2 size={14} className="animate-spin" style={{ color: 'var(--fox)' }} />
                <span>{t('正在加载会话记录…', 'Loading conversation…')}</span>
              </div>
              <div className="mx-auto max-w-[680px] space-y-3 opacity-60">
                <div className="ml-auto h-9 w-[54%] animate-pulse rounded-[12px]" style={{ background: 'var(--bg-subtle)' }} />
                <div className="h-4 w-[82%] animate-pulse rounded" style={{ background: 'var(--bg-subtle)' }} />
                <div className="h-4 w-[68%] animate-pulse rounded" style={{ background: 'var(--bg-subtle)' }} />
                <div className="h-4 w-[74%] animate-pulse rounded" style={{ background: 'var(--bg-subtle)' }} />
              </div>
            </div>
          ) : blocks.length === 0 && !compactionEntry ? (
            <div className="py-20 text-center">
              <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-[11px]" style={{ background: 'var(--bg-subtle)' }}>
                <AgentMark agentId={session.agentId} size={20} />
              </div>
              <div className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
                {t('会话已就绪', 'Session ready')}
              </div>
              <p className="mt-1 text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
                {t(
                  '输入任务指令后将实时展示推理步骤、工具调用与最终交付结果',
                  'Send a task prompt to inspect live tool calls, file diffs, and agent output',
                )}
              </p>
            </div>
          ) : (
            <>
              {windowInfo.hiddenTurnCount > 0 && (
                <div
                  data-select-none
                  className="flex flex-wrap items-center justify-center gap-2 rounded-[10px] border px-3 py-2 text-[12px]"
                  style={{
                    background: 'var(--bg-card-soft)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span>
                    {t(
                      `已折叠更早的 ${windowInfo.hiddenTurnCount} 轮对话（${windowInfo.hiddenBlockCount} 个历史块）以保持流畅`,
                      `${windowInfo.hiddenTurnCount} earlier turn(s) (${windowInfo.hiddenBlockCount} blocks) collapsed for fast rendering`,
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => loadEarlierTurns(false)}
                    className="hs-btn-surface h-6.5 px-2.5 text-[11.5px] font-medium"
                  >
                    {t(`加载更早 ${Math.min(LOAD_MORE_TURNS_STEP, windowInfo.hiddenTurnCount)} 轮`, `Load ${Math.min(LOAD_MORE_TURNS_STEP, windowInfo.hiddenTurnCount)} earlier`)}
                  </button>
                  <button
                    type="button"
                    onClick={() => loadEarlierTurns(true)}
                    className="text-[11.5px] font-medium hover:underline"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    {t('展开全部', 'Show all')}
                  </button>
                </div>
              )}
              {visibleBlocks.map((block, localIdx) => {
                const idx = windowInfo.startBlockIndex + localIdx
                const isLast = idx === blocks.length - 1
                const historyClass = localIdx < visibleBlocks.length - 3 ? 'hs-thread-history' : undefined
                if (block.kind === 'steps') {
                  const touched = touchedFilesFromSteps(block.entries).filter((f) => !publishedFile(f.path, turns[idx].files, project, session.id))
                  const images = touched.filter((f) => f.status === 'done' && isImageFile(f.path) && isPreviewableFileReference(f.path)).slice(0, 12)
                  const otherFiles = touched.filter((f) => !images.includes(f))
                  return (
                    <div key={block.id} className={historyClass}>
                      <TurnStepsBlock
                        entries={block.entries}
                        isLatestActive={isLast && running}
                        turnFinished={block.turnFinished}
                        turnPhase={isLast ? turnPhase : 'idle'}
                        live={isLast && running ? liveInfo : undefined}
                        datasetsById={datasetsById}
                        collabHostCtx={effectiveCollabHostCtx}
                        onJumpCollabTarget={handleCollabCardJump}
                        onOpenHostSession={onOpenHostSession}
                        onInspectDataset={onInspectDatasetInBoard}
                        onOpenFullDataset={onOpenFullDataset}
                        onSelectItem={onSelectItem}
                        onCopyCode={handleCopyCode}
                        onRunCommand={onRunCommand}
                      />
                      {otherFiles.length > 0 && <TurnFilesCard files={otherFiles} projectPath={session.projectPath} onOpen={previewFile} />}
                      {images.length > 0 && <ReplyFiles files={images.map((f) => f.path)} session={session} hostId={executionHostId}
                        settled={block.turnFinished} listed={[]} onOpen={previewFile} />}
                    </div>
                  )
                }

              const entry = block.entry
              if (entry.kind === 'user') {
                if (entry.auto) return (
                  <div key={entry.id} data-select-none className="text-center text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                    {entry.auto === 'background' ? t('后台任务有新消息，自动继续', 'Continued by a background task') : t('版本已更新，自动继续之前的任务', 'Updated. Continuing the previous task')}
                  </div>
                )
                const displayUserText = stripBotContextHeader(entry.text)
                const parsedQuoteMsg = parseQuotedUserMessage(displayUserText)
                const bodyText = parsedQuoteMsg.body
                const userAttachments = entry.attachments || []
                const userLinks = extractLinksFromText(bodyText || displayUserText, 4)
                const userSegments = userLinks.length > 0 ? splitTextWithLinks(bodyText) : null
                return (
                  <div key={entry.id} className="group flex flex-col items-end gap-1">
                    {userAttachments.length > 0 && (
                      <div className="flex max-w-[82%] flex-wrap justify-end gap-1.5">
                        {userAttachments.map((att) => {
                          const target = attachmentTarget(att)
                          if (target && isImageFile(att.name)) {
                            return <ChatImage key={att.id} small name={att.name} target={target} hostId={executionHostId} onOpen={openPreview} />
                          }
                          return (
                            <button
                              key={att.id}
                              type="button"
                              onClick={() => { if (target) onPreviewFile?.(target) }}
                              className="inline-flex items-center gap-1.5 rounded-[9px] border px-2.5 py-1 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
                              style={{
                                background: 'var(--bg-surface)',
                                borderColor: 'var(--border-default)',
                                color: 'var(--text-primary)',
                              }}
                              title={t(`预览「${att.name}」`, `Preview ${att.name}`)}
                            >
                              <Paperclip size={12.5} style={{ color: 'var(--accent)' }} />
                              <span className="max-w-[180px] truncate">{att.name}</span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                    {displayUserText && (
                      <div className="ks-user-bubble whitespace-pre-wrap">
                        {parsedQuoteMsg.quotes.length > 0 && (
                          <div className="mb-2 space-y-1.5">
                            {parsedQuoteMsg.quotes.map((q, qi) => (
                              <div
                                key={qi}
                                className="rounded-[8px] border-l-[3px] px-2.5 py-1.5 text-[12px]"
                                style={{
                                  borderLeftColor: 'var(--fox)',
                                  background: 'rgba(128, 128, 128, 0.08)',
                                }}
                              >
                                <div className="text-[10.5px] font-semibold" style={{ color: 'var(--text-tertiary)' }}>
                                  {q.sourceLabel}
                                </div>
                                <div className="mt-0.5 line-clamp-3 leading-[1.45]" style={{ color: 'var(--text-secondary)' }}>
                                  {q.text}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                        {userSegments ? (
                          userSegments.map((seg, idx) =>
                            seg.kind === 'link' && seg.link ? (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => void openExternalUrl(seg.link!.url)}
                                title={t(`在系统浏览器打开 ${seg.link.url}`, `Open ${seg.link.url} in system browser`)}
                                className="inline-flex items-center gap-1 rounded-[5px] px-1 py-0.2 align-baseline font-medium underline decoration-current/45 underline-offset-2 transition hover:brightness-95"
                                style={{
                                  background: seg.link.isLocal ? 'rgba(16, 185, 129, 0.14)' : 'rgba(37, 99, 235, 0.12)',
                                  color: seg.link.isLocal ? '#047857' : '#2563eb',
                                }}
                              >
                                {seg.link.isLocal ? <Link2 size={11} className="shrink-0" /> : <Globe size={11} className="shrink-0" />}
                                <span className="break-all">{seg.value}</span>
                              </button>
                            ) : (
                              <span key={idx}>{seg.value}</span>
                            ),
                          )
                        ) : (
                          bodyText
                        )}
                      </div>
                    )}
                    {userLinks.length > 0 && (
                      <div className="flex max-w-[82%] flex-wrap justify-end gap-1.5">
                        {userLinks.map((lk) => (
                          <button
                            key={lk.url}
                            type="button"
                            onClick={() => void openExternalUrl(lk.url)}
                            className="inline-flex items-center gap-1.5 rounded-[8px] border px-2 py-0.5 text-[11px] font-medium transition hover:bg-[var(--bg-hover)]"
                            style={{
                              background: 'var(--bg-surface)',
                              borderColor: lk.isLocal ? 'rgba(16, 185, 129, 0.35)' : 'var(--border-default)',
                              color: 'var(--text-secondary)',
                            }}
                            title={lk.url}
                          >
                            {lk.isLocal ? (
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            ) : (
                              <Globe size={11} style={{ color: 'var(--accent)' }} />
                            )}
                            <span className="font-mono-code max-w-[200px] truncate">{lk.displayLabel}</span>
                            <ExternalLink size={10} style={{ color: 'var(--text-tertiary)' }} />
                          </button>
                        ))}
                      </div>
                    )}
                    <div
                      className="flex items-center gap-2 pr-1 text-[11px] opacity-0 transition-opacity group-hover:opacity-100"
                      style={{ color: 'var(--thread-faint)' }}
                    >
                      <span>
                        {new Date(entry.at).toLocaleTimeString('zh-CN', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(entry.id, displayUserText)}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                      >
                        {copiedId === entry.id ? <Check size={11} /> : <Copy size={11} />}
                        <span>复制</span>
                      </button>
                    </div>
                  </div>
                )
              }

              if (entry.kind === 'permission') {
                const isPending = entry.status === 'pending'
                const isApproved = entry.status === 'approved'
                return (
                  <div
                    key={entry.id}
                    className="ks-stream-card p-3.5"
                    style={isPending ? undefined : { borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2 text-[12.8px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {isPending ? (
                          <span className="ks-live-orb ks-live-orb-warm shrink-0" aria-hidden="true" />
                        ) : isApproved ? (
                          <span
                            className="flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-full"
                            style={{ background: 'var(--success-soft)', color: 'var(--success)' }}
                          >
                            <Check size={9.5} strokeWidth={2.75} />
                          </span>
                        ) : (
                          <ShieldAlert size={14} className="shrink-0" style={{ color: 'var(--danger)' }} />
                        )}
                        <span className="truncate">
                          {entry.localOnly && executionHostId !== 'local'
                            ? t('需要执行设备确认', 'Approval on the execution device')
                            : t('请求确认敏感操作', 'Confirm sensitive action')}
                        </span>
                      </div>
                      <span
                        className="shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
                        style={{
                          background: 'var(--bg-card-soft)',
                          borderColor: 'var(--border-subtle)',
                          color: isPending
                            ? 'var(--text-secondary)'
                            : isApproved
                              ? 'var(--success)'
                              : 'var(--danger)',
                        }}
                      >
                        {isPending
                          ? t('待审批', 'Pending')
                          : isApproved
                            ? t('已授权', 'Approved')
                            : t('已拒绝', 'Rejected')}
                      </span>
                    </div>

                    <div
                      className="font-mono-code mt-2.5 whitespace-pre-wrap break-words rounded-[8px] border px-3 py-2 text-[12px] leading-relaxed [overflow-wrap:anywhere]"
                      style={{
                        background: 'var(--bg-code-block)',
                        borderColor: 'var(--border-subtle)',
                        color: isPending ? 'var(--text-primary)' : 'var(--text-tertiary)',
                      }}
                    >
                      {entry.command || t('需要您确认后才能继续执行写入或互动操作', 'Approval required to continue this write action')}
                    </div>

                    {isPending && !(entry.localOnly && executionHostId !== 'local') && (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onRespondPermission(entry.id, 'allow_once')}
                          className="inline-flex h-[30px] items-center rounded-[8px] px-3 text-[12px] font-medium transition hover:opacity-90"
                          style={{ background: 'var(--fill-ink)', color: 'var(--on-fill)' }}
                        >
                          {t('允许本次执行', 'Allow once')}
                        </button>
                        {!entry.localOnly && !entry.onceOnly && (
                          <button
                            type="button"
                            onClick={() => onRespondPermission(entry.id, 'allow_always')}
                            className="hs-btn-surface h-[30px] px-3 text-[12px]"
                          >
                            {t('本会话始终允许', 'Always in session')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onRespondPermission(entry.id, 'reject')}
                          className="inline-flex h-[30px] items-center rounded-[8px] px-2.5 text-[12px] font-medium transition hover:bg-[var(--bg-hover)]"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {t('拒绝', 'Reject')}
                        </button>
                      </div>
                    )}
                  </div>
                )
              }

              if (entry.kind === 'question') {
                return (
                  <AgentQuestionCard
                    key={entry.id}
                    entry={entry}
                    disabled={executionOffline}
                    onSubmit={(qid, action, answers) => onAnswerQuestion?.(qid, action, answers)}
                  />
                )
              }

              if (entry.kind === 'error') {
                return (
                  <div
                    key={entry.id}
                    className="flex items-start gap-2.5 rounded-[11px] px-3.5 py-2.5 text-[13px]"
                    style={{
                      background: 'var(--danger-tint)',
                      border: '1px solid var(--danger-border)',
                      color: 'var(--danger)',
                    }}
                  >
                    <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1 whitespace-pre-wrap"><ExternalLinkText text={entry.text} linkColor="currentColor" /></div>
                  </div>
                )
              }

              const entryMetric = telemetry?.byEntryId.get(entry.id)
              const listed = onPreviewFile ? listedFiles(idx) : []
              const listedKey = listed.join('\n')

              return (
                <div key={entry.id} className={historyClass}>
                  <AssistantMessageCard
                    entryId={entry.id}
                    text={entry.text}
                    streaming={Boolean(entry.streaming)}
                    agentId={session.agentId}
                    session={session}
                    executionHostId={executionHostId}
                    hasPreviewHandler={Boolean(onPreviewFile)}
                    listed={listed}
                    listedKey={listedKey}
                    entryMetric={entryMetric}
                    onCopyCode={handleCopyCode}
                    onCopyReply={handleCopyReply}
                    onPreviewFile={previewFile}
                    onRunCommand={onRunCommand}
                  />
                </div>
              )
            }).flatMap((message, localIdx) => {
              const idx = windowInfo.startBlockIndex + localIdx
              const turn = turns[idx]
              if (turn.end !== idx) return [message]
              const generating = pending && idx === blocks.length - 1
              if (!turn.files.length && !generating) return [message]
              return [message, (
                <div key={`artifacts-${turn.start}`} className="flex flex-col items-start gap-2.5" data-select-none>
                  {turn.files.map((file) => file.kind === 'image' || file.kind === 'svg'
                    ? <ChatImage key={`${file.id}:${file.updatedAt}`} name={file.title} target={file.target} hostId={executionHostId} onOpen={(target) => openPreview(target, { title: file.title, fileKind: file.kind })} />
                    : <ArtifactCard key={file.id} file={file} onOpen={() => openPreview(file.target, { title: file.title, fileKind: file.kind })} />)}
                  {generating && <ArtifactCard onOpen={() => openPendingArtifact(artifacts[0]?.updatedAt ?? 0)} />}
                </div>
              )]
            })}
            </>
          )}

          {unboundLiveCollabs.length > 0 && (
            <CollabRelayGroup
              collabs={unboundLiveCollabs}
              hostCtx={effectiveCollabHostCtx}
              onJump={handleCollabCardJump}
              onOpenSession={onOpenHostSession}
            />
          )}

          {/* Live TurnStatus & Streaming Token Speed Bar */}
          {running && turnPhase !== 'idle' && !(stepsAreLive && !retry && turnPhase !== 'approval') && (
            <div
              className={`flex flex-wrap items-center justify-between gap-2 text-[12px] ${
                retry || turnPhase === 'approval' ? 'rounded-[11px] border px-3 py-2' : 'px-1.5'
              }`}
              style={{
                background: retry || turnPhase === 'approval' ? 'var(--bg-card-soft)' : undefined,
                borderColor: 'var(--warning)',
                color: 'var(--text-secondary)',
              }}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {retry || turnPhase === 'approval'
                  ? <span className="ks-turn-dot h-2 w-2 shrink-0 rounded-full" style={{ background: 'var(--warning)' }} />
                  : <ThinkingBars />}
                <span className="font-medium" style={{ color: 'var(--text-primary)' }} role="status">
                  {retry ? t(
                    `模型服务暂时不可用${retryCode}，第 ${retry.attempt} 次重试中。可停止后切换模型。`,
                    `Model service unavailable${retryCode}. Retry ${retry.attempt} in progress. Stop to switch models.`,
                  ) : phaseLabel[turnPhase]}
                </span>
                {!retry && liveInfo}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Floating Follow-Latest Pill when user scrolled up during streaming */}
      {showFollowBtn && (
        <div className="pointer-events-none absolute right-0 bottom-[132px] left-0 z-20 flex justify-center">
          <button
            type="button"
            onClick={scrollToLatest}
            className="pointer-events-auto inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12px] font-semibold shadow-lg transition hover:brightness-105"
            style={{
              background: 'var(--fill-ink)',
              color: 'var(--on-fill)',
            }}
          >
            <span>{running ? t('↓ 跟随最新输出', '↓ Follow live output') : t('↓ 回到底部', '↓ Jump to bottom')}</span>
            {running && (
              <span className="ks-turn-dot h-2 w-2 rounded-full" style={{ background: 'var(--fox)' }} />
            )}
          </button>
        </div>
      )}

      <div ref={composerDockRef} data-select-none className="shrink-0 px-6 pt-1 pb-4">
        <div className="mx-auto w-full max-w-[var(--thread-max-w)]">
          <AgentLiveDock
            session={session}
            running={running}
            local={executionHostId === 'local'}
            hostCtx={effectiveCollabHostCtx}
            onJumpCollab={handleCollabCardJump}
            onOpenPanel={onOpenPanel}
          />
          <BackgroundTasks session={session} running={running} local={executionHostId === 'local'} onOpenTerminal={onOpenTerminal} />
          {session.watch && (
            <div
              className="ks-stream-card relative mb-1.5 flex flex-wrap items-center gap-2 overflow-hidden px-3 py-2 text-[12px]"
              title={session.watch.prompt}
              style={{ color: 'var(--text-secondary)' }}
            >
              <Clock size={13} className="shrink-0" style={{ color: 'var(--text-secondary)' }} />
              <span className="ks-live-orb ks-live-orb-warm shrink-0" aria-hidden="true" />
              <span className="shrink-0 font-medium" style={{ color: 'var(--text-primary)' }}>
                {t('等待结束后自动继续', 'Continues after')}
              </span>
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                {session.watch.sessions.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => onSelectSession?.(ws.id)}
                    className="inline-flex h-[22px] max-w-[180px] items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition hover:brightness-95"
                    style={{
                      background: 'var(--bg-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <span className="truncate">{ws.title}</span>
                  </button>
                ))}
              </div>
              {executionHostId === 'local' && (
                <button
                  type="button"
                  onClick={() => void rpc('acp.cancelWatch', { sessionId: session.id }).catch(() => {})}
                  className="shrink-0 rounded-[6px] px-2 py-0.5 text-[11.5px] transition hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {t('取消等待', 'Cancel')}
                </button>
              )}
              <span className="ks-shimmer-bar ks-shimmer-warm" aria-hidden="true" />
            </div>
          )}
          {delegateOpen && onDelegateSubAgent ? (
            <SubAgentDelegateComposer
              agents={agents}
              hostId={executionHostId}
              hostName={executionHostName}
              projectName={session.projectName ?? null}
              parentTitle={session.title}
              agentId={delegateAgentId}
              modelId={delegateModelId}
              effort={delegateEffort}
              copies={delegateCopies}
              role={delegateRole}
              prompt={delegatePrompt}
              hasLatestReply={Boolean(latestAssistantText)}
              includeLatestReply={includeLastContext}
              submitting={delegating}
              onChangeAgentModel={(aid, mid, eff) => {
                setDelegateAgentId(aid)
                setDelegateModelId(mid)
                setDelegateEffort(eff ?? null)
              }}
              onChangeEffort={setDelegateEffort}
              onChangeCopies={setDelegateCopies}
              onChangeRole={setDelegateRole}
              onChangePrompt={setDelegatePrompt}
              onChangeIncludeLatestReply={setIncludeLastContext}
              onRefreshAgents={onRefreshAgents}
              onInstallAgent={onInstallAgent}
              onUpdateAgent={onUpdateAgent}
              onCancelAgentJob={onCancelAgentJob}
              onCopyInstallCmd={onCopyInstallCmd}
              onSubmit={handleSubmitDelegate}
              onClose={() => setDelegateOpen(false)}
            />
          ) : (
            <HsocialComposer
              key={session.id}
              variant="thread"
              footerLeft={<>
                <span className="inline-flex items-center gap-1.5 px-1 text-[var(--text-secondary)]" title={executionHostName}>
                  <Monitor size={13} /><span className="hidden max-w-[140px] truncate @[460px]:inline">{executionHostName}</span>
                </span>
                <span className="inline-flex min-w-0 items-center gap-1.5 px-1 text-[var(--text-secondary)]" title={session.projectName || ''}>
                  <Folder size={13} className="shrink-0 text-[var(--accent)]" />
                  <span className="max-w-[140px] truncate">{session.projectName || t('默认工作区', 'Default workspace')}</span>
                </span>
                {session.projectId && !deniedFolder && <GitBranchPicker hostId={executionHostId} projectId={session.projectId}
                  projectName={session.projectName ?? ''} hostName={executionHostName} running={running}
                  readOnly={permissionCeiling === 'readonly'} offline={executionOffline} />}
              </>}
              footerRight={
                (onDelegateSubAgent || (parentSession && onReportToParentSession && latestAssistantText && !running)) ? (
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    {parentSession && onReportToParentSession && latestAssistantText && !running && (
                      <button
                        type="button"
                        onClick={() =>
                          void onReportToParentSession(
                            parentSession.id,
                            `【子 Agent 汇报 · ${session.title}】\n${latestAssistantText.slice(0, 4000)}`,
                          )
                        }
                        title={t(`将本会话最新结论汇入父会话「${parentSession.title}」`, `Send latest reply back to parent "${parentSession.title}"`)}
                        className="inline-flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <Send size={11} className="shrink-0" />
                        <span>{t('汇入父会话', 'Report to parent')}</span>
                      </button>
                    )}
                    {onDelegateSubAgent && (
                      <button
                        type="button"
                        onClick={openDelegateDrawer}
                        title={t('派生一个或多个子 Agent 并行处理任务（不打断主对话）', 'Delegate task to one or more parallel sub-agent sessions')}
                        className="inline-flex h-[24px] items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <GitBranch size={12} className="shrink-0" style={{ color: 'var(--send)' }} />
                        <span className="hidden @[500px]:inline">{t('委派子 Agent', 'Delegate')}</span>
                        <span className="@[500px]:hidden">{t('委派', 'Delegate')}</span>
                      </button>
                    )}
                  </div>
                ) : undefined
              }
              onOpenDelegate={onDelegateSubAgent ? openDelegateDrawer : undefined}
              draftId={draftKey(executionHostId, 'session', session.id)}
              permissionCeiling={permissionCeiling}
              hostId={executionHostId}
              remote={executionHostId !== 'local'}
              deniedFolder={deniedFolder}
              blockedReason={executionOffline ? t('执行设备已离线，恢复连接后可继续。', 'Execution device offline. Reconnect to continue.') : undefined}
              agents={agents}
              selectedAgentId={selectedAgentId}
              selectedModelId={selectedModelId}
              selectedEffort={selectedEffort}
              fastMode={Boolean(session.fastMode)}
              fastModeState={session.fastModeState ?? null}
              fastModeDisabledReason={session.fastModeDisabledReason ?? null}
              onChangeFastMode={onChangeFastMode}
              sessionId={session.id}
              remoteSessionId={session.remoteSessionId ?? null}
              onCopyText={onCopyText}
              onOpenUsage={onOpenUsage}
              onOpenAgentSettings={onOpenAgentSettings}
              permissionMode={permissionMode}
              agentPermissionMode={agentPermissionMode}
              running={running}
              draftPrompt={draftPrompt}
              onConsumeDraftPrompt={onConsumeDraftPrompt}
              queuedPrompts={session.queuedPrompts ?? []}
              onRemoveQueuedPrompt={onRemoveQueuedPrompt}
              onQueueAction={onQueueAction}
              onSelectAgentModel={onSelectAgentModel}
              onChangeEffort={onChangeEffort}
              onChangePermissionMode={onChangePermissionMode}
              onSend={onSendPrompt}
              onCancel={onCancelPrompt}
              onPreviewFile={onPreviewFile}
              onRefreshAgents={onRefreshAgents}
              onInstallAgent={onInstallAgent}
              onUpdateAgent={onUpdateAgent}
              onCancelAgentJob={onCancelAgentJob}
              onCopyInstallCmd={onCopyInstallCmd}
              telemetry={telemetry}
              plan={session.plan ?? null}
              latestReply={latestVoiceReply}
              awaitingApproval={turnPhase === 'approval'}
              nextReplySuggestions={nextReplySuggestions}
              recentPrompts={recentSessionPrompts}
              projectName={session.projectName ?? null}
              onCompactContext={onCompactContext}
              compacting={compacting}
            />
          )}
        </div>
      </div>
      </div>

      {showWorkflowSplit && (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('调整工作流分栏宽度', 'Resize workflow split pane')}
            data-dragging={draggingWorkflowSplit ? 'true' : undefined}
            onPointerDown={handleStartWorkflowSplitDrag}
            className="ks-split-handle"
          />
          <div style={{ width: `${workflowRightPaneWidth}px` }} className="flex min-h-0 shrink-0">
            <WorkflowCollabPane
              key={sessionCompositeKey}
              graph={workflowGraph}
              selectedNodeKey={selectedWorkflowNodeKey}
              activeSessionHostId={executionHostId}
              hostCtx={effectiveCollabHostCtx}
              onSelectNode={handleUserSelectWorkflowNode}
              onClose={handleCloseWorkflowSplit}
              onDelegateSubAgent={onDelegateSubAgent ? openDelegateDrawer : undefined}
              onArchiveNode={
                onArchiveWorkflowNode
                  ? (node) =>
                      !node.native && node.canArchive && node.sessionId
                        ? onArchiveWorkflowNode(node.hostId, node.sessionId)
                        : undefined
                  : undefined
              }
              onOpenFullSession={onOpenHostSession}
              onSelectChildNode={handleInspectWorkflowNode}
              onJumpCollabTarget={handleCollabCardJump}
              onPreviewFile={previewFile}
              onCopyText={onCopyText}
              onRunCommand={onRunCommand}
            />
          </div>
        </>
      )}
      </div>
      </div>
    </div>
  )
}

/** Render `**bold**`, `` `code` ``, and external links inside reasoning/notes without a full block pass. */
function InlineEmphasis({ text }: { text: string }) {
  const { t } = useDesktopI18n()
  const openExternalTitle = (href: string) => t(`在外部浏览器打开 ${href}`, `Open ${href} in external browser`)
  const renderNodes = (nodes: InlineMarkdownNode[], prefix = 'ie'): ReactNode[] =>
    nodes.map((node, i) => {
      const key = `${prefix}-${i}`
      switch (node.kind) {
        case 'text':
          return <span key={key}>{node.value}</span>
        case 'br':
          return <br key={key} />
        case 'strong':
          return <strong key={key} style={{ color: 'var(--text-secondary)' }}>{renderNodes(node.children, `${key}-b`)}</strong>
        case 'em':
          return <em key={key} className="italic">{renderNodes(node.children, `${key}-i`)}</em>
        case 'del':
          return <del key={key} className="opacity-65">{renderNodes(node.children, `${key}-s`)}</del>
        case 'code':
          if (node.externalUrl) {
            const href = node.externalUrl
            return (
              <a
                key={key}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                title={openExternalTitle(href)}
                onClick={(e) => handleExternalLinkClick(e, href)}
                className="font-mono-code cursor-pointer rounded px-1 text-[11.5px] underline decoration-current/45 underline-offset-2 transition hover:opacity-80 [overflow-wrap:anywhere]"
                style={{ background: 'var(--bg-subtle)', color: 'var(--send)' }}
              >
                {node.value}
                <ExternalLink size={10} aria-hidden="true" className="ml-0.5 inline-block align-[-1px] opacity-75" />
              </a>
            )
          }
          return <code key={key} className="font-mono-code rounded px-1 text-[11.5px]" style={{ background: 'var(--bg-subtle)' }}>{node.value}</code>
        case 'link':
          if (node.isFile) {
            return <code key={key} className="font-mono-code rounded px-1 text-[11.5px]" style={{ background: 'var(--bg-subtle)' }}>{node.label}</code>
          }
          return (
            <a
              key={key}
              href={node.href}
              target="_blank"
              rel="noopener noreferrer"
              title={openExternalTitle(node.href)}
              onClick={(e) => handleExternalLinkClick(e, node.href)}
              className="cursor-pointer underline decoration-1 underline-offset-2 transition hover:opacity-80 [overflow-wrap:anywhere]"
              style={{ color: 'var(--send)' }}
            >
              {renderNodes(node.children, `${key}-c`)}
              <ExternalLink size={10} aria-hidden="true" className="ml-0.5 inline-block align-[-1px] opacity-70" />
            </a>
          )
        case 'autolink':
          return (
            <a
              key={key}
              href={node.href}
              target="_blank"
              rel="noopener noreferrer"
              title={openExternalTitle(node.href)}
              onClick={(e) => handleExternalLinkClick(e, node.href)}
              className="cursor-pointer underline decoration-1 underline-offset-2 transition hover:opacity-80 [overflow-wrap:anywhere]"
              style={{ color: 'var(--send)' }}
            >
              {node.display}
              <ExternalLink size={10} aria-hidden="true" className="ml-0.5 inline-block align-[-1px] opacity-70" />
            </a>
          )
      }
    })
  return <>{renderNodes(tokenizeInlineMarkdown(text, { stripHeadingPrefix: false }))}</>
}

interface TouchedFile {
  path: string
  status: 'writing' | 'done' | 'error'
  verb: 'write' | 'edit'
}

const FILE_TOOL_RE = /^(write|create|edit|multiedit|notebookedit|apply_patch|str_replace_editor)\s+(.+)$/i

/** Files the agent created or edited in a steps block, latest status per path. */
export function touchedFilesFromSteps(entries: StepEntry[]): TouchedFile[] {
  const byPath = new Map<string, TouchedFile>()
  for (const e of entries) {
    if (e.kind !== 'tool') continue
    const m = unwrapShellCommand((e.command || '').trim()).match(FILE_TOOL_RE)
    if (!m) continue
    const verb = /^(write|create)$/i.test(m[1]) ? 'write' : 'edit'
    for (const raw of m[2].split(/,\s+/)) {
      const path = raw.trim().replace(/^["']|["']$/g, '')
      if (!path || path.length > 400) continue
      byPath.set(path, {
        path,
        verb: byPath.get(path)?.verb === 'write' ? 'write' : verb,
        status: e.status === 'running' ? 'writing' : e.status === 'error' || e.status === 'cancelled' ? 'error' : 'done',
      })
    }
  }
  return [...byPath.values()]
}

const PREVIEW_KIND: Record<string, string> = {
  pptx: 'PPT', ppt: 'PPT', key: 'PPT', docx: 'Word', doc: 'Word', xlsx: 'Excel', csv: 'CSV', pdf: 'PDF',
  html: '网页', htm: '网页', svg: '设计', png: '图片', jpg: '图片', jpeg: '图片', webp: '图片', gif: '图片', avif: '图片', bmp: '图片', md: '文稿', mp4: '视频', mov: '视频', webm: '视频', mp3: '音频', m4a: '音频', wav: '音频',
}

/** A long list folds to this many rows, which also keeps its height still while files are added. */
const FILES_SHOWN = 4

/**
 * Drafts and files produced in a turn: visible even when the steps are
 * collapsed, shows "writing…" while the tool runs, opens in the preview panel.
 */
function TurnFilesCard({
  files,
  projectPath,
  onOpen,
}: {
  files: TouchedFile[]
  projectPath?: string | null
  onOpen?: (target: string) => void
}) {
  const { t } = useDesktopI18n()
  const [showAll, setShowAll] = useState(false)
  const writing = files.filter((f) => f.status === 'writing').length
  const normProj = projectPath ? projectPath.replace(/\\/g, '/').replace(/\/+$/, '') + '/' : ''
  const rows = files.map((f) => {
    const path = f.path.replace(/\\/g, '/')
    const shown = normProj && path.toLowerCase().startsWith(normProj.toLowerCase()) ? path.slice(normProj.length) : path
    const cut = shown.lastIndexOf('/')
    const name = shown.slice(cut + 1) || shown
    const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
    return { ...f, shown, name, dir: cut > 0 ? shown.slice(0, cut) : '', ext, kind: PREVIEW_KIND[ext] }
  })
  // Things made to be looked at come before source files.
  const ordered = [...rows.filter((f) => f.kind), ...rows.filter((f) => !f.kind)]
  const foldable = files.length > FILES_SHOWN + 1
  const visible = foldable && !showAll ? ordered.slice(0, FILES_SHOWN) : ordered
  return (
    <div className="mt-2 mb-2 rounded-[11px] border p-1" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}>
      <div className="px-2 pt-1 pb-0.5 text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
        {writing > 0 ? t(`正在生成 ${writing} 个文件…`, `Writing ${writing} file(s)…`) : t(`${files.length} 个文件已生成或修改`, `${files.length} file(s) created or changed`)}
      </div>
      {visible.map((f) => (
        <button
          key={f.path}
          type="button"
          disabled={!onOpen || f.status === 'writing'}
          onClick={() => onOpen?.(f.path)}
          className="group/file flex h-[30px] w-full items-center gap-2 rounded-[7px] px-2 text-left text-[12.5px] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:hover:bg-transparent"
        >
          <span className="font-mono-code w-[38px] shrink-0 text-[10px] font-semibold" style={{ color: f.kind ? 'var(--fox-ink)' : 'var(--text-tertiary)' }}>
            {f.kind || f.ext.toUpperCase().slice(0, 5) || 'FILE'}
          </span>
          <span className="max-w-[60%] shrink-0 truncate font-medium" style={{ color: 'var(--text-primary)' }}>{f.name}</span>
          <span className="min-w-0 flex-1 truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>{f.dir}</span>
          {f.status === 'writing' ? (
            <span className="flex shrink-0 items-center gap-1 text-[11.5px]" style={{ color: 'var(--send)' }}><Loader2 size={12} className="animate-spin" />{t('生成中', 'Writing')}</span>
          ) : f.status === 'error' ? (
            <span className="flex shrink-0 items-center gap-1 text-[11.5px]" style={{ color: 'var(--danger)' }}><AlertCircle size={12} />{t('失败', 'Failed')}</span>
          ) : onOpen && (
            <span className="shrink-0 text-[11.5px] opacity-0 transition-opacity group-hover/file:opacity-100 group-focus-visible/file:opacity-100" style={{ color: 'var(--text-secondary)' }}>
              {f.verb === 'write' ? t('预览', 'Open') : t('查看', 'View')}
            </span>
          )}
        </button>
      ))}
      {foldable && (
        <button
          type="button"
          onClick={() => setShowAll(!showAll)}
          aria-expanded={showAll}
          className="flex h-[28px] w-full items-center gap-1 rounded-[7px] px-2 text-[11.5px] transition-colors hover:bg-[var(--bg-hover)]"
          style={{ color: 'var(--text-tertiary)' }}
        >
          <ChevronRight size={12} className={`transition-transform ${showAll ? '-rotate-90' : 'rotate-90'}`} />
          {showAll ? t('收起', 'Show less') : t(`其余 ${files.length - FILES_SHOWN} 个文件`, `${files.length - FILES_SHOWN} more files`)}
        </button>
      )}
    </div>
  )
}

/** Compact header badge + popover to copy hsocial session ID, underlying CLI session ID, resume command & redacted diagnostics. */
function SessionIdInspector({
  session,
  previousCliId,
  telemetry,
  onCopyText,
}: {
  session: AcpSessionDetail
  previousCliId: string | null
  telemetry: SessionTelemetrySnapshot | null
  onCopyText: (text: string, label: string) => void
}) {
  const { t } = useDesktopI18n()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const cliAgent = session.lastRemoteAgentId || session.agentId
  const cliId = session.remoteSessionId || ''
  const resumeCmd = cliId
    ? cliAgent === 'claude-code'
      ? `claude --resume ${cliId}`
      : cliAgent === 'codex'
        ? `codex resume ${cliId}`
        : ''
    : ''
  const cliLabel =
    cliAgent === 'codex'
      ? t('底层 Codex Thread ID', 'Codex Thread ID')
      : cliAgent === 'claude-code'
        ? t('底层 Claude CLI 会话 ID', 'Claude CLI Session ID')
        : t('底层 CLI / ACP 会话 ID', 'Underlying CLI / ACP Session ID')

  const copyDiagnostics = () => {
    const lines = [
      `hsocial_session_id: ${session.id}`,
      `cli_session_id: ${cliId || '(pending)'}`,
      ...(previousCliId ? [`previous_cli_session_id: ${previousCliId}`] : []),
      `agent: ${session.agentId}`,
      `model: ${session.modelId || 'default'}`,
      ...(session.effort ? [`effort: ${session.effort}`] : []),
      ...(session.fastMode ? [`fast_mode: ${session.fastModeState || 'requested'}`] : []),
      `permission: ${session.agentPermissionMode || session.permissionMode}`,
      ...(session.projectName ? [`project: ${session.projectName}`] : []),
      ...(telemetry ? [`context: ${formatCompactTokens(telemetry.totalTokens)}/${formatCompactTokens(telemetry.contextWindow)} (${telemetry.contextPct}%)`] : []),
    ]
    onCopyText(lines.join('\n'), t('脱敏排障摘要', 'Diagnostics'))
  }

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={t('查看并复制工作台会话 ID 与底层 CLI 会话 ID', 'Inspect & copy workbench and underlying CLI session IDs')}
        className="font-mono-code inline-flex h-[24px] items-center gap-1 rounded-[7px] border px-2 text-[11px] transition hover:bg-[var(--bg-hover)]"
        style={{
          borderColor: open ? 'var(--accent-border)' : 'var(--border-default)',
          background: open ? 'var(--accent-soft)' : 'var(--bg-card)',
          color: open ? 'var(--accent)' : 'var(--text-secondary)',
        }}
      >
        <span>ID</span>
        <span>{session.id.slice(0, 11)}</span>
        <ChevronDown size={11} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t('会话标识与排障溯源', 'Session IDs & diagnostics')}
          className="ks-picker-popover absolute top-[calc(100%+6px)] right-0 z-30 w-[min(360px,calc(100vw-32px))] p-3 text-[12px]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('会话标识与排障溯源', 'Session IDs & Diagnostics')}
            </span>
            <span className="rounded-full px-2 py-0.5 text-[10px]" style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}>
              {t('零密钥 · 仅 ID', 'IDs only')}
            </span>
          </div>
          <p className="mt-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
            {t('定位 CLI 日志、反馈问题或在终端续接会话时可直接复制。', 'Copy IDs to trace CLI logs, report bugs, or resume in terminal.')}
          </p>

          <div className="mt-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5" style={{ background: 'var(--bg-card-soft)' }}>
              <div className="min-w-0 flex-1">
                <div className="text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>{t('工作台会话 ID (session.id)', 'Workbench Session ID')}</div>
                <div className="font-mono-code truncate text-[11.5px]" style={{ color: 'var(--text-primary)' }} title={session.id}>{session.id}</div>
              </div>
              <button
                type="button"
                onClick={() => onCopyText(session.id, t('工作台会话 ID', 'Session ID'))}
                className="hs-btn-surface inline-flex h-6 shrink-0 items-center gap-1 px-2 text-[11px]"
              >
                <Copy size={11} />
                <span>{t('复制', 'Copy')}</span>
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5" style={{ background: 'var(--bg-card-soft)' }}>
              <div className="min-w-0 flex-1">
                <div className="text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>{cliLabel}</div>
                <div className="font-mono-code truncate text-[11.5px]" style={{ color: cliId ? 'var(--text-primary)' : 'var(--text-tertiary)' }} title={cliId}>
                  {cliId || t('首轮对话完成后由 CLI 生成', 'Assigned after first turn')}
                </div>
              </div>
              {cliId && (
                <button
                  type="button"
                  onClick={() => onCopyText(cliId, t('底层 CLI 会话 ID', 'CLI Session ID'))}
                  className="hs-btn-surface inline-flex h-6 shrink-0 items-center gap-1 px-2 text-[11px]"
                >
                  <Copy size={11} />
                  <span>{t('复制', 'Copy')}</span>
                </button>
              )}
            </div>

            {resumeCmd && (
              <div className="flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5" style={{ background: 'var(--bg-card-soft)' }}>
                <div className="min-w-0 flex-1">
                  <div className="text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>{t('终端续接命令', 'Terminal resume command')}</div>
                  <div className="font-mono-code truncate text-[11.5px]" style={{ color: 'var(--text-primary)' }} title={resumeCmd}>{resumeCmd}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onCopyText(resumeCmd, t('续接命令', 'Resume command'))}
                  className="hs-btn-surface inline-flex h-6 shrink-0 items-center gap-1 px-2 text-[11px]"
                >
                  <Copy size={11} />
                  <span>{t('复制', 'Copy')}</span>
                </button>
              </div>
            )}

            {previousCliId && (
              <div className="flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5" style={{ background: 'var(--bg-card-soft)' }}>
                <div className="min-w-0 flex-1">
                  <div className="text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>{t('压缩前旧 CLI 会话 ID', 'Pre-compaction CLI ID')}</div>
                  <div className="font-mono-code truncate text-[11.5px]" style={{ color: 'var(--text-secondary)' }} title={previousCliId}>{previousCliId}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onCopyText(previousCliId, t('压缩前 CLI ID', 'Previous CLI ID'))}
                  className="hs-btn-surface inline-flex h-6 shrink-0 items-center gap-1 px-2 text-[11px]"
                >
                  <Copy size={11} />
                  <span>{t('复制', 'Copy')}</span>
                </button>
              </div>
            )}
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <span className="text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>{t('不含密钥与本机路径', 'No secrets or local paths')}</span>
            <button type="button" onClick={copyDiagnostics} className="hs-btn-surface inline-flex h-6.5 items-center gap-1 px-2.5 text-[11px] font-medium">
              <Copy size={11} />
              <span>{t('复制排障摘要', 'Copy diagnostics')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Collapsible pre-compaction history card: preserves full prior turns on demand without bloating live model context. */
function CompactionArchiveCard({
  compaction,
  archivedEntries,
  onCopyText,
}: {
  compaction: AcpCompactionEntry
  archivedEntries: AcpEntry[]
  onCopyText: (text: string, label: string) => void
}) {
  const { t } = useDesktopI18n()
  const [showSummary, setShowSummary] = useState(false)
  const [showArchive, setShowArchive] = useState(false)
  const [visibleCount, setVisibleCount] = useState(20)

  const savedPct =
    compaction.tokensBefore > 0 && compaction.tokensBefore > compaction.tokensAfter
      ? Math.round(((compaction.tokensBefore - compaction.tokensAfter) / compaction.tokensBefore) * 100)
      : 0

  const readableEntries = useMemo(
    () => archivedEntries.filter((e) => e.kind === 'user' || e.kind === 'assistant' || e.kind === 'tool' || e.kind === 'error'),
    [archivedEntries],
  )
  const shown = readableEntries.slice(0, visibleCount)

  return (
    <div className="overflow-hidden rounded-[12px] border" style={{ borderColor: 'var(--border-default)', background: 'var(--bg-surface)' }}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12px]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}>
            {t('已压缩归档', 'Compacted archive')}
          </span>
          <span style={{ color: 'var(--text-primary)' }}>
            {t(
              `前 ${Math.max(1, compaction.compactedTurns)} 轮对话（${readableEntries.length || compaction.compactedCount} 条记录）`,
              `Prior ${Math.max(1, compaction.compactedTurns)} turns (${readableEntries.length || compaction.compactedCount} entries)`,
            )}
          </span>
          {compaction.tokensBefore > 0 && (
            <span className="font-mono-code text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
              {formatCompactTokens(compaction.tokensBefore)} → {formatCompactTokens(compaction.tokensAfter)}
              {savedPct > 0 ? t(`（省 ${savedPct}%）`, ` (-${savedPct}%)`) : ''}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            aria-expanded={showSummary}
            onClick={() => setShowSummary((v) => !v)}
            className="hs-btn-surface h-6.5 px-2.5 text-[11.5px]"
          >
            {showSummary ? t('收起摘要', 'Hide summary') : t('查看摘要', 'Summary')}
          </button>
          {readableEntries.length > 0 && (
            <button
              type="button"
              aria-expanded={showArchive}
              onClick={() => setShowArchive((v) => !v)}
              className="hs-btn-surface inline-flex h-6.5 items-center gap-1 px-2.5 text-[11.5px]"
            >
              {showArchive ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <span>{showArchive ? t('收起历史', 'Hide history') : t(`展开历史 (${readableEntries.length})`, `History (${readableEntries.length})`)}</span>
            </button>
          )}
        </div>
      </div>

      {showSummary && (
        <div
          className="border-t px-3.5 py-2.5 text-[12px] leading-relaxed whitespace-pre-wrap"
          style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)', color: 'var(--text-secondary)' }}
        >
          {compaction.summary}
        </div>
      )}

      {showArchive && readableEntries.length > 0 && (
        <div className="border-t px-3.5 py-3" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-app)' }}>
          <div
            className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-[11.5px]"
            style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
          >
            <span>{t('以下为压缩前完整原文，仅供查阅与复制，不再计入当前模型上下文。', 'Archived pre-compaction history for reading only; excluded from live model context.')}</span>
            {compaction.previousRemoteSessionId && (
              <button
                type="button"
                onClick={() => onCopyText(compaction.previousRemoteSessionId!, t('压缩前 CLI ID', 'Pre-compaction CLI ID'))}
                className="font-mono-code text-[11px] hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                {t('旧 CLI ID: ', 'Old CLI ID: ')}{compaction.previousRemoteSessionId.slice(0, 10)}…
              </button>
            )}
          </div>

          <div className="space-y-3 border-l-2 border-dashed pl-3.5 opacity-90" style={{ borderColor: 'var(--border-strong)' }}>
            {shown.map((e) => {
              if (e.kind === 'user') {
                const txt = stripBotContextHeader(e.text)
                return (
                  <div key={e.id} className="flex flex-col items-end gap-0.5">
                    <div className="max-w-[88%] rounded-[12px] px-3 py-2 text-[13px] whitespace-pre-wrap break-words" style={{ background: 'var(--bg-subtle)', color: 'var(--text-primary)' }}>
                      <ExternalLinkText text={txt} />
                    </div>
                    <div className="flex items-center gap-2 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                      <span>{new Date(e.at).toLocaleTimeString()}</span>
                      <button type="button" className="hover:underline" onClick={() => onCopyText(txt, t('历史消息', 'Archived message'))}>
                        {t('复制', 'Copy')}
                      </button>
                    </div>
                  </div>
                )
              }
              if (e.kind === 'tool') {
                return (
                  <div
                    key={e.id}
                    className="flex items-center gap-2 rounded-[8px] border px-2.5 py-1.5 text-[11.5px]"
                    style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                  >
                    <span className="rounded px-1.5 py-0.5 text-[10px]" style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}>
                      {e.category || 'tool'}
                    </span>
                    <span className="font-mono-code min-w-0 flex-1 truncate" title={e.command || e.title}>{e.title || e.command}</span>
                    <span className="text-[10.5px]" style={{ color: e.status === 'error' ? 'var(--danger)' : 'var(--text-tertiary)' }}>{e.status}</span>
                  </div>
                )
              }
              if (e.kind === 'error') {
                return (
                  <div key={e.id} className="rounded-[8px] px-3 py-2 text-[12px]" style={{ background: 'var(--danger-tint)', color: 'var(--danger)' }}>
                    <ExternalLinkText text={e.text} linkColor="currentColor" />
                  </div>
                )
              }
              if (e.kind === 'assistant') {
                const cleanText = stripBotActionTags(e.text)
                return (
                  <div key={e.id} className="space-y-1">
                    <div className="text-[13px] leading-relaxed whitespace-pre-wrap break-words" style={{ color: 'var(--text-primary)' }}>
                      <ExternalLinkText text={cleanText.length > 1800 ? `${cleanText.slice(0, 1800)}…` : cleanText} />
                    </div>
                    <div className="flex items-center gap-2 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                      <span>{new Date(e.at).toLocaleTimeString()}</span>
                      <button type="button" className="hover:underline" onClick={() => onCopyText(cleanText, t('历史回复', 'Archived reply'))}>
                        {t('复制全文', 'Copy full')}
                      </button>
                    </div>
                  </div>
                )
              }
              return null
            })}
          </div>

          {readableEntries.length > visibleCount && (
            <div className="mt-3 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setVisibleCount((n) => n + 20)}
                className="hs-btn-surface h-7 px-3 text-[11.5px]"
              >
                {t(`再展开 20 条（剩余 ${readableEntries.length - visibleCount} 条）`, `Load 20 more (${readableEntries.length - visibleCount} left)`)}
              </button>
              <button
                type="button"
                onClick={() => setVisibleCount(readableEntries.length)}
                className="set-link text-[11.5px]"
              >
                {t('全部展开', 'Show all')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
