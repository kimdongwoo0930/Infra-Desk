import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from './Button'
import { Checkbox } from './Checkbox'
import { DialogFrame } from './DialogFrame'

interface Base {
  open: boolean
  onCancel: () => void
  /** 질문으로 */
  title: string
  description: ReactNode
  /** 바뀌는 것 목록 */
  items?: ReactNode[]
  /** 항목 앞에 점을 붙인다. 파일 경로 목록에는 쓰지 않는다 */
  bullets?: boolean
  cancelLabel: string
  confirmLabel: string
}

export type ConfirmDialogProps = Base &
  (
    | {
        tone?: 'normal'
        /** 주면 "다음부터 묻지 않기"가 보인다 */
        dontAskLabel?: string
        /** dontAsk는 확인을 눌렀을 때만 전달된다 */
        onConfirm: (dontAsk: boolean) => void
      }
    | { tone: 'danger'; dontAskLabel?: never; onConfirm: () => void }
  )

export function ConfirmDialog(props: ConfirmDialogProps) {
  const { open, onCancel, title, description, items, bullets, cancelLabel, confirmLabel } = props
  const cancel = useRef<HTMLButtonElement>(null)
  const [dontAsk, setDontAsk] = useState(false)

  useEffect(() => {
    if (open) setDontAsk(false)
  }, [open])

  return (
    <DialogFrame
      open={open}
      onClose={onCancel}
      title={title}
      role="alertdialog"
      className="w-100"
      // 실수로 Enter를 눌러도 안전하게 취소에 포커스
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        cancel.current?.focus()
      }}
    >
      <div className="text-body break-words text-ink-secondary">{description}</div>
      {items && items.length > 0 && (
        <ul className="max-h-40 flex-none overflow-y-auto rounded-md border border-line bg-bg px-3 py-2 text-body break-all">
          {items.map((item, index) => (
            <li key={index} className="flex gap-2">
              {bullets && <span aria-hidden="true">•</span>}
              <span className="min-w-0">{item}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        {props.tone !== 'danger' && props.dontAskLabel && (
          <Checkbox
            className="mr-auto"
            label={props.dontAskLabel}
            checked={dontAsk}
            onCheckedChange={setDontAsk}
          />
        )}
        <Button ref={cancel} onClick={onCancel}>
          {cancelLabel}
        </Button>
        <Button
          variant={props.tone === 'danger' ? 'danger' : 'primary'}
          onClick={() => (props.tone === 'danger' ? props.onConfirm() : props.onConfirm(dontAsk))}
        >
          {confirmLabel}
        </Button>
      </div>
    </DialogFrame>
  )
}
