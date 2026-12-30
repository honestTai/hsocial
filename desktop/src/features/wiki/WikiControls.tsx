import { ChevronDown } from 'lucide-react'
import type { ReactNode, SelectHTMLAttributes } from 'react'
import type { WikiVaultSummary } from '../../types'

type Translator = (zh: string, en: string) => string

/**
 * Formats a Wiki vault's display title with proper bilingual localization
 * for the built-in global vault (whose backend default name is `全局知识库`).
 */
export function formatWikiVaultName(
  vault: Pick<WikiVaultSummary, 'kind' | 'name'> | null | undefined,
  t: Translator,
): string {
  if (!vault) return t('全局知识库', 'Global Wiki')
  if (vault.kind === 'global' && (!vault.name || vault.name === '全局知识库')) {
    return t('全局知识库', 'Global Wiki')
  }
  return vault.name
}

/**
 * Formats a Wiki vault option label without duplicating the `全局` prefix
 * on the built-in global vault (`全局知识库 (0)` instead of `全局 · 全局知识库 (0)`).
 */
export function formatWikiVaultOption(
  vault: Pick<WikiVaultSummary, 'kind' | 'name' | 'pageCount'>,
  t: Translator,
): string {
  const name = formatWikiVaultName(vault, t)
  if (vault.kind === 'global') return `${name} (${vault.pageCount})`
  const prefix = vault.kind === 'project' ? t('项目', 'Project') : t('外部', 'Vault')
  return `${prefix} · ${name} (${vault.pageCount})`
}

interface WikiSelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  size?: 'sm' | 'md'
  leadingIcon?: ReactNode
  wrapperClassName?: string
}

/**
 * Restrained studio-styled native `<select>` for Wiki toolbars and modals.
 * Uses `appearance-none` + explicit opaque card surface so heights align cleanly
 * with adjacent icon buttons and Windows dark-mode popups remain legible.
 */
export function WikiSelect({
  size = 'md',
  leadingIcon,
  wrapperClassName = '',
  className = '',
  style,
  children,
  ...rest
}: WikiSelectProps) {
  const heightCls = size === 'sm' ? 'h-[28px] text-[11.5px]' : 'h-[30px] text-[12px]'
  const padLeftCls = leadingIcon ? 'pl-7' : 'pl-2.5'
  return (
    <div className={`relative flex min-w-0 items-center ${wrapperClassName}`}>
      {leadingIcon && (
        <span
          className="pointer-events-none absolute left-2.5 flex items-center"
          style={{ color: 'var(--text-tertiary)' }}
          aria-hidden="true"
        >
          {leadingIcon}
        </span>
      )}
      <select
        {...rest}
        className={`w-full min-w-0 cursor-pointer appearance-none truncate rounded-[7px] border pr-6 font-medium outline-none transition hover:border-[var(--border-strong)] focus:border-[var(--control-on)] disabled:cursor-not-allowed disabled:opacity-50 ${heightCls} ${padLeftCls} ${className}`}
        style={{
          background: 'var(--bg-card)',
          borderColor: 'var(--border-default)',
          color: 'var(--text-primary)',
          ...style,
        }}
      >
        {children}
      </select>
      <ChevronDown
        size={12.5}
        aria-hidden="true"
        className="pointer-events-none absolute right-2 shrink-0"
        style={{ color: 'var(--text-tertiary)' }}
      />
    </div>
  )
}
