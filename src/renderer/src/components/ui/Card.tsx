import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { cx } from './cx'

export function Card({
  title,
  sub,
  action,
  children,
  className,
  onOpen,
  openLabel
}: {
  title?: string
  sub?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
  /** 있으면 머리 줄 전체가 누를 수 있는 단추다. action은 그 단추의 밖에 선다 */
  onOpen?: () => void
  /** onOpen의 단추를 읽어 줄 이름 */
  openLabel?: string
}) {
  const heading = (
    <>
      <span className="truncate">{title}</span>
      {sub && <span className="flex-none text-small font-normal text-ink-muted">{sub}</span>}
    </>
  )
  return (
    <section className={cx('min-w-0 rounded-lg border border-line bg-surface', className)}>
      {title && onOpen && (
        <header className="flex items-center border-b border-line">
          <h2 className="min-w-0 flex-1 text-body font-bold">
            <button type="button" aria-label={openLabel} onClick={onOpen} className={cx('flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-tl-[calc(var(--radius-lg)-1px)] px-4 py-3 text-left -outline-offset-2 hover:bg-surface-hover', !action && 'rounded-tr-[calc(var(--radius-lg)-1px)]')}>
              {heading}
              <ChevronRight aria-hidden="true" className="ml-auto size-3.5 flex-none text-ink-muted" />
            </button>
          </h2>
          {action && <div className="flex-none px-4">{action}</div>}
        </header>
      )}
      {title && !onOpen && (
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
