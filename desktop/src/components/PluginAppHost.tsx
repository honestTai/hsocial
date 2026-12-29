import { AlertCircle, Blocks, Loader2, RefreshCw, Store } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BridgeError, rpc, subscribeEvents } from '../lib/api'
import { useDesktopI18n } from '../lib/i18n'
import {
  WORKSPACE_APP_HOST_UI_METHODS,
  WORKSPACE_APP_IFRAME_SANDBOX,
  WORKSPACE_APP_UI_METHOD_PERMISSION,
  collectHostThemeTokens,
  hasWorkspaceAppPermission,
  parsePluginRpcMessage,
  resolveEffectiveTheme,
} from '../lib/workspace-apps'
import type {
  ThemeMode,
  WorkspaceAppDescriptor,
  WorkspaceAppUiLaunch,
} from '../types'
import type { ConfirmRequest } from './ConfirmModal'

export interface PluginAppHostProps {
  app: WorkspaceAppDescriptor | null
  hostPlatform?: string
  themeMode: ThemeMode
  onSetBadge: (pluginId: string, count: number | null) => void
  onOpenAccounts: (platformId?: string | null) => void
  onOpenSchedules: (jobId?: string | null) => void
  onLaunchAgentSession: (opts: {
    prompt: string
    agentId?: string
  }) => Promise<{ sessionId?: string } | void>
  onOpenMarketplace: () => void
  onRequestConfirm: (req: ConfirmRequest) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

function stripSensitiveConfirmDetail(detail: unknown): unknown {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return detail
  const copy = { ...(detail as Record<string, unknown>) }
  delete copy.confirmToken
  return Object.keys(copy).length > 0 ? copy : undefined
}

function summarizeConfirmAction(method: string, params: Record<string, unknown>, isEn: boolean): string {
  if (method === 'platforms.invoke') {
    const platform = typeof params.platform === 'string' ? params.platform : '?'
    const resource = typeof params.resource === 'string' ? params.resource : ''
    const action = typeof params.action === 'string' ? params.action : ''
    return isEn
      ? `Invoke write action ${platform} ${resource} ${action}`.trim()
      : `执行平台写操作：${platform} ${resource} ${action}`.trim()
  }
  return isEn ? `Execute ${method}` : `执行操作：${method}`
}

export function PluginAppHost({
  app,
  hostPlatform,
  themeMode,
  onSetBadge,
  onOpenAccounts,
  onOpenSchedules,
  onLaunchAgentSession,
  onOpenMarketplace,
  onRequestConfirm,
  onToast,
}: PluginAppHostProps) {
  const { t, isEn, lang } = useDesktopI18n()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [launch, setLaunch] = useState<WorkspaceAppUiLaunch | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)

  const appRef = useRef(app)
  appRef.current = app

  // Monotonic document generation: incremented whenever the active plugin, version,
  // launch URL or reloadNonce changes (and on unmount) so stale async RPC replies
  // or delayed confirmations from a previous document can never target a new iframe.
  const docGenRef = useRef(0)

  const envRef = useRef({ hostPlatform, themeMode, lang, isEn })
  envRef.current = { hostPlatform, themeMode, lang, isEn }

  const callbacksRef = useRef({
    onSetBadge,
    onOpenAccounts,
    onOpenSchedules,
    onLaunchAgentSession,
    onRequestConfirm,
    onToast,
  })
  callbacksRef.current = {
    onSetBadge,
    onOpenAccounts,
    onOpenSchedules,
    onLaunchAgentSession,
    onRequestConfirm,
    onToast,
  }

