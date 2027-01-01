// 목록, 카드, 상세가 같이 쓰는 작은 것
import { Globe } from 'lucide-react'
import type { Container, ContainerChange } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { cx } from '../../components/ui/cx'
import { Tip } from '../../components/ui/Tip'
import { CHANGE_TEXT } from './actions'
import { lookOf, portsText, stateText } from './rules'

const DOTS = { running: 'bg-success', problem: 'bg-warning', off: 'border border-ink-muted' }

/** stale이면 지금 값이 아니라서 초록·노랑을 쓰지 않는다. 시작·정지하는 중은 확인 중(점선) */
export function Dot({ container, stale, busy }: { container: Container; stale?: boolean; busy?: ContainerChange }) {
  return <span aria-hidden="true" className={cx('inline-block size-2 flex-none rounded-full', busy ? 'border border-dashed border-ink-muted' : DOTS[stale ? 'off' : lookOf(container)])} />
}

export function State({ container, now, stale, busy, className }: { container: Container; now: number; stale?: boolean; busy?: ContainerChange; className?: string }) {
  const look = busy ? 'off' : lookOf(container)
  const text = busy ? CHANGE_TEXT[busy].doing : stateText(container, now)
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

/** 밖에서 접속할 수 있는 것 앞에 붙인다. 회색 글끼리 눈으로 갈리게 */
export const Outside = () => <Globe aria-hidden="true" className="mr-1 inline-block size-3 align-[-1px]" />

/** 두 줄: 번호, 아래에 어디에서 접속할 수 있는지. 전부는 말풍선 */
export function Ports({ container, inline }: { container: Container; inline?: boolean }) {
  const ports = portsText(container)
  if (!ports.main && !ports.inner && !ports.reach) return null
  return (
    <Tip text={ports.all || undefined}>
      {/* 말풍선의 글이 전부를 읽어 주므로 보이는 글은 두 번 읽지 않는다 */}
      <span aria-hidden={ports.all ? true : undefined} className={cx('min-w-0 text-small', inline ? 'truncate' : 'flex flex-col leading-4')}>
        {(ports.main || ports.inner) && (
          <span className="min-w-0 truncate tabular-nums">
            {ports.main}
            {ports.main && ports.inner && ', '}
            {ports.inner && <span className="text-ink-muted">{ports.inner}</span>}
          </span>
        )}
        {ports.reach && (
          <span className="min-w-0 truncate text-ink-muted">
            {inline && ports.main && ' · '}
            {ports.outside && <Outside />}
            {ports.reach}
          </span>
        )}
      </span>
    </Tip>
  )
}
