import { ArrowLeft, Check, ChevronDown, ChevronRight, Ellipsis, Eye, EyeOff, Infinity as InfinityIcon, Link2, Loader2, Pencil, Plus, RefreshCw, Search, Settings2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import presetData from '../../lib/provider-presets.json'
import { dispatchDeepLinkPreview, openExternalUrl, rpc, type DeepLinkPreview } from '../../lib/api'
import { workspaceRpc } from '../../lib/execution'
import { useDesktopI18n } from '../../lib/i18n'
import { usageCache } from '../../lib/usage-cache'
import type { AcpAgentInfo, OAuthProviderQuota, OAuthQuotasResponse, RemotePeerSummary } from '../../types'
import { AgentMark } from '../AgentMark'
import { formatEffortLabel, getModelEffortInfo } from '../AgentModelPicker'
import { AgentAccount } from './AgentSettings'
import { Help, PageHead, Popover, Segmented } from './kit'

type ClaudeModels = { sonnet: string; opus: string; haiku: string }
type Models = string | ClaudeModels
type Protocol = 'anthropic' | 'openai'
export type ProviderSource = 'manual' | 'adopted' | 'cc-switch' | 'deeplink'
export interface Provider {
  id: string; name: string; note: string; web: string; icon: string; base: string; models: Models
  modelList?: string[]
  keyTail: string; protocol?: Protocol; keyField?: string; custom?: boolean; source?: ProviderSource
}
export interface AgentProviders {
  file: string
  current: string | null
  unsaved: string | null
  unsavedTail?: string
  unsavedBase?: string
  items: Provider[]
  error?: string
}
/** Agents whose provider can be switched. */
export const PROVIDER_AGENTS = ['claude-code', 'codex', 'kimi', 'gemini', 'qwen', 'opencode']
export interface ProvidersState { agents: Record<string, AgentProviders>; ccSwitch: boolean }
type TestResult = { base?: string; status: 'ok' | 'auth' | 'reachable' | 'error' | 'unreachable'; code?: number; ms: number; models: string[] }
type Version = { l?: string; base: string; models: Models; protocol?: Protocol; keyField?: string }
type Preset = { name: string; zh?: string; hidden?: boolean; web: string; icon: string; group: 'vendor' | 'platform' | 'local'; agents: Record<string, Version[]> }
type CloneRef = { agentId: string; id: string; sourceBase: string; label: string }
type Form = Omit<Provider, 'id' | 'keyTail'> & {
  id?: string
  key: string
  keyTail?: string
  modelList: string[]
  versions?: Version[]
  version: number
  cloneFrom?: CloneRef | null
  syncTargets?: string[]
}
type SaveMode = 'save' | 'apply' | 'connect'
type SaveExtras = {
  confirmKeyReuse?: boolean
  confirmKeyReuseOrigin?: string
  syncTargets?: string[]
}
type ReusableCardOption = {
  agentId: string
  agentName: string
  card: Provider
}
type CcSwitchPreviewItem = {
  id: string
  agentId: string
  name: string
  base: string
  keyTail: string
  models: Models
  note: string
  compatible: boolean
  imported: boolean
}
type SwitchReceipt = {
  name: string
  file: string
  at: string
  preview: string
}

const PRESETS = presetData as unknown as Preset[]
const ICONS = import.meta.glob<string>('../../assets/provider-icons/*.svg', { query: '?raw', import: 'default', eager: true })
const iconSvg = (id: string) => ICONS[`../../assets/provider-icons/${id}.svg`]

const ROLES = ['sonnet', 'opus', 'haiku'] as const
export const AGENT_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  kimi: 'Kimi Code',
  gemini: 'Gemini CLI',
  qwen: 'Qwen Code',
  opencode: 'OpenCode',
}
const QUOTA_AGENTS = new Set(['antigravity', 'claude-code', 'codex', 'kimi'])
const NON_CHAT_MODEL_RE = /(?:^|[/:_-])(?:embedding|text-embedding|tts|whisper|transcribe|transcription|moderation|dall-e|sora|realtime|audio|speech|rerank|bge-|omni-moderation)/i
const FAMILY_RE: Record<string, RegExp> = {
  codex: /^(?:.*\/)?gpt-\d/i,
  gemini: /^(?:.*\/)?gemini-\d/i,
  kimi: /^(?:.*\/)?k(?:imi-k)?\d/i,
  qwen: /^(?:.*\/)?qwen\d/i,
  'claude-code': /^(?:.*\/)?claude-/i,
}
const isMapped = (m: Models): m is ClaudeModels => typeof m === 'object'
export const providerModels = (m: Models) => (isMapped(m) ? [...new Set(ROLES.map((r) => m[r]).filter(Boolean))] : [m]).join(' · ')
const VERSION_EN: Array<[string, string]> = [['按量付费', 'Pay as you go'], ['编程订阅', 'Coding plan'], ['企业', 'Enterprise'], ['国内', 'China'], ['海外', 'Global']]
const versionEn = (label: string) => VERSION_EN.reduce((text, [zh, en]) => text.replace(zh, en), label)
const presetsFor = (agentId: string) => PRESETS.flatMap((p) => {
  if (p.hidden) return []
  const versions = p.agents[agentId === 'qwen' ? 'opencode' : agentId]
  return versions ? [{ ...p, versions }] : []
})

function hostLabel(url: string) {
  try { return new URL(url).host } catch { return url }
}

function parseHttpUrl(raw: string): URL | null {
  try {
    const u = new URL(raw.trim())
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null
  } catch {
    return null
  }
}

function normBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function adaptBaseForTarget(base: string, sourceAgentId: string, targetAgentId: string): string {
  const clean = normBaseUrl(base)
  if (!clean) return ''
  if (targetAgentId === 'claude-code') return clean.replace(/\/v1$/i, '')
  if (sourceAgentId === 'claude-code' && ['codex', 'kimi', 'qwen', 'opencode'].includes(targetAgentId)) {
    const parsed = parseHttpUrl(clean)
    if (parsed && (parsed.pathname === '' || parsed.pathname === '/')) return `${clean}/v1`
  }
  return clean
}

type UrlReusePolicy =
  | { kind: 'new' | 'new-key' | 'unchanged' | 'invalid'; blocked: boolean }
  | { kind: 'same-origin'; blocked: false; oldHost: string; nextHost: string; nextOrigin: string }
  | { kind: 'cross-origin'; blocked: boolean; confirmed: boolean; oldHost: string; nextHost: string; nextOrigin: string }
  | { kind: 'downgrade'; blocked: true; oldHost: string; nextHost: string }

function evaluateUrlReusePolicy({
  hasSavedKey,
  origBase,
  nextBase,
  keyInput,
  confirmReuse,
  confirmedOrigin,
}: {
  hasSavedKey: boolean
  origBase: string
  nextBase: string
  keyInput: string
  confirmReuse: boolean
  confirmedOrigin: string
}): UrlReusePolicy {
  if (!hasSavedKey) return { kind: 'new', blocked: false }
  if (keyInput.trim()) return { kind: 'new-key', blocked: false }
  const oldU = parseHttpUrl(origBase)
  const nextU = parseHttpUrl(nextBase)
  if (!oldU || !nextU) return { kind: 'invalid', blocked: true }
  if (normBaseUrl(origBase) === normBaseUrl(nextBase)) return { kind: 'unchanged', blocked: false }
  if (oldU.protocol === 'https:' && nextU.protocol === 'http:') {
    return { kind: 'downgrade', blocked: true, oldHost: oldU.host, nextHost: nextU.host }
  }
  if (oldU.origin === nextU.origin) {
    return { kind: 'same-origin', blocked: false, oldHost: oldU.host, nextHost: nextU.host, nextOrigin: nextU.origin }
  }
  const confirmed = Boolean(confirmReuse && confirmedOrigin === nextU.origin)
  return { kind: 'cross-origin', blocked: !confirmed, confirmed, oldHost: oldU.host, nextHost: nextU.host, nextOrigin: nextU.origin }
}

function maskKeyPreview(rawKey: string, tail?: string) {
  const clean = rawKey.trim()
  if (clean.length >= 4) return `••••${clean.slice(-4)}`
  if (tail) return `••••${tail}`
  return '••••'
}

/** Builds a safe, redacted preview of what will be written to the CLI's own config file. Never emits plaintext keys. */
export function buildRedactedPreview(agentId: string, item: { name?: string; base?: string; keyTail?: string; key?: string; models?: Models; modelList?: string[]; protocol?: Protocol; keyField?: string } | null): string {
  if (!item) {
    if (agentId === 'claude-code') return '{\n  "env": { /* 移除自定义 ANTHROPIC_*，使用官方 OAuth 登录 */ }\n}'
    if (agentId === 'codex') return '# 移除 model_provider = "custom" 与 [model_providers.custom]，清理旧第三方 model_catalog_json，恢复官方 OpenAI 登录'
    return '# 移除 hsocial 自定义通道字段，恢复智能体官方配置'
  }
  const masked = maskKeyPreview(item.key || '', item.keyTail)
  const base = (item.base || '').trim() || '<base_url>'
  if (agentId === 'claude-code') {
    const env: Record<string, string> = {
      ANTHROPIC_BASE_URL: base,
      [item.keyField || 'ANTHROPIC_AUTH_TOKEN']: masked,
    }
    const m = item.models && isMapped(item.models) ? item.models : null
    if (m?.sonnet) env.ANTHROPIC_DEFAULT_SONNET_MODEL = m.sonnet
    if (m?.opus) env.ANTHROPIC_DEFAULT_OPUS_MODEL = m.opus
    if (m?.haiku) env.ANTHROPIC_DEFAULT_HAIKU_MODEL = m.haiku
    return JSON.stringify({ env }, null, 2)
  }
  if (agentId === 'codex') {
    const model = typeof item.models === 'string' && item.models ? item.models : '<auto>'
    const extraCount = Array.isArray(item.modelList) ? item.modelList.filter((m) => m && m !== model).length : 0
    return [
      `model_provider = "custom"`,
      `model = ${JSON.stringify(model)}`,
      ...(extraCount > 0 ? [`# 工作台同时启用该通道的其余 ${extraCount} 个模型（共 ${extraCount + 1} 个可切换）`] : []),
      '',
      '[model_providers.custom]',
      `name = ${JSON.stringify(item.name || 'custom')}`,
      `base_url = ${JSON.stringify(base)}`,
      'wire_api = "responses"',
      `experimental_bearer_token = ${JSON.stringify(masked)}`,
    ].join('\n')
  }
  if (agentId === 'kimi') {
    const model = typeof item.models === 'string' && item.models ? item.models : '<auto>'
    return [
      `default_model = "hsocial/${model}"`,
      '',
      '[providers.hsocial]',
      `type = ${JSON.stringify(item.protocol || 'openai')}`,
      `base_url = ${JSON.stringify(base)}`,
      `api_key = ${JSON.stringify(masked)}`,
    ].join('\n')
  }
  if (agentId === 'gemini') {
    const model = typeof item.models === 'string' ? item.models : ''
    return [
      `GOOGLE_GEMINI_BASE_URL=${base}`,
      `GEMINI_API_KEY=${masked}`,
      ...(model ? [`GEMINI_MODEL=${model}`] : []),
    ].join('\n')
  }
  const model = typeof item.models === 'string' && item.models ? item.models : '<auto>'
  return JSON.stringify({ baseURL: base, apiKey: masked, model, ...(item.modelList?.length ? { models: item.modelList } : {}) }, null, 2)
}

