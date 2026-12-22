import type { ReactNode } from 'react'

export function EmptyState({
  icon,
  title,
  description,
  action
}: {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 p-6 text-center text-body text-ink-muted">
      {icon && <span aria-hidden="true" className="flex [&_svg]:size-5">{icon}</span>}
      <p>{title}</p>
      {description && <p className="text-small">{description}</p>}
      {action}
    </div>
  )
}
