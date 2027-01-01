// 좁으면 가운데를 줄이는 이름: 앞은 …로 잘리고 끝은 늘 남는다
import { nameTailChars } from '../../config/notices'
import { cx } from './cx'

export function Mid({ text, className, title }: { text: string; className?: string; title?: string }) {
  const chars = Array.from(text)
  if (chars.length <= nameTailChars * 2)
    return (
      <span title={title} className={cx('min-w-0 truncate', className)}>
        {text}
      </span>
    )
  return (
    <span title={title} className={cx('flex min-w-0 overflow-hidden', className)}>
      {/* 둘로 나눈 글은 눈으로만. 읽어 주는 글과 이름표는 하나. 앞이 먼저 줄고, 아주 좁아도 첫 글자와 …은 남는다 */}
      <span aria-hidden="true" className="min-w-[2em] shrink-[999] truncate whitespace-pre">
        {chars.slice(0, -nameTailChars).join('')}
      </span>
      {/* 끝도 다 못 놓으면 왼쪽부터 가린다 */}
      <span aria-hidden="true" className="flex min-w-0 justify-end overflow-hidden">
        <span className="flex-none whitespace-pre">{chars.slice(-nameTailChars).join('')}</span>
      </span>
      <span className="sr-only">{text}</span>
    </span>
  )
}