function sourceLabel(p: Provider, t: (zh: string, en: string) => string) {
  if (p.source === 'deeplink') return t('一键导入', 'Deep link')
  if (p.source === 'cc-switch') return t('CC Switch 导入', 'CC Switch')
  if (p.source === 'adopted' || p.custom) return t('本机配置', 'Local config')
  return t('手动配置', 'Manual')
}

function ProviderIcon({ icon, name }: { icon: string; name: string }) {
  const svg = iconSvg(icon)
  // The markup is a file bundled with the app, never user input.
  return svg ? <span className="prov-icon" aria-hidden dangerouslySetInnerHTML={{ __html: svg }} /> : <span className="prov-icon" aria-hidden>{name.slice(0, 1).toUpperCase()}</span>
}

interface Props {
  agent: AcpAgentInfo
  /** The computer being set up: 'local' or a paired one, which needs to have granted full access. */
  hostId: string
  hostName?: string
  locked?: boolean
  error?: string
  notice?: string
  hostSelect?: ReactNode
  state: ProvidersState | null
  onState: (next: ProvidersState) => void
  onSwitched: () => void
  onReloadProviders?: () => void
  onRefreshModels?: () => Promise<void> | void
  onToast: (kind: 'success' | 'error' | 'info', title: string, detail?: string) => void
  onOpenUsage?: () => void
  /** Other devices a provider can be copied to. */
  devices?: RemotePeerSummary[]
  /** Optional content above the provider list. */
  top?: ReactNode
  /** Behaviour & model defaults rendered below the provider list. */
  bottom?: ReactNode
  closeButton: ReactNode
}

