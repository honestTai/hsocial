import { Check, Loader2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useDesktopI18n } from '../../lib/i18n'
import type { GoogleStatus, McpInstanceView, McpTemplate } from '../../types'
import { formatMcpAgentName, matchTemplateInstances, mcpBrandVisual } from './mcp-helpers'

const GOOGLE_CARDS = [
  {
    ids: ['gmail'],
    name: 'Gmail',
    enName: 'Gmail',
    glyph: 'M',
    bg: '#d93025',
    text: '读取邮件与草拟回复，发送前由你确认。',
    enText: 'Reads mail and drafts replies. Asks before sending.',
  },
  {
    ids: ['calendar'],
    name: 'Google 日历',
    enName: 'Google Calendar',
    glyph: '日',
    bg: '#1a73e8',
    text: '查看日程安排、空闲时段与创建会议。',
    enText: 'Checks your schedule, availability, and books events.',
  },
  {
    ids: ['drive', 'docs', 'sheets', 'slides', 'tasks', 'people', 'chat'],
    name: 'Google 办公套件',
    enName: 'Google Workspace',
    glyph: 'G',
    bg: '#188038',
    text: '访问云端硬盘、文档、表格、幻灯片与待办。',
    enText: 'Drive, Docs, Sheets, Slides, Tasks, Contacts and Chat.',
  },
]

interface McpDiscoverViewProps {
  templates: McpTemplate[]
  items: McpInstanceView[]
  google: GoogleStatus | null
  isRemoteHost: boolean
  query: string
  busyId: string | null
  onManageInstance: (instanceId: string) => void
  onShareInstance: (instanceId: string, expectedRevision: number) => Promise<void>
  onAddTemplate: (template: McpTemplate, env?: Record<string, string>, forceNew?: boolean) => Promise<void>
  onGoogleSignIn: () => Promise<void>
  onGoogleSignOut: () => Promise<void>
}

