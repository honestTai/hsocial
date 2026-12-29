import { AlertTriangle, Check, ChevronRight, Loader2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useDesktopI18n } from '../../lib/i18n'
import type { AcpAgentInfo, McpInstanceView, McpPreview, McpScope } from '../../types'
import { McpAgentDropdown } from './mcp-controls'
import { buildManualMcpRawInput, formatMcpAgentName, formatMcpOwnerBadge, isScopeIdIncluded, toggleScopeId } from './mcp-helpers'

type AddMode = 'paste' | 'manual'

interface McpAddDialogProps {
  open: boolean
  isRemoteHost: boolean
  agents?: AcpAgentInfo[]
  initialConfig?: string
  onClose: () => void
  onPreview: (input: {
    rawInput: string
    name?: string
    description?: string
    env?: Record<string, string>
  }) => Promise<McpPreview>
  onConfirmAdd: (input: {
    rawInput: string
    name?: string
    description?: string
    env?: Record<string, string>
    agents?: McpScope
    forceNew?: boolean
    confirm?: boolean
  }) => Promise<McpInstanceView | null>
  onManageExisting: (instanceId: string) => void
}

function parseEnvLines(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim()
      const v = trimmed.slice(eq + 1).trim()
      if (k) out[k] = v
    }
  }
  return out
}

