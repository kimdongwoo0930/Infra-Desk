// 바뀐 키를 신뢰해도 되는 때와 안 되는 때. 글은 text.ts의 changeGroups
import { cx } from '../../components/ui/cx'
import { INTERCEPTED, type ReasonGroup } from './text'

export function ChangeReasons({ groups, className }: { groups: ReasonGroup[]; className?: string }) {
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      {groups.map((group) => (
        <div key={group.title}>
          <p className={cx('font-semibold', group.danger ? 'text-danger' : 'text-ink')}>{group.title}</p>
          <ul>
            {group.reasons.map((reason) => (
              <li key={reason} className={cx('flex gap-1.5', reason === INTERCEPTED && 'font-semibold text-ink')}>
                <span aria-hidden="true">•</span>
                <span className="min-w-0 break-keep">{reason}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
