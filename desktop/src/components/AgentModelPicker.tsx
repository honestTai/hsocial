import { Check, ChevronDown, ChevronLeft, ChevronRight, Download, ExternalLink, Infinity as InfinityIcon, RefreshCw, Search, Sparkles, Terminal, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { openExternalUrl } from '../lib/api'
import { workspaceRpc } from '../lib/execution'
import { formatAgentJobMessage } from '../lib/agent-job-label'
import { searchAgents } from '../lib/agent-directory'
import { useDesktopI18n } from '../lib/i18n'
import type { AcpAgentInfo, AcpEffortOption, AcpModelOption } from '../types'
import { AgentMark } from './AgentMark'
import { EffortSlider } from './EffortSlider'
import type { AgentProviders, ProvidersState } from './settings/ProvidersPage'
import { BrandOrbitLoader } from './BrandOrbitLoader'

export const EFFORT_LABELS: Record<string, string> = {
  none: '关闭',
  off: '关闭',
  on: '开启',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '极高',
  ultra: '极限',
  persistent: '持续',
}

export const EFFORT_LABELS_EN: Record<string, string> = {
  none: 'Off',
  off: 'Off',
  on: 'On',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
}

const EFFORT_DESC_ZH: Record<string, string> = {
  none: '关闭显式推理，最快响应',
  minimal: '极轻量推理，适合简单问答',
  low: '轻度推理，响应迅速',
  medium: '速度与推理深度均衡，适合日常任务',
  high: '更深层次的推理分析，适合复杂问题',
  xhigh: '超高推理深度，适合高难度重构与排错',
  max: '最大单轮推理深度，攻克最复杂问题',
  ultra: '极限推理并支持自动拆解委派子任务',
  persistent: '持续模式（Persistent）：持续自主推进复杂长任务，自动测试、自检与休眠等待直至完成',
}

const EFFORT_DESC_EN: Record<string, string> = {
  none: 'Disable explicit reasoning for fastest replies',
  minimal: 'Minimal reasoning for lightweight prompts',
  low: 'Fast responses with lighter reasoning',
  medium: 'Balances speed and reasoning depth for everyday tasks',
  high: 'Greater reasoning depth for complex problems',
  xhigh: 'Extra high reasoning depth for complex problems',
  max: 'Maximum reasoning depth for the hardest problems',
  ultra: 'Maximum reasoning with automatic task delegation',
  persistent: 'Persistent mode: keep working autonomously on long-running tasks with self-verification and resting',
}

/**
 * Resolves the REAL AI supported efforts & defaultEffort for a specific (agent, modelId) pair.
 * Never returns fake fallback efforts if the model's real AI schema reports `efforts: []`.
 */
export function getModelEffortInfo(
  agent: AcpAgentInfo | null | undefined,
  modelId: string | null | undefined,
): {
  model: AcpModelOption | null
  efforts: string[]
  effortOptions: AcpEffortOption[]
  defaultEffort: string | null
} {
  if (!agent) {
    return { model: null, efforts: [], effortOptions: [], defaultEffort: null }
  }
  const model =
    agent.models.find((m) => m.id === modelId) ??
    agent.models.find((m) => m.id === agent.defaultModel) ??
    agent.models[0] ??
    null

  if (model && Array.isArray(model.efforts)) {
    const efforts = model.efforts
    const effortOptions =
      Array.isArray(model.effortOptions) && model.effortOptions.length > 0
        ? model.effortOptions
        : efforts.map((id) => ({ id, label: EFFORT_LABELS[id] || id }))
    const defaultEffort =
      model.defaultEffort && efforts.includes(model.defaultEffort)
        ? model.defaultEffort
        : efforts[0] ?? null
    return { model, efforts, effortOptions, defaultEffort }
  }

  const fallback = Array.isArray(agent.efforts) ? agent.efforts : []
  return {
    model,
    efforts: fallback,
    effortOptions: fallback.map((id) => ({ id, label: EFFORT_LABELS[id] || id })),
    defaultEffort:
      agent.defaultEffort && fallback.includes(agent.defaultEffort)
        ? agent.defaultEffort
        : fallback[0] ?? null,
  }
}

export function formatEffortLabel(id: string, options?: AcpEffortOption[], isEn = false): string {
  const dict = isEn ? EFFORT_LABELS_EN : EFFORT_LABELS
  if (dict[id]) return dict[id]
  const found = options?.find((o) => o.id === id)
  if (found?.label) return found.label.replace(/^Thinking\s+/i, '')
  return id
}

export function formatEffortDescription(id: string | null | undefined, options?: AcpEffortOption[], isEn = false): string {
  if (!id) return ''
  const localized = isEn ? EFFORT_DESC_EN[id] : EFFORT_DESC_ZH[id]
  if (localized) return localized
  const found = options?.find((o) => o.id === id)
  return found?.description || ''
}

/** Switches an agent's API provider on the computer it runs on; hidden until one has been added in Settings. */
function ProviderSelect({ hostId, agentId, onSwitched }: { hostId: string; agentId: string; onSwitched: () => Promise<void> | void }) {
  const { t } = useDesktopI18n()
  const [mine, setMine] = useState<AgentProviders | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setMine(null)
    setError('')
    void workspaceRpc<ProvidersState>(hostId, 'providers.list').then((s) => { if (live) setMine(s.agents[agentId] ?? null) }).catch(() => {})
    return () => { live = false }
  }, [hostId, agentId])
  if (!mine?.items.length) return null
  const change = async (id: string) => {
    setBusy(true)
    setError('')
    try {
      setMine((await workspaceRpc<ProvidersState>(hostId, 'providers.use', { agentId, id })).agents[agentId] ?? null)
      await onSwitched()
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setBusy(false) }
  }
  return <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5 text-[12.5px] text-[var(--text-secondary)]">
    <label className="flex min-w-0 flex-1 items-center gap-2"><span className="shrink-0">{t('供应商', 'Provider')}</span>
      <select value={mine.current ?? ''} disabled={busy} onChange={(e) => void change(e.target.value)} className="hs-input h-7 min-w-0 flex-1 px-2 text-[12.5px]">
        {!mine.current && <option value="" disabled>{mine.unsaved ?? t('当前配置', 'Current configuration')}</option>}
        <option value="official">{t('官方账号', 'Official account')}</option>
        {mine.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
    {busy && <BrandOrbitLoader size="xs" />}
    {error && <span role="alert" className="w-full text-[var(--danger)]">{error}</span>}
  </div>
}

