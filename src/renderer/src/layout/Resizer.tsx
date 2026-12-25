// 패널 경계. 끌어서 폭을 바꾸고, 더블클릭하면 기본값, 화살표 키로도 조절한다
import { useRef } from 'react'
import { useReturnFocus } from '../lib/focus'
import { resizeKeyStepPx } from '../config/layout'

export interface ResizerProps {
  label: string
  /** 패널이 경계의 어느 쪽에 있나 */
  side: 'left' | 'right'
  width: number
  min: number
  max: number
  /** 끄는 동안 */
  onPreview: (width: number) => void
  /** 손을 뗐거나 키를 눌렀을 때 저장한다 */
  onCommit: (width: number) => void
  onReset: () => void
}

export function Resizer({ label, side, width, min, max, onPreview, onCommit, onReset }: ResizerProps) {
  const drag = useRef<{ x: number; width: number; last: number } | null>(null)
  const clamp = (value: number): number => Math.round(Math.min(max, Math.max(min, value)))
  const direction = side === 'left' ? 1 : -1
  const box = useReturnFocus<HTMLDivElement>()

  const end = (): void => {
    const current = drag.current
    drag.current = null
    if (current && current.last !== current.width) onCommit(current.last)
  }

  return (
    <div ref={box} className="relative z-10 w-0 flex-none">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuenow={width}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        className="absolute inset-y-0 -left-1 w-2 cursor-col-resize touch-none -outline-offset-2 hover:bg-accent-soft"
        onDoubleClick={onReset}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { x: event.clientX, width, last: width }
        }}
        onPointerMove={(event) => {
          if (!drag.current) return
          drag.current.last = clamp(drag.current.width + (event.clientX - drag.current.x) * direction)
          onPreview(drag.current.last)
        }}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          const next = clamp(width + (event.key === 'ArrowRight' ? resizeKeyStepPx : -resizeKeyStepPx) * direction)
          // 더 넓힐 수 없는 창에서는 저장된 폭을 건드리지 않는다
          if (next !== width) onCommit(next)
        }}
      />
    </div>
  )
}
