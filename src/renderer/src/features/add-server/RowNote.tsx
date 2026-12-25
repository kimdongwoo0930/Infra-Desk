// 가져오기 목록의 짧은 이름표. 칸에는 한 줄만 두고 까닭과 할 일은 말풍선에
import { Info } from 'lucide-react'
import { cx } from '../../components/ui/cx'
import { Tip } from '../../components/ui/Tip'

const tones = {
  /** 이름 아래의 이름표 */
  chip: 'rounded-md bg-surface-hover px-2 py-0.5 text-label text-ink-secondary',
  muted: 'text-small text-ink-muted',
  warning: 'text-small text-warning'
}

/** tip이 있으면 키보드로 닿고, 작은 표시가 붙는다 */
export function RowNote({ label, tip, tone = 'chip' }: { label: string; tip?: string; tone?: keyof typeof tones }) {
  const look = cx('inline-flex w-fit items-center gap-1 whitespace-nowrap', tones[tone])
  if (tip === undefined) return <span className={look}>{label}</span>
  return (
    <Tip text={tip}>
      <button type="button" className={cx(look, 'cursor-help')}>
        {label}
        <Info aria-hidden="true" className="size-3 flex-none" />
      </button>
    </Tip>
  )
}