interface AgentModelPickerProps {
  /** Computer the agents run on ('local' or a paired one); lets the provider be switched here. */
  providerHostId?: string
  agents: AcpAgentInfo[]
  selectedAgentId: string
  selectedModelId: string
  selectedEffort: string | null
  disabled?: boolean
  placement?: 'top' | 'bottom'
  onSelectAgentModel: (agentId: string, modelId: string, effort?: string | null) => void
  onChangeEffort: (effort: string | null) => void
  onRefreshAgents?: (discoverModels?: boolean | string) => Promise<void> | void
  onInstallAgent?: (agentId: string) => void
  onUpdateAgent?: (agentId: string) => void
  onCancelAgentJob?: (agentId: string) => void
  onCopyInstallCmd?: (cmd: string) => void
  /** Adds an "automatic" choice above the agents. on: it is the one in use. */
  auto?: { on: boolean; onSelect: () => void }
  /** Says what is being chosen, in front of the current choice. */
  label?: string
}

function splitModelLabel(name: string, id: string): { primary: string; provider: string | null } {
  if (name.includes(' · ')) {
    const [p, ...rest] = name.split(' · ')
    return { primary: p.trim(), provider: rest.join(' · ').trim() || null }
  }
  if (id.includes('/')) {
    const [prefix] = id.split('/')
    return { primary: name, provider: prefix }
  }
  return { primary: name, provider: null }
}

