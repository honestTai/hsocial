import { ChevronDown, GitBranch, List, Network, Plus, Search, X } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { AgentMark } from '../../../components/AgentMark'
import { OsGlyph } from '../../../components/OsGlyph'
import { SmoothCollapse } from '../../../components/SmoothCollapse'
import { formatCollabDuration, type CollabHostContext, type CollabJumpTarget } from '../../../lib/collab-view'
import { useDesktopI18n } from '../../../lib/i18n'
import type { CollabMeta } from '../../../types'
import { WorkflowGraphCanvas, WorkflowStatusBadge } from './WorkflowGraphCanvas'
import { WorkflowNodeInspector } from './WorkflowNodeInspector'
import {
  partitionWorkflowWorkers,
  resolveWorkflowVisualStatus,
  type WorkflowGraphSnapshot,
  type WorkflowNode,
  type WorkflowScopeFilter,
  type WorkflowStatusFilter,
  type WorkflowVisualStatus,
} from './workflow-model'

export interface WorkflowCollabPaneProps {
  graph: WorkflowGraphSnapshot
  selectedNodeKey: string | null
  activeSessionHostId: string
  hostCtx: CollabHostContext
  onSelectNode: (key: string) => void
  onClose: () => void
  onDelegateSubAgent?: () => void
  onArchiveNode?: (node: WorkflowNode) => Promise<void> | void
  onOpenFullSession?: (hostId: string, sessionId: string, meta?: { hostName?: string; platform?: string }) => void
  onSelectChildNode?: (hostId: string, sessionId: string) => void
  onJumpCollabTarget?: (target: CollabJumpTarget, collab: CollabMeta) => void
  onPreviewFile?: (target: string) => void
  onCopyText?: (text: string, label: string) => void
  onRunCommand?: (command: string) => Promise<boolean>
}

const STATUS_DOT_COLOR: Record<WorkflowVisualStatus, string> = {
  waiting: 'var(--warning)',
  running: 'var(--accent)',
  error: 'var(--danger)',
  queued: 'var(--text-tertiary)',
  done: 'var(--success)',
  offline: 'var(--text-disabled)',
}

/**
 * Reusable Right-Hand Split Pane for Multi-Agent & Multi-Device Workflow Collaboration:
 * - Upper section: Restrained dot-grid DAG Topology Graph (or compact list mode for 5+ nodes)
 * - Lower section: Live detailed agent process viewer + direct inline follow-up composer
 *
 * Stays ultra-quiet at <= 4 nodes and progressively unlocks list view, status/scope filters,
 * search, and completed-node folding once fan-out grows to 5+ nodes.
 */
