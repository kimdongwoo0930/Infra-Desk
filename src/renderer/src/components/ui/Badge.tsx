import type { ReactNode } from 'react'
import { cx } from './cx'

const tones = {
  neutral: 'bg-surface-hover text-ink-secondary',
  accent: 'bg-accent-soft text-accent-ink',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger'
}

export function Badge({
  tone = 'neutral',
  icon,
  children
}: {
  tone?: keyof typeof tones
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <span className={cx('inline-flex h-5 flex-none items-center gap-1.5 rounded-full px-2 text-label whitespace-nowrap', tones[tone])}>
      {icon}
      {children}
    </span>
  )
}
