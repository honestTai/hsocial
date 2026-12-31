import { Check, ChevronRight, Download, ExternalLink, Search, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { agentGroup, searchAgents, type AgentGroup } from '../lib/agent-directory'
import { formatAgentJobMessage } from '../lib/agent-job-label'
import { openExternalUrl } from '../lib/api'
import { useDesktopI18n } from '../lib/i18n'
import type { AcpAgentInfo } from '../types'
import { AgentMark } from './AgentMark'
import { BrandOrbitLoader } from './BrandOrbitLoader'

interface Props {
  agents: AcpAgentInfo[]
  locked?: boolean
  /** Keep a bounded internal scrollbox (used inside modals such as onboarding); full-page settings disables this. */
  scrollable?: boolean
  query: string
  onQueryChange: (query: string) => void
  onConfigure?: (id: string) => void
  onInstall: (id: string) => void
  onUpdate: (id: string) => void
  onCancel: (id: string) => void
}

/** Shared by the setup wizard and the selected device's settings. */
export function AgentDirectory({
  agents,
  locked,
  scrollable = true,
  query,
  onQueryChange,
  onConfigure,
  onInstall,
  onUpdate,
  onCancel,
}: Props) {
  const { isEn, t } = useDesktopI18n()
  const [group, setGroup] = useState<AgentGroup | null>(() => {
    if (agents.some((a) => a.installed)) return 'installed'
    return agents.some((a) => a.supportsAutoInstall) ? 'managed' : null
  })
  const input = useRef<HTMLInputElement>(null)
  const groups: [AgentGroup, string][] = [
    ['installed', t('已安装', 'Installed')],
    ['managed', t('一键安装', 'Install')],
    ['manual', t('手动接入', 'Manual')],
  ]
  const counts = { installed: 0, managed: 0, manual: 0 }
  for (const a of agents) counts[agentGroup(a)]++
  const active = group && counts[group] ? group : counts.installed ? 'installed' : counts.managed ? 'managed' : 'manual'
  const searching = Boolean(query.trim())
  const visible = searching ? searchAgents(agents, query) : agents.filter((a) => agentGroup(a) === active)
  const action = 'hs-btn-surface inline-flex h-7.5 shrink-0 items-center gap-1.5 px-2.5 text-[12px]'

  return <div>
    <div className="mb-2.5 flex flex-wrap items-center gap-2.5">
      <div role="group" aria-label={t('安装方式', 'Installation')} className="hs-seg max-w-full flex-wrap">
        {groups.map(([id, title]) => (
          <button key={id} type="button" aria-pressed={!searching && active === id} disabled={!counts[id]}
            onClick={() => { onQueryChange(''); setGroup(id) }}
            className={`hs-seg-btn !px-2 disabled:opacity-50 ${!searching && active === id ? 'hs-seg-btn-active' : ''}`}>
            {title}<span className="text-[11px] tabular-nums opacity-70">{counts[id]}</span>
          </button>
        ))}
      </div>
      <div className="relative min-w-0 flex-[1_1_170px]">
        <Search size={13} className="pointer-events-none absolute top-2 left-2.5 text-[var(--text-tertiary)]" />
        <input ref={input} value={query} onChange={(e) => onQueryChange(e.target.value)}
          placeholder={t('搜索全部智能体或厂商', 'Search all agents or vendors')}
          aria-label={t('搜索全部智能体或厂商', 'Search all agents or vendors')}
          className="hs-input h-[30px] w-full pr-8 pl-8 text-[12.5px]" />
        {query && <button type="button" aria-label={t('清空搜索', 'Clear search')} className="hs-icon-btn absolute top-px right-px"
          onClick={() => { onQueryChange(''); input.current?.focus() }}><X size={13} /></button>}
      </div>
    </div>
    <div key={searching ? query : active} className={`set-card ${scrollable ? 'max-h-[min(40vh,400px)] overflow-y-auto' : ''}`}>
      {!visible.length && <p role="status" className="px-3 py-7 text-center text-[13px] text-[var(--text-secondary)]">
        {searching ? t('没有匹配的智能体', 'No matching agents') : t('暂无智能体', 'No agents available')}
      </p>}
      {visible.map((ag) => {
        const job = ag.job?.status === 'running' ? ag.job : null
        const canUpdate = ag.installed && ag.supportsAutoUpdate && ag.updateAvailable
        const currentVersion = ag.installedVersion && `v${ag.installedVersion}`
        const detail = job ? `${formatAgentJobMessage(job, isEn)} · ${job.progress}%`
          : canUpdate ? [currentVersion, ag.latestVersion && `v${ag.latestVersion}`].filter(Boolean).join(' → ')
          : !ag.installed && ag.desktopAppDetected && ag.supportsAutoInstall
            ? t('接入时安装连接组件，复用桌面端登录状态', 'Installs the connector and reuses your desktop sign-in.')
          : agentGroup(ag) === 'manual' ? (isEn ? ag.manualGuide?.en : ag.manualGuide?.zh) || t('手动接入', 'Manual setup')
          : [ag.vendor !== ag.name && ag.vendor, currentVersion, ag.fullOnly && t('仅完全访问', 'Full Access only'),
              ag.installSource === 'app' && t('复用桌面端', 'Via desktop app')].filter(Boolean).join(' · ')
        return <div key={ag.id} data-row={ag.name} className="set-row !gap-3 !px-3.5">
          <AgentMark agentId={ag.id} size={28} framed />
          <div className="min-w-0 flex-1">
            <div className="set-row-title">
              <span className="truncate" title={ag.name}>{ag.name}</span>
              {ag.installed && <Check size={13} className="shrink-0 text-[var(--success)]" aria-label={t('已安装', 'Installed')} />}
            </div>
            {detail && <div className="set-row-detail !text-[12px]">{detail}</div>}
          </div>
          {job ? <button type="button" className={action} disabled={locked} onClick={() => onCancel(ag.id)}>
            <BrandOrbitLoader size="xs" />{t('取消', 'Cancel')}
          </button> : canUpdate ? <button type="button" className={action} disabled={locked} onClick={() => onUpdate(ag.id)}>
            {t('升级', 'Update')}
          </button> : !ag.installed && ag.supportsAutoInstall ? <button type="button" className={action} disabled={locked} onClick={() => onInstall(ag.id)}>
            <Download size={13} />{ag.desktopAppDetected ? t('接入', 'Connect') : t('安装', 'Install')}
          </button> : !ag.installed && ag.homepage ? <button type="button" className={action} onClick={() => void openExternalUrl(ag.homepage!)}>
            {t('安装说明', 'Guide')}<ExternalLink size={12} />
          </button> : null}
          {ag.installed && onConfigure && <button className="hs-icon-btn shrink-0" type="button"
            aria-label={t(`配置 ${ag.name}`, `Configure ${ag.name}`)} title={t('账号与设置', 'Account and settings')}
            onClick={() => onConfigure(ag.id)}><ChevronRight size={16} /></button>}
        </div>
      })}
    </div>
  </div>
}