export function AgentModelPicker({
  agents,
  selectedAgentId,
  selectedModelId,
  selectedEffort,
  disabled = false,
  placement = 'top',
  onSelectAgentModel,
  onChangeEffort,
  onRefreshAgents,
  onInstallAgent,
  onUpdateAgent,
  onCancelAgentJob,
  providerHostId,
  auto,
  label,
}: AgentModelPickerProps) {
  const { isEn, t } = useDesktopI18n()
  const [open, setOpen] = useState(false)
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties>({})
  const [previewAgentId, setPreviewAgentId] = useState<string>(selectedAgentId)
  const [scanning, setScanning] = useState(false)
  const scanVersion = useRef(0)
  const scan = async (agentId?: string) => {
    if (!onRefreshAgents) return
    const current = ++scanVersion.current
    setScanning(true)
    try { await onRefreshAgents(agentId === 'antigravity' ? true : agentId) } finally {
      if (scanVersion.current === current) setScanning(false)
    }
  }
  const [query, setQuery] = useState('')
  const [agentQuery, setAgentQuery] = useState('')
  const [showMore, setShowMore] = useState(false)
  const [choosingAgent, setChoosingAgent] = useState(false)
  const agentSearchRef = useRef<HTMLInputElement>(null)
  const agentListRef = useRef<HTMLDivElement>(null)
  const modelListRef = useRef<HTMLDivElement>(null)
  const defaultButtonRef = useRef<HTMLButtonElement>(null)
  const [highlightedModel, setHighlightedModel] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  const currentAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? agents[0] ?? null,
    [agents, selectedAgentId],
  )

  const currentModel = useMemo(
    () => currentAgent?.models.find((m) => m.id === selectedModelId) ?? currentAgent?.models[0] ?? null,
    [currentAgent, selectedModelId],
  )

  const searching = Boolean(agentQuery.trim())
  const matchingAgents = useMemo(() => searchAgents(agents, agentQuery), [agents, agentQuery])
  // Filtering may preview a result, but only explicit activation starts a model probe.
  const previewAgent = matchingAgents.find((a) => a.id === previewAgentId) ?? (searching ? matchingAgents[0] : currentAgent)

  useLayoutEffect(() => {
    if (open) {
      setPreviewAgentId(selectedAgentId)
      setQuery('')
      setAgentQuery('')
      setShowMore(!currentAgent?.installed)
      setChoosingAgent(!currentAgent?.installed || Boolean(auto?.on))
      setHighlightedModel('')
      const frame = requestAnimationFrame(() => {
        if (window.innerWidth >= 640) (searchRef.current ?? agentSearchRef.current)?.focus({ preventScroll: true })
      })
      return () => cancelAnimationFrame(frame)
    }
    // Only reset popover selection when opening, not when parent updates mid-close
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const updatePosition = () => {
      const btn = triggerRef.current
      if (!btn) return
      const rect = btn.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const popW = Math.min(590, vw - 24)
      const popH = Math.min(vh - 24, vw < 640 ? 464 : 444)
      let left = rect.right - popW
      if (left < 12) left = rect.left
      left = Math.max(12, Math.min(left, vw - popW - 12))
      let top = placement === 'top' ? rect.top - popH - 8 : rect.bottom + 8
      if (placement === 'top' && top < 12) {
        top = Math.min(vh - popH - 12, rect.bottom + 8)
      } else if (placement !== 'top' && top + popH > vh - 12) {
        top = Math.max(12, rect.top - popH - 8)
      }
      setPopoverStyle({
        position: 'fixed',
        left: `${Math.round(left)}px`,
        top: `${Math.round(Math.max(12, Math.min(vh - popH - 12, top)))}px`,
        height: `${popH}px`,
        width: `${Math.round(popW)}px`,
        zIndex: 9999,
      })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, placement])

  const filteredModels = useMemo(() => {
    if (!previewAgent) return []
    const q = query.trim().toLowerCase()
    if (!q) return previewAgent.models
    return previewAgent.models.filter(
      (m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q),
    )
  }, [previewAgent, query])

  const preferredModel = previewAgent?.id === selectedAgentId ? selectedModelId : previewAgent?.defaultModel
  const highlightIdx = Math.max(0, filteredModels.findIndex((m) => m.id === (highlightedModel || preferredModel)))
  const previewModelId = filteredModels[highlightIdx]?.id ?? ''
  const cliDefaultOnly = previewAgent?.models.length === 1 && previewAgent.models[0].id === 'CLI default'
  const previewEffortInfo = useMemo(
    () => getModelEffortInfo(previewAgent, previewModelId),
    [previewAgent, previewModelId],
  )

  const installedAgents = agents.filter((a) => a.installed)
    .sort((a, b) => Number(b.id === selectedAgentId) - Number(a.id === selectedAgentId))
  const uninstalledAgents = agents.filter((a) => !a.installed)
  const expanded = showMore || !installedAgents.length

  function preview(ag: AcpAgentInfo) {
    setPreviewAgentId(ag.id)
    setQuery('')
    setHighlightedModel('')
    setChoosingAgent(false)
    if (ag.installed && ag.modelsDeferred) void scan(ag.id)
    if (ag.installed && window.innerWidth >= 640) requestAnimationFrame(() => {
      const target = searchRef.current ?? defaultButtonRef.current
      target?.focus({ preventScroll: true })
    })
  }

  function agentButton(ag: AcpAgentInfo) {
    const active = !auto?.on && currentAgent?.id === ag.id
    const browsing = previewAgent?.id === ag.id
    const status = ag.job?.status === 'running' ? `${ag.job.progress}%`
      : !ag.installed ? (ag.desktopAppDetected ? t('接入', 'Link') : ag.supportsAutoInstall ? t('安装', 'Install') : t('手动', 'Manual')) : null
    return <button type="button" key={ag.id} data-agent-id={ag.id} title={ag.name}
      aria-pressed={browsing} aria-current={active || undefined}
      onClick={() => preview(ag)}
      className={`flex h-9 w-full items-center gap-2 rounded-lg border px-2 text-left text-[12.5px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)] ${
 browsing ? 'border-[var(--segment-thumb-border)] bg-[var(--bg-raised)] font-semibold text-[var(--text-primary)]'
 : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
 }`}>
      <AgentMark agentId={ag.id} size={16} />
      <span className="min-w-0 flex-1 truncate">{ag.name}</span>
      {ag.updateAvailable && <span title={t('有更新', 'Update available')} className="size-1.5 shrink-0 rounded-full bg-[var(--send)]" />}
      {status && <span className="shrink-0 text-[11px] text-[var(--text-tertiary)]">{status}</span>}
      {active ? <Check size={14} className="shrink-0 text-[var(--control-on)]" /> : <ChevronRight size={14} className="shrink-0 sm:hidden" />}
    </button>
  }

  useLayoutEffect(() => {
    if (agentListRef.current) agentListRef.current.scrollTop = 0
  }, [open, agentQuery])

  useLayoutEffect(() => {
    modelListRef.current?.querySelector<HTMLElement>('[data-highlighted]')?.scrollIntoView({ block: 'nearest' })
  }, [open, highlightIdx, query, previewAgentId])

  const activeEffort = getModelEffortInfo(currentAgent, currentModel?.id)
  const triggerLabel = currentModel?.id === 'CLI default' ? currentAgent?.name : currentModel
    ? splitModelLabel(currentModel.name, currentModel.id).primary
    : currentAgent?.name || t('选择模型', 'Select model')

  function commitModel(agent: AcpAgentInfo, modelId: string) {
    const mEfforts = getModelEffortInfo(agent, modelId)
    const nextEffort =
      mEfforts.efforts.length === 0
        ? null
        : selectedEffort && mEfforts.efforts.includes(selectedEffort)
          ? selectedEffort
          : mEfforts.defaultEffort
    setOpen(false)
    onSelectAgentModel(agent.id, modelId, nextEffort)
  }

  function cycleEffortInline() {
    const list = activeEffort.efforts
    if (!currentAgent || list.length === 0) return
    const idx = selectedEffort ? list.indexOf(selectedEffort) : -1
    const next = list[(idx + 1) % list.length]
    onChangeEffort(next)
  }

  return (
    <div ref={rootRef} className="relative">
      {/* Split-Pill Agent/Model + Quick Effort Trigger */}
      <div
        className="inline-flex h-[28px] items-center overflow-hidden rounded-[8px] border transition"
        style={{
          background: open ? 'var(--bg-selected)' : 'var(--bg-card-soft)',
          borderColor: open ? 'var(--border-strong)' : 'var(--border-default)',
        }}
      >
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="dialog"
          title={auto?.on ? t('自动挑一个有余量的智能体', 'Picks an agent with usage left') : currentAgent ? `${currentAgent.name} · ${currentModel?.name || selectedModelId}` : t('选择 AI 代理与模型', 'Select AI agent & model')}
          className="flex h-full min-w-[132px] max-w-[176px] @[440px]:min-w-[162px] @[440px]:max-w-[236px] items-center gap-1.5 px-2 text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-45"
          style={{ color: 'var(--text-primary)' }}
        >
          {label && <span className="shrink-0" style={{ color: 'var(--text-secondary)' }}>{label}</span>}
          {auto?.on ? <Sparkles size={13} className="shrink-0" /> : <AgentMark agentId={currentAgent?.id || selectedAgentId} size={14} />}
          {currentAgent && !auto?.on && triggerLabel !== currentAgent.name && (
            <span className="hidden shrink-0 text-[11.5px] font-semibold @[520px]:inline" style={{ color: 'var(--text-primary)' }}>
              {currentAgent.name}
            </span>
          )}
          <span className="truncate" style={{ color: currentAgent ? 'var(--text-secondary)' : 'var(--text-primary)' }}>
            {auto?.on ? t('自动', 'Automatic') : triggerLabel}
          </span>
          <ChevronDown
            size={12}
            className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
            style={{ color: 'var(--text-tertiary)' }}
          />
        </button>

        {!auto?.on && activeEffort.efforts.length > 0 && (() => {
          const shownEffort =
            selectedEffort && activeEffort.efforts.includes(selectedEffort)
              ? selectedEffort
              : activeEffort.defaultEffort || activeEffort.efforts[0]
          const isPersistent = shownEffort === 'persistent'
          const effortDesc = formatEffortDescription(shownEffort, activeEffort.effortOptions, isEn)
          return (
            <>
              <span className="h-3.5 w-px shrink-0" style={{ background: 'var(--border-default)' }} />
              <button
                type="button"
                disabled={disabled}
                onClick={cycleEffortInline}
                title={
                  effortDesc
                    ? `${effortDesc}（${t('点击或按 Alt+E 切换', 'Click or press Alt+E to cycle')}）`
                    : t('点击或按 Alt+E 快捷切换思考强度', 'Click or press Alt+E to cycle reasoning effort')
                }
                className="flex h-full shrink-0 items-center gap-1 px-2 text-[11.5px] font-medium transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45"
                style={{ color: isPersistent ? 'var(--text-primary)' : 'var(--text-secondary)' }}
              >
                {isPersistent && <InfinityIcon size={12} strokeWidth={2} className="shrink-0" />}
                <span>{formatEffortLabel(shownEffort, activeEffort.effortOptions, isEn)}</span>
              </button>
            </>
          )
        })()}
      </div>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            style={popoverStyle}
            role="dialog" aria-label={t('选择智能体和模型', 'Choose an agent and model')}
            className="ks-picker-popover flex overflow-hidden"
          >
          <div className={`${choosingAgent ? 'flex' : 'hidden'} min-h-0 w-full shrink-0 flex-col gap-2 bg-[var(--bg-subtle)] p-2.5 sm:flex sm:w-[212px] sm:border-r sm:border-[var(--border-subtle)]`}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              const rows = [...(agentListRef.current?.querySelectorAll<HTMLButtonElement>('button[data-agent-id]') ?? [])]
              const fromInput = e.target === agentSearchRef.current
              const index = rows.indexOf(e.target as HTMLButtonElement)
              if (!fromInput && index < 0) return
              if (e.key === 'Enter' && fromInput) {
                e.preventDefault()
                rows[0]?.click()
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                const next = fromInput && e.key === 'ArrowUp' ? rows.length - 1 : index + (e.key === 'ArrowDown' ? 1 : -1)
                const destination = rows[next] ?? agentSearchRef.current
                destination?.focus()
              }
            }}>
            <div className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--bg-surface)] px-2 py-1.5 text-[12.5px] text-[var(--text-secondary)] focus-within:ring-1 focus-within:ring-[var(--accent-border)]">
              <Search size={13} />
              <input ref={agentSearchRef} value={agentQuery} onChange={(e) => {
                setAgentQuery(e.target.value)
                setQuery('')
                setHighlightedModel('')
              }}
                placeholder={t('搜索智能体或厂商', 'Find agent or vendor')} aria-label={t('搜索智能体', 'Find an agent')}
                className="min-w-0 flex-1 bg-transparent outline-none" />
              {agentQuery && <button type="button" aria-label={t('清空搜索', 'Clear search')}
                onClick={() => { setAgentQuery(''); agentSearchRef.current?.focus() }}><X size={13} /></button>}
            </div>
            <div ref={agentListRef} className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain">
              {searching ? <>
                <p role="status" className="px-2 py-1 text-[11.5px] text-[var(--text-tertiary)]">
                  {matchingAgents.length ? t(`${matchingAgents.length} 个结果`, `${matchingAgents.length} ${matchingAgents.length === 1 ? 'result' : 'results'}`) : t('没有匹配的智能体', 'No matching agents')}
                </p>
                {matchingAgents.map(agentButton)}
              </> : <>
                {auto && <button type="button" aria-pressed={auto.on} onClick={() => { setOpen(false); auto.onSelect() }}
                  title={t('自动挑一个有余量的智能体', 'Picks an agent with usage left')}
                  className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[12.5px] font-medium hover:bg-[var(--bg-hover)]">
                  <Sparkles size={15} />{t('自动', 'Automatic')}
                  {auto.on && <Check size={13} className="ml-auto text-[var(--control-on)]" />}
                </button>}
                {installedAgents.length > 0 && <>
                  <p className="px-2 py-1 text-[11.5px] font-medium text-[var(--text-secondary)]">{t('已安装', 'Installed')} · {installedAgents.length}</p>
                  {installedAgents.map(agentButton)}
                </>}
                {uninstalledAgents.length > 0 && <>
                  <button type="button" aria-expanded={expanded} disabled={!installedAgents.length}
                    onClick={() => setShowMore(!expanded)}
                    className="mt-1 flex h-8 w-full items-center gap-1.5 rounded-lg px-2 text-[12px] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)]">
                    {t('更多智能体', 'More agents')} · {uninstalledAgents.length}
                    {installedAgents.length > 0 && <ChevronDown size={13} className={`ml-auto ${expanded ? 'rotate-180' : ''}`} />}
                  </button>
                  {expanded && uninstalledAgents.map(agentButton)}
                </>}
              </>}
            </div>
          </div>

          <div className={`${choosingAgent ? 'hidden' : 'flex'} min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--bg-surface)] sm:flex`}>
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3 text-[13px] text-[var(--text-primary)]">
              <button type="button" onClick={() => setChoosingAgent(true)}
                className="-ml-1 flex shrink-0 items-center gap-0.5 text-[12px] text-[var(--text-secondary)] sm:hidden">
                <ChevronLeft size={15} />{t('切换智能体', 'Agents')}
              </button>
              {previewAgent && <><AgentMark agentId={previewAgent.id} size={16} /><span className="truncate font-semibold">{previewAgent.name}</span></>}
              {onRefreshAgents && <button type="button" disabled={scanning}
                onClick={() => void scan(previewAgent?.id)}
                title={t('刷新设备上的智能体与模型', 'Refresh agents and models on this device')}
                className="hs-icon-btn ml-auto shrink-0">{scanning ? <BrandOrbitLoader size={14} /> : <RefreshCw size={13} />}</button>}
            </div>
            {!previewAgent ? (
              <div className="m-auto p-5 text-center text-[12px] text-[var(--text-secondary)]">
                {t('请尝试其他名称或厂商', 'Try another name or vendor')}
              </div>
            ) : !previewAgent.installed ? (
              <div className="flex flex-1 flex-col items-center justify-center px-6 py-4 text-center">
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-[12px]" style={{ background: 'var(--bg-subtle)' }}>
                  <AgentMark agentId={previewAgent.id} size={24} />
                </div>
                <div className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {previewAgent.desktopAppDetected
                    ? t(`已检测到 ${previewAgent.name} 桌面端`, `${previewAgent.name} desktop app detected`)
                    : t(`尚未检测到 ${previewAgent.name}`, `${previewAgent.name} not installed`)}
                </div>
                <p className="mt-1 max-w-[300px] text-[12px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                  {previewAgent.desktopAppDetected && previewAgent.supportsAutoInstall
                    ? previewAgent.id === 'antigravity'
                      ? t(
                          '桌面端未内置外部接入组件，点击即可补齐官方运行组件（agy），并自动共享桌面端登录账号，无需重新登录。',
                          'The desktop app does not bundle the ACP runtime (`agy`). Click to install it and reuse your desktop sign-in automatically.',
                        )
                      : t(
                          '当前桌面端未提供可直接复用的命令行入口，点击即可将官方运行组件装到隔离目录，并自动共享本地登录配置。',
                          'This desktop app does not expose a reusable CLI binary. Click to install the official isolated runtime and share your existing sign-in.',
                        )
                    : previewAgent.supportsAutoInstall
                      ? t(
                          '支持一键自动安装到隔离目录，并可在后台自动保持最新版本。',
                          'Install with one click into an isolated local runtime with automatic updates.',
                        )
                      : (isEn ? previewAgent.manualGuide?.en : previewAgent.manualGuide?.zh) ||
                        t('安装完成后点击上方刷新按钮即可接入。', 'After installation, click Refresh above.')}
                </p>
                {previewAgent.job && previewAgent.job.status === 'running' ? (
                  <div className="mt-4 w-full max-w-[260px] space-y-2">
                    <div className="flex items-center justify-between text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                      <span className="flex items-center gap-1.5 truncate">
                        <BrandOrbitLoader size={14} />
                        <span className="truncate">{formatAgentJobMessage(previewAgent.job, isEn)}</span>
                      </span>
                      <span className="font-mono-code shrink-0">{previewAgent.job.progress}%</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: 'var(--bg-subtle)' }}>
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{ width: `${Math.max(8, previewAgent.job.progress)}%`, background: 'var(--control-on)' }}
                      />
                    </div>
                    {onCancelAgentJob && (
                      <button
                        type="button"
                        onClick={() => onCancelAgentJob(previewAgent.id)}
                        className="hs-btn-ghost h-7 px-3 text-[11.5px]"
                        style={{ color: 'var(--danger)' }}
                      >
                        {t('取消安装', 'Cancel')}
                      </button>
                    )}
                  </div>
                ) : previewAgent.supportsAutoInstall && onInstallAgent ? (
                  <button
                    type="button"
                    onClick={() => onInstallAgent(previewAgent.id)}
                    className="hs-btn-primary mt-4 flex h-8.5 items-center gap-1.5 px-4 text-[12.5px]"
                  >
                    <Download size={13} />
                    <span>
                      {previewAgent.desktopAppDetected
                        ? t(`一键接入 ${previewAgent.name}`, `Connect ${previewAgent.name}`)
                        : t(`一键安装 ${previewAgent.name}`, `Install ${previewAgent.name}`)}
                    </span>
                  </button>
                ) : previewAgent.homepage ? (
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(previewAgent.homepage!)}
                    className="hs-btn-surface mt-4 flex h-8.5 items-center gap-1.5 px-4 text-[12.5px]"
                  >
                    <ExternalLink size={13} />
                    <span>{t('查看安装说明', 'Installation guide')}</span>
                  </button>
                ) : null}
              </div>
            ) : (
              <>
                {previewAgent && previewAgent.updateAvailable && onUpdateAgent && (
                  <div
                    className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-[11.5px]"
                    style={{ background: 'var(--fox-soft)', borderColor: 'var(--border-subtle)', color: 'var(--fox-ink)' }}
                  >
                    <span className="truncate">
                      {previewAgent.job?.status === 'running'
                        ? `${formatAgentJobMessage(previewAgent.job, isEn)} (${previewAgent.job.progress}%)`
                        : t(
                            `发现新版 v${previewAgent.latestVersion}${previewAgent.installedVersion ? `（当前 v${previewAgent.installedVersion}）` : ''}`,
                            `Update v${previewAgent.latestVersion} available`,
                          )}
                    </span>
                    {previewAgent.job?.status === 'running' ? (
                      onCancelAgentJob && (
                        <button
                          type="button"
                          onClick={() => onCancelAgentJob(previewAgent.id)}
                          className="shrink-0 font-medium underline"
                        >
                          {t('取消', 'Cancel')}
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        onClick={() => onUpdateAgent(previewAgent.id)}
                        className="shrink-0 rounded-[5px] px-2 py-0.5 text-[11px] font-semibold text-white"
                        style={{ background: 'var(--send)' }}
                      >
                        {t('立即更新', 'Update')}
                      </button>
                    )}
                  </div>
                )}
                {providerHostId && previewAgent && <ProviderSelect hostId={providerHostId} agentId={previewAgent.id} onSwitched={async () => { await onRefreshAgents?.() }} />}
                {previewAgent?.fullOnly && (
                  <div className="shrink-0 border-b px-3 py-2 text-[11.5px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--warning)' }}>
                    {t('仅支持完全访问，需手动选择。', 'Requires manually selecting Full Access. ')}
                    {previewAgent.gateway && t('使用已配置的网关工作区。', 'Uses the configured Gateway workspace. ')}
                    {previewAgent.capabilities?.mcp === 'unavailable' && t('不接入工作台 MCP。', 'No workbench MCP.')}
                  </div>
                )}
                {cliDefaultOnly && previewAgent ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-5 text-center">
                    <AgentMark agentId={previewAgent.id} size={32} />
                    <p role="status" className="max-w-[260px] text-[12.5px] leading-5 text-[var(--text-secondary)]">
                      {previewAgent.gateway ? t('模型由网关配置决定。', 'The gateway selects the model.')
                        : scanning ? t('正在读取模型…', 'Loading models…')
                        : t('沿用智能体的模型设置。登录或修改配置后，可点右上角刷新。', 'Uses the agent’s model settings. Refresh after signing in or changing the configuration.')}
                    </p>
                    <button ref={defaultButtonRef} type="button" className="hs-btn-primary inline-flex min-h-8 items-center gap-1.5 px-4 text-[12.5px]"
                      onClick={() => commitModel(previewAgent, previewAgent.models[0].id)}>
                      {t(`使用 ${previewAgent.name} 默认模型`, `Use ${previewAgent.name} default`)}
                    </button>
                  </div>
                ) : <>
                <div
                  className="flex h-[42px] shrink-0 items-center gap-2 border-b px-3"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <Search size={13.5} style={{ color: 'var(--text-tertiary)' }} />
                  <input
                    ref={searchRef}
                    value={query}
                    onChange={(e) => { setQuery(e.target.value); setHighlightedModel('') }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || !filteredModels.length || !previewAgent) return
                      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault()
                        const next = (highlightIdx + (e.key === 'ArrowDown' ? 1 : -1) + filteredModels.length) % filteredModels.length
                        setHighlightedModel(filteredModels[next].id)
                      } else if (e.key === 'Enter') {
                        e.preventDefault()
                        const target = filteredModels[Math.min(highlightIdx, filteredModels.length - 1)]
                        if (target) commitModel(previewAgent, target.id)
                      }
                    }}
                    aria-label={t('搜索模型', 'Search models')}
                    placeholder={t('搜索模型', 'Search models')}
                    className="h-full min-w-0 flex-1 bg-transparent text-[12.5px] outline-none"
                    style={{ color: 'var(--text-primary)' }}
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => { setQuery(''); setHighlightedModel('') }}
                      className="text-[11px] hover:underline"
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      {t('清空', 'Clear')}
                    </button>
                  )}
                </div>

                {/* Agent capability strip for instant comparison */}
                {previewAgent?.capabilities && (previewAgent.capabilities.steering === 'supported' ||
                  previewAgent.capabilities.resume === 'supported' || previewAgent.capabilities.reasoning === 'supported' ||
                  (previewAgent.id !== selectedAgentId && previewAgent.models.length > 1)) && (
                  <div
                    className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5 text-[10.5px]"
                    style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
                  >
                    {previewAgent.capabilities.steering === 'supported' && (
                      <span className="rounded px-1.5 py-0.5 font-medium" style={{ background: 'var(--success-soft)', color: 'var(--success)' }}>
                        {t('实时引导', 'Live steer')}
                      </span>
                    )}
                    {previewAgent.capabilities.resume === 'supported' && (
                      <span className="rounded px-1.5 py-0.5 font-medium" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                        {t('原生恢复', 'Native resume')}
                      </span>
                    )}
                    {previewAgent.capabilities.reasoning === 'supported' && (
                      <span className="rounded px-1.5 py-0.5" style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
                        {t('可调思考强度', 'Effort control')}
                      </span>
                    )}
                    {previewAgent.id !== selectedAgentId && previewAgent.models.length > 1 && (
                      <button
                        type="button"
                        onClick={() => commitModel(previewAgent, previewAgent.defaultModel || previewAgent.models[0]?.id || '')}
                        className="ml-auto rounded px-2 py-0.5 font-semibold transition hover:opacity-90"
                        style={{ background: 'var(--fox-soft)', color: 'var(--fox-ink)' }}
                      >
                        {t('用默认模型一键切换', 'Quick switch')}
                      </button>
                    )}
                  </div>
                )}

                <div ref={modelListRef} className="min-h-[76px] flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-1.5">
                  {filteredModels.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                      <Terminal size={18} className="mb-1.5 opacity-50" />
                      <span>{t('未找到匹配的模型', 'No matching models')}</span>
                    </div>
                  ) : (
                    filteredModels.map((m, idx) => {
                      const isChosen =
                        previewAgent?.id === selectedAgentId && m.id === selectedModelId
                      const isHighlighted = idx === highlightIdx
                      const parsed = splitModelLabel(m.name, m.id)
                      const mEfforts = getModelEffortInfo(previewAgent, m.id)
                      return (
                        <button
                          key={m.id}
                          data-highlighted={isHighlighted || undefined}
                          type="button"
                          onClick={() => {
                            if (!previewAgent) return
                            commitModel(previewAgent, m.id)
                          }}
                          className="flex min-h-[34px] w-full items-center justify-between gap-2 rounded-[8px] border px-2.5 py-1.5 text-left transition hover:bg-[var(--bg-hover)]"
                          style={{
                            background: isChosen
                              ? 'var(--bg-selected)'
                              : isHighlighted
                                ? 'var(--bg-card-soft)'
                                : undefined,
                            borderColor: isHighlighted && !isChosen ? 'var(--accent-border)' : 'transparent',
                          }}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="truncate text-[12.5px]"
                                style={{
                                  color: 'var(--text-primary)',
                                  fontWeight: isChosen ? 580 : 460,
                                }}
                              >
                                {parsed.primary}
                              </span>
                              {parsed.provider && (
                                <span
                                  className="shrink-0 rounded-[4px] px-1.5 py-0.2 text-[10px]"
                                  style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                                >
                                  {parsed.provider}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2">
                              {m.id !== parsed.primary && (
                                <span
                                  className="font-mono-code truncate text-[10.5px]"
                                  style={{ color: 'var(--text-tertiary)' }}
                                >
                                  {m.id}
                                </span>
                              )}
                              <span className="shrink-0 text-[10px]" style={{ color: 'var(--text-disabled)' }}>
                                {mEfforts.efforts.length > 0
                                  ? mEfforts.efforts.includes('persistent')
                                    ? t(`${mEfforts.efforts.length} 档强度 · 含持续模式`, `${mEfforts.efforts.length} levels · Persistent`)
                                    : mEfforts.efforts.length > 4
                                      ? `${formatEffortLabel(mEfforts.efforts[0], mEfforts.effortOptions, isEn)}–${formatEffortLabel(mEfforts.efforts[mEfforts.efforts.length - 1], mEfforts.effortOptions, isEn)}`
                                      : mEfforts.efforts.map((e) => formatEffortLabel(e, mEfforts.effortOptions, isEn)).join('/')
                                  : t('跟随智能体', 'Agent default')}
                              </span>
                            </div>
                          </div>

                          {isChosen && (
                            <Check size={14} className="shrink-0" style={{ color: 'var(--control-on)' }} />
                          )}
                        </button>
                      )
                    })
                  )}
                </div>

                {/* Integrated Bottom Draggable Per-Model Effort Slider */}
                {previewModelId && previewEffortInfo.efforts.length > 0 && (() => {
                  const isSameModel =
                    previewAgent?.id === selectedAgentId && previewModelId === selectedModelId
                  const sliderValue = isSameModel
                    ? selectedEffort
                    : previewEffortInfo.defaultEffort
                  return (
                    <div
                      className="shrink-0 border-t px-3 py-2"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-card-soft)' }}
                    >
                      <EffortSlider
                        compact
                        efforts={previewEffortInfo.efforts}
                        effortOptions={previewEffortInfo.effortOptions}
                        value={sliderValue}
                        defaultEffort={previewEffortInfo.defaultEffort}
                        onChange={(ef) => {
                          if (!previewAgent || !ef) return
                          const targetModel =
                            previewModelId || previewAgent.defaultModel || previewAgent.models[0]?.id || ''
                          if (previewAgent.id !== selectedAgentId || targetModel !== selectedModelId) {
                            onSelectAgentModel(previewAgent.id, targetModel, ef)
                          } else {
                            onChangeEffort(ef)
                          }
                        }}
                      />
                    </div>
                  )
                })()}
                </>}
              </>
            )}
          </div>
        </div>,
          document.body,
        )}
    </div>
  )
}
