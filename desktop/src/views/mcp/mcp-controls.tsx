import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AgentMark } from '../../components/AgentMark'
import { useDesktopI18n } from '../../lib/i18n'

interface McpInkSwitchProps {
  checked: boolean
  disabled?: boolean
  size?: 'sm' | 'md'
  ariaLabel: string
  onToggle: () => void
}

/** Kettu-style monochrome ink switch (works seamlessly in both light & dark themes). */
export function McpInkSwitch({
  checked,
  disabled = false,
  size = 'md',
  ariaLabel,
  onToggle,
}: McpInkSwitchProps) {
  const isSm = size === 'sm'
  const trackW = isSm ? 32 : 38
  const trackH = isSm ? 18 : 22
  const knob = isSm ? 14 : 18
  const travel = trackW - knob - 4

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation()
        if (!disabled) onToggle()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
      }}
      className="relative inline-flex shrink-0 cursor-pointer items-center rounded-full border-0 p-[2px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45"
      style={{
        width: trackW,
        height: trackH,
        background: checked ? 'var(--fill-ink)' : 'var(--border-strong)',
        outlineColor: 'var(--focus)',
      }}
    >
      <span
        className="block rounded-full shadow-sm transition-transform duration-150"
        style={{
          width: knob,
          height: knob,
          background: checked ? 'var(--on-fill)' : '#ffffff',
          transform: checked ? `translateX(${travel}px)` : 'translateX(0)',
        }}
      />
    </button>
  )
}

export interface AgentOption {
  id: string
  name: string
  isNative?: boolean
  unsupported?: boolean
  selected: boolean
}

interface McpAgentDropdownProps {
  label: string
  isAll: boolean
  isNone: boolean
  options: AgentOption[]
  disabled?: boolean
  align?: 'left' | 'right'
  onSelectAll: () => void
  onSelectNone?: () => void
  onToggleAgent: (agentId: string) => void
}

