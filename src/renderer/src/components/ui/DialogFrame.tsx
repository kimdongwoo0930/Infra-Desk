// 확인 창과 입력 창이 같이 쓰는 틀
import { Dialog } from 'radix-ui'
import { useRef, type ComponentProps, type ReactNode } from 'react'
import { cx } from './cx'
import { isComposing } from './ime'

export type DialogFrameProps = Omit<ComponentProps<typeof Dialog.Content>, 'title'> & {
  open: boolean
  onClose: () => void
  title: ReactNode
}

export function DialogFrame({
  open,
  onClose,
  title,
  className,
  children,
  onOpenAutoFocus,
  ...props
}: DialogFrameProps) {
  // Dialog.Trigger 없이 여닫으므로 연 곳을 직접 기억해 돌려준다
  const opener = useRef<HTMLElement | null>(null)
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-overlay" />
        <Dialog.Content
          aria-describedby={undefined}
          className={cx(
            // 글은 낱말째 꺾는다. 긴 낱말은 넘칠 때 안에서 꺾고, 경로는 쓰는 곳의 break-all이 아무 데서나 꺾는다
            'break-keep wrap-break-word fixed top-1/2 left-1/2 z-40 flex max-h-full max-w-full -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-lg border border-line-pop bg-surface p-5 text-ink shadow-dialog',
            className
          )}
          onOpenAutoFocus={(event) => {
            opener.current = document.activeElement as HTMLElement | null
            onOpenAutoFocus?.(event)
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            opener.current?.focus()
          }}
          onEscapeKeyDown={(event) => {
            if (isComposing(event)) event.preventDefault()
          }}
          {...props}
        >
          <Dialog.Title className="text-heading">{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