export function ProvidersPage({
  agent, hostId, hostName, locked = false, error, notice, hostSelect, state, onState, onSwitched, onReloadProviders,
  onRefreshModels, onToast, onOpenUsage, devices = [], top, bottom, closeButton,
}: Props) {
  const { t, isEn } = useDesktopI18n()
  const [view, setView] = useState<'list' | 'pick'>('list')
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState('')
  const [testMap, setTestMap] = useState<Record<string, TestResult>>({})
  const [receipt, setReceipt] = useState<SwitchReceipt | null>(null)
  const [showReceiptPreview, setShowReceiptPreview] = useState(false)
  const [ccModal, setCcModal] = useState<{ open: boolean; loading: boolean; items: CcSwitchPreviewItem[]; selected: Set<string>; error: string }>({
    open: false, loading: false, items: [], selected: new Set(), error: '',
  })
  const [linkModal, setLinkModal] = useState<{ open: boolean; raw: string; show: boolean; busy: boolean; error: string }>({
    open: false, raw: '', show: false, busy: false, error: '',
  })
  const [quota, setQuota] = useState<OAuthProviderQuota | null>(() => {
    const key = hostId === 'local' ? 'quotas' : `quotas:${hostId}`
    return usageCache.peek<OAuthQuotasResponse>(key)?.value.providers.find((p) => p.agentId === agent.id) ?? null
  })

  const mine = state?.agents[agent.id]
  const switchable = PROVIDER_AGENTS.includes(agent.id)
  const activeItem = mine?.current && mine.current !== 'official' ? mine.items.find((x) => x.id === mine.current) ?? null : null

  const reusableCards = useMemo<ReusableCardOption[]>(() => {
    if (!state?.agents) return []
    const seen = new Set<string>()
    const out: ReusableCardOption[] = []
    for (const otherId of PROVIDER_AGENTS) {
      if (otherId === agent.id) continue
      const items = state.agents[otherId]?.items ?? []
      for (const card of items) {
        if (card.custom || !card.base || !card.keyTail) continue
        const dedupeKey = `${hostLabel(card.base)}:${card.keyTail}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        out.push({ agentId: otherId, agentName: AGENT_LABELS[otherId] || otherId, card })
      }
    }
    return out.slice(0, 6)
  }, [agent.id, state])

  // Lazily load official quota snippet for supported agents without blocking page render.
  useEffect(() => {
    if (!QUOTA_AGENTS.has(agent.id) || locked) return
    let live = true
    const cacheKey = hostId === 'local' ? 'quotas' : `quotas:${hostId}`
    const cached = usageCache.peek<OAuthQuotasResponse>(cacheKey)?.value.providers.find((p) => p.agentId === agent.id) ?? null
    setQuota(cached)
    void workspaceRpc<OAuthQuotasResponse>(hostId, 'usage.quotas', { forceRefresh: false })
      .then((res) => {
        if (!live) return
        usageCache.put(cacheKey, res)
        setQuota(res.providers.find((p) => p.agentId === agent.id) ?? null)
      })
      .catch(() => {})
    return () => { live = false }
  }, [agent.id, hostId, locked, mine?.current])

  const call = useCallback(async <T extends ProvidersState>(method: string, params: Record<string, unknown> = {}, tag = method) => {
    setBusy(tag)
    try {
      const next = await workspaceRpc<T>(hostId, method, { agentId: agent.id, ...params })
      onState(next)
      return next
    } catch (err) {
      onToast('error', t('没有完成', 'Not done'), err instanceof Error ? err.message : String(err))
      return null
    } finally { setBusy('') }
  }, [agent.id, hostId, onState, onToast, t])

  const invalidateQuotaCache = useCallback(() => {
    usageCache.clear(hostId === 'local' ? 'quotas' : `quotas:${hostId}`)
  }, [hostId])

  const use = async (id: string, name: string) => {
    const next = await call('providers.use', { id }, `use:${id}`)
    if (!next) return
    invalidateQuotaCache()
    onSwitched()
    const nextMine = next.agents[agent.id]
    const nextItem = id === 'official' ? null : nextMine?.items.find((x) => x.id === id) ?? null
    setReceipt({
      name,
      file: nextMine?.file || mine?.file || '',
      at: new Date().toLocaleTimeString(),
      preview: buildRedactedPreview(agent.id, nextItem),
    })
    setShowReceiptPreview(false)
    onToast('success', t(`${hostName ? `${hostName} 的 ` : ''}${agent.name} 已切换到 ${name}`, `${agent.name}${hostName ? ` on ${hostName}` : ''} now uses ${name}`))
  }

  const quickSelectModel = async (p: Provider, modelId: string) => {
    if (locked || isMapped(p.models) || p.models === modelId) return
    const preservedList = Array.isArray(p.modelList) && p.modelList.length > 0
      ? [...new Set([modelId, ...p.modelList])]
      : undefined
    const next = await call(
      'providers.save',
      { provider: { ...p, key: '', models: modelId, ...(preservedList ? { modelList: preservedList } : {}) } },
      `model:${p.id}`,
    )
    if (!next) return
    onSwitched()
    onToast('success', t(`默认模型已切换为 ${modelId}`, `Default model set to ${modelId}`))
  }

  const copyTo = async (p: Provider, peer: RemotePeerSummary) => {
    setBusy(`use:${p.id}`)
    try {
      await rpc('providers.copyTo', { hostId: peer.hostId, agentId: agent.id, id: p.id })
      onToast('success', t(`${peer.name} 的 ${agent.name} 已接入 ${p.name}`, `${agent.name} on ${peer.name} now uses ${p.name}`))
    } catch (err) { onToast('error', t('没有复制成功', 'Not copied'), err instanceof Error ? err.message : String(err)) }
    finally { setBusy('') }
  }

  const openCcImport = async () => {
    setCcModal({ open: true, loading: true, items: [], selected: new Set(), error: '' })
    try {
      const res = await workspaceRpc<{ items: CcSwitchPreviewItem[] }>(hostId, 'providers.previewCcSwitch', {})
      const items = Array.isArray(res?.items) ? res.items : []
      const defaultSelected = new Set(items.filter((x) => x.compatible && !x.imported).map((x) => x.id))
      setCcModal({ open: true, loading: false, items, selected: defaultSelected, error: '' })
    } catch (err) {
      setCcModal({ open: true, loading: false, items: [], selected: new Set(), error: err instanceof Error ? err.message : String(err) })
    }
  }

  const confirmCcImport = async () => {
    const ids = [...ccModal.selected]
    if (!ids.length) return
    const res = await call<ProvidersState & { added: number; skipped: number; agentsAdded?: string[] }>('providers.importCcSwitch', { ids }, 'cc-import')
    if (res) {
      setCcModal((old) => ({ ...old, open: false }))
      const affected = (res.agentsAdded || []).map((id) => AGENT_LABELS[id] || id).join('、')
      onToast(
        'success',
        t(`已导入 ${res.added} 个供应商`, `Imported ${res.added} providers`),
        [affected ? t(`涉及：${affected}`, `Agents: ${affected}`) : '', res.skipped ? t(`${res.skipped} 个不兼容项已跳过`, `${res.skipped} incompatible skipped`) : ''].filter(Boolean).join(' · ') || undefined,
      )
    }
  }

  const test = async (p: Provider) => {
    setBusy(`test:${p.id}`)
    try {
      const res = await workspaceRpc<TestResult>(hostId, 'providers.test', { agentId: agent.id, provider: { id: p.id } })
      setTestMap((old) => ({ ...old, [p.id]: res }))
      reportTest(res, p.name, onToast, t)
    } catch (err) {
      onToast('error', t('检测失败', 'Check failed'), err instanceof Error ? err.message : String(err))
    } finally { setBusy('') }
  }

  const openLinkImport = () => {
    setLinkModal({ open: true, raw: '', show: false, busy: false, error: '' })
  }

  const submitLinkImport = async () => {
    const raw = linkModal.raw.trim()
    if (!raw) {
      setLinkModal((o) => ({ ...o, error: t('请粘贴 hsocial:// 或 ccswitch:// 导入链接', 'Paste an hsocial:// or ccswitch:// import link') }))
      return
    }
    setLinkModal((o) => ({ ...o, busy: true, error: '' }))
    try {
      const preview = await rpc<DeepLinkPreview>('providers.stageDeepLink', { url: raw, allowCompatSchemes: true })
      setLinkModal({ open: false, raw: '', show: false, busy: false, error: '' })
      setView('list')
      dispatchDeepLinkPreview(preview, hostId)
    } catch (err) {
      setLinkModal((o) => ({ ...o, busy: false, error: err instanceof Error ? err.message : String(err) }))
    }
  }

  const openNewForm = () => {
    setForm({
      name: '',
      note: '',
      web: '',
      icon: '',
      base: '',
      key: '',
      models: agent.id === 'claude-code' ? { sonnet: '', opus: '', haiku: '' } : '',
      modelList: [],
      version: 0,
      cloneFrom: null,
      syncTargets: [],
    })
  }

  if (form) {
    return (
      <>
        <ProviderForm
          agent={agent}
          hostId={hostId}
          hostName={hostName}
          initial={form}
          inUse={Boolean(form.id) && mine?.current === form.id}
          file={mine?.file ?? ''}
          reusableCards={reusableCards}
          closeButton={closeButton}
          onToast={onToast}
          onOpenPresets={() => { setForm(null); setView('pick') }}
          onPasteLink={openLinkImport}
          onBack={() => { setForm(null); setView('list') }}
          onSave={async (provider, mode, extras) => {
            const payload: Record<string, unknown> = {
              ...provider,
              modelList: provider.modelList.length > 0 ? provider.modelList : [],
              ...(extras?.confirmKeyReuse ? { confirmKeyReuse: true, confirmKeyReuseOrigin: extras.confirmKeyReuseOrigin } : {}),
              ...(provider.cloneFrom ? { cloneFrom: { agentId: provider.cloneFrom.agentId, id: provider.cloneFrom.id } } : {}),
            }
            delete payload.syncTargets
            const rpcMethod = mode === 'connect' ? 'providers.connect' : mode === 'apply' ? 'providers.apply' : 'providers.save'
            const next = await call<ProvidersState & { savedId?: string }>(rpcMethod, { provider: payload })
            if (!next) return
            const syncTargets = Array.isArray(extras?.syncTargets) ? extras.syncTargets : []
            const savedId = next.savedId || provider.id || next.agents[agent.id]?.items.at(-1)?.id || ''
            let syncedCount = 0
            if (syncTargets.length > 0 && savedId) {
              const synced = await call<ProvidersState & { syncedAgents?: string[] }>(
                'providers.syncAgents',
                { id: savedId, targetAgentIds: syncTargets, activate: mode !== 'save' },
                'sync-agents',
              )
              if (synced?.syncedAgents) syncedCount = synced.syncedAgents.length
            }
            setForm(null); setView('list')
            const applied = mode !== 'save' || (Boolean(form.id) && mine?.current === form.id)
            if (applied || syncedCount > 0) {
              invalidateQuotaCache()
              onSwitched()
            }
            if (applied) {
              setReceipt({
                name: provider.name || hostLabel(provider.base),
                file: next.agents[agent.id]?.file || mine?.file || '',
                at: new Date().toLocaleTimeString(),
                preview: buildRedactedPreview(agent.id, provider),
              })
              setShowReceiptPreview(false)
            }
            onToast(
              'success',
              syncedCount > 0
                ? t(`已保存，并顺手配好了 ${syncedCount + 1} 个智能体`, `Saved and synced to ${syncedCount + 1} agents`)
                : applied
                  ? t(`已启用 ${provider.name || hostLabel(provider.base)}`, `Activated ${provider.name || hostLabel(provider.base)}`)
                  : t(`已保存 ${provider.name || hostLabel(provider.base)}`, `Saved ${provider.name || hostLabel(provider.base)}`),
            )
          }}
        />
        {linkModal.open && <PasteLinkModal state={linkModal} setState={setLinkModal} onSubmit={() => void submitLinkImport()} />}
      </>
    )
  }

  if (view === 'pick') return <>
    <PresetPicker agent={agent} closeButton={closeButton} onBack={() => setView('list')} onPick={(picked) => { setView('list'); setForm(picked) }} onPasteLink={openLinkImport} />
    {linkModal.open && <PasteLinkModal state={linkModal} setState={setLinkModal} onSubmit={() => void submitLinkImport()} />}
  </>

  const edit = ({ id, ...p }: Provider, preselectSync = false) => {
    const existingList = Array.isArray(p.modelList) && p.modelList.length > 0
      ? p.modelList
      : !isMapped(p.models) && p.models
        ? [p.models]
        : isMapped(p.models)
          ? [...new Set(ROLES.map((r) => (p.models as ClaudeModels)[r]).filter(Boolean))]
          : []
    setForm({
      ...p,
      id,
      key: '',
      modelList: existingList,
      version: 0,
      cloneFrom: null,
      syncTargets: preselectSync ? PROVIDER_AGENTS.filter((x) => x !== agent.id).slice(0, 2) : [],
    })
  }

  const activeRouteName = mine?.current === 'official'
    ? t('官方账号', 'Official account')
    : activeItem
      ? activeItem.name
      : mine?.unsaved || t('未检测', 'Unknown')
  const activeModelId = agent.prefs?.modelId && agent.models.some((m) => m.id === agent.prefs?.modelId)
    ? agent.prefs.modelId
    : activeItem && !isMapped(activeItem.models) && activeItem.models
      ? activeItem.models
      : agent.defaultModel || agent.models[0]?.id || ''
  const activeEffortInfo = getModelEffortInfo(agent, activeModelId)
  const effectiveEffort = (agent.prefs?.effort && activeEffortInfo.efforts.includes(agent.prefs.effort))
    ? agent.prefs.effort
    : activeEffortInfo.defaultEffort
  const activeModelSummary = activeItem && isMapped(activeItem.models)
    ? (providerModels(activeItem.models) || activeModelId || t('默认路由', 'Default'))
    : (activeModelId || t('跟随智能体', 'Agent decides'))

  const selectableCcIds = ccModal.items.filter((x) => x.compatible && !x.imported).map((x) => x.id)

  return <>
    <PageHead icon={<AgentMark agentId={agent.id} size={20} />} title={agent.name} sub={switchable ? t('账号与 API 接口配置', 'Account & API provider') : t('账号与模型偏好', 'Account & model prefs')}
      extra={switchable ? <Help title={t('切换如何生效', 'How switching applies')}>{t(`切换会安全写入 ${mine?.file ?? '配置文件'} 的地址、密钥与默认模型，不改其他设置，终端与工作台同步生效。正在进行的回复不受影响，下一轮对话立即走新接口。`, `Switching atomically rewrites only the address, key and model in ${mine?.file ?? 'the config file'}, keeping terminal and desktop in sync.`)}</Help> : undefined}>
      {hostSelect}
      {switchable && <button type="button" className="set-btn-main" disabled={!mine || locked} onClick={openNewForm}><Plus size={15} />{t('添加 API 接口', 'Add API provider')}</button>}
      {switchable && ((!locked) || onOpenUsage) && <Menu label={t('更多操作', 'More actions')} items={[
        ...(!locked ? [{ label: t('浏览全部服务商模板…', 'Browse all presets…'), onSelect: () => setView('pick') }] : []),
        ...(!locked ? [{ label: t('粘贴导入链接…', 'Import from link…'), detail: t('兼容 hsocial:// 与 ccswitch://', 'Supports hsocial:// & ccswitch://'), onSelect: openLinkImport }] : []),
        ...(state?.ccSwitch && !locked ? [{ label: t('从 CC Switch 选择导入…', 'Import from CC Switch…'), onSelect: () => void openCcImport() }] : []),
        ...(onOpenUsage ? [{ label: t('查看用量与额度', 'Usage & quotas'), onSelect: onOpenUsage }] : []),
      ]} />}
      {closeButton}
    </PageHead>

    <div className="set-scroll"><div className="set-body-wide">
      {top}
      {error && <p role="alert" className="set-note-bad">{error}</p>}
      {notice && <p className="set-note">{notice}</p>}
      {mine?.error && <p role="alert" className="set-note-bad">{mine.error}</p>}

      {switchable && mine && (
        <div className="prov-summary" aria-label={t('当前使用状态', 'Active setup summary')}>
          <div className="prov-summary-cell">
            <div className="prov-summary-k">{t('当前使用方式', 'Active route')}</div>
            <div className="prov-summary-v flex items-center gap-1.5" title={activeRouteName}>
              <span className="inline-block size-1.5 shrink-0 rounded-full bg-[var(--success)]" />
              <span className="truncate">{activeRouteName}</span>
            </div>
          </div>
          <div className="prov-summary-cell">
            <div className="prov-summary-k">{t('默认模型', 'Default model')}</div>
            <div className="prov-summary-v flex items-baseline gap-1.5 font-mono-code text-[12.5px]" title={activeModelSummary}>
              <span className="truncate">{activeModelSummary}</span>
              {agent.models.length > 1 && (
                <span className="shrink-0 font-sans text-[11px] font-normal text-[var(--text-tertiary)]">
                  {t(`共 ${agent.models.length} 个`, `${agent.models.length} total`)}
                </span>
              )}
            </div>
          </div>
          <div className="prov-summary-cell">
            <div className="prov-summary-k">{t('思考强度', 'Effort')}</div>
            <div className="prov-summary-v flex items-center gap-1 text-[12.5px]">
              {effectiveEffort === 'persistent' && <InfinityIcon size={13} strokeWidth={2} className="shrink-0" />}
              <span className="truncate">
                {effectiveEffort
                  ? formatEffortLabel(effectiveEffort, activeEffortInfo.effortOptions, isEn)
                  : t('自动', 'Auto')}
              </span>
              {activeEffortInfo.efforts.length > 0 && (
                <span className="shrink-0 text-[11px] font-normal text-[var(--text-tertiary)]">
                  · {t(`${activeEffortInfo.efforts.length} 档`, `${activeEffortInfo.efforts.length} levels`)}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {receipt && (
        <div className="prov-receipt" role="status">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <Check size={14} className="text-[var(--success)]" />
              {t(`已生效：${receipt.name}`, `Active: ${receipt.name}`)}
            </span>
            <span className="text-[var(--text-secondary)]">
              {t(`已写入 ${receipt.file}（${receipt.at}），空闲进程已重置。`, `Wrote ${receipt.file} (${receipt.at}). Idle processes reset.`)}
            </span>
            <div className="ml-auto flex items-center gap-2.5">
              <button type="button" className="set-link inline-flex items-center gap-0.5" onClick={() => setShowReceiptPreview((v) => !v)}>
                {showReceiptPreview ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {t('配置预览', 'Preview')}
              </button>
              {onOpenUsage && <button type="button" className="set-link" onClick={onOpenUsage}>{t('查看用量 →', 'Usage →')}</button>}
              <button type="button" className="hs-icon-btn !h-6 !w-6" aria-label={t('关闭提示', 'Dismiss')} onClick={() => setReceipt(null)}><X size={13} /></button>
            </div>
          </div>
          {showReceiptPreview && <pre className="prov-code font-mono-code">{receipt.preview}</pre>}
        </div>
      )}

      {mine?.unsaved && <div className="set-note"><span className="flex-1">
        {t(`检测到当前配置「${mine.unsaved}」读取自本机外部文件`, `Detected "${mine.unsaved}" from local config outside hsocial`)}
        {mine.unsavedTail ? <span className="font-mono-code ml-1.5 text-[12px] text-[var(--text-secondary)]">Key ••••{mine.unsavedTail}</span> : null}
        {mine.unsavedBase ? <span className="font-mono-code ml-1.5 text-[12px] text-[var(--text-tertiary)]">({hostLabel(mine.unsavedBase)})</span> : null}
      </span>
        <button type="button" className="hs-btn-surface h-7.5 px-3 text-[12.5px]" disabled={Boolean(busy) || locked} onClick={() => void call('providers.adopt')}>{t('保存为卡片', 'Save as card')}</button></div>}

      {!switchable ? (
        <AgentAccount
          agent={agent}
          hostId={hostId}
          hostName={hostName}
          usesProvider={false}
          locked={locked}
          onToast={onToast}
          onChanged={() => { invalidateQuotaCache(); onReloadProviders?.(); onSwitched() }}
          onDiscoverModels={onRefreshModels}
          quota={quota}
          onOpenUsage={onOpenUsage}
        />
      ) : !mine ? (!error && <Loader2 size={18} className="mx-auto mt-16 animate-spin text-[var(--text-tertiary)]" />) : (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h3 className="text-[12.5px] font-medium text-[var(--text-secondary)]">
              {t(`账号与 API 接口（${mine.items.length + 1}）`, `Account & API providers (${mine.items.length + 1})`)}
            </h3>
            {state?.ccSwitch && !locked && (
              <button type="button" className="text-[12px] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]" onClick={() => void openCcImport()}>
                {t('从 CC Switch 导入…', 'Import from CC Switch…')}
              </button>
            )}
          </div>
          <ul className="prov-list">
            <AgentAccount
              key={`${hostId}:${agent.id}:${mine.current}`}
              agent={agent}
              hostId={hostId}
              hostName={hostName}
              usesProvider={mine.current !== 'official'}
              locked={locked}
              onToast={onToast}
              onChanged={() => { invalidateQuotaCache(); onReloadProviders?.(); onSwitched() }}
              switchable
              isOfficialActive={mine.current === 'official'}
              switching={busy === 'use:official'}
              onUseOfficial={() => void use('official', t('官方账号', 'the official account'))}
              quota={quota}
              onOpenUsage={onOpenUsage}
            />
            {mine.items.map((p, i) => (
              <ProviderCard
                key={p.id}
                provider={p}
                agentModels={mine.current === p.id ? agent.models.map((m) => m.id) : []}
                testResult={testMap[p.id]}
                icon={<ProviderIcon icon={p.icon} name={p.name} />}
                current={mine.current === p.id}
                busy={busy === `use:${p.id}` || busy === `test:${p.id}` || busy === `model:${p.id}`}
                disabled={Boolean(busy) || locked}
                onUse={() => void use(p.id, p.name)}
                onQuickSelectModel={mine.current === p.id && !locked ? (m) => void quickSelectModel(p, m) : undefined}
                onEdit={locked ? undefined : () => edit(p)}
                onShare={locked || p.custom ? undefined : () => edit(p, true)}
                menu={locked ? undefined : [
                  { label: t('测试连接并拉取模型', 'Test & fetch models'), onSelect: () => void test(p) },
                  ...(!p.custom ? [{ label: t('复制到其他智能体…', 'Copy to other agents…'), onSelect: () => edit(p, true) }] : []),
                  ...(p.custom ? [] : devices.map((d) => ({ label: t(`同步到 ${d.name}`, `Sync to ${d.name}`), detail: t('连同密钥加密发过去', 'Sent encrypted, with its key'), onSelect: () => void copyTo(p, d) }))),
                  { label: t('上移', 'Move up'), disabled: i === 0, onSelect: () => void call('providers.move', { id: p.id, delta: -1 }) },
                  { label: t('下移', 'Move down'), disabled: i === mine.items.length - 1, onSelect: () => void call('providers.move', { id: p.id, delta: 1 }) },
                  { label: t('删除', 'Delete'), danger: true, disabled: mine.current === p.id, detail: mine.current === p.id ? t('正在使用，先切到别家', 'In use. Switch away first') : undefined, onSelect: () => void call('providers.remove', { id: p.id }) },
                ]}
              />
            ))}
          </ul>
        </div>
      )}

      {bottom}
    </div></div>

    {ccModal.open && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4" role="dialog" aria-modal="true" aria-label={t('从 CC Switch 选择导入', 'Import from CC Switch')}>
        <div className="hs-sheet flex max-h-[82vh] w-full max-w-[580px] flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
            <div>
              <h3 className="text-[14.5px] font-semibold">{t('从本机 CC Switch 选择导入', 'Select providers from local CC Switch')}</h3>
              <p className="text-[12px] text-[var(--text-secondary)]">{t('仅只读复制你勾选的条目，密钥仅保留在本机 ~/.hsocial/providers。', 'Read-only copy of selected entries; keys stay encrypted/local in ~/.hsocial/providers.')}</p>
            </div>
            <button type="button" className="hs-icon-btn" onClick={() => setCcModal((o) => ({ ...o, open: false }))} aria-label={t('关闭', 'Close')}><X size={16} /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {ccModal.loading ? (
              <div className="flex justify-center py-12"><Loader2 size={18} className="animate-spin text-[var(--text-tertiary)]" /></div>
            ) : ccModal.error ? (
              <p role="alert" className="set-note-bad">{ccModal.error}</p>
            ) : !ccModal.items.length ? (
              <p className="py-10 text-center text-[13px] text-[var(--text-secondary)]">{t('CC Switch 里没有可导入的第三方供应商条目。', 'No third-party providers found in CC Switch.')}</p>
            ) : (
              <div className="space-y-2">
                {selectableCcIds.length > 0 && (
                  <div className="flex items-center justify-between pb-1 text-[12px] text-[var(--text-secondary)]">
                    <span>{t(`共发现 ${ccModal.items.length} 条，可新导入 ${selectableCcIds.length} 条`, `${ccModal.items.length} found, ${selectableCcIds.length} importable`)}</span>
                    <button type="button" className="set-link" onClick={() => setCcModal((o) => ({
                      ...o,
                      selected: o.selected.size === selectableCcIds.length ? new Set() : new Set(selectableCcIds),
                    }))}>
                      {ccModal.selected.size === selectableCcIds.length ? t('取消全选', 'Deselect all') : t('全选可导入项', 'Select all')}
                    </button>
                  </div>
                )}
                {ccModal.items.map((item) => {
                  const disabled = !item.compatible || item.imported
                  const checked = ccModal.selected.has(item.id)
                  const modelsSummary = providerModels(item.models)
                  return (
                    <label key={item.id} className={`flex items-start gap-3 rounded-[10px] border border-[var(--border-default)] px-3 py-2.5 ${disabled ? 'opacity-60' : 'cursor-pointer hover:bg-[var(--bg-hover)]'}`}>
                      <input
                        type="checkbox"
                        className="mt-1"
                        disabled={disabled}
                        checked={checked}
                        onChange={() => setCcModal((o) => {
                          const next = new Set(o.selected)
                          if (next.has(item.id)) next.delete(item.id)
                          else next.add(item.id)
                          return { ...o, selected: next }
                        })}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
                          <span className="font-medium">{item.name}</span>
                          <span className="text-[11.5px] text-[var(--text-tertiary)]">· {AGENT_LABELS[item.agentId] || item.agentId}</span>
                          {item.keyTail && <span className="font-mono-code text-[11.5px] text-[var(--text-tertiary)]">••••{item.keyTail}</span>}
                          {item.imported && <span className="prov-tag prov-tag-ok">{t('已导入', 'Imported')}</span>}
                          {!item.compatible && <span className="prov-tag">{t('需本地路由，跳过', 'Unsupported')}</span>}
                        </div>
                        <div className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                          {item.base ? hostLabel(item.base) : t('无独立地址', 'No standalone URL')}
                          {modelsSummary ? ` · ${modelsSummary}` : ''}
                        </div>
                      </div>
                    </label>
                  )
                })}
              </div>
            )}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-4 py-3">
            <button type="button" className="hs-btn-surface h-8 px-3.5 text-[12.5px]" onClick={() => setCcModal((o) => ({ ...o, open: false }))}>{t('取消', 'Cancel')}</button>
            <button type="button" className="set-btn-main" disabled={busy === 'cc-import' || ccModal.selected.size === 0} onClick={() => void confirmCcImport()}>
              {busy === 'cc-import' && <Loader2 size={13} className="animate-spin" />}
              {t(`导入已选（${ccModal.selected.size}）`, `Import selected (${ccModal.selected.size})`)}
            </button>
          </div>
        </div>
      </div>
    )}

    {linkModal.open && <PasteLinkModal state={linkModal} setState={setLinkModal} onSubmit={() => void submitLinkImport()} />}
  </>
}

function PasteLinkModal({
  state,
  setState,
  onSubmit,
}: {
  state: { open: boolean; raw: string; show: boolean; busy: boolean; error: string }
  setState: React.Dispatch<React.SetStateAction<{ open: boolean; raw: string; show: boolean; busy: boolean; error: string }>>
  onSubmit: () => void
}) {
  const { t } = useDesktopI18n()
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('从导入链接导入供应商', 'Import provider from link')}
      onClick={() => !state.busy && setState({ open: false, raw: '', show: false, busy: false, error: '' })}
    >
      <form
        className="hs-sheet w-full max-w-[520px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit()
        }}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div>
            <h3 className="text-[14.5px] font-semibold">{t('粘贴一键导入链接', 'Paste one-click import link')}</h3>
            <p className="text-[12px] text-[var(--text-secondary)]">
              {t('支持 hsocial:// 与 ccswitch:// 协议链接，解析后仍需人工核对才写入。', 'Accepts hsocial:// and ccswitch:// links. You will review all fields before saving.')}
            </p>
          </div>
          <button
            type="button"
            className="hs-icon-btn"
            disabled={state.busy}
            onClick={() => setState({ open: false, raw: '', show: false, busy: false, error: '' })}
            aria-label={t('关闭', 'Close')}
          >
            <X size={16} />
          </button>
        </div>
        <div className="space-y-3 p-4">
          <div className="relative">
            <input
              autoFocus
              type={state.show ? 'text' : 'password'}
              autoComplete="off"
              spellCheck={false}
              value={state.raw}
              disabled={state.busy}
              onChange={(e) => setState((o) => ({ ...o, raw: e.target.value, error: '' }))}
              placeholder="hsocial://v1/import?resource=provider&app=..."
              className="hs-input font-mono-code h-9.5 w-full pr-10 pl-3 text-[12.5px]"
            />
            <button
              type="button"
              className="hs-icon-btn !absolute top-1 right-1"
              onClick={() => setState((o) => ({ ...o, show: !o.show }))}
              aria-label={state.show ? t('隐藏链接', 'Hide link') : t('显示链接', 'Show link')}
            >
              {state.show ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          {state.error && <p role="alert" className="set-note-bad !mb-0">{state.error}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-4 py-3">
          <button
            type="button"
            className="hs-btn-surface h-8 px-3.5 text-[12.5px]"
            disabled={state.busy}
            onClick={() => setState({ open: false, raw: '', show: false, busy: false, error: '' })}
          >
            {t('取消', 'Cancel')}
          </button>
          <button type="submit" className="set-btn-main" disabled={state.busy || !state.raw.trim()}>
            {state.busy && <Loader2 size={13} className="animate-spin" />}
            {t('解析并核对', 'Parse & review')}
          </button>
        </div>
      </form>
    </div>
  )
}

type Item = { label: string; detail?: string; danger?: boolean; disabled?: boolean; onSelect: () => void }
function Menu({ label, items, busy }: { label: string; items: Item[]; busy?: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  return <>
    <button ref={ref} type="button" className="hs-icon-btn" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{busy ? <Loader2 size={16} className="animate-spin" /> : <Ellipsis size={16} />}</button>
    {open && <Popover anchor={ref} role="menu" onClose={() => setOpen(false)}>
      {items.map((item) => <button key={item.label} type="button" role="menuitem" disabled={item.disabled} className={`set-menu-item ${item.danger ? 'set-menu-danger' : ''}`} onClick={() => { setOpen(false); item.onSelect() }}>{item.label}{item.detail && <small>{item.detail}</small>}</button>)}
    </Popover>}
  </>
}

function ProviderCard({ provider: p, agentModels, testResult, icon, current, busy, disabled, onUse, onQuickSelectModel, onEdit, onShare, menu }: {
  provider: Provider
  agentModels: string[]
  testResult?: TestResult
  icon: ReactNode
  current: boolean
  busy: boolean
  disabled: boolean
  onUse: () => void
  onQuickSelectModel?: (modelId: string) => void
  onEdit?: () => void
  onShare?: () => void
  menu?: Item[]
}) {
  const { t } = useDesktopI18n()
  const [expanded, setExpanded] = useState(false)
  const mappedModels = isMapped(p.models) ? p.models : null
  const rolePairs = mappedModels ? ROLES.map((r) => [r[0].toUpperCase() + r.slice(1), mappedModels[r]] as const).filter(([, v]) => Boolean(v)) : []
  const primaryModel = mappedModels ? (mappedModels.sonnet || '') : (p.models as string)

  const displayModels = useMemo(() => {
    const configured = Array.isArray(p.modelList) && p.modelList.length > 0 ? p.modelList : []
    const roleValues = mappedModels ? ROLES.map((r) => mappedModels[r]).filter(Boolean) : []
    const pool = configured.length > 0
      ? [primaryModel, ...roleValues, ...configured]
      : current && agentModels.length > 0 && !mappedModels
        ? [primaryModel, ...agentModels]
        : [primaryModel, ...roleValues]
    return [...new Set(pool.filter(Boolean))]
  }, [agentModels, current, mappedModels, p.modelList, primaryModel])

  const metaParts = [
    p.note,
    p.base ? hostLabel(p.base) : p.web,
    p.keyTail ? `Key ••••${p.keyTail}` : '',
    sourceLabel(p, t),
  ].filter(Boolean)

  const testLabel = testResult
    ? testResult.status === 'ok'
      ? `${testResult.ms} ms${testResult.models.length ? ` · ${testResult.models.length} ${t('模型', 'models')}` : ''}`
      : testResult.status === 'auth'
        ? t('Key 无效', 'Invalid key')
        : testResult.status === 'reachable'
          ? `${testResult.ms} ms`
          : t('连接失败', 'Unreachable')
    : ''

  const visibleModels = expanded ? displayModels : displayModels.slice(0, 6)
  const hiddenCount = displayModels.length - visibleModels.length

  return (
    <li className={`prov-card ${current ? 'prov-card-on' : ''}`}>
      <div className="prov-card-main">
        {icon}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">{p.name}</span>
            {testLabel && (
              <span className={`text-[11.5px] tabular-nums ${testResult?.status === 'ok' ? 'text-[var(--success)]' : testResult?.status === 'reachable' ? 'text-[var(--text-secondary)]' : 'text-[var(--danger)]'}`}>
                {testLabel}
              </span>
            )}
          </div>
          <div className="prov-detail font-mono-code text-[12px]" title={p.base || metaParts.join(' · ')}>
            {metaParts.join(' · ')}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {current ? (
            <span className="prov-using"><i />{t('使用中', 'In use')}</span>
          ) : (
            <button type="button" className="hs-btn-surface h-7.5 px-3 text-[12.5px]" disabled={disabled} onClick={onUse}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : t('使用这个', 'Use')}
            </button>
          )}
          {onEdit && (
            <button type="button" className="hs-icon-btn" onClick={onEdit} title={t('修改接口与模型', 'Edit provider & models')} aria-label={t(`编辑 ${p.name}`, `Edit ${p.name}`)}>
              <Pencil size={15} />
            </button>
          )}
          {menu && <Menu label={t(`${p.name} 的更多操作`, `More actions for ${p.name}`)} items={menu} />}
        </div>
      </div>

      {(rolePairs.length > 0 || displayModels.length > 0 || onShare) && (
        <div className="prov-card-foot">
          {displayModels.length > 0 ? (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {visibleModels.map((m) => {
                const isPrimary = !mappedModels && m === primaryModel
                const roleTag = mappedModels
                  ? rolePairs.filter(([, v]) => v === m).map(([r]) => r).join('/')
                  : ''
                if (onQuickSelectModel && !mappedModels) {
                  return (
                    <button
                      key={m}
                      type="button"
                      disabled={disabled}
                      onClick={() => onQuickSelectModel(m)}
                      title={isPrimary ? t('当前默认模型', 'Current default model') : t(`点击切换默认模型为 ${m}`, `Set ${m} as default model`)}
                      className={`prov-chip font-mono-code ${isPrimary ? 'prov-chip-active' : ''}`}
                    >
                      <span className="truncate max-w-[190px]">{m}</span>
                      {isPrimary && <span className="font-sans text-[10px] text-[var(--text-tertiary)]">{t('默认', 'Default')}</span>}
                    </button>
                  )
                }
                return (
                  <span key={m} className={`prov-chip font-mono-code ${isPrimary || roleTag ? 'prov-chip-active' : ''}`}>
                    <span className="truncate max-w-[190px]">{m}</span>
                    {isPrimary && displayModels.length > 1 && <span className="font-sans text-[10px] text-[var(--text-tertiary)]">{t('默认', 'Default')}</span>}
                    {roleTag && <span className="font-sans text-[10px] text-[var(--text-tertiary)]">{roleTag}</span>}
                  </span>
                )
              })}
              {hiddenCount > 0 && (
                <button
                  type="button"
                  onClick={() => setExpanded(true)}
                  className="px-1.5 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  +{hiddenCount}
                </button>
              )}
              {expanded && displayModels.length > 6 && (
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="px-1.5 text-[11.5px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                >
                  {t('收起', 'Less')}
                </button>
              )}
            </div>
          ) : (
            <span className="flex-1 text-[11.5px] text-[var(--text-tertiary)]">{t('默认路由', 'Default model routing')}</span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-3">
            {onShare && (
              <button type="button" onClick={onShare} className="text-[12px] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]">
                {t('复制到其他智能体', 'Copy to others')}
              </button>
            )}
            {onEdit && (
              <button type="button" onClick={onEdit} className="text-[12px] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]">
                {t('管理模型', 'Models')}
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  )
}

function PresetPicker({ agent, closeButton, onBack, onPick, onPasteLink }: { agent: AcpAgentInfo; closeButton: ReactNode; onBack: () => void; onPick: (form: Form) => void; onPasteLink?: () => void }) {
  const { t } = useDesktopI18n()
  const [query, setQuery] = useState('')
  const all = useMemo(() => presetsFor(agent.id), [agent.id])
  const label = (p: Preset) => t(p.zh ?? p.name, p.name)
  const q = query.trim().toLowerCase()
  const shown = all.filter((p) => !q || `${p.name} ${p.zh ?? ''} ${p.web} ${p.icon} ${p.versions.map((v) => `${v.l ?? ''} ${v.base}`).join(' ')}`.toLowerCase().includes(q))
  const start = (p?: Preset & { versions: Version[] }) => {
    const v = p?.versions[0]
    const initialModels = v?.models ?? (agent.id === 'claude-code' ? { sonnet: '', opus: '', haiku: '' } : '')
    const initialList = !isMapped(initialModels) && initialModels ? [initialModels] : []
    onPick({
      name: p ? label(p) : '', note: '', web: p?.web ?? '', icon: p?.icon ?? '', base: v?.base ?? '', key: '',
      models: initialModels, modelList: initialList,
      protocol: v?.protocol, keyField: v?.keyField, versions: p?.versions, version: 0,
    })
  }
  const groups: Array<[Preset['group'], string]> = [['vendor', t('模型厂商', 'Model vendors')], ['platform', t('聚合平台', 'Platforms')], ['local', t('本地运行', 'Local')]]
  return <>
    <PageHead icon={<Back onClick={onBack} />} title={t(`添加 ${agent.name} 供应商`, `Add a provider for ${agent.name}`)}>{closeButton}</PageHead>
    <div className="set-scroll"><div className="set-body-wide">
      <div className="relative mb-4"><Search size={15} className="pointer-events-none absolute top-2.5 left-3 text-[var(--text-tertiary)]" />
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('搜索供应商', 'Search providers')} placeholder={t('搜索名称或网址，例如 kimi、智谱、openrouter', 'Search by name or address')} className="hs-input h-9 w-full pr-3 pl-9 text-[13.5px]" /></div>
      <div className="prov-grid">
        <button type="button" className="prov-preset" onClick={() => start()}><span className="prov-icon"><Settings2 size={17} /></span><span className="min-w-0"><b>{t('自定义供应商', 'Custom provider')}</b><small>{t('填写接口地址、Key 并拉取模型列表', 'Enter endpoint, key and load models')}</small></span></button>
        {onPasteLink && <button type="button" className="prov-preset" onClick={onPasteLink}><span className="prov-icon"><Link2 size={17} /></span><span className="min-w-0"><b>{t('粘贴导入链接', 'Import from link')}</b><small>{t('兼容 hsocial:// 与 ccswitch://', 'Supports hsocial:// & ccswitch://')}</small></span></button>}
      </div>
      {groups.map(([id, title]) => {
        const list = shown.filter((p) => p.group === id)
        return list.length > 0 && <section key={id}><h3 className="prov-group">{title}</h3><div className="prov-grid">
          {list.map((p) => <button key={p.name} type="button" className="prov-preset" onClick={() => start(p)}><ProviderIcon icon={p.icon} name={label(p)} />
            <span className="min-w-0"><b>{label(p)}</b><small>{p.web.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]}{p.versions.length > 1 && t(` · ${p.versions.length} 个线路`, ` · ${p.versions.length} variants`)}</small></span></button>)}
        </div></section>
      })}
      {!shown.length && <p className="set-row-detail mt-6 text-center">{t(`没有找到「${query}」，可以使用自定义供应商。`, `Nothing matches "${query}". Use a custom provider.`)}</p>}
    </div></div>
  </>
}

const Back = ({ onClick }: { onClick: () => void }) => {
  const { t } = useDesktopI18n()
  return <button type="button" className="hs-icon-btn -ml-2" onClick={onClick} aria-label={t('返回', 'Back')} title={t('返回', 'Back')}><ArrowLeft size={17} /></button>
}

function reportTest(res: TestResult, name: string, onToast: Props['onToast'], t: (zh: string, en: string) => string) {
  if (res.status === 'ok') onToast('success', t(`${name} 连接正常`, `${name} is reachable`), `${res.ms} ms${res.models.length ? ` · ${res.models.length} ${t('个模型', 'models')}` : ''}`)
  else if (res.status === 'auth') onToast('error', t(`${name} 不接受这个 Key`, `${name} rejected this key`), t('检查是否复制完整，或到官网重新生成。', 'Check it was copied in full, or create a new one.'))
  else if (res.status === 'reachable') onToast('info', t(`能连上 ${name}，但它没有提供模型列表`, `${name} answers but offers no model list`), t(`HTTP ${res.code}，请手动添加模型名`, `HTTP ${res.code}. Add model IDs manually.`))
  else onToast('error', t(`连不上 ${name}`, `Could not reach ${name}`), res.code ? `HTTP ${res.code}` : t('检查地址和网络代理。', 'Check the address and your proxy.'))
}

function ProviderForm({
  agent, hostId, hostName, initial, inUse, file, reusableCards, closeButton, onToast, onOpenPresets, onPasteLink, onBack, onSave,
}: {
  agent: AcpAgentInfo
  hostId: string
  hostName?: string
  initial: Form
  inUse: boolean
  file: string
  reusableCards: ReusableCardOption[]
  closeButton: ReactNode
  onToast: Props['onToast']
  onOpenPresets: () => void
  onPasteLink: () => void
  onBack: () => void
  onSave: (provider: Form, mode: SaveMode, extras?: SaveExtras) => Promise<void>
}) {
  const { t } = useDesktopI18n()
  const [f, setF] = useState<Form>(initial)
  const [showKey, setShowKey] = useState(false)
  const [busy, setBusy] = useState('')
  const [tried, setTried] = useState(false)
  const [probeResult, setProbeResult] = useState<TestResult | null>(null)
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [modelSearch, setModelSearch] = useState('')
  const [customModelDraft, setCustomModelDraft] = useState('')
  const [confirmKeyReuse, setConfirmKeyReuse] = useState(false)
  const [confirmedOrigin, setConfirmedOrigin] = useState('')
  const [syncTargets, setSyncTargets] = useState<string[]>(initial.syncTargets ?? [])
  const set = (patch: Partial<Form>) => setF((old) => ({ ...old, ...patch }))

  const mapped = isMapped(f.models)
  const primaryModel = isMapped(f.models) ? (f.models.sonnet || '') : f.models.trim()
  const hasSavedKey = Boolean((f.id && !f.custom) || f.cloneFrom)
  const keyOriginBase = f.cloneFrom ? f.cloneFrom.sourceBase : initial.base

  const urlPolicy = useMemo(
    () =>
      evaluateUrlReusePolicy({
        hasSavedKey,
        origBase: keyOriginBase,
        nextBase: f.base,
        keyInput: f.key,
        confirmReuse: confirmKeyReuse,
        confirmedOrigin,
      }),
    [confirmKeyReuse, confirmedOrigin, f.base, f.key, hasSavedKey, keyOriginBase],
  )

  const quickPresets = useMemo(() => {
    const all = presetsFor(agent.id)
    const preferredOrder = ['DeepSeek', 'OpenRouter', 'Zhipu', '智谱', 'SiliconFlow', '硅基流动', 'Ollama']
    const ranked = [...all].sort((a, b) => {
      const ia = preferredOrder.findIndex((k) => a.name.includes(k) || (a.zh ?? '').includes(k))
      const ib = preferredOrder.findIndex((k) => b.name.includes(k) || (b.zh ?? '').includes(k))
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
    })
    return ranked.slice(0, 4)
  }, [agent.id])

  const enabledModels = useMemo(() => {
    const baseList = Array.isArray(f.modelList) ? f.modelList : []
    const roleVals = isMapped(f.models) ? ROLES.map((r) => (f.models as ClaudeModels)[r]).filter(Boolean) : []
    return [...new Set([primaryModel, ...roleVals, ...baseList].filter(Boolean))]
  }, [f.modelList, f.models, primaryModel])

  const filteredFetched = useMemo(() => {
    const q = modelSearch.trim().toLowerCase()
    if (!q) return fetchedModels
    return fetchedModels.filter((m) => m.toLowerCase().includes(q))
  }, [fetchedModels, modelSearch])

  const otherSwitchableAgents = useMemo(
    () => PROVIDER_AGENTS.filter((id) => id !== agent.id),
    [agent.id],
  )

  const redactedPreview = useMemo(
    () => buildRedactedPreview(agent.id, { ...f, modelList: enabledModels }),
    [agent.id, enabledModels, f],
  )

  const applyPresetQuick = (p: Preset & { versions: Version[] }) => {
    const v = p.versions[0]
    const nextModels = v?.models ?? (agent.id === 'claude-code' ? { sonnet: '', opus: '', haiku: '' } : '')
    const nextList = !isMapped(nextModels) && nextModels ? [nextModels] : []
    setConfirmKeyReuse(false)
    setConfirmedOrigin('')
    setProbeResult(null)
    setFetchedModels([])
    setF((old) => ({
      ...old,
      name: t(p.zh ?? p.name, p.name),
      web: p.web,
      icon: p.icon,
      base: v?.base ?? '',
      models: nextModels,
      modelList: nextList,
      protocol: v?.protocol,
      keyField: v?.keyField,
      versions: p.versions,
      version: 0,
      cloneFrom: null,
      keyTail: old.id ? old.keyTail : undefined,
    }))
  }

  const applyReusableCard = (opt: ReusableCardOption) => {
    const adaptedBase = adaptBaseForTarget(opt.card.base, opt.agentId, agent.id)
    setConfirmKeyReuse(false)
    setConfirmedOrigin('')
    setProbeResult(null)
    setFetchedModels([])
    setF((old) => ({
      ...old,
      name: opt.card.name,
      note: opt.card.note || t(`复制自 ${opt.agentName}`, `Copied from ${opt.agentName}`),
      web: opt.card.web,
      icon: opt.card.icon,
      base: adaptedBase,
      key: '',
      keyTail: opt.card.keyTail,
      models: agent.id === 'claude-code' ? { sonnet: '', opus: '', haiku: '' } : '',
      modelList: [],
      versions: undefined,
      version: 0,
      cloneFrom: {
        agentId: opt.agentId,
        id: opt.card.id,
        sourceBase: opt.card.base,
        label: `${opt.card.name} (${opt.agentName})`,
      },
    }))
    onToast(
      'info',
      t(`已填入 ${opt.card.name} 的地址与已保存密钥`, `Filled ${opt.card.name} URL & saved key`),
      t('点「测试连接并自动获取模型」即可自动选好模型。', 'Click "Test & load models" to pick models automatically.'),
    )
  }

  const handleBaseChange = (nextBase: string) => {
    const nextOrigin = parseHttpUrl(nextBase)?.origin ?? ''
    if (nextOrigin !== confirmedOrigin) {
      setConfirmKeyReuse(false)
      setConfirmedOrigin('')
    }
    set({ base: nextBase })
  }

  const addCustomModels = () => {
    const parts = customModelDraft
      .split(/[\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!parts.length) return
    const nextList = [...new Set([...enabledModels, ...parts])]
    setF((old) => ({
      ...old,
      models: !isMapped(old.models) && !old.models.trim() ? parts[0] : old.models,
      modelList: nextList,
    }))
    setCustomModelDraft('')
  }

  const toggleModel = (modelId: string) => {
    setF((old) => {
      const curRoleVals = isMapped(old.models) ? ROLES.map((r) => (old.models as ClaudeModels)[r]).filter(Boolean) : []
      const curList = [...new Set([!isMapped(old.models) ? old.models.trim() : '', ...curRoleVals, ...old.modelList].filter(Boolean))]
      const exists = curList.includes(modelId)
      if (exists) {
        const nextList = curList.filter((m) => m !== modelId)
        if (isMapped(old.models)) {
          const nextMap: ClaudeModels = {
            sonnet: old.models.sonnet === modelId ? '' : old.models.sonnet,
            opus: old.models.opus === modelId ? '' : old.models.opus,
            haiku: old.models.haiku === modelId ? '' : old.models.haiku,
          }
          return { ...old, models: nextMap, modelList: nextList }
        }
        const nextPrimary = old.models.trim() === modelId ? (nextList[0] ?? '') : old.models
        return { ...old, models: nextPrimary, modelList: nextList }
      }
      const nextList = [...curList, modelId]
      const nextPrimary = !isMapped(old.models) && !old.models.trim() ? modelId : old.models
      return { ...old, models: nextPrimary, modelList: nextList }
    })
  }

  const setDefaultModel = (modelId: string) => {
    setF((old) => {
      if (isMapped(old.models)) {
        return {
          ...old,
          models: { ...old.models, sonnet: modelId },
          modelList: [...new Set([modelId, ...old.modelList].filter(Boolean))],
        }
      }
      return {
        ...old,
        models: modelId,
        modelList: [...new Set([modelId, ...old.modelList].filter(Boolean))],
      }
    })
  }

  const selectRecommended = () => {
    const chatOnly = fetchedModels.filter((id) => !NON_CHAT_MODEL_RE.test(id))
    const re = FAMILY_RE[agent.id]
    const own = re ? chatOnly.filter((id) => re.test(id)) : []
    const picked = (own.length > 0 ? own : chatOnly).slice(0, 12)
    if (!picked.length) return
    setF((old) => ({
      ...old,
      models: !isMapped(old.models) ? picked[0] : old.models,
      modelList: picked,
    }))
  }

  const selectAllFiltered = () => {
    if (!filteredFetched.length) return
    const next = filteredFetched.slice(0, 100)
    setF((old) => ({
      ...old,
      models: !isMapped(old.models) && !old.models.trim() ? next[0] : old.models,
      modelList: [...new Set([!isMapped(old.models) ? old.models.trim() : '', ...old.modelList, ...next].filter(Boolean))],
    }))
  }

  const clearModels = () => {
    setF((old) => ({
      ...old,
      models: isMapped(old.models) ? { sonnet: '', opus: '', haiku: '' } : '',
      modelList: [],
    }))
  }

  const badBase = !f.custom && !/^https?:\/\/[^\s/]+/.test(f.base.trim())
  const needExplicitKey = (!hasSavedKey && !f.custom) || urlPolicy.blocked
  const missingKey = needExplicitKey && !f.key.trim()
  const missingModel = !mapped && !primaryModel && enabledModels.length === 0

  const fetchModels = async () => {
    if (badBase || missingKey) {
      setTried(true)
      return
    }
    setBusy('models')
    try {
      const res = await workspaceRpc<TestResult>(hostId, 'providers.test', {
        agentId: agent.id,
        provider: {
          id: f.id,
          base: f.base,
          key: f.key,
          protocol: f.protocol,
          ...(confirmKeyReuse && confirmedOrigin ? { confirmKeyReuse: true, confirmKeyReuseOrigin: confirmedOrigin } : {}),
          ...(f.cloneFrom ? { cloneFrom: { agentId: f.cloneFrom.agentId, id: f.cloneFrom.id } } : {}),
        },
      })
      setProbeResult(res)
      setFetchedModels(res.models)
      if (res.base && res.base !== f.base) set({ base: res.base })
      if (res.status === 'ok' && res.models.length > 0) {
        if (enabledModels.length === 0) {
          const chatOnly = res.models.filter((id) => !NON_CHAT_MODEL_RE.test(id))
          const re = FAMILY_RE[agent.id]
          const own = re ? chatOnly.filter((id) => re.test(id)) : []
          const autoPicked = (own.length > 0 ? own : chatOnly).slice(0, 12)
          if (autoPicked.length > 0) {
            setF((old) => ({
              ...old,
              ...(res.base ? { base: res.base } : {}),
              models: isMapped(old.models) ? old.models : autoPicked[0],
              modelList: autoPicked,
            }))
          }
        }
        onToast('success', t(`已自动获取 ${res.models.length} 个可用模型`, `Loaded ${res.models.length} models`), `${res.ms} ms`)
      } else {
        reportTest(res, f.name || hostLabel(f.base) || t('API 接口', 'Provider'), onToast, t)
      }
    } catch (err) {
      onToast('error', t('获取模型失败', 'Could not load models'), err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  const submitWith = async (mode: SaveMode) => {
    setTried(true)
    const missingName = mode !== 'connect' && !f.name.trim() && !hostLabel(f.base)
    const blockModel = mode !== 'connect' && missingModel
    if (missingName || missingKey || badBase || blockModel) return
    const resolvedName = f.name.trim() || hostLabel(f.base).replace(/^(api|www)\./, '') || t('自定义接口', 'Custom provider')
    const resolvedPrimary = isMapped(f.models) ? f.models : (primaryModel || enabledModels[0] || '')
    const resolvedList = enabledModels.length > 0
      ? [...new Set([typeof resolvedPrimary === 'string' && resolvedPrimary ? resolvedPrimary : '', ...enabledModels].filter(Boolean))]
      : []
    setBusy(`save:${mode}`)
    try {
      await onSave(
        { ...f, name: resolvedName, models: resolvedPrimary, modelList: resolvedList },
        mode,
        {
          confirmKeyReuse: confirmKeyReuse && Boolean(confirmedOrigin),
          confirmKeyReuseOrigin: confirmedOrigin,
          syncTargets,
        },
      )
    } finally {
      setBusy('')
    }
  }

  const probeStatusText = probeResult
    ? probeResult.status === 'ok'
      ? t(`连接成功 · ${probeResult.ms} ms · 找到 ${probeResult.models.length} 个模型`, `Connected · ${probeResult.ms} ms · ${probeResult.models.length} models`)
      : probeResult.status === 'auth'
        ? t('API Key 不被接受，请检查是否复制完整', 'API key rejected. Check it was copied in full.')
        : probeResult.status === 'reachable'
          ? t(`地址能连通（${probeResult.ms} ms），但没提供模型列表，可在下方「高级选项」里手动填`, `Reachable (${probeResult.ms} ms), no /models endpoint — add model IDs in Advanced below.`)
          : t('连不上这个地址，请检查网址或网络代理', 'Unreachable. Check the endpoint URL and proxy.')
    : ''

  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault()
        const defaultMode: SaveMode = inUse ? 'save' : !f.id && !mapped && !primaryModel && !enabledModels.length ? 'connect' : 'apply'
        void submitWith(defaultMode)
      }}
    >
      <PageHead
        icon={<Back onClick={onBack} />}
        title={f.id ? t(`修改 ${agent.name} · ${initial.name}`, `Edit ${agent.name} · ${initial.name}`) : t(`给 ${agent.name} 添加 API 接口`, `Add API provider for ${agent.name}`)}
        sub={t('填好网址和 Key → 点测试自动选模型 → 保存即用', 'Enter URL & key → Test to load models → Save')}
      >
        {closeButton}
      </PageHead>

      <div className="set-scroll"><div className="set-body-wide">
        {/* Top Quick-Fill Bar when adding a new provider (replaces mandatory preset wall!) */}
        {!f.id && (
          <div className="prov-quick-bar">
            <span className="text-[12px] text-[var(--text-tertiary)]">{t('快速填入：', 'Quick fill:')}</span>
            {reusableCards.slice(0, 3).map((opt) => (
              <button
                key={`${opt.agentId}:${opt.card.id}`}
                type="button"
                onClick={() => applyReusableCard(opt)}
                className="prov-quick-chip"
                title={t(`直接复用 ${opt.agentName} 里已保存的地址和密钥`, `Reuse saved URL & key from ${opt.agentName}`)}
              >
                <span>{t(`复制 ${opt.card.name}`, `Copy ${opt.card.name}`)}</span>
                <span className="text-[11px] text-[var(--text-tertiary)]">· {opt.agentName}</span>
              </button>
            ))}
            {quickPresets.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => applyPresetQuick(p)}
                className="prov-quick-chip"
              >
                {t(p.zh ?? p.name, p.name)}
              </button>
            ))}
            <div className="ml-auto flex items-center gap-2">
              <button type="button" onClick={onOpenPresets} className="text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                {t('全部模板…', 'All presets…')}
              </button>
              <span className="text-[var(--border-strong)]">·</span>
              <button type="button" onClick={onPasteLink} className="inline-flex items-center gap-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <Link2 size={12} />
                <span>{t('粘贴导入链接…', 'Import link…')}</span>
              </button>
            </div>
          </div>
        )}

        {/* Step 1: URL + Smart Key Reuse + Credentials */}
        <section className="prov-section">
          <div className="prov-section-head">
            <div>
              <div className="prov-section-title">{t('第一步：填写接口地址和 API Key', 'Step 1: Endpoint URL & API key')}</div>
              <div className="prov-section-sub">
                {hostName
                  ? t(`密钥加密发送，仅保存在「${hostName}」的受保护目录。`, `Key is encrypted in transit and stored only on ${hostName}.`)
                  : t('密钥只保存在本机受保护目录（0600 权限），绝不上传或展示明文。', 'Stored only on this device (0600 permissions) and never sent back to the UI.')}
              </div>
            </div>
            {f.web && (
              <button type="button" className="set-link" onClick={() => void openExternalUrl(f.web)}>
                {t('去官网拿 Key →', 'Get API key →')}
              </button>
            )}
          </div>

          {f.versions && f.versions.length > 1 && (
            <label className="set-field">
              <span>{t('线路 / 套餐版本', 'Endpoint variant')}</span>
              <select
                value={f.version}
                className="hs-input h-9 w-full px-2.5 text-[13px]"
                onChange={(e) => {
                  const idx = Number(e.target.value)
                  const v = f.versions![idx]
                  const nextList = !isMapped(v.models) && v.models ? [v.models] : []
                  set({ version: idx, base: v.base, models: v.models, modelList: nextList, protocol: v.protocol, keyField: v.keyField })
                }}
              >
                {f.versions.map((v, i) => <option key={v.l ?? i} value={i}>{t(v.l ?? '', versionEn(v.l ?? ''))}</option>)}
              </select>
            </label>
          )}

          <div className="set-field">
            <span><label htmlFor="provider-base">{t('接口地址', 'Endpoint URL')}</label></span>
            <input
              id="provider-base"
              value={f.base}
              onChange={(e) => handleBaseChange(e.target.value)}
              placeholder="https://api.example.com/v1"
              aria-invalid={Boolean(tried && badBase)}
              className="hs-input font-mono-code h-9 w-full px-3 text-[13px]"
            />
            {tried && badBase && <em role="alert">{t('接口地址要以 http:// 或 https:// 开头', 'Must start with http:// or https://')}</em>}

            {/* Layered URL-change key reuse guidance */}
            {urlPolicy.kind === 'same-origin' && (
              <div className="prov-url-box">
                <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-[var(--text-primary)]">
                  <span>{t('同一个网站微调路径 · 继续用原来的密钥', 'Same host path tweak · keeping saved key')}</span>
                  <span className="text-[11.5px] text-[var(--success)]">{t('不用重填 Key', 'No re-entry needed')}</span>
                </div>
                <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                  {t(`新地址仍属于 ${urlPolicy.nextHost}，会自动沿用已保存的密钥${f.keyTail ? `（尾号 ${f.keyTail}）` : ''}。`, `Still on ${urlPolicy.nextHost}; your saved key continues to work automatically.`)}
                </p>
              </div>
            )}

            {urlPolicy.kind === 'cross-origin' && (
              <div className="prov-url-box">
                <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-[var(--text-primary)]">
                  <span>{t(`你换了一个新域名（${urlPolicy.oldHost} → ${urlPolicy.nextHost}）`, `Host changed (${urlPolicy.oldHost} → ${urlPolicy.nextHost})`)}</span>
                  <span className={`text-[11.5px] ${urlPolicy.confirmed ? 'text-[var(--success)]' : 'text-[var(--warning)]'}`}>
                    {urlPolicy.confirmed ? t('已确认复用旧密钥', 'Reuse confirmed') : t('请确认或填新 Key', 'Confirm or enter new key')}
                  </span>
                </div>
                <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                  {t('如果这是同一家服务商的新地址/备用域名，勾选下方确认即可接着用旧密钥；如果换了另一家，直接在下面贴新的 API Key。', 'If this is a mirror/new domain for the same provider, confirm below to reuse your saved key; otherwise paste the new API key.')}
                </p>
                <label className="mt-2 flex cursor-pointer items-start gap-2 border-t border-[var(--border-subtle)] pt-2 text-[12.5px] text-[var(--text-primary)] select-none">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-3.5 shrink-0"
                    checked={urlPolicy.confirmed}
                    onChange={(e) => {
                      setConfirmKeyReuse(e.target.checked)
                      setConfirmedOrigin(e.target.checked ? urlPolicy.nextOrigin : '')
                    }}
                  />
                  <span>
                    {t(
                      `这是同一家服务商的新地址，继续用原来的密钥${f.keyTail ? `（尾号 ${f.keyTail}）` : ''}发往 ${urlPolicy.nextHost}`,
                      `Same provider — keep using my saved key${f.keyTail ? ` (ends in ${f.keyTail})` : ''} with ${urlPolicy.nextHost}`,
                    )}
                  </span>
                </label>
              </div>
            )}

            {urlPolicy.kind === 'downgrade' && (
              <div className="prov-url-box">
                <div className="font-medium text-[var(--danger)]">
                  {t('不安全的 http:// 链接不能自动沿用旧密钥', 'Cannot reuse saved key on plaintext http://')}
                </div>
                <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                  {t('从 https 降级为明文 http 会让密钥裸奔传输，为了安全请手动在下方重新输入 API Key。', 'Downgrading from https to http would send your saved key in plaintext. Enter the API key manually below if intended.')}
                </p>
              </div>
            )}
          </div>

          <div className="set-field">
            <span><label htmlFor="provider-key">API Key</label></span>
            <div className="relative">
              <input
                id="provider-key"
                type={showKey ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={f.key}
                onChange={(e) => set({ key: e.target.value })}
                aria-invalid={Boolean(tried && missingKey)}
                placeholder={
                  hasSavedKey && f.keyTail
                    ? t(`已保存（尾号 ${f.keyTail}），不换密钥这里留空就行`, `Saved (ends in ${f.keyTail}). Leave blank to keep`)
                    : 'sk-...'
                }
                className="hs-input font-mono-code h-9 w-full pr-10 pl-3 text-[13px]"
              />
              <button type="button" className="hs-icon-btn !absolute top-1 right-1" onClick={() => setShowKey(!showKey)} aria-label={showKey ? t('隐藏 Key', 'Hide key') : t('显示 Key', 'Show key')}>
                {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
            {tried && missingKey && (
              <em role="alert">
                {urlPolicy.kind === 'downgrade'
                  ? t('使用 http:// 时请手动重新填写 API Key', 'Enter the API key manually when switching to http://')
                  : urlPolicy.kind === 'cross-origin'
                    ? t('请勾选上方确认继续用旧密钥，或填写新的 API Key', 'Confirm key reuse above or enter a new API key')
                    : t('请填写 API Key', 'Enter an API key')}
              </em>
            )}
          </div>

          <div className="grid gap-x-4 sm:grid-cols-2">
            <label className="set-field !mb-3">
              <span>{t('起个名字（可选）', 'Name (optional)')}</span>
              <input
                value={f.name}
                onChange={(e) => set({ name: e.target.value })}
                placeholder={t('留空会自动用网址命名', 'Defaults to hostname')}
                className="hs-input h-9 w-full px-3 text-[13px]"
              />
            </label>
            <label className="set-field !mb-3">
              <span>{t('备注（可选）', 'Note (optional)')}</span>
              <input
                value={f.note}
                onChange={(e) => set({ note: e.target.value })}
                placeholder={t('例如：主力套餐 / 备用', 'Optional note')}
                className="hs-input h-9 w-full px-3 text-[13px]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              className="hs-btn-primary inline-flex h-8 items-center gap-1.5 px-3 text-[12.5px]"
              disabled={Boolean(busy)}
              onClick={() => void fetchModels()}
            >
              {busy === 'models' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span>{fetchedModels.length ? t('重新获取模型列表', 'Reload models') : t('测试连接并自动获取模型', 'Test & load models')}</span>
            </button>
            {probeStatusText && (
              <span className={`text-[12px] ${probeResult?.status === 'ok' ? 'text-[var(--success)]' : probeResult?.status === 'reachable' ? 'text-[var(--text-secondary)]' : 'text-[var(--danger)]'}`}>
                {probeStatusText}
              </span>
            )}
          </div>
        </section>

        {/* Step 2: Unified Multi-Model Picker for ALL 6 switchable agents (including Claude Code!) */}
        <section className="prov-section">
          <div className="prov-section-head">
            <div>
              <div className="prov-section-title">{t('第二步：选择要用的模型', 'Step 2: Choose models')}</div>
              <div className="prov-section-sub">
                {t('测试连接后会自动勾好常用模型；点一下已选模型标签就能设为默认模型。', 'Testing automatically selects recommended models. Click any enabled chip to make it the default.')}
              </div>
            </div>
            <span className="text-[12px] tabular-nums text-[var(--text-tertiary)]">
              {t(`已选 ${enabledModels.length} 个`, `${enabledModels.length} selected`)}
            </span>
          </div>

          <div className="space-y-3">
            {/* Enabled model chips */}
            {enabledModels.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {enabledModels.map((m) => {
                  const isPrimary = m === primaryModel
                  return (
                    <div key={m} className={`prov-chip font-mono-code !pr-1 ${isPrimary ? 'prov-chip-active' : ''}`}>
                      <button
                        type="button"
                        onClick={() => setDefaultModel(m)}
                        title={isPrimary ? t('当前默认模型', 'Current default model') : t('点击设为默认模型', 'Click to set as default')}
                        className="flex items-center gap-1.5 text-left"
                      >
                        <span className="max-w-[240px] truncate">{m}</span>
                        {isPrimary && <span className="font-sans text-[10px] text-[var(--text-tertiary)]">{mapped ? 'Sonnet' : t('默认', 'Default')}</span>}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleModel(m)}
                        aria-label={t(`移除 ${m}`, `Remove ${m}`)}
                        className="ml-0.5 grid size-4 place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="text-[12px] text-[var(--text-tertiary)]">
                {t('还没选模型——点上面的「测试连接并自动获取模型」会自动帮你选好，也可以展开下方「高级选项」手动填写。', 'No models chosen yet — click "Test & load models" above or open Advanced below to enter manually.')}
              </p>
            )}

            {tried && missingModel && (
              <p role="alert" className="text-[12px] text-[var(--danger)]">
                {t('请先点「测试连接并自动获取模型」，或在下方「高级选项」里填写至少一个模型名', 'Click "Test & load models" above or enter a model ID in Advanced below')}
              </p>
            )}

            {/* Fetched searchable catalog checklist */}
            {fetchedModels.length > 0 && (
              <div className="prov-catalog-box">
                <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-2.5 py-2">
                  <div className="relative min-w-[160px] flex-1">
                    <Search size={13} className="pointer-events-none absolute top-2 left-2.5 text-[var(--text-tertiary)]" />
                    <input
                      value={modelSearch}
                      onChange={(e) => setModelSearch(e.target.value)}
                      placeholder={t(`搜索 ${fetchedModels.length} 个可用模型…`, `Filter ${fetchedModels.length} models…`)}
                      aria-label={t('筛选模型', 'Filter models')}
                      className="hs-input h-7.5 w-full pr-2 pl-7.5 text-[12px]"
                    />
                  </div>
                  <div className="flex items-center gap-2 text-[11.5px]">
                    <button type="button" onClick={selectRecommended} className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                      {t('只选推荐', 'Recommended')}
                    </button>
                    <span className="text-[var(--border-strong)]">·</span>
                    <button type="button" onClick={selectAllFiltered} className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                      {t('全选当前', 'Select shown')}
                    </button>
                    {enabledModels.length > 0 && (
                      <>
                        <span className="text-[var(--border-strong)]">·</span>
                        <button type="button" onClick={clearModels} className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">
                          {t('清空', 'Clear')}
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <div className="prov-catalog-list">
                  {filteredFetched.length === 0 ? (
                    <div className="col-span-full py-5 text-center text-[12px] text-[var(--text-tertiary)]">
                      {t('没有搜到这个模型', 'No matching models')}
                    </div>
                  ) : (
                    filteredFetched.map((m) => {
                      const checked = enabledModels.includes(m)
                      return (
                        <button
                          key={m}
                          type="button"
                          onClick={() => toggleModel(m)}
                          aria-pressed={checked}
                          className={`prov-catalog-item font-mono-code ${checked ? 'prov-catalog-item-on' : ''}`}
                        >
                          <span className={`grid size-4 shrink-0 place-items-center rounded-[4px] border ${checked ? 'border-[var(--text-primary)] bg-[var(--text-primary)] text-[var(--on-fill)]' : 'border-[var(--border-strong)] bg-[var(--bg-card)]'}`}>
                            {checked && <Check size={11} strokeWidth={2.6} />}
                          </span>
                          <span className="truncate" title={m}>{m}</span>
                        </button>
                      )
                    })
                  )}
                </div>
              </div>
            )}

            {/* Collapsed Advanced Options (beginner-friendly progressive disclosure) */}
            <details className="prov-adv-box" open={Boolean(tried && missingModel) || (probeResult?.status === 'reachable' && enabledModels.length === 0)}>
              <summary>{t('高级选项：手动填模型名 / 别名映射 / 配置文件预览', 'Advanced: manual model IDs, aliases & config preview')}</summary>

              <div className="space-y-3 pt-1">
                {!mapped && (
                  <label className="set-field !mb-0">
                    <span className="!text-[12px] text-[var(--text-secondary)]">{t('默认模型 ID（写入 CLI 配置）', 'Default model ID (written to CLI config)')}</span>
                    <input
                      value={f.models as string}
                      aria-label={t('默认模型', 'Default model')}
                      onChange={(e) => set({ models: e.target.value })}
                      placeholder={t('例如 gpt-6.3-astra（通常测试后自动填好）', 'e.g. gpt-6.3-astra')}
                      className="hs-input font-mono-code h-8.5 w-full px-2.5 text-[12.5px]"
                    />
                  </label>
                )}

                <div className="flex gap-2">
                  <input
                    value={customModelDraft}
                    onChange={(e) => setCustomModelDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        addCustomModels()
                      }
                    }}
                    placeholder={t('手动补充模型 ID（逗号分隔批量添加，回车确认）', 'Add model ID(s), comma-separated, press Enter')}
                    aria-label={t('手动添加模型 ID', 'Add custom model ID')}
                    className="hs-input font-mono-code h-8.5 min-w-0 flex-1 px-2.5 text-[12.5px]"
                  />
                  <button
                    type="button"
                    disabled={!customModelDraft.trim()}
                    onClick={addCustomModels}
                    className="hs-btn-surface inline-flex h-8.5 shrink-0 items-center gap-1 px-3 text-[12px] disabled:opacity-45"
                  >
                    <Plus size={13} />
                    <span>{t('添加', 'Add')}</span>
                  </button>
                </div>

                {mapped && (
                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                    <div className="text-[11.5px] text-[var(--text-tertiary)]">
                      {t('Claude Code 别名映射（可选，留空沿用默认；支持 100 万上下文可加 [1m]）：', 'Optional Claude Code role aliases (leave blank for defaults; append [1m] for 1M context):')}
                    </div>
                    {ROLES.map((role) => {
                      const map = f.models as ClaudeModels
                      const roleLabel = role[0].toUpperCase() + role.slice(1)
                      return (
                        <div key={role} className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2 text-[12.5px]">
                          <span className="font-medium text-[var(--text-secondary)]">{roleLabel}</span>
                          <div className="flex min-w-0 gap-2">
                            <input
                              value={map[role]}
                              aria-label={roleLabel}
                              onChange={(e) => set({ models: { ...map, [role]: e.target.value } })}
                              placeholder={t(`留空使用默认 ${roleLabel}`, `Default ${roleLabel}`)}
                              className="hs-input font-mono-code h-8 min-w-0 flex-1 px-2.5 text-[12px]"
                            />
                            {fetchedModels.length > 0 && (
                              <select
                                aria-label={t(`从列表选择 ${roleLabel} 模型`, `Pick ${roleLabel} from fetched models`)}
                                value=""
                                onChange={(e) => { if (e.target.value) set({ models: { ...map, [role]: e.target.value } }) }}
                                className="hs-input h-8 max-w-[160px] px-2 text-[12px]"
                              >
                                <option value="">{t('从接口选…', 'Pick…')}</option>
                                {fetchedModels.map((m) => <option key={m} value={m}>{m}</option>)}
                              </select>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {agent.id === 'kimi' && (
                  <div className="border-t border-[var(--border-subtle)] pt-2.5">
                    <div className="mb-1.5 text-[11.5px] text-[var(--text-tertiary)]">{t('Kimi Code 接口格式：', 'Kimi Code API format:')}</div>
                    <Segmented<Protocol>
                      label={t('接口协议', 'API format')}
                      value={f.protocol ?? 'openai'}
                      onChange={(protocol) => set({ protocol })}
                      options={[['openai', 'OpenAI Chat'], ['anthropic', 'Anthropic']]}
                    />
                  </div>
                )}

                {file && (
                  <div className="border-t border-[var(--border-subtle)] pt-2.5">
                    <div className="text-[11.5px] text-[var(--text-tertiary)]">
                      {t(`将写入 ${file}（密钥已脱敏）：`, `Will write to ${file} (key redacted):`)}
                    </div>
                    <pre className="prov-code font-mono-code !bg-[var(--bg-card)]">{redactedPreview}</pre>
                  </div>
                )}
              </div>
            </details>
          </div>
        </section>

        {/* Step 3: Optional One-Click Cross-Agent Sync */}
        {!f.custom && (
          <section className="prov-section !mb-0">
            <div className="prov-section-head !mb-2.5">
              <div>
                <div className="prov-section-title">{t('顺手也给其他智能体用这套接口（可选）', 'Also copy to other agents (optional)')}</div>
                <div className="prov-section-sub">
                  {t('如果这套 Key 同时支持多个智能体，勾选后自动帮你一并配好，不用重复填。', 'Share this endpoint and key safely inside the local bridge so you do not have to re-enter it.')}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {otherSwitchableAgents.map((targetId) => {
                const checked = syncTargets.includes(targetId)
                return (
                  <label
                    key={targetId}
                    className={`prov-sync-pill ${checked ? 'prov-sync-pill-on' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setSyncTargets((prev) =>
                          e.target.checked
                            ? [...new Set([...prev, targetId])]
                            : prev.filter((id) => id !== targetId),
                        )
                      }}
                    />
                    <span>{AGENT_LABELS[targetId] || targetId}</span>
                  </label>
                )
              })}
            </div>
          </section>
        )}
      </div></div>

      <footer className="set-foot items-center">
        <span className="mr-auto truncate text-[12px] text-[var(--text-tertiary)]">
          {inUse
            ? t('正在使用这个接口，保存后立即生效。', 'Currently active. Saving applies immediately.')
            : t('保存后立即可用，随时可以切回官方账号。', 'Ready right away. You can switch back to official anytime.')}
        </span>
        <button type="button" className="hs-btn-surface h-8 px-3.5 text-[13px]" disabled={Boolean(busy)} onClick={onBack}>
          {t('取消', 'Cancel')}
        </button>
        {!inUse && (
          <button
            type="button"
            className="hs-btn-surface inline-flex h-8 items-center gap-1.5 px-3.5 text-[13px]"
            disabled={Boolean(busy)}
            onClick={() => void submitWith('save')}
          >
            {busy === 'save:save' && <Loader2 size={13} className="animate-spin" />}
            {t('先存着，暂不切换', 'Save only')}
          </button>
        )}
        <button
          type="button"
          className="set-btn-main"
          disabled={Boolean(busy)}
          onClick={() => {
            const mode: SaveMode = inUse ? 'save' : !f.id && !mapped && !primaryModel && !enabledModels.length ? 'connect' : 'apply'
            void submitWith(mode)
          }}
        >
          {(busy === 'save:apply' || busy === 'save:connect' || (inUse && busy === 'save:save')) && <Loader2 size={14} className="animate-spin" />}
          {syncTargets.length > 0
            ? t(`保存并同步给 ${syncTargets.length + 1} 个智能体`, `Save & sync (${syncTargets.length + 1})`)
            : inUse
              ? t('保存修改', 'Save changes')
              : t('保存并立即使用', 'Save & activate')}
        </button>
      </footer>
    </form>
  )
}