export function McpAgentDropdown({
  label,
  isAll,
  isNone,
  options,
  disabled = false,
  align = 'right',
  onSelectAll,
  onSelectNone,
  onToggleAgent,
}: McpAgentDropdownProps) {
  const { t } = useDesktopI18n()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const handlePointer = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false)
      }
    }
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handlePointer)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="flex h-8 min-w-[148px] max-w-[260px] items-center justify-between gap-2 rounded-[8px] border px-2.5 text-[12.5px] font-medium transition hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-50"
        style={{
          background: 'var(--bg-surface)',
          borderColor: open ? 'var(--border-strong)' : 'var(--border-default)',
          color: 'var(--text-primary)',
        }}
      >
        <span className="truncate">{label}</span>
        <ChevronDown
          size={13.5}
          className="shrink-0 transition-transform duration-150"
          style={{
            color: 'var(--text-tertiary)',
            transform: open ? 'rotate(180deg)' : undefined,
          }}
        />
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute top-full z-40 mt-1.5 min-w-[220px] overflow-hidden rounded-[11px] border p-1 ${align === 'right' ? 'right-0' : 'left-0'}`}
          style={{
            background: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            boxShadow: 'var(--picker-shadow)',
          }}
        >
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={isAll}
            onClick={() => {
              onSelectAll()
              setOpen(false)
            }}
            className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-primary)' }}
          >
            <span className="font-medium">{t('全部智能体', 'All agents')}</span>
            {isAll && <Check size={13.5} style={{ color: 'var(--text-primary)' }} />}
          </button>

          {options.length > 0 && (
            <div className="my-1 h-px" style={{ background: 'var(--border-subtle)' }} />
          )}

          <div className="max-h-[240px] overflow-y-auto">
            {options.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={opt.selected}
                disabled={opt.unsupported}
                onClick={() => onToggleAgent(opt.id)}
                className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                style={{ color: 'var(--text-primary)' }}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <AgentMark agentId={opt.id} size={14} />
                  <span className="truncate">{opt.name}</span>
                  {opt.isNative && (
                    <span
                      className="shrink-0 rounded px-1.5 py-0.2 text-[10px]"
                      style={{ background: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                    >
                      {t('原装', 'Native')}
                    </span>
                  )}
                  {opt.unsupported && (
                    <span className="shrink-0 text-[10px]" style={{ color: 'var(--text-disabled)' }}>
                      {t('不支持注入', 'Unsupported')}
                    </span>
                  )}
                </span>
                {opt.selected && !opt.unsupported && (
                  <Check size={13.5} className="shrink-0" style={{ color: 'var(--text-primary)' }} />
                )}
              </button>
            ))}
          </div>

          {onSelectNone && (
            <>
              <div className="my-1 h-px" style={{ background: 'var(--border-subtle)' }} />
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={isNone}
                onClick={() => {
                  onSelectNone()
                  setOpen(false)
                }}
                className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] transition hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-tertiary)' }}
              >
                <span>{t('禁止全部智能体', 'Disable for all agents')}</span>
                {isNone && <Check size={13} style={{ color: 'var(--text-primary)' }} />}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

export interface ProjectOption {
  id: string
  name: string
  selected: boolean
}

interface McpProjectDropdownProps {
  label: string
  isAll: boolean
  isNone: boolean
  options: ProjectOption[]
  disabled?: boolean
  onSelectAll: () => void
  onSelectNone: () => void
  onToggleProject: (projectId: string) => void
}

export function McpProjectDropdown({
  label,
  isAll,
  isNone,
  options,
  disabled = false,
  onSelectAll,
  onSelectNone,
  onToggleProject,
}: McpProjectDropdownProps) {
  const { t } = useDesktopI18n()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const handlePointer = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false)
      }
    }
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handlePointer)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="flex h-8 min-w-[148px] max-w-[260px] items-center justify-between gap-2 rounded-[8px] border px-2.5 text-[12.5px] font-medium transition hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-50"
        style={{
          background: 'var(--bg-surface)',
          borderColor: open ? 'var(--border-strong)' : 'var(--border-default)',
          color: 'var(--text-primary)',
        }}
      >
        <span className="truncate">{label}</span>
        <ChevronDown
          size={13.5}
          className="shrink-0 transition-transform duration-150"
          style={{
            color: 'var(--text-tertiary)',
            transform: open ? 'rotate(180deg)' : undefined,
          }}
        />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute top-full right-0 z-40 mt-1.5 min-w-[220px] overflow-hidden rounded-[11px] border p-1"
          style={{
            background: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            boxShadow: 'var(--picker-shadow)',
          }}
        >
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={isAll}
            onClick={() => {
              onSelectAll()
              setOpen(false)
            }}
            className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-primary)' }}
          >
            <span className="font-medium">{t('全部项目', 'All projects')}</span>
            {isAll && <Check size={13.5} style={{ color: 'var(--text-primary)' }} />}
          </button>

          {options.length > 0 && (
            <div className="my-1 h-px" style={{ background: 'var(--border-subtle)' }} />
          )}

          <div className="max-h-[240px] overflow-y-auto">
            {options.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={opt.selected}
                onClick={() => onToggleProject(opt.id)}
                className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] transition hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-primary)' }}
              >
                <span className="truncate">{opt.name}</span>
                {opt.selected && (
                  <Check size={13.5} className="shrink-0" style={{ color: 'var(--text-primary)' }} />
                )}
              </button>
            ))}
          </div>

          <div className="my-1 h-px" style={{ background: 'var(--border-subtle)' }} />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={isNone}
            onClick={() => {
              onSelectNone()
              setOpen(false)
            }}
            className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] transition hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-tertiary)' }}
          >
            <span>{t('禁止全部项目', 'Disable for all projects')}</span>
            {isNone && <Check size={13} style={{ color: 'var(--text-primary)' }} />}
          </button>
        </div>
      )}
    </div>
  )
}
