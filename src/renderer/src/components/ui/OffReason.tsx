// 꺼진 버튼과 그 이유. disabled를 쓰면 키보드로 닿지 않아서, 포커스는 받고 눌러도 아무 일이 없게 한다.
// 이유는 마우스를 올리거나 포커스가 오면 보이고, 화면 읽기 프로그램은 버튼의 설명으로 읽는다
import { Tooltip } from 'radix-ui'
import { cloneElement, useId, type ReactElement, type SyntheticEvent } from 'react'
import { cx } from './cx'
import { tooltipDelayMs } from '../../config/notices'

interface Control {
  className?: string
  title?: string
}

// 기본 동작을 막으면 누름, 켜기, 폼 제출이 일어나지 않는다
const block = (event: SyntheticEvent): void => event.preventDefault()

/** children은 버튼 하나. reason이 없으면 감싸지 않는다. 감싸면 스위치의 켜짐 표시(data-state)를 덮는다 */
export function OffReason({ reason, children }: { reason: string | undefined; children: ReactElement<Control> }) {
  const id = useId()
  if (reason === undefined) return children
  return (
    <Tooltip.Provider delayDuration={tooltipDelayMs}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          {cloneElement(children, {
            'aria-disabled': true,
            'aria-describedby': id,
            title: undefined,
            onClick: block,
            className: cx(children.props.className, 'aria-disabled:cursor-not-allowed aria-disabled:opacity-45')
          } as Control)}
        </Tooltip.Trigger>
        <span id={id} className="sr-only">
          {reason}
        </span>
        <Tooltip.Portal>
          <Tooltip.Content
            // Radix가 화면 읽기용으로 한 벌 더 넣어 설명에 잇는다. 위의 글이 있어서 비워야 두 번 읽지 않는다
            aria-label=" "
            sideOffset={4}
            collisionPadding={8}
            className="z-50 rounded-md border border-line-pop bg-surface px-2.5 py-1.5 text-small text-ink shadow-pop"
          >
            {reason}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}
