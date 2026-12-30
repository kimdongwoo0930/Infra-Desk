import { cx } from './cx'
import { usageDangerPercent } from '../../../../shared/config/usage'
import { usageWarnPercent } from '../../config/graph'

/** 80% 미만 회색, 80~89% warning, 90% 이상 danger. 마지막 값(stale)은 항상 회색 */
export function UsageBar({ percent, label, stale }: { percent: number; label: string; stale?: boolean }) {
  const value = Math.min(100, Math.max(0, percent))
  const shown = Math.round(value)
  const fill = stale || shown < usageWarnPercent ? 'bg-ink-muted' : shown < usageDangerPercent ? 'bg-warning' : 'bg-danger'
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown}
      className="h-1.5 w-full overflow-hidden rounded-full bg-line"
    >
      <div className={cx('h-full rounded-full', fill)} style={{ width: `${value}%` }} />
    </div>
  )
}
