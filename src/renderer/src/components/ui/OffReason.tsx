// 꺼진 버튼과 그 이유. disabled를 쓰면 키보드로 닿지 않아서, 포커스는 받고 눌러도 아무 일이 없게 한다.
// 이유는 말풍선(Tip)으로
import { cloneElement, type ReactElement, type SyntheticEvent } from 'react'
import { cx } from './cx'
import { Tip } from './Tip'

interface Control {
  'aria-describedby'?: string
  className?: string
  title?: string
}

// 기본 동작을 막으면 누름, 켜기, 폼 제출이 일어나지 않는다
const block = (event: SyntheticEvent): void => event.preventDefault()

/** children은 버튼 하나. reason이 없으면 감싸지 않는다. 감싸면 스위치의 켜짐 표시(data-state)를 덮는다 */
export function OffReason({ reason, children }: { reason: string | undefined; children: ReactElement<Control> }) {
  if (reason === undefined) return children
  return (
    <Tip text={reason}>
      {cloneElement(children, {
        'aria-disabled': true,
        title: undefined,
        onClick: block,
        className: cx(children.props.className, 'aria-disabled:cursor-not-allowed aria-disabled:opacity-45')
      } as Control)}
    </Tip>
  )
}
