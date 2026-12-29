import {
  AlertTriangle,
  Check,
  ChevronRight,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  Terminal,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useDesktopI18n } from '../../lib/i18n'
import type { AcpAgentInfo, McpAuthMode, McpInstanceView, McpPreview, McpScope } from '../../types'
import { McpAgentDropdown } from './mcp-controls'
import {
  buildManualMcpRawInput,
  formatMcpAgentName,
  formatMcpOwnerBadge,
  isScopeIdIncluded,
  toggleScopeId,
  validateRemoteMcpUrl,
} from './mcp-helpers'

type AddMode = 'remote' | 'manual' | 'paste'
type RemoteAuthChoice = 'oauth' | 'bearer' | 'none'

interface McpAddDialogProps {
  open: boolean
  isRemoteHost: boolean
  agents?: AcpAgentInfo[]
  initialMode?: AddMode
  initialConfig?: string
  onClose: () => void
  onPreview: (input: {
    rawInput: string
    name?: string
    description?: string
    env?: Record<string, string>
    headers?: Record<string, string>
    authMode?: McpAuthMode
    expectedTransport?: 'http' | 'stdio'
  }) => Promise<McpPreview>
  onConfirmAdd: (input: {
    rawInput: string
    name?: string
    description?: string
    env?: Record<string, string>
    headers?: Record<string, string>
    authMode?: McpAuthMode
    expectedTransport?: 'http' | 'stdio'
    agents?: McpScope
    forceNew?: boolean
    confirm?: boolean
    startOAuth?: boolean
    oauthClient?: { clientId: string; clientSecret?: string }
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

function parseHeaderLines(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const col = trimmed.indexOf(':')
    if (col > 0) {
      const k = trimmed.slice(0, col).trim()
      const v = trimmed.slice(col + 1).trim()
      if (k && v) out[k] = v
    }
  }
  return out
}

export function McpAddDialog({
  open,
  isRemoteHost,
  agents = [],
  initialMode = 'remote',
  initialConfig = '',
  onClose,
  onPreview,
  onConfirmAdd,
  onManageExisting,
}: McpAddDialogProps) {
  const { t, isEn } = useDesktopI18n()
  const [mode, setMode] = useState<AddMode>(initialConfig ? 'paste' : initialMode)
  const [rawInput, setRawInput] = useState(initialConfig)

  // Remote HTTP / OAuth state
  const [remoteUrl, setRemoteUrl] = useState('')
  const [remoteAuth, setRemoteAuth] = useState<RemoteAuthChoice>('oauth')
  const [bearerToken, setBearerToken] = useState('')
  const [extraHeadersText, setExtraHeadersText] = useState('')
  const [showCustomOAuth, setShowCustomOAuth] = useState(false)
  const [oauthClientId, setOauthClientId] = useState('')
  const [oauthClientSecret, setOauthClientSecret] = useState('')

  // Manual STDIO state
  const [manualCommand, setManualCommand] = useState('')

  // Common fields
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [envText, setEnvText] = useState('')
  const [showExtras, setShowExtras] = useState(false)
  const [agentScope, setAgentScope] = useState<McpScope>({ mode: 'all' })

  const [preview, setPreview] = useState<McpPreview | null>(null)
  const [previewKey, setPreviewKey] = useState<string>('')
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const previewSeqRef = useRef(0)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [onClose, open])

  useEffect(() => {
    if (!open) return
    setMode(initialConfig ? 'paste' : initialMode)
    setRawInput(initialConfig)
    setRemoteUrl('')
    setRemoteAuth('oauth')
    setBearerToken('')
    setExtraHeadersText('')
    setShowCustomOAuth(false)
    setOauthClientId('')
    setOauthClientSecret('')
    setManualCommand('')
    setName('')
    setDescription('')
    setEnvText('')
    setShowExtras(false)
    setAgentScope({ mode: 'all' })
    setPreview(null)
    setPreviewKey('')
    setPreviewError(null)
    setPreviewing(false)
    previewSeqRef.current++
  }, [initialConfig, initialMode, open])

  const effectiveRawInput = useMemo(() => {
    if (mode === 'remote') return buildManualMcpRawInput({ transport: 'http', commandOrUrl: remoteUrl })
    if (mode === 'manual') return buildManualMcpRawInput({ transport: 'stdio', commandOrUrl: manualCommand })
    return rawInput.trim()
  }, [manualCommand, mode, rawInput, remoteUrl])

  const expectedTransport = useMemo<'http' | 'stdio' | undefined>(() => {
    if (mode === 'remote') return 'http'
    if (mode === 'manual') return 'stdio'
    return undefined
  }, [mode])

  const remoteUrlError = useMemo(
    () => (mode === 'remote' ? validateRemoteMcpUrl(remoteUrl, isEn) : null),
    [isEn, mode, remoteUrl],
  )

  const effectiveHeaders = useMemo<Record<string, string>>(() => {
    if (mode !== 'remote' || remoteAuth !== 'bearer') return {}
    const parsed = parseHeaderLines(extraHeadersText)
    const token = bearerToken.trim()
    if (token) {
      parsed.Authorization = /^bearer\s+/i.test(token) ? token : `Bearer ${token}`
    }
    return parsed
  }, [bearerToken, extraHeadersText, mode, remoteAuth])

  const effectiveAuthMode = useMemo<McpAuthMode | undefined>(() => {
    if (mode !== 'remote') return undefined
    if (remoteAuth === 'oauth') return 'oauth'
    if (remoteAuth === 'bearer') return 'api_key'
    return 'none'
  }, [mode, remoteAuth])

  const currentRequestKey = useMemo(
    () =>
      JSON.stringify([
        mode,
        effectiveRawInput,
        name.trim(),
        description.trim(),
        mode === 'remote' ? '' : envText,
        effectiveHeaders,
        effectiveAuthMode ?? '',
      ]),
    [description, effectiveAuthMode, effectiveHeaders, effectiveRawInput, envText, mode, name],
  )

  // Debounced automatic read-only parse & duplicate check (invalidates stale preview immediately)
  useEffect(() => {
    const seq = ++previewSeqRef.current
    if (!open || !effectiveRawInput) {
      setPreview(null)
      setPreviewKey('')
      setPreviewError(null)
      setPreviewing(false)
      return
    }
    if (remoteUrlError) {
      setPreview(null)
      setPreviewKey('')
      setPreviewError(remoteUrlError)
      setPreviewing(false)
      return
    }
    setPreview(null)
    setPreviewKey('')
    setPreviewing(true)
    setPreviewError(null)
    const keyAtStart = currentRequestKey
    const timer = window.setTimeout(() => {
      void onPreview({
        rawInput: effectiveRawInput,
        name: name.trim() || undefined,
        description: description.trim() || undefined,
        env: mode === 'remote' ? undefined : parseEnvLines(envText),
        headers: Object.keys(effectiveHeaders).length > 0 ? effectiveHeaders : undefined,
        authMode: effectiveAuthMode,
        expectedTransport,
      })
        .then((res) => {
          if (previewSeqRef.current !== seq) return
          if (expectedTransport && res.parsed.transport !== expectedTransport) {
            setPreview(null)
            setPreviewKey('')
            setPreviewError(
              expectedTransport === 'http'
                ? t('远程模式仅支持 HTTP/HTTPS 地址，不能解析为本地命令', 'Remote mode requires an HTTP(S) URL and cannot run a local command')
                : t('本地命令模式仅支持 STDIO 启动命令', 'Local command mode requires a STDIO command'),
            )
            return
          }
          setPreview(res)
          setPreviewKey(keyAtStart)
          setPreviewError(null)
        })
        .catch((err) => {
          if (previewSeqRef.current !== seq) return
          setPreview(null)
          setPreviewKey('')
          setPreviewError(err instanceof Error ? err.message : String(err))
        })
        .finally(() => {
          if (previewSeqRef.current === seq) setPreviewing(false)
        })
    }, 280)

    return () => window.clearTimeout(timer)
  }, [
    currentRequestKey,
    description,
    effectiveAuthMode,
    effectiveHeaders,
    effectiveRawInput,
    envText,
    expectedTransport,
    mode,
    name,
    onPreview,
    open,
    remoteUrlError,
    t,
  ])

  const installedAgents = useMemo(() => agents.filter((a) => a.installed), [agents])
  const allAgentIds = useMemo(() => installedAgents.map((a) => a.id), [installedAgents])

  const agentDropdownLabel = useMemo(() => {
    if (agentScope.mode === 'all') return t('全部智能体', 'All agents')
    if (agentScope.mode === 'none') return t('暂不分配', 'No agents')
    const selected = installedAgents.filter((a) => isScopeIdIncluded(agentScope, a.id))
    if (selected.length === 0) return t('未选择', 'None')
    if (selected.length <= 2) return selected.map((a) => formatMcpAgentName(a.id, a.name)).join(', ')
    return t(`${selected.length} 个智能体`, `${selected.length} agents`)
  }, [agentScope, installedAgents, t])

  if (!open) return null

  const willAutoStartOAuth = mode === 'remote' && remoteAuth === 'oauth'
  const previewReady = Boolean(preview && previewKey === currentRequestKey && !previewing && !previewError && !remoteUrlError)

  const handleSubmit = async (forceNew = false) => {
    if (!effectiveRawInput || !previewReady || submitting) return
    setSubmitting(true)
    try {
      const added = await onConfirmAdd({
        rawInput: effectiveRawInput,
        name: name.trim() || undefined,
        description: description.trim() || undefined,
        env: mode === 'remote' ? undefined : parseEnvLines(envText),
        headers: Object.keys(effectiveHeaders).length > 0 ? effectiveHeaders : undefined,
        authMode: effectiveAuthMode,
        expectedTransport,
        agents: agentScope,
        forceNew,
        confirm: true,
        startOAuth: willAutoStartOAuth,
        oauthClient: oauthClientId.trim()
          ? { clientId: oauthClientId.trim(), clientSecret: oauthClientSecret.trim() || undefined }
          : undefined,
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
        className="w-full max-w-[560px] overflow-hidden rounded-[16px] border"
        style={{
          background: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-modal)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <div>
            <h4 className="text-[16px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              {t('添加自定义 MCP', 'Add Custom MCP')}
            </h4>
            <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
              {t('支持远程 OAuth / HTTP 服务、本地 STDIO 命令或直接粘贴配置', 'Connect a remote OAuth/HTTP server, local STDIO command, or paste config')}
            </p>
          </div>
          <button type="button" onClick={onClose} className="hs-icon-btn !h-7.5 !w-7.5">
            <X size={15} />
          </button>
        </div>

        <div className="space-y-4 px-5 pb-5 text-[12.5px]">
          {/* 3-Mode Segmented Control: Remote HTTP/OAuth | Local Command | Paste Config */}
          <div
            className="grid grid-cols-3 rounded-[9px] border p-0.5"
            style={{ background: 'var(--segment-track)', borderColor: 'var(--segment-track-border)' }}
          >
            {([
              { id: 'remote', label: t('远程 OAuth / HTTP', 'Remote HTTP') },
              { id: 'manual', label: t('本地命令', 'Local STDIO') },
              { id: 'paste', label: t('粘贴配置', 'Paste JSON / CLI') },
            ] as const).map((tab) => {
              const active = mode === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMode(tab.id)}
                  className="h-8 rounded-[7px] text-[12px] font-medium transition"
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

          {/* MODE 1: Remote HTTP / OAuth (Antigravity + Codex + Claude Connectors style) */}
          {mode === 'remote' && (
            <div className="space-y-3.5">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,0.85fr)]">
                <div>
                  <label className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t('服务器地址 (Streamable HTTP URL)', 'Server URL (Streamable HTTP)')}
                  </label>
                  <input
                    autoFocus
                    value={remoteUrl}
                    onChange={(e) => setRemoteUrl(e.target.value)}
                    placeholder="https://mcp.notion.com/mcp"
                    className="hs-input font-mono-code h-9 w-full px-3 text-[12px]"
                    style={{ background: 'var(--bg-canvas)' }}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t('名称（可选）', 'Name (optional)')}
                  </label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t('自动识别', 'Auto')}
                    className="hs-input h-9 w-full px-2.5 text-[12.5px]"
                  />
                </div>
              </div>

              {/* Auth Mode Picker */}
              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('认证方式', 'Authentication')}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {([
                    {
                      id: 'oauth',
                      icon: Globe,
                      title: t('自动 OAuth', 'Auto OAuth'),
                      sub: t('浏览器一键登录', 'Browser sign-in'),
                    },
                    {
                      id: 'bearer',
                      icon: KeyRound,
                      title: 'Token / Header',
                      sub: t('Bearer 密钥请求头', 'Bearer / headers'),
                    },
                    {
                      id: 'none',
                      icon: Check,
                      title: t('无需认证', 'No Auth'),
                      sub: t('公开或内网直连', 'Open endpoint'),
                    },
                  ] as const).map((opt) => {
                    const active = remoteAuth === opt.id
                    const Icon = opt.icon
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setRemoteAuth(opt.id)}
                        className="flex flex-col items-start rounded-[10px] border px-3 py-2.5 text-left transition"
                        style={{
                          background: active ? 'var(--bg-selected)' : 'var(--bg-surface)',
                          borderColor: active ? 'var(--fill-ink)' : 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          <Icon size={12.5} style={{ color: active ? 'var(--text-primary)' : 'var(--text-tertiary)' }} />
                          <span>{opt.title}</span>
                        </div>
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                          {opt.sub}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* OAuth optional custom client foldout (Antigravity / Claude Desktop pattern) */}
              {remoteAuth === 'oauth' && (
                <div className="rounded-[10px] border px-3.5 py-2.5" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-canvas)' }}>
                  <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {isRemoteHost
                      ? t('将在目标主机保存配置，并通过本机浏览器代办 OAuth 授权，令牌直接加密存储在目标主机。', 'Saves config on the target host and opens OAuth in your browser; tokens stay strictly on the target host.')
                      : t('默认使用 OAuth 2.1 自动发现与 PKCE 动态注册，添加后将直接打开系统浏览器完成官方授权。', 'Uses OAuth 2.1 discovery, PKCE & dynamic registration. Opens your browser immediately after adding.')}
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowCustomOAuth((v) => !v)}
                    className="mt-2 inline-flex items-center gap-1 text-[11.5px] font-medium transition hover:opacity-80"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    <ChevronRight
                      size={12.5}
                      className="transition-transform duration-150"
                      style={{ transform: showCustomOAuth ? 'rotate(90deg)' : undefined }}
                    />
                    <span>{t('使用自定义 OAuth Client（可选）', 'Use your own OAuth client (optional)')}</span>
                  </button>
                  {showCustomOAuth && (
                    <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        value={oauthClientId}
                        onChange={(e) => setOauthClientId(e.target.value)}
                        placeholder="Client ID"
                        className="hs-input font-mono-code h-8.5 px-2.5 text-[11.5px]"
                        style={{ background: 'var(--bg-surface)' }}
                      />
                      <input
                        type="password"
                        value={oauthClientSecret}
                        onChange={(e) => setOauthClientSecret(e.target.value)}
                        placeholder={t('Client Secret（可选）', 'Client Secret (optional)')}
                        className="hs-input font-mono-code h-8.5 px-2.5 text-[11.5px]"
                        style={{ background: 'var(--bg-surface)' }}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Bearer Token / Headers inputs */}
              {remoteAuth === 'bearer' && (
                <div className="space-y-2.5">
                  <div>
                    <label className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      {t('Bearer Token（本地 0600 存储，支持 ${ENV_VAR}）', 'Bearer Token (stored mode 0600, supports ${ENV_VAR})')}
                    </label>
                    <input
                      type="password"
                      value={bearerToken}
                      onChange={(e) => setBearerToken(e.target.value)}
                      placeholder="sk-... 或 ${MY_API_TOKEN}"
                      className="hs-input font-mono-code h-9 w-full px-3 text-[12px]"
                      style={{ background: 'var(--bg-canvas)' }}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                      {t('附加请求头（可选，每行 Header-Name: value）', 'Additional headers (optional, Header-Name: value per line)')}
                    </label>
                    <textarea
                      rows={2}
                      value={extraHeadersText}
                      onChange={(e) => setExtraHeadersText(e.target.value)}
                      placeholder="X-Workspace-Id: team_123"
                      className="hs-input font-mono-code w-full resize-none p-2.5 text-[11.5px]"
                      style={{ background: 'var(--bg-canvas)' }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* MODE 2: Local STDIO Command */}
          {mode === 'manual' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,0.85fr)]">
                <div>
                  <label className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t('启动命令与参数 (STDIO)', 'Command & Arguments (STDIO)')}
                  </label>
                  <div className="relative">
                    <Terminal
                      size={13}
                      className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
                      style={{ color: 'var(--text-tertiary)' }}
                    />
                    <input
                      autoFocus
                      value={manualCommand}
                      onChange={(e) => setManualCommand(e.target.value)}
                      placeholder="npx -y @upstash/context7-mcp"
                      className="hs-input font-mono-code h-9 w-full pr-3 pl-8 text-[12px]"
                      style={{ background: 'var(--bg-canvas)' }}
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t('服务名称（可选）', 'Name (optional)')}
                  </label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="context7"
                    className="hs-input h-9 w-full px-2.5 text-[12.5px]"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('环境变量（可选，每行 KEY=VALUE，仅存于本机 0600 文件）', 'Environment Variables (optional, KEY=VALUE per line, mode 0600)')}
                </label>
                <textarea
                  rows={3}
                  value={envText}
                  onChange={(e) => setEnvText(e.target.value)}
                  placeholder="API_TOKEN=${MY_TOKEN}"
                  className="hs-input font-mono-code w-full resize-none p-2.5 text-[11.5px]"
                  style={{ background: 'var(--bg-canvas)' }}
                />
              </div>
            </div>
          )}

          {/* MODE 3: Smart Paste Config (JSON / claude mcp add / codex mcp add) */}
          {mode === 'paste' && (
            <div className="space-y-3">
              <div>
                <label className="mb-1.5 block text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t('粘贴 JSON、claude mcp add、codex mcp add 或 URL', 'Paste JSON, claude mcp add, codex mcp add, or URL')}
                </label>
                <textarea
                  rows={4}
                  autoFocus
                  value={rawInput}
                  onChange={(e) => setRawInput(e.target.value)}
                  placeholder={`{\n  "mcpServers": {\n    "context7": { "command": "npx", "args": ["-y", "@upstash/context7-mcp"] }\n  }\n}`}
                  className="hs-input font-mono-code w-full resize-none p-3 text-[12px]"
                  style={{ background: 'var(--bg-canvas)' }}
                />
              </div>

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
          )}

          {/* Auto-detected Read-only Preview Strip */}
          {previewing && !preview && !previewError && (
            <div
              className="flex items-center gap-2 rounded-[10px] px-3.5 py-2.5 text-[12px]"
              style={{ background: 'var(--bg-card-soft)', color: 'var(--text-tertiary)' }}
            >
              <Loader2 size={13} className="animate-spin" />
              <span>{t('正在识别配置并检查本机重复项…', 'Parsing configuration & checking duplicates…')}</span>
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
                    {t(`已识别：${preview.parsed.name}`, `Detected: ${preview.parsed.name}`)}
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
                    {t('首次调用自动拉取包', 'Fetches package on first run')}
                  </span>
                )}
              </div>

              {preview.matchKind === 'none' ? (
                <p className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                  {willAutoStartOAuth
                    ? t('本机无重复配置，添加后将打开浏览器授权并共享给下方所选智能体。', 'No duplicate found. Will open OAuth login and share with selected agents.')
                    : t('本机无重复配置，添加后将自动共享给下方所选智能体。', 'No duplicate found. Will be shared with the selected agents.')}
                </p>
              ) : (
                <div
                  className="space-y-1.5 rounded-[8px] border p-2.5"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
                >
                  <div className="text-[11.5px] font-medium" style={{ color: 'var(--warning)' }}>
                    {preview.matchKind === 'exact'
                      ? t('本机已存在相同 MCP（无需重复添加，可直接管理与共享）：', 'An identical MCP already exists on this host:')
                      : t('本机已发现同类 MCP，可直接管理或创建独立实例：', 'A similar MCP already exists on this host:')}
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
                      ? t('包含尚未填写的必填环境变量，添加后可在右侧面板补填。', 'Some required environment variables are empty; you can fill them in after adding.')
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
                {t('共享给智能体', 'Share with agents')}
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
                disabled={submitting || !previewReady}
                onClick={() => void handleSubmit(true)}
                className="hs-btn-surface flex items-center gap-1.5 !h-8.5 px-3.5 text-[12.5px]"
              >
                {submitting && <Loader2 size={12.5} className="animate-spin" />}
                <span>{t('仍创建独立实例', 'Create Copy Anyway')}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting || !previewReady}
                onClick={() => void handleSubmit(preview?.matchKind === 'family')}
                className="hs-btn-primary flex items-center gap-1.5 !h-8.5 !px-4 text-[12.5px]"
              >
                {submitting ? (
                  <Loader2 size={12.5} className="animate-spin" />
                ) : willAutoStartOAuth ? (
                  <ExternalLink size={12.5} />
                ) : null}
                <span>
                  {willAutoStartOAuth
                    ? isRemoteHost
                      ? t('添加到远程并授权', 'Add & Authorize Remote')
                      : t('添加并授权登录', 'Add & Sign in')
                    : isRemoteHost
                      ? t('在远程主机添加', 'Add on Remote Host')
                      : t('确认添加', 'Add')}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
