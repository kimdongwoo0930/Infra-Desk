import type { ReactNode } from 'react'
import { DialogFrame } from './DialogFrame'

/** 내용을 입력하는 창. 바깥을 눌러도 닫지 않는다. Esc와 [취소]로 닫는다 */
export function Modal({
  open,
  onClose,
  title,
  actions,
  children
}: {
  open: boolean
  onClose: () => void
  title: string
  actions: ReactNode
  children: ReactNode
}) {
  return (
    <DialogFrame
      open={open}
      onClose={onClose}
      title={title}
      className="w-130"
      onInteractOutside={(event) => event.preventDefault()}
    >
      {children}
      <div className="mt-1 flex justify-end gap-2">{actions}</div>
    </DialogFrame>
  )
}
