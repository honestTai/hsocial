import { Check, ChevronDown, Share2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AgentMark } from '../../components/AgentMark'
import { useDesktopI18n } from '../../lib/i18n'

interface McpInkSwitchProps {
  checked: boolean
  disabled?: boolean
  size?: 'sm' | 'md'
  ariaLabel: string
  onToggle: () => void
}

/** Monochrome ink switch matching the clean studio workbench theme. */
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

/** Viewport-aware floating portal popover with resize/content observers and focus restoration (P2-03). */
function FloatingMenu({
  anchor,
  align = 'right',
  minWidth = 236,
  onClose,
  children,
}: {
  anchor: RefObject<HTMLElement | null>
  align?: 'left' | 'right'
  minWidth?: number
  onClose: () => void
  children: ReactNode
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useLayoutEffect(() => {
    const reposition = () => {
      const a = anchor.current?.getBoundingClientRect()
      const m = menuRef.current
      if (!a || !m) return
      const vw = window.innerWidth
      const vh = window.innerHeight
      const maxW = Math.max(180, vw - 16)
      const w = Math.min(Math.max(m.offsetWidth, minWidth), maxW)
      const h = Math.min(m.scrollHeight, vh - 16)
      const rawLeft = align === 'right' ? a.right - w : a.left
      const left = Math.max(8, Math.min(rawLeft, vw - w - 8))
      const spaceBelow = vh - a.bottom - 14
      const spaceAbove = a.top - 14
      let top: number
      let maxHeight: number
      if (spaceBelow >= h || spaceBelow >= spaceAbove) {
        top = Math.min(a.bottom + 6, Math.max(8, vh - h - 8))
        maxHeight = Math.max(140, vh - top - 8)
      } else {
        maxHeight = Math.max(140, spaceAbove)
        top = Math.max(8, a.top - Math.min(h, maxHeight) - 6)
      }
      setPos({ left, top, maxHeight })
    }

    reposition()
    const ro = typeof ResizeObserver !== 'undefined' && menuRef.current ? new ResizeObserver(reposition) : null
    if (ro && menuRef.current) ro.observe(menuRef.current)
    window.addEventListener('resize', reposition)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', reposition)
    }
  }, [align, anchor, minWidth])

  useEffect(() => {
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node
      if (!menuRef.current?.contains(target) && !anchor.current?.contains(target)) {
        closeRef.current()
      }
    }
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        closeRef.current()
        anchor.current?.focus()
      }
    }
    const onScroll = (ev: Event) => {
      if (menuRef.current && ev.target instanceof Node && menuRef.current.contains(ev.target)) return
      closeRef.current()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [anchor])

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className="fixed z-[120] overflow-y-auto rounded-[12px] border p-1.5"
      style={{
        minWidth: `min(${minWidth}px, calc(100vw - 16px))`,
        maxWidth: 'calc(100vw - 16px)',
        maxHeight: pos ? `${pos.maxHeight}px` : 'calc(100vh - 16px)',
        left: pos ? pos.left : -9999,
        top: pos ? pos.top : -9999,
        visibility: pos ? 'visible' : 'hidden',
        background: 'var(--bg-surface)',
        borderColor: 'var(--border-default)',
        boxShadow: 'var(--picker-shadow)',
      }}
    >
      {children}
    </div>,
    document.body,
  )
}

export interface AgentOption {
  id: string
  name: string
  isNative?: boolean
  unsupported?: boolean
  selected: boolean
}

interface McpAgentSharePillProps {
  label: string
  agentIds: string[]
  isAll: boolean
  isNone: boolean
  isUnsharedExternal?: boolean
  options: AgentOption[]
  disabled?: boolean
  onSelectAll: () => void
  onSelectNone?: () => void
  onToggleAgent: (agentId: string) => void
}

/**
 * Direct inline sharing trigger for each MCP row:
 * click right on any row to see which agents have access and toggle sharing without leaving the list.
 */
export function McpAgentSharePill({
  label,
  agentIds,
  isAll,
  isNone,
  isUnsharedExternal = false,
  options,
  disabled = false,
  onSelectAll,
  onSelectNone,
  onToggleAgent,
}: McpAgentSharePillProps) {
  const { t } = useDesktopI18n()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  return (
    <div className="inline-flex min-w-0 items-center" onClick={(e) => e.stopPropagation()}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="menu"
        title={t('点击调整哪些智能体可使用此 MCP', 'Click to choose which agents share this MCP')}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        }}
        className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-[7px] border px-2 text-[12px] transition hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-50"
        style={{
          background: open ? 'var(--bg-selected)' : 'var(--bg-surface)',
          borderColor: open ? 'var(--border-strong)' : 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        }}
      >
        {agentIds.length > 0 && (
          <span className="flex shrink-0 items-center gap-0.5">
            {agentIds.slice(0, 3).map((aid) => (
              <AgentMark key={aid} agentId={aid} size={13} />
            ))}
          </span>
        )}
        <span className="truncate font-medium" style={{ color: isNone ? 'var(--text-tertiary)' : 'var(--text-primary)' }}>
          {label}
        </span>
        {isUnsharedExternal && (
          <span
            className="hidden shrink-0 items-center gap-0.5 text-[11px] xl:inline-flex"
            style={{ color: 'var(--text-tertiary)' }}
          >
            <span>·</span>
            <Share2 size={10.5} />
            <span>{t('可共享', 'Share')}</span>
          </span>
        )}
        <ChevronDown
          size={12}
          className="shrink-0 transition-transform duration-150"
          style={{
            color: 'var(--text-tertiary)',
            transform: open ? 'rotate(180deg)' : undefined,
          }}
        />
      </button>

      {open && (
        <FloatingMenu anchor={triggerRef} align="left" minWidth={252} onClose={() => setOpen(false)}>
          <div className="px-2.5 pt-1 pb-2">
            <div className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t('共享给智能体', 'Share with agents')}
            </div>
            <div className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--text-tertiary)' }}>
              {t('通过 hsocial Hub 共享，不改写原配置文件', 'Shared via hsocial Hub without editing native configs')}
            </div>
          </div>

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
                      {t('不支持', 'N/A')}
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
                <span>{t('取消全部智能体授权', 'Disable for all agents')}</span>
                {isNone && <Check size={13} style={{ color: 'var(--text-primary)' }} />}
              </button>
            </>
          )}
        </FloatingMenu>
      )}
    </div>
  )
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
  const triggerRef = useRef<HTMLButtonElement>(null)

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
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
        <FloatingMenu anchor={triggerRef} align={align} minWidth={236} onClose={() => setOpen(false)}>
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
        </FloatingMenu>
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
  const triggerRef = useRef<HTMLButtonElement>(null)

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="flex h-8 min-w-[140px] max-w-[230px] items-center justify-between gap-2 rounded-[8px] border px-2.5 text-[12.5px] font-medium transition hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-50"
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
        <FloatingMenu anchor={triggerRef} align="right" minWidth={224} onClose={() => setOpen(false)}>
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
        </FloatingMenu>
      )}
    </div>
  )
}