export const WorkflowCollabPane = memo(function WorkflowCollabPane({
  graph,
  selectedNodeKey,
  activeSessionHostId,
  hostCtx,
  onSelectNode,
  onClose,
  onDelegateSubAgent,
  onArchiveNode,
  onOpenFullSession,
  onSelectChildNode,
  onJumpCollabTarget,
  onPreviewFile,
  onCopyText,
  onRunCommand,
}: WorkflowCollabPaneProps) {
  const { isEn, t } = useDesktopI18n()
  const [graphOpen, setGraphOpen] = useState(true)
  const [viewMode, setViewMode] = useState<'graph' | 'list'>('graph')
  const [statusFilter, setStatusFilter] = useState<WorkflowStatusFilter>('all')
  const [scopeFilter, setScopeFilter] = useState<WorkflowScopeFilter>('all')
  const [query, setQuery] = useState('')
  const [collapseDone, setCollapseDone] = useState(true)
  const [expandedHostIds, setExpandedHostIds] = useState<Set<string>>(() => new Set())

  const isLargeFanOut = graph.workers.length >= 5
  const effectiveViewMode = isLargeFanOut ? viewMode : 'graph'

  const effectiveStatusFilter: WorkflowStatusFilter =
    !isLargeFanOut || statusFilter === 'all'
      ? 'all'
      : graph.workers.some((w) => resolveWorkflowVisualStatus(w) === statusFilter)
        ? statusFilter
        : 'all'

  const effectiveScopeFilter: WorkflowScopeFilter =
    !isLargeFanOut || scopeFilter === 'all'
      ? 'all'
      : graph.workers.some((w) => w.scope === scopeFilter)
        ? scopeFilter
        : 'all'

  const partition = useMemo(
    () =>
      partitionWorkflowWorkers(graph.workers, {
        statusFilter: effectiveStatusFilter,
        scopeFilter: effectiveScopeFilter,
        query: isLargeFanOut ? query : '',
        collapseDone: isLargeFanOut && effectiveViewMode === 'graph' && collapseDone,
        selectedKey: selectedNodeKey,
      }),
    [collapseDone, effectiveScopeFilter, effectiveStatusFilter, effectiveViewMode, graph.workers, isLargeFanOut, query, selectedNodeKey],
  )

  const selectedNode =
    graph.workers.find((w) => w.key === selectedNodeKey) ?? graph.workers[0] ?? null

  // Scope nested sub-agent/collab lookups inside the selected node to that node's own host,
  // so a remote node's local sub-agents resolve to the remote host rather than the parent's host.
  const inspectorHostCtx = useMemo<CollabHostContext>(
    () => (selectedNode ? { ...hostCtx, executionHostId: selectedNode.hostId } : hostCtx),
    [hostCtx, selectedNode],
  )

  const statusChips = useMemo(() => {
    const order: WorkflowVisualStatus[] = ['waiting', 'running', 'error', 'queued', 'done', 'offline']
    const labels: Record<WorkflowVisualStatus, string> = {
      waiting: t('待确认', 'Waiting'),
      running: t('运行中', 'Live'),
      error: t('异常', 'Error'),
      queued: t('排队中', 'Queued'),
      done: t('已完成', 'Done'),
      offline: t('离线', 'Offline'),
    }
    return order
      .filter((k) => partition.counts[k] > 0)
      .map((k) => ({ id: k, label: labels[k], count: partition.counts[k], dot: STATUS_DOT_COLOR[k] }))
  }, [partition.counts, t])

  return (
    <aside
      aria-label={t('实时工作流拓扑与节点详情', 'Live workflow topology and node inspector')}
      className="flex min-h-0 min-w-0 flex-1 flex-col border-l"
      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-app)' }}
    >
      {/* Top Workflow Pane Header */}
      <div
        data-select-none
        className="flex h-[40px] shrink-0 items-center justify-between gap-2 border-b px-3.5"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <GitBranch size={13.5} className="shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="truncate text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t('实时工作流拓扑', 'Live Workflow')}
          </span>
          <span
            className="tabular shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{
              background:
                graph.waitingCount > 0
                  ? 'var(--warning-soft)'
                  : graph.runningCount > 0
                    ? 'var(--accent-soft)'
                    : 'var(--bg-subtle)',
              color:
                graph.waitingCount > 0
                  ? 'var(--warning)'
                  : graph.runningCount > 0
                    ? 'var(--accent)'
                    : 'var(--text-secondary)',
            }}
          >
            {graph.waitingCount > 0
              ? t(`${graph.waitingCount} 待确认 · ${graph.workers.length} 节点`, `${graph.waitingCount} waiting · ${graph.workers.length}`)
              : graph.runningCount > 0
                ? t(`${graph.runningCount}/${graph.workers.length} 运行中`, `${graph.runningCount}/${graph.workers.length} live`)
                : t(`${graph.workers.length} 节点`, `${graph.workers.length} node${graph.workers.length === 1 ? '' : 's'}`)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onDelegateSubAgent && (
            <button
              type="button"
              onClick={onDelegateSubAgent}
              title={t('委派新的子智能体（支持同智能体换模型或跨智能体并行）', 'Delegate a new managed sub-agent')}
              className="inline-flex h-6.5 items-center gap-1 rounded-[6px] border px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <Plus size={11.5} />
              <span>{t('委派', 'Delegate')}</span>
            </button>
          )}
          {isLargeFanOut && graphOpen && (
            <div
              role="group"
              aria-label={t('切换拓扑与列表视图', 'Switch topology and list view')}
              className="mr-0.5 inline-flex items-center rounded-[7px] p-0.5"
              style={{ background: 'var(--bg-subtle)' }}
            >
              <button
                type="button"
                aria-pressed={effectiveViewMode === 'graph'}
                onClick={() => setViewMode('graph')}
                title={t('拓扑视图', 'Topology view')}
                className="inline-flex h-[22px] items-center gap-1 rounded-[5px] px-1.5 text-[11px] font-medium transition"
                style={{
                  background: effectiveViewMode === 'graph' ? 'var(--bg-card)' : 'transparent',
                  color: effectiveViewMode === 'graph' ? 'var(--text-primary)' : 'var(--text-tertiary)',
                }}
              >
                <Network size={11} />
                <span>{t('拓扑', 'Graph')}</span>
              </button>
              <button
                type="button"
                aria-pressed={effectiveViewMode === 'list'}
                onClick={() => setViewMode('list')}
                title={t('高密列表视图（适合多节点快速筛选）', 'Compact list view for many nodes')}
                className="inline-flex h-[22px] items-center gap-1 rounded-[5px] px-1.5 text-[11px] font-medium transition"
                style={{
                  background: effectiveViewMode === 'list' ? 'var(--bg-card)' : 'transparent',
                  color: effectiveViewMode === 'list' ? 'var(--text-primary)' : 'var(--text-tertiary)',
                }}
              >
                <List size={11} />
                <span>{t('列表', 'List')}</span>
              </button>
            </div>
          )}

          <button
            type="button"
            aria-expanded={graphOpen}
            onClick={() => setGraphOpen((v) => !v)}
            className="inline-flex h-6.5 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <span>{graphOpen ? t('收起拓扑', 'Hide graph') : t('展开拓扑', 'Show graph')}</span>
            <ChevronDown
              size={12}
              className={`transition-transform duration-200 ease-out ${graphOpen ? 'rotate-180' : ''}`}
            />
          </button>

          <button
            type="button"
            onClick={onClose}
            title={t('关闭左右分栏', 'Close workflow split')}
            aria-label={t('关闭左右分栏', 'Close workflow split')}
            className="hs-icon-btn !h-6.5 !w-6.5"
          >
            <X size={13.5} />
          </button>
        </div>
      </div>

      {/* Collapsible Topology / High-Density List Section */}
      <SmoothCollapse open={graphOpen}>
        {/* Quiet progressive filter strip — only appears when fan-out grows to 5+ nodes */}
        {isLargeFanOut && (
          <div
            data-select-none
            className="flex flex-wrap items-center justify-between gap-1.5 border-b px-3.5 py-1.5"
            style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
          >
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                aria-pressed={effectiveStatusFilter === 'all'}
                onClick={() => setStatusFilter('all')}
                className="h-[22px] rounded-full px-2 text-[11px] font-medium transition"
                style={{
                  background: effectiveStatusFilter === 'all' ? 'var(--fill-ink)' : 'var(--bg-card)',
                  color: effectiveStatusFilter === 'all' ? 'var(--on-fill)' : 'var(--text-secondary)',
                }}
              >
                {t(`全部 ${partition.counts.all}`, `All ${partition.counts.all}`)}
              </button>
              {statusChips.map((chip) => {
                const active = effectiveStatusFilter === chip.id
                return (
                  <button
                    key={chip.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setStatusFilter(active ? 'all' : chip.id)}
                    className="tabular inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[11px] font-medium transition"
                    style={{
                      background: active ? 'var(--fill-ink)' : 'var(--bg-card)',
                      color: active ? 'var(--on-fill)' : 'var(--text-secondary)',
                    }}
                  >
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: chip.dot }} aria-hidden="true" />
                    <span>{chip.label}</span>
                    <span className="opacity-75">{chip.count}</span>
                  </button>
                )
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {partition.localCount > 0 && partition.deviceCount > 0 && (
                <div className="inline-flex items-center gap-0.5 rounded-[6px] p-0.5" style={{ background: 'var(--bg-subtle)' }}>
                  {(
                    [
                      { id: 'all', label: t('全部', 'All') },
                      { id: 'local', label: t('子智能体', 'Sub-agent') },
                      { id: 'device', label: t('跨设备', 'Remote') },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={effectiveScopeFilter === item.id}
                      onClick={() => setScopeFilter(item.id)}
                      className="h-[20px] rounded-[5px] px-1.5 text-[10.5px] font-medium transition"
                      style={{
                        background: effectiveScopeFilter === item.id ? 'var(--bg-card)' : 'transparent',
                        color: effectiveScopeFilter === item.id ? 'var(--text-primary)' : 'var(--text-tertiary)',
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}

              {graph.workers.length >= 7 && (
                <label
                  className="inline-flex h-[22px] w-[132px] items-center gap-1 rounded-[6px] border px-1.5"
                  style={{ borderColor: 'var(--border-default)', background: 'var(--bg-app)' }}
                >
                  <Search size={11} style={{ color: 'var(--text-tertiary)' }} />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t('筛选节点…', 'Filter…')}
                    className="min-w-0 flex-1 bg-transparent text-[11px] outline-none"
                    style={{ color: 'var(--text-primary)' }}
                  />
                  {query && (
                    <button type="button" onClick={() => setQuery('')} style={{ color: 'var(--text-tertiary)' }}>
                      <X size={10} />
                    </button>
                  )}
                </label>
              )}

              {effectiveViewMode === 'graph' && partition.counts.done > 2 && (
                <button
                  type="button"
                  aria-pressed={collapseDone}
                  onClick={() => {
                    setCollapseDone((v) => !v)
                    setExpandedHostIds(new Set())
                  }}
                  className="h-[22px] rounded-[6px] border px-2 text-[10.5px] font-medium transition"
                  style={{
                    background: collapseDone ? 'var(--bg-selected)' : 'var(--bg-app)',
                    borderColor: 'var(--border-default)',
                    color: collapseDone ? 'var(--text-primary)' : 'var(--text-tertiary)',
                  }}
                >
                  {collapseDone ? t('折叠已完成', 'Fold done') : t('已展开全部', 'All shown')}
                </button>
              )}
            </div>
          </div>
        )}

        {effectiveViewMode === 'graph' ? (
          <div className="max-h-[44vh] overflow-y-auto">
            <WorkflowGraphCanvas
              graph={graph}
              visibleWorkers={isLargeFanOut ? partition.filtered : undefined}
              collapseDone={isLargeFanOut && effectiveStatusFilter !== 'done' && !query.trim() && collapseDone}
              expandedHostIds={expandedHostIds}
              onExpandHost={(hostGroupId) =>
                setExpandedHostIds((prev) => {
                  const next = new Set(prev)
                  next.add(hostGroupId)
                  return next
                })
              }
              onExpandFoldedDone={() => {
                setCollapseDone(false)
                setExpandedHostIds(new Set())
              }}
              selectedKey={selectedNode?.key ?? null}
              onSelectNode={onSelectNode}
            />
          </div>
        ) : (
          <div className="max-h-[38vh] divide-y overflow-y-auto px-2 py-1.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-app)' }}>
            {partition.filtered.length === 0 ? (
              <div className="py-6 text-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                {t('当前筛选条件下没有匹配的协作节点', 'No matching collaboration nodes')}
              </div>
            ) : (
              partition.filtered.map((w) => {
                const active = w.key === selectedNode?.key
                const vs = resolveWorkflowVisualStatus(w)
                const isLocal = w.scope === 'local'
                const durText = vs !== 'running' ? formatCollabDuration(w.durationMs, isEn) : ''
                return (
                  <button
                    key={w.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectNode(w.key)}
                    className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left transition hover:bg-[var(--bg-hover)]"
                    style={{
                      background: active ? 'var(--accent-soft)' : 'transparent',
                    }}
                  >
                    <AgentMark agentId={w.agentId} size={13.5} />
                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      {w.role || w.title || w.hostName}
                    </span>
                    {w.modelLabel && (
                      <span
                        className="hidden max-w-[130px] shrink-0 truncate text-[10.5px] sm:inline"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        {w.modelLabel}
                      </span>
                    )}
                    {isLocal ? (
                      <span
                        className="shrink-0 rounded-[4px] px-1.5 py-0.2 text-[10px] font-medium"
                        style={{
                          background: 'var(--bg-subtle)',
                          color: w.native ? 'var(--text-tertiary)' : 'var(--text-secondary)',
                        }}
                      >
                        {w.native ? t('内置子代理', 'Built-in') : t('子智能体', 'Sub-agent')}
                      </span>
                    ) : (
                      <span
                        className="inline-flex shrink-0 items-center gap-1 rounded-[4px] px-1.5 py-0.2 text-[10px] font-medium"
                        style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                      >
                        <OsGlyph platform={w.platform} headless={w.headless} size={10} />
                        <span className="max-w-[110px] truncate">{w.hostName}</span>
                        {w.transportLabel && <span className="opacity-70">· {w.transportLabel}</span>}
                      </span>
                    )}
                    {durText && (
                      <span className="tabular shrink-0 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
                        {durText}
                      </span>
                    )}
                    <WorkflowStatusBadge visualStatus={vs} scope={w.scope} />
                  </button>
                )
              })
            )}
          </div>
        )}
      </SmoothCollapse>

      {/* Compact Node Switcher Strip when Graph is Folded */}
      <SmoothCollapse open={!graphOpen}>
        <div
          data-select-none
          className="flex items-center gap-1.5 overflow-x-auto px-3.5 py-2"
          style={{ background: 'var(--bg-card)' }}
        >
          {graph.workers.map((w) => {
            const active = w.key === selectedNode?.key
            const vs = resolveWorkflowVisualStatus(w)
            const dotColor = STATUS_DOT_COLOR[vs]
            return (
              <button
                key={w.key}
                type="button"
                onClick={() => onSelectNode(w.key)}
                className="inline-flex h-[26px] max-w-[190px] shrink-0 items-center gap-1.5 rounded-[7px] border px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)]"
                style={{
                  background: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  borderColor: active ? 'var(--accent-border)' : 'var(--border-default)',
                  color: active ? 'var(--accent)' : 'var(--text-primary)',
                }}
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dotColor }} aria-hidden="true" />
                {w.scope === 'device' ? (
                  <OsGlyph platform={w.platform} headless={w.headless} size={11.5} />
                ) : (
                  <AgentMark agentId={w.agentId} size={11.5} />
                )}
                <span className="truncate">{w.scope === 'device' ? (w.role || w.hostName) : (w.role || w.title)}</span>
              </button>
            )
          })}
        </div>
      </SmoothCollapse>

      {/* Live Selected Node Detailed Process & Direct Follow-Up Composer */}
      {selectedNode ? (
        <WorkflowNodeInspector
          key={selectedNode.key}
          node={selectedNode}
          activeSessionHostId={activeSessionHostId}
          hostCtx={inspectorHostCtx}
          onArchiveNode={onArchiveNode}
          onDelegateSubAgent={onDelegateSubAgent}
          onOpenFullSession={onOpenFullSession}
          onSelectChildNode={onSelectChildNode}
          onJumpCollabTarget={onJumpCollabTarget}
          onPreviewFile={onPreviewFile}
          onCopyText={onCopyText}
          onRunCommand={onRunCommand}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center p-6 text-[12.5px]" style={{ color: 'var(--text-tertiary)' }}>
          {t('选择一个节点查看实时执行过程并直接追问', 'Select a node to inspect live execution and follow up')}
        </div>
      )}
    </aside>
  )
})
