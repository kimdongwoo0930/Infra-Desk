// 말풍선. 마우스를 올리거나 포커스가 오면 보이고, 화면 읽기 프로그램은 감싼 것의 설명으로 읽는다
import { Tooltip } from 'radix-ui'
import { cloneElement, useId, type ReactElement } from 'react'
import { tooltipDelayMs } from '../../config/notices'

/** children은 포커스를 받는 것 하나 (ref와 이벤트를 넘겨받아야 한다) */
export function Tip({
  text,
  side,
  children
}: {
  /** 없으면 말풍선이 없다. 감싼 것은 그대로라 생겼다 없어져도 다시 만들지 않는다 */
  text?: string
  side?: 'left' | 'right'
  children: ReactElement<{ 'aria-describedby'?: string }>
}) {
  const id = useId()
  return (
    <Tooltip.Provider delayDuration={tooltipDelayMs}>
      {/* 말풍선은 읽기만 하는 것이라 아래의 버튼을 누를 수 있게 비켜 준다 */}
      <Tooltip.Root disableHoverableContent>
        <Tooltip.Trigger asChild>{cloneElement(children, { 'aria-describedby': text ? id : undefined })}</Tooltip.Trigger>
        {text && (
          <>
            <span id={id} className="sr-only">
              {text}
            </span>
            <Tooltip.Portal>
              <Tooltip.Content
                // Radix가 화면 읽기용으로 한 벌 더 넣어 설명에 잇는다. 위의 글이 있어서 비워야 두 번 읽지 않는다
                aria-label=" "
                data-tip
                side={side}
                sideOffset={4}
                collisionPadding={8}
                className="pointer-events-none z-50 max-w-80 rounded-md border border-line-pop bg-surface px-2.5 py-1.5 text-small break-keep break-words whitespace-pre-line text-ink shadow-pop"
              >
                {text}
              </Tooltip.Content>
            </Tooltip.Portal>
          </>
        )}
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}
