import { memo, useEffect, useRef, useState, type ReactNode } from 'react'

export interface SmoothCollapseProps {
  open: boolean
  children: ReactNode
  /** Unmount children after collapse transition finishes to keep large threads lightweight. */
  unmountOnExit?: boolean
  /** Optional wrapper class applied to the outer grid container. */
  className?: string
  /** Optional class applied to the inner content wrapper (safe for padding/spacing). */
  innerClassName?: string
}

const CLOSE_UNMOUNT_MS = 220
const OPEN_SETTLE_MS = 240

/**
 * Smooth GPU-friendly expand/collapse container using CSS Grid row interpolation (0fr <-> 1fr)
 * paired with gentle opacity & 2px vertical glide. Keeps box-shadows unclipped once settled
 * and respects prefers-reduced-motion.
 */
export const SmoothCollapse = memo(function SmoothCollapse({
  open,
  children,
  unmountOnExit = false,
  className = '',
  innerClassName = '',
}: SmoothCollapseProps) {
  const [mounted, setMounted] = useState(() => open || !unmountOnExit)
  const [visible, setVisible] = useState(() => open)
  const [settled, setSettled] = useState(() => open)
  const timerRef = useRef<number | null>(null)
  const raf1Ref = useRef<number | null>(null)
  const raf2Ref = useRef<number | null>(null)

  useEffect(() => {
    const clearPending = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (raf1Ref.current !== null) {
        window.cancelAnimationFrame(raf1Ref.current)
        raf1Ref.current = null
      }
      if (raf2Ref.current !== null) {
        window.cancelAnimationFrame(raf2Ref.current)
        raf2Ref.current = null
      }
    }

    clearPending()

    if (open) {
      setMounted(true)
      if (!visible) {
        setSettled(false)
        raf1Ref.current = window.requestAnimationFrame(() => {
          raf2Ref.current = window.requestAnimationFrame(() => {
            setVisible(true)
            timerRef.current = window.setTimeout(() => {
              setSettled(true)
            }, OPEN_SETTLE_MS)
          })
        })
      } else {
        setSettled(true)
      }
    } else {
      setSettled(false)
      setVisible(false)
      if (unmountOnExit) {
        timerRef.current = window.setTimeout(() => {
          setMounted(false)
        }, CLOSE_UNMOUNT_MS)
      }
    }

    return clearPending
  }, [open, unmountOnExit])

  if (!mounted) return null

  return (
    <div
      className={`ks-collapse ${className}`}
      data-open={visible ? 'true' : 'false'}
      data-settled={settled && visible ? 'true' : 'false'}
      aria-hidden={!open || undefined}
      onTransitionEnd={(e) => {
        if (e.target !== e.currentTarget || e.propertyName !== 'grid-template-rows') return
        if (open) {
          setSettled(true)
        } else if (unmountOnExit) {
          setMounted(false)
        }
      }}
    >
      <div className={`ks-collapse-inner ${innerClassName}`}>
        {children}
      </div>
    </div>
  )
})
