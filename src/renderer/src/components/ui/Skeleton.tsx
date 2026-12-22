import { cx } from './cx'

/** 처음 불러올 때의 회색 막대. 크기는 className으로 */
export function Skeleton({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cx('block rounded-sm bg-surface-selected motion-safe:animate-pulse', className)} />
  )
}