  /**
   * Sandboxed iframe intentionally omits `allow-same-origin`, so its origin is opaque ("null").
   * Targeting the exact `iframeRef.current.contentWindow` reference with `'*'` is required by
   * the HTML postMessage spec for opaque-origin sandboxed frames; inbound checks strictly
   * verify `event.source === iframeRef.current?.contentWindow`.
   */
  const postToIframe = useCallback((payload: Record<string, unknown>) => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    try {
      win.postMessage({ jsonrpc: '2.0', ...payload }, '*')
    } catch {}
  }, [])

  const pushTheme = useCallback(() => {
    const env = envRef.current
    const { theme, tokens } = collectHostThemeTokens(env.themeMode)
    postToIframe({
      method: 'host:theme',
      params: {
        ready: true,
        theme,
        lang: env.lang === 'en' ? 'en' : 'zh-CN',
        hostPlatform: env.hostPlatform || 'darwin',
        tokens,
      },
    })
  }, [postToIframe])

  const handleIframeLoad = useCallback(() => {
    const cur = appRef.current
    pushTheme()
    if (cur) {
      postToIframe({
        method: 'host:ready',
        params: { pluginId: cur.id, version: cur.version },
      })
    }
  }, [postToIframe, pushTheme])

  // Fetch loopback ephemeral UI URL for the active plugin (do not depend on `t` to avoid refetching on lang switch)
  useEffect(() => {
    docGenRef.current += 1
    if (!app || !app.enabled || !app.ui?.entry) {
      setLaunch(null)
      setError(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    void rpc<WorkspaceAppUiLaunch>('workspaceApps.getUiUrl', { pluginId: app.id })
      .then((res) => {
        if (cancelled) return
        if (!res?.url) throw new Error(envRef.current.isEn ? 'Plugin did not return a valid UI URL' : '插件未提供有效 UI 地址')
        docGenRef.current += 1
        setLaunch(res)
      })
      .catch((err) => {
        if (cancelled) return
        setLaunch(null)
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      docGenRef.current += 1
    }
  }, [app?.id, app?.enabled, app?.version, app?.ui?.entry, reloadNonce])

  // Sync theme / language changes into the sandboxed iframe
  useEffect(() => {
    if (!launch) return
    pushTheme()
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const obs = new MutationObserver(() => pushTheme())
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    return () => obs.disconnect()
  }, [launch, pushTheme, themeMode, lang, hostPlatform])

  // Forward relevant host Bridge push events to the plugin iframe
  useEffect(() => {
    if (!launch) return
    return subscribeEvents(
      (ev) => {
        const ch = (ev as { channel?: string }).channel
        if (ch === 'workspaceApps:changed' || ch === 'marketplace:updated' || ch === 'catalog:updated') {
          postToIframe({ method: 'host:platformsChanged', params: { source: ch } })
        } else if (ch === 'schedules:updated') {
          postToIframe({ method: 'host:schedulesChanged', params: { source: ch } })
        } else if (ch === 'dashboard:updated') {
          postToIframe({ method: 'host:datasetUpdated', params: { source: ch } })
        }
      },
      () => {},
    )
  }, [launch, postToIframe])

  // Register inbound postMessage handler synchronously in useLayoutEffect on mount so early
  // loopback iframe requests sent before first paint can NEVER race ahead of the host listener.
  useLayoutEffect(() => {
    const replyResult = (id: string | number | null, result: unknown) => {
      if (id === null) return
      postToIframe({ id, result })
    }

    const replyError = (id: string | number | null, code: string, message: string, detail?: unknown) => {
      if (id === null) return
      postToIframe({ id, error: { code, message, ...(detail !== undefined ? { detail } : {}) } })
    }

    const onMessage = (event: MessageEvent) => {
      const iframeWin = iframeRef.current?.contentWindow
      if (!iframeWin || event.source !== iframeWin) return

      const currentApp = appRef.current
      if (!currentApp || !currentApp.enabled) return

      const req = parsePluginRpcMessage(event.data)
      if (!req) return

      const callGen = docGenRef.current
      const isCurrentDoc = () => docGenRef.current === callGen && iframeRef.current?.contentWindow === iframeWin

      const safeReplyResult = (replyId: string | number | null, result: unknown) => {
        if (!isCurrentDoc()) return
        replyResult(replyId, result)
      }

      const safeReplyError = (replyId: string | number | null, code: string, message: string, detail?: unknown) => {
        if (!isCurrentDoc()) return
        replyError(replyId, code, message, stripSensitiveConfirmDetail(detail))
      }

      const { id, method, params } = req
      const cbs = callbacksRef.current

      if (WORKSPACE_APP_HOST_UI_METHODS.has(method)) {
        const requiredPerm = WORKSPACE_APP_UI_METHOD_PERMISSION[method] ?? null
        if (requiredPerm && !hasWorkspaceAppPermission(currentApp, requiredPerm)) {
          safeReplyError(id, 'PERMISSION_DENIED', `Plugin "${currentApp.id}" lacks permission "${requiredPerm}"`)
          return
        }

        if (method === 'ui.setBadge') {
          const raw = 'value' in params ? params.value : params.count
          if (raw === null || raw === undefined) {
            cbs.onSetBadge(currentApp.id, null)
          } else {
            const parsed = Number(raw)
            const num = Number.isFinite(parsed) ? Math.max(0, Math.min(999, Math.floor(parsed))) : 0
            cbs.onSetBadge(currentApp.id, num > 0 ? num : null)
          }
          safeReplyResult(id, { ok: true })
          return
        }

        if (method === 'ui.toast') {
          const type = params.type === 'success' || params.type === 'error' ? params.type : 'info'
          const title = typeof params.title === 'string' && params.title.trim() ? params.title.trim().slice(0, 140) : currentApp.name
          const detail = typeof params.detail === 'string' && params.detail.trim() ? params.detail.trim().slice(0, 280) : undefined
          cbs.onToast(type, title, detail)
          safeReplyResult(id, { ok: true })
          return
        }

        if (method === 'platforms.capture') {
          const rawPlatform = params.platformId ?? params.platform
          const platformId = typeof rawPlatform === 'string' && rawPlatform.trim() ? rawPlatform.trim() : null
          cbs.onOpenAccounts(platformId)
          safeReplyResult(id, { ok: true })
          return
        }

        if (method === 'schedules.openInHost') {
          const rawJob = params.jobId ?? params.id
          const jobId = typeof rawJob === 'string' && rawJob.trim() ? rawJob.trim() : null
          cbs.onOpenSchedules(jobId)
          safeReplyResult(id, { ok: true })
          return
        }

        if (method === 'agents.launchSession') {
          const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : ''
          if (!prompt) {
            safeReplyError(id, 'INVALID_PARAMS', 'prompt is required')
            return
          }
          const agentId = typeof params.agentId === 'string' && params.agentId.trim() ? params.agentId.trim() : undefined
          // P0-03: Never allow sandboxed plugins to escalate permissionMode or auto-send without user review.
          void cbs
            .onLaunchAgentSession({ prompt, agentId })
            .then((res) => safeReplyResult(id, { ok: true, ...(res || {}) }))
            .catch((err) =>
              safeReplyError(id, 'AGENT_LAUNCH_FAILED', err instanceof Error ? err.message : String(err)),
            )
          return
        }
      }

      // P0-02: Always strip untrusted client-supplied approval fields on the initial call.
      const { confirm: _ignoredConfirm, confirmToken: _ignoredToken, ...cleanParams } = params

      // Forward all backend Host SDK calls through Bridge workspaceApps.call
      void (async () => {
        try {
          const result = await rpc<unknown>('workspaceApps.call', {
            pluginId: currentApp.id,
            method,
            params: cleanParams,
          })
          if (!isCurrentDoc()) return
          if (method === 'plugin.getRuntime' && result && typeof result === 'object' && !Array.isArray(result)) {
            const curEnv = envRef.current
            safeReplyResult(id, {
              ...(result as Record<string, unknown>),
              theme: resolveEffectiveTheme(curEnv.themeMode),
              lang: curEnv.lang === 'en' ? 'en' : 'zh-CN',
              hostPlatform: curEnv.hostPlatform || 'darwin',
            })
            return
          }
          safeReplyResult(id, result)
        } catch (err) {
          if (!isCurrentDoc()) return
          if (err instanceof BridgeError && err.code === 'CONFIRM_REQUIRED') {
            const curIsEn = envRef.current.isEn
            const pluginDisplay = curIsEn ? currentApp.enName || currentApp.name : currentApp.name
            const errDetail = err.detail as { summary?: unknown; confirmToken?: unknown } | undefined
            const confirmToken = typeof errDetail?.confirmToken === 'string' ? errDetail.confirmToken : ''
            const summary = summarizeConfirmAction(method, cleanParams, curIsEn)
            const detailText = typeof errDetail?.summary === 'string' ? errDetail.summary : err.message
            cbs.onRequestConfirm({
              title: curIsEn ? `Approve "${pluginDisplay}" write action` : `确认插件「${pluginDisplay}」的写入操作`,
              description: summary,
              detail: detailText && detailText !== summary ? detailText : undefined,
              confirmLabel: curIsEn ? 'Approve & Execute' : '确认并执行',
              danger: true,
              onConfirm: async () => {
                if (!isCurrentDoc()) {
                  throw new Error(curIsEn ? 'Plugin view reloaded; action cancelled' : '插件页面已刷新，请重新发起操作')
                }
                try {
                  const confirmedResult = await rpc<unknown>('workspaceApps.call', {
                    pluginId: currentApp.id,
                    method,
                    params: { ...cleanParams, confirm: true, ...(confirmToken ? { confirmToken } : {}) },
                  })
                  safeReplyResult(id, confirmedResult)
                } catch (retryErr) {
                  const code = retryErr instanceof BridgeError ? retryErr.code : 'RPC_ERROR'
                  const message = retryErr instanceof Error ? retryErr.message : String(retryErr)
                  safeReplyError(id, code, message, retryErr instanceof BridgeError ? retryErr.detail : undefined)
                  throw retryErr
                }
              },
              onCancel: () => {
                safeReplyError(id, 'USER_CANCELLED', curIsEn ? 'User cancelled write action' : '用户取消了写入操作')
              },
            })
            return
          }
          const code = err instanceof BridgeError ? err.code : 'RPC_ERROR'
          const message = err instanceof Error ? err.message : String(err)
          safeReplyError(id, code, message, err instanceof BridgeError ? err.detail : undefined)
        }
      })()
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [postToIframe])

  if (!app || !app.enabled) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center" style={{ background: 'var(--bg-canvas)' }}>
        <div
          className="flex h-12 w-12 items-center justify-center rounded-[14px]"
          style={{ background: 'var(--fox-soft)', color: 'var(--fox)' }}
        >
          <Blocks size={22} />
        </div>
        <h2 className="mt-4 text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>
          {t('暂未选择已启用的工作台插件', 'No active workspace plugin selected')}
        </h2>
        <p className="mt-1.5 max-w-[380px] text-[12.5px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
          {t(
            '工作台插件可将独立看板、多平台数据、定时任务与智能体能力打包为一个热插拔插件。前往市场安装或启用后即可在此直接使用。',
            'Workspace plugins bundle dashboards, platform integrations, schedules, and agent tools into hot-pluggable packages. Install or enable one from Marketplace.',
          )}
        </p>
        <button
          type="button"
          onClick={onOpenMarketplace}
          className="hs-btn-primary mt-5 flex h-8.5 items-center gap-1.5 px-4 text-[12.5px]"
        >
          <Store size={14} />
          <span>{t('前往市场安装插件', 'Browse Marketplace')}</span>
        </button>
      </div>
    )
  }

  if (loading && !launch) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[13px]" style={{ background: 'var(--bg-canvas)', color: 'var(--text-tertiary)' }}>
        <Loader2 size={15} className="animate-spin" style={{ color: 'var(--fox)' }} />
        <span>{t(`正在启动「${app.name}」…`, `Starting "${app.enName || app.name}"…`)}</span>
      </div>
    )
  }

  if (error || !launch) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center" style={{ background: 'var(--bg-canvas)' }}>
        <div
          className="flex h-11 w-11 items-center justify-center rounded-[12px]"
          style={{ background: 'var(--danger-tint)', color: 'var(--danger)' }}
        >
          <AlertCircle size={20} />
        </div>
        <h2 className="mt-3.5 text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
          {t(`无法加载工作台插件「${app.name}」`, `Failed to load "${app.enName || app.name}"`)}
        </h2>
        {error && (
          <p className="mt-1.5 max-w-[440px] break-words text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
            {error}
          </p>
        )}
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="hs-btn-primary flex h-8 items-center gap-1.5 px-3.5 text-[12px]"
          >
            <RefreshCw size={13} />
            <span>{t('重新加载', 'Reload')}</span>
          </button>
          <button
            type="button"
            onClick={onOpenMarketplace}
            className="hs-btn-surface flex h-8 items-center gap-1.5 px-3.5 text-[12px]"
          >
            <Store size={13} />
            <span>{t('在市场中管理', 'Manage in Marketplace')}</span>
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="relative h-full w-full overflow-hidden" style={{ background: 'var(--bg-canvas)' }}>
      <iframe
        ref={iframeRef}
        key={`${launch.app.id}:${launch.token}`}
        src={launch.url}
        title={isEn ? app.enName || app.name : app.name}
        sandbox={WORKSPACE_APP_IFRAME_SANDBOX}
        onLoad={handleIframeLoad}
        className="h-full w-full border-0"
        style={{ background: 'var(--bg-canvas)' }}
      />
    </div>
  )
}
