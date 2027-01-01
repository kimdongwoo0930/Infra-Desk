// 목록, 카드, 상세가 같이 쓰는 작은 것
import type { Container } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { cx } from '../../components/ui/cx'
import { Tip } from '../../components/ui/Tip'
import { lookOf, portsText, stateText } from './rules'

const DOTS = { running: 'bg-success', problem: 'bg-warning', off: 'border border-ink-muted' }

/** stale이면 지금 값이 아니라서 초록·노랑을 쓰지 않는다 */
export function Dot({ container, stale }: { container: Container; stale?: boolean }) {
  return <span aria-hidden="true" className={cx('inline-block size-2 flex-none rounded-full', DOTS[stale ? 'off' : lookOf(container)])} />
}

export function State({ container, now, stale, className }: { container: Container; now: number; stale?: boolean; className?: string }) {
  const look = lookOf(container)
  const text = stateText(container, now)
  return (
    <span title={text} className={cx('min-w-0 truncate', look === 'problem' && !stale ? 'text-warning' : look === 'running' ? 'text-ink-secondary' : 'text-ink-muted', className)}>
      {text}
    </span>
  )
}

/** 컨테이너의 이름은 만든 사람이 정하는 것이라 안 보이는 글자를 드러낸다 */
export const Name = ({ container, className }: { container: Container; className?: string }) => (
  <span title={revealed(container.name)} className={cx('min-w-0 truncate', className)}>
    {revealed(container.name)}
  </span>
)

export const OneOff = ({ container }: { container: Container }) =>
  container.compose?.oneoff ? <span className="flex-none rounded-sm border border-line px-1 text-caption font-normal text-ink-muted">한 번 실행</span> : null

/** 두 줄: 번호, 아래에 어디에서 접속할 수 있는지. 전부는 말풍선 */
export function Ports({ container, inline }: { container: Container; inline?: boolean }) {
  const ports = portsText(container)
  if (!ports.main && !ports.inner && !ports.reach) return null
  return (
    <Tip text={ports.all || undefined}>
      <span className={cx('min-w-0 text-small', inline ? 'truncate' : 'flex flex-col leading-4')}>
        {(ports.main || ports.inner) && (
          <span className="min-w-0 truncate tabular-nums">
            {ports.main}
            {ports.main && ports.inner && ', '}
            {ports.inner && <span className="text-ink-muted">{ports.inner}</span>}
          </span>
        )}
        {ports.reach && <span className="min-w-0 truncate text-ink-muted">{inline && ports.main ? ` · ${ports.reach}` : ports.reach}</span>}
      </span>
    </Tip>
  )
}