export function McpAddDialog({
  open,
  isRemoteHost,
  agents = [],
  initialConfig = '',
  onClose,
  onPreview,
  onConfirmAdd,
  onManageExisting,
}: McpAddDialogProps) {
  const { t, isEn } = useDesktopI18n()
  const [mode, setMode] = useState<AddMode>('paste')
  const [rawInput, setRawInput] = useState(initialConfig)
  const [manualTransport, setManualTransport] = useState<'stdio' | 'http'>('stdio')
  const [manualTarget, setManualTarget] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [envText, setEnvText] = useState('')
  const [showExtras, setShowExtras] = useState(false)
  const [agentScope, setAgentScope] = useState<McpScope>({ mode: 'all' })

  const [preview, setPreview] = useState<McpPreview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const previewSeqRef = useRef(0)

  useEffect(() => {
    if (!open) return
    setMode('paste')
    setRawInput(initialConfig)
    setManualTransport('stdio')
    setManualTarget('')
    setName('')
    setDescription('')
    setEnvText('')
    setShowExtras(false)
    setAgentScope({ mode: 'all' })
    setPreview(null)
    setPreviewError(null)
    setPreviewing(false)
    previewSeqRef.current++
  }, [initialConfig, open])

  const effectiveRawInput = useMemo(() => {
    if (mode === 'paste') return rawInput.trim()
    return buildManualMcpRawInput({ transport: manualTransport, commandOrUrl: manualTarget })
  }, [manualTarget, manualTransport, mode, rawInput])

  // Debounced automatic read-only parse & duplicate check (no extra "Preview" button click required)
  useEffect(() => {
    if (!open) return
    if (!effectiveRawInput) {
      setPreview(null)
      setPreviewError(null)
      setPreviewing(false)
      return
    }
    const seq = ++previewSeqRef.current
    setPreviewing(true)
    setPreviewError(null)
    const timer = window.setTimeout(() => {
      void onPreview({
        rawInput: effectiveRawInput,
        name: name.trim() || undefined,
        description: description.trim() || undefined,
        env: parseEnvLines(envText),
      })
        .then((res) => {
          if (previewSeqRef.current !== seq) return
          setPreview(res)
          setPreviewError(null)
        })
        .catch((err) => {
          if (previewSeqRef.current !== seq) return
          setPreview(null)
          setPreviewError(err instanceof Error ? err.message : String(err))
        })
        .finally(() => {
          if (previewSeqRef.current === seq) setPreviewing(false)
        })
    }, 360)

    return () => window.clearTimeout(timer)
  }, [description, effectiveRawInput, envText, name, onPreview, open])

  const installedAgents = useMemo(() => agents.filter((a) => a.installed), [agents])
  const allAgentIds = useMemo(() => installedAgents.map((a) => a.id), [installedAgents])

  const agentDropdownLabel = useMemo(() => {
    if (agentScope.mode === 'all') return t('全部智能体', 'All agents')
    if (agentScope.mode === 'none') return t('禁止全部智能体', 'No agents')
    const selected = installedAgents.filter((a) => isScopeIdIncluded(agentScope, a.id))
    if (selected.length === 0) return t('未选择', 'None')
    if (selected.length <= 2) return selected.map((a) => formatMcpAgentName(a.id, a.name)).join(', ')
    return t(`${selected.length} 个智能体`, `${selected.length} agents`)
  }, [agentScope, installedAgents, t])

  if (!open) return null

  const handleSubmit = async (forceNew = false) => {
    if (!effectiveRawInput || submitting) return
    setSubmitting(true)
    try {
      const added = await onConfirmAdd({
        rawInput: effectiveRawInput,
        name: name.trim() || undefined,
        description: description.trim() || undefined,
        env: parseEnvLines(envText),
        agents: agentScope,
        forceNew,
        confirm: true,
      })
      if (added) onClose()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--scrim)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('添加自定义 MCP', 'Add Custom MCP')}
        className="w-full max-w-[540px] overflow-hidden rounded-[16px] border"
        style={{
          background: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-modal)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <h4 className="text-[16px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {t('添加自定义 MCP', 'Add Custom MCP')}
          </h4>
          <button type="button" onClick={onClose} className="hs-icon-btn !h-7.5 !w-7.5">
            <X size={15} />
          </button>
        </div>

        <div className="space-y-4 px-5 pb-5 text-[12.5px]">
          {/* Dual-mode Segmented Control: Paste Config | Manual Form */}
          <div
            className="grid grid-cols-2 rounded-[9px] border p-0.5"
            style={{ background: 'var(--segment-track)', borderColor: 'var(--segment-track-border)' }}
          >
            {([
              { id: 'paste', label: t('粘贴配置', 'Paste Config') },
              { id: 'manual', label: t('手动填写', 'Manual Form') },
            ] as const).map((tab) => {
              const active = mode === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMode(tab.id)}
                  className="h-8 rounded-[7px] text-[12.5px] font-medium transition"
                  style={{
                    background: active ? 'var(--segment-thumb)' : 'transparent',
                    color: active ? 'var(--segment-text-active)' : 'var(--segment-text)',
                    boxShadow: active ? 'var(--segment-thumb-shadow)' : undefined,
                  }}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>

          {mode === 'paste' ? (
            <div className="space-y-3">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t('粘贴 URL、JSON 或启动命令', 'Paste URL, JSON, or command')}
                </label>
                <textarea
                  rows={3}
                  autoFocus
                  value={rawInput}
                  onChange={(e) => setRawInput(e.target.value)}
                  placeholder="npx -y @upstash/context7-mcp"
                  className="hs-input font-mono-code w-full resize-none p-3 text-[12px]"
                  style={{ background: 'var(--bg-canvas)' }}
                />
              </div>

              {/* Optional Name / Description / Env foldout to keep Paste view razor-clean */}
              <div>
                <button
                  type="button"
                  onClick={() => setShowExtras((v) => !v)}
                  className="flex items-center gap-1 text-[12px] font-medium transition hover:opacity-80"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  <ChevronRight
                    size={13}
                    className="transition-transform duration-150"
                    style={{ transform: showExtras ? 'rotate(90deg)' : undefined }}
                  />
                  <span>{t('自定义名称与环境变量（可选）', 'Name & environment variables (optional)')}</span>
                </button>

                {showExtras && (
                  <div className="mt-2.5 space-y-2.5">
                    <div className="grid grid-cols-2 gap-2.5">
                      <input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={t('显示名称（自动推导）', 'Display name (auto)')}
                        className="hs-input h-8.5 px-2.5 text-[12px]"
                      />
                      <input
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder={t('备注说明', 'Short description')}
                        className="hs-input h-8.5 px-2.5 text-[12px]"
                      />
                    </div>
                    <textarea
                      rows={2}
                      value={envText}
                      onChange={(e) => setEnvText(e.target.value)}
                      placeholder={t('每行一个环境变量，如 API_KEY=${MY_KEY}', 'KEY=VALUE per line (stored locally 0600)')}
                      className="hs-input font-mono-code w-full resize-none p-2.5 text-[11.5px]"
                      style={{ background: 'var(--bg-canvas)' }}
                    />
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t('服务名称', 'Server Name')}
                  </label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="context7"
                    className="hs-input h-8.5 w-full px-2.5 text-[12.5px]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t('连接方式', 'Transport')}
                  </label>
                  <div
                    className="grid h-8.5 grid-cols-2 rounded-[8px] border p-0.5"
                    style={{ background: 'var(--segment-track)', borderColor: 'var(--segment-track-border)' }}
                  >
                    {([
                      { id: 'stdio', label: 'STDIO' },
                      { id: 'http', label: 'HTTP' },
                    ] as const).map((tr) => {
                      const active = manualTransport === tr.id
                      return (
                        <button
                          key={tr.id}
                          type="button"
                          onClick={() => setManualTransport(tr.id)}
                          className="rounded-[6px] text-[12px] font-medium transition"
                          style={{
                            background: active ? 'var(--segment-thumb)' : 'transparent',
                            color: active ? 'var(--segment-text-active)' : 'var(--segment-text)',
                            boxShadow: active ? 'var(--segment-thumb-shadow)' : undefined,
                          }}
                        >
                          {tr.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {manualTransport === 'stdio' ? t('启动命令', 'Command & Arguments') : t('服务器地址 (URL)', 'Server URL')}
                </label>
                <input
                  value={manualTarget}
                  onChange={(e) => setManualTarget(e.target.value)}
                  placeholder={
                    manualTransport === 'stdio'
                      ? 'npx -y @upstash/context7-mcp'
                      : 'https://docs.mcp.cloudflare.com/mcp'
                  }
                  className="hs-input font-mono-code h-9 w-full px-3 text-[12px]"
                  style={{ background: 'var(--bg-canvas)' }}
                />
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('环境变量（可选，每行 KEY=VALUE）', 'Environment Variables (optional, KEY=VALUE per line)')}
                </label>
                <textarea
                  rows={2}
                  value={envText}
                  onChange={(e) => setEnvText(e.target.value)}
                  placeholder="API_TOKEN=${MY_TOKEN}"
                  className="hs-input font-mono-code w-full resize-none p-2.5 text-[11.5px]"
                  style={{ background: 'var(--bg-canvas)' }}
                />
              </div>
            </div>
          )}

          {/* Auto-detected Read-only Preview Strip */}
          {previewing && !preview && !previewError && (
            <div
              className="flex items-center gap-2 rounded-[10px] px-3.5 py-2.5 text-[12px]"
              style={{ background: 'var(--bg-card-soft)', color: 'var(--text-tertiary)' }}
            >
              <Loader2 size={13} className="animate-spin" />
              <span>{t('正在自动识别配置并检查重复…', 'Detecting server config & checking duplicates…')}</span>
            </div>
          )}

          {previewError && (
            <div
              className="rounded-[10px] border px-3.5 py-2.5 text-[12px]"
              style={{
                borderColor: 'var(--danger-border)',
                background: 'var(--danger-tint)',
                color: 'var(--danger)',
              }}
            >
              {previewError}
            </div>
          )}

          {preview && (
            <div
              className="space-y-2 rounded-[10px] px-3.5 py-3"
              style={{ background: 'var(--bg-card-soft)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Check size={14} className="shrink-0" style={{ color: 'var(--success)' }} />
                  <span className="truncate text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {t(`已自动识别：${preview.parsed.name}`, `Detected: ${preview.parsed.name}`)}
                  </span>
                  <span
                    className="font-mono-code shrink-0 rounded px-1.5 py-0.2 text-[10px] uppercase"
                    style={{ background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                  >
                    {preview.parsed.transport}
                  </span>
                </div>
                {preview.requiresInstall && (
                  <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    {t('首次调用将自动拉取包', 'Fetches package on first run')}
                  </span>
                )}
              </div>

              {preview.matchKind === 'none' ? (
                <p className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                  {t('本机暂无重复配置，添加后自动共享给选定智能体', 'No duplicate found. Will be available to the selected agents.')}
                </p>
              ) : (
                <div
                  className="space-y-1.5 rounded-[8px] border p-2.5"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
                >
                  <div className="text-[11.5px] font-medium" style={{ color: 'var(--warning)' }}>
                    {preview.matchKind === 'exact'
                      ? t('本机已存在相同的 MCP，可直接管理无需重复添加：', 'An identical MCP already exists on this host:')
                      : t('本机已发现同类 MCP，可直接管理或创建独立副本：', 'A similar MCP already exists on this host:')}
                  </div>
                  {preview.existingInstances.slice(0, 3).map((inst) => {
                    const ob = formatMcpOwnerBadge(inst.owner, isEn)
                    return (
                      <div key={inst.id} className="flex items-center justify-between gap-2 text-[12px]">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                            {inst.name}
                          </span>
                          <span
                            className="rounded px-1.5 py-0.2 text-[10px]"
                            style={{ background: ob.bg, color: ob.fg }}
                          >
                            {ob.label}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            onClose()
                            onManageExisting(inst.id)
                          }}
                          className="shrink-0 text-[11.5px] font-medium underline"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {t('直接去管理', 'Manage')}
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}

              {preview.warnings.length > 0 && (
                <div className="flex items-start gap-1.5 text-[11.5px]" style={{ color: 'var(--warning)' }}>
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                  <span>
                    {preview.warnings.includes('missing_dependency')
                      ? t('本地路径不存在。', 'Local executable or script path was not found. ')
                      : ''}
                    {preview.warnings.includes('needs_config')
                      ? t('包含尚未填写的必填环境变量，添加后可在详情页补填。', 'Some required environment variables are empty; you can fill them in after adding.')
                      : ''}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Allowed Agents 1-line Tray */}
          {installedAgents.length > 0 && (
            <div
              className="flex items-center justify-between gap-3 rounded-[10px] border px-3.5 py-2"
              style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}
            >
              <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                {t('可用智能体', 'Allowed agents')}
              </span>
              <McpAgentDropdown
                label={agentDropdownLabel}
                isAll={agentScope.mode === 'all'}
                isNone={agentScope.mode === 'none'}
                options={installedAgents.map((a) => ({
                  id: a.id,
                  name: a.name,
                  selected: isScopeIdIncluded(agentScope, a.id),
                }))}
                onSelectAll={() => setAgentScope({ mode: 'all' })}
                onToggleAgent={(agentId) => setAgentScope((prev) => toggleScopeId(prev, allAgentIds, agentId))}
              />
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="hs-btn-ghost !h-8.5 !px-3.5 text-[12.5px]">
              {t('取消', 'Cancel')}
            </button>

            {preview?.matchKind === 'exact' ? (
              <button
                type="button"
                disabled={submitting || !effectiveRawInput}
                onClick={() => void handleSubmit(true)}
                className="hs-btn-surface flex items-center gap-1.5 !h-8.5 px-3.5 text-[12.5px]"
              >
                {submitting && <Loader2 size={12.5} className="animate-spin" />}
                <span>{t('仍创建独立实例', 'Create Copy Anyway')}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting || !effectiveRawInput || Boolean(previewError)}
                onClick={() => void handleSubmit(preview?.matchKind === 'family')}
                className="hs-btn-primary flex items-center gap-1.5 !h-8.5 !px-4 text-[12.5px]"
              >
                {submitting && <Loader2 size={12.5} className="animate-spin" />}
                <span>{isRemoteHost ? t('在远程主机添加', 'Add on Remote Host') : t('确认添加', 'Add')}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
