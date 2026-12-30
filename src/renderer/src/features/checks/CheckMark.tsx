// 목록의 서버 옆 작은 삼각형. 말풍선에 확인할 것 전부. 심한 차례는 main이 정한다
import { TriangleAlert } from 'lucide-react'
import type { ServerCheck } from '../../../../shared/models/overview'
import { cx } from '../../components/ui/cx'
import { Tip } from '../../components/ui/Tip'
import { checkLine } from './text'

/** focusable: 버튼 안에서는 따로 포커스를 받지 않는다 */
export function CheckMark({ checks, focusable }: { checks: ServerCheck[] | undefined; focusable?: boolean }) {
  if (!checks?.length) return null
  return (
    <Tip text={checks.map(checkLine).join('\n')}>
      <span
        role="img"
        aria-label={`확인할 것 ${checks.length}개`}
        tabIndex={focusable ? 0 : undefined}
        className={cx('flex flex-none rounded-sm', checks.some((c) => c.danger) ? 'text-danger' : 'text-warning')}
      >
        <TriangleAlert aria-hidden="true" className="size-3.5" />
      </span>
    </Tip>
  )
}