export function McpDiscoverView({
  templates,
  items,
  google,
  isRemoteHost,
  query,
  busyId,
  onManageInstance,
  onShareInstance,
  onAddTemplate,
  onGoogleSignIn,
  onGoogleSignOut,
}: McpDiscoverViewProps) {
  const { t, isEn } = useDesktopI18n()
  const [keyTemplate, setKeyTemplate] = useState<McpTemplate | null>(null)
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({})
  const [savingKeyAdd, setSavingKeyAdd] = useState(false)

  const q = query.trim().toLowerCase()

  const filteredGoogle = useMemo(
    () =>
      !isRemoteHost
        ? GOOGLE_CARDS.filter(
            (c) => !q || `${c.name} ${c.enName} ${c.text} ${c.enText} google`.toLowerCase().includes(q),
          )
        : [],
    [isRemoteHost, q],
  )

  const filteredTemplates = useMemo(
    () =>
      templates.filter(
        (tpl) =>
          !q ||
          `${tpl.name} ${tpl.enName} ${tpl.description} ${tpl.enDescription} ${tpl.author} ${tpl.category}`
            .toLowerCase()
            .includes(q),
      ),
    [q, templates],
  )

  const startTemplateAdd = (tpl: McpTemplate) => {
    if (tpl.requiredEnvKeys.length > 0) {
      const init: Record<string, string> = {}
      for (const k of tpl.requiredEnvKeys) init[k] = ''
      setKeyDrafts(init)
      setKeyTemplate(tpl)
      return
    }
    void onAddTemplate(tpl)
  }

  const submitKeyTemplate = async (skipKeys = false) => {
    if (!keyTemplate) return
    setSavingKeyAdd(true)
    try {
      const env: Record<string, string> = {}
      if (!skipKeys) {
        for (const [k, v] of Object.entries(keyDrafts)) {
          if (v.trim()) env[k] = v.trim()
        }
      }
      await onAddTemplate(keyTemplate, env)
      setKeyTemplate(null)
    } finally {
      setSavingKeyAdd(false)
    }
  }

  return (
    <div className="space-y-7">
      {/* Section 1: Built-in Google Workspace OAuth Connector (local host) */}
      {filteredGoogle.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('Google 内置连接器', 'Built-in Google Connector')}
              </h3>
              <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
                {t('一次授权，全部智能体均可直接调用', 'Sign in once and use across all agents')}
              </p>
            </div>
            {google?.connected && (
              <div className="flex items-center gap-2.5 text-[12px]">
                <span style={{ color: 'var(--text-tertiary)' }}>{google.email}</span>
                <button
                  type="button"
                  disabled={busyId === 'google'}
                  onClick={() => void onGoogleSignOut()}
                  className="hs-btn-ghost !h-7 !px-2.5 text-[11.5px]"
                >
                  {t('退出登录', 'Sign out')}
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filteredGoogle.map((card) => {
              const connected =
                Boolean(google?.connected) &&
                card.ids.every((id) => google!.services.find((s) => s.id === id)?.granted)
              return (
                <div
                  key={card.name}
                  className="flex flex-col justify-between rounded-[12px] border p-4 transition hover:border-[var(--border-strong)]"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] text-[13px] font-bold text-white"
                        style={{ background: card.bg }}
                      >
                        {card.glyph}
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {isEn ? card.enName : card.name}
                        </div>
                        <div className="truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                          Google · OAuth
                        </div>
                      </div>
                    </div>

                    {connected ? (
                      <span
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[7px] px-2 text-[11.5px] font-medium"
                        style={{ background: 'var(--success-tint)', color: 'var(--success)' }}
                      >
                        <Check size={11.5} />
                        <span>{t('已连接', 'Connected')}</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId === 'google' || !google?.available}
                        onClick={() => void onGoogleSignIn()}
                        className="hs-btn-surface flex h-7 shrink-0 items-center gap-1 px-2.5 text-[11.5px]"
                      >
                        {(busyId === 'google' || google?.signingIn) && <Loader2 size={11.5} className="animate-spin" />}
                        <span>{google?.expired ? t('重新连接', 'Reconnect') : t('连接', 'Connect')}</span>
                      </button>
                    )}
                  </div>

                  <p className="mt-3 line-clamp-2 text-[12px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {isEn ? card.enText : card.text}
                  </p>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* Section 2: Curated MCP Templates */}
      <section className="space-y-3">
        <div>
          <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t('推荐 MCP 服务', 'Recommended MCP Servers')}
            <span className="ml-1.5 text-[12.5px] font-normal" style={{ color: 'var(--text-tertiary)' }}>
              {filteredTemplates.length}
            </span>
          </h3>
          <p className="mt-0.5 text-[12px]" style={{ color: 'var(--text-tertiary)' }}>
            {t(
              '本机已安装的服务会自动标注并直接打开管理，不会重复安装',
              'Servers already installed on this host open directly without duplicating',
            )}
          </p>
        </div>

        {filteredTemplates.length === 0 ? (
          <div
            className="rounded-[12px] border p-8 text-center text-[12.5px]"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
          >
            {t('没有匹配的推荐服务，可点击右上角「+ 添加自定义」直接接入。', 'No matching templates. Use "+ Add Custom" in the top right to connect any server.')}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filteredTemplates.map((tpl) => {
              const vis = mcpBrandVisual(tpl.id, tpl.name)
              const matched = matchTemplateInstances(tpl, items)
              const primary = matched[0] || null
              const isBusy = busyId === `tpl:${tpl.id}` || (primary && busyId === primary.id)
              const sourceAgentNames = primary
                ? [...new Set(primary.sources.map((s) => (s.agentId ? formatMcpAgentName(s.agentId, s.agentName) : '')).filter(Boolean))]
                : []
              const canShare = Boolean(
                primary &&
                  primary.owner === 'agent' &&
                  !primary.policy.shareWithOtherAgents &&
                  primary.actions.canShare,
              )

              return (
                <div
                  key={tpl.id}
                  onClick={() => {
                    if (primary) onManageInstance(primary.id)
                  }}
                  className={`flex flex-col justify-between rounded-[12px] border p-4 transition hover:border-[var(--border-strong)] ${primary ? 'cursor-pointer' : ''}`}
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] text-[12px] font-bold"
                          style={{ background: vis.bg, color: vis.fg }}
                        >
                          {vis.glyph}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {isEn ? tpl.enName : tpl.name}
                          </div>
                          <div className="truncate text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                            {tpl.author} · {tpl.transport.toUpperCase()}
                          </div>
                        </div>
                      </div>

                      {primary ? (
                        canShare ? (
                          <button
                            type="button"
                            disabled={Boolean(isBusy)}
                            onClick={(e) => {
                              e.stopPropagation()
                              void onShareInstance(primary.id, primary.policy.revision)
                            }}
                            className="hs-btn-surface flex h-7 shrink-0 items-center gap-1 px-2.5 text-[11.5px]"
                          >
                            {isBusy && <Loader2 size={11.5} className="animate-spin" />}
                            <span>{t('纳入共享', 'Share')}</span>
                          </button>
                        ) : (
                          <span
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[7px] px-2 text-[11.5px] font-medium"
                            style={{ background: 'var(--success-tint)', color: 'var(--success)' }}
                          >
                            <Check size={11.5} />
                            <span>{t('已安装', 'Installed')}</span>
                          </span>
                        )
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(isBusy) || (isRemoteHost && !tpl.trusted)}
                          onClick={(e) => {
                            e.stopPropagation()
                            startTemplateAdd(tpl)
                          }}
                          className="hs-btn-surface flex h-7 shrink-0 items-center gap-1 px-2.5 text-[11.5px]"
                        >
                          {isBusy && <Loader2 size={11.5} className="animate-spin" />}
                          <span>{t('安装', 'Install')}</span>
                        </button>
                      )}
                    </div>

                    <p className="mt-3 line-clamp-2 text-[12px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      {isEn ? tpl.enDescription : tpl.description}
                    </p>
                  </div>

                  {primary && sourceAgentNames.length > 0 && canShare && (
                    <div
                      className="mt-3 flex items-center justify-between border-t pt-2 text-[11px]"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
                    >
                      <span className="truncate">
                        {t(`已在 ${sourceAgentNames[0]} 中配置`, `Configured in ${sourceAgentNames[0]}`)}
                      </span>
                      <span className="shrink-0 font-medium" style={{ color: 'var(--text-secondary)' }}>
                        {t('查看详情', 'Details')}
                      </span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Template Key Input Modal (monochrome Kettu style) */}
      {keyTemplate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'var(--scrim)' }}
          onClick={() => setKeyTemplate(null)}
        >
          <div
            className="w-full max-w-[460px] rounded-[16px] border p-5"
            style={{
              background: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              boxShadow: 'var(--shadow-modal)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1.5 flex items-center justify-between">
              <h4 className="text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(`配置密钥 · ${keyTemplate.name}`, `Configure Keys · ${keyTemplate.enName}`)}
              </h4>
              <button type="button" onClick={() => setKeyTemplate(null)} className="hs-icon-btn !h-7 !w-7">
                <X size={14} />
              </button>
            </div>
            <p className="mb-4 text-[12px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
              {t(
                '密钥仅保存在目标主机 0600 私有文件中，支持 ${ENV_VAR} 引用，不会自动执行命令。',
                'Keys stay on the execution host (mode 0600, supports ${ENV_VAR}) and never auto-run commands.',
              )}
            </p>
            <div className="space-y-3">
              {keyTemplate.requiredEnvKeys.map((k) => (
                <div key={k}>
                  <label className="font-mono-code mb-1 block text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {k}
                  </label>
                  <input
                    type="password"
                    value={keyDrafts[k] || ''}
                    onChange={(e) => setKeyDrafts((prev) => ({ ...prev, [k]: e.target.value }))}
                    placeholder={t('粘贴 API Key 或 ${ENV_VAR}', 'Paste API Key or ${ENV_VAR}')}
                    className="hs-input font-mono-code h-9 w-full px-3 text-[12px]"
                  />
                </div>
              ))}
            </div>
            <div className="mt-5 flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={savingKeyAdd}
                onClick={() => void submitKeyTemplate(true)}
                className="text-[12px] transition hover:underline"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {t('先安装，稍后填写', 'Install without key')}
              </button>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setKeyTemplate(null)} className="hs-btn-ghost !h-8.5 !px-3.5 text-[12.5px]">
                  {t('取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  disabled={savingKeyAdd}
                  onClick={() => void submitKeyTemplate(false)}
                  className="hs-btn-primary flex items-center gap-1.5 !h-8.5 !px-4 text-[12.5px]"
                >
                  {savingKeyAdd && <Loader2 size={12.5} className="animate-spin" />}
                  <span>{t('保存并安装', 'Save & Install')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
