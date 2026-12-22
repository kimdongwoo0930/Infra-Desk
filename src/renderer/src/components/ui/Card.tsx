import type { ReactNode } from 'react'
import { cx } from './cx'

export function Card({
  title,
  sub,
  action,
  children,
  className
}: {
  title?: string
  sub?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cx('min-w-0 rounded-lg border border-line bg-surface', className)}>
      {title && (
        <header className="flex items-center gap-2 border-b border-line px-4 py-3">
          <h2 className="truncate text-body font-bold">{title}</h2>
          {sub && <span className="flex-none text-small text-ink-muted">{sub}</span>}
          {action && <div className="ml-auto flex-none">{action}</div>}
        </header>
      )}
      <div className="px-4 py-3">{children}</div>
    </section>
  )
}
