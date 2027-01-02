import { Check, CircleAlert, Info, TriangleAlert, Unplug, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Button } from './Button'
import { cx } from './cx'
import { IconButton } from './IconButton'
import { toastClampChars, toastMaxActions, toastMaxVisible, toastSuccessMs, toastUndoMs } from '../../config/notices'

export type ToastTone = 'info' | 'success' | 'warning' | 'error' | 'neutral'

export interface ToastData {
  id: string
  /** 같은 일을 말하는 알림. 상황이 바뀌면 이걸로 닫는다 */
  tag?: string
  tone: ToastTone
  title: string
  body?: string
  /** 긴 글(docker가 한 말)은 두 줄까지 보이고 펼친다 */
  clamp?: boolean
  icon?: ReactNode
  /** 되돌리기가 있는 성공 알림: 더 오래 떠 있는다 */
  undo?: boolean
  /** 두 개까지 */
  actions?: { label: string; icon?: ReactNode; onClick: () => void }[]
}

const tones: Record<ToastTone, { className: string; icon: ReactNode }> = {
  info: { className: 'bg-accent-soft text-accent-ink', icon: <Info /> },
  success: { className: 'bg-success-soft text-success', icon: <Check /> },
  warning: { className: 'bg-warning-soft text-warning', icon: <TriangleAlert /> },
  error: { className: 'bg-danger-soft text-danger', icon: <CircleAlert /> },
  neutral: { className: 'bg-surface-hover text-ink-secondary', icon: <Unplug /> }
}

export function useToasts() {
  const [toasts, setToasts] = useState<ToastData[]>([])
  const next = useRef(0)
  const push = useCallback((toast: Omit<ToastData, 'id'>) => {
    const id = `toast-${++next.current}`
    // 같은 것을 두고 한 말은 쌓지 않고 그 자리에서 바꾼다
    setToasts((all) => {
      const at = toast.tag ? all.findIndex((t) => t.tag === toast.tag) : -1
      return at < 0 ? [...all, { ...toast, id }] : all.map((t, i) => (i === at ? { ...toast, id } : t))
    })
  }, [])
  const dismiss = useCallback((id: string) => {
    setToasts((all) => all.filter((t) => t.id !== id))
  }, [])
  const dismissTag = useCallback((tag: string) => {
    setToasts((all) => (all.some((t) => t.tag === tag) ? all.filter((t) => t.tag !== tag) : all))
  }, [])
  /** id를 그대로 둬서 같은 알림의 글만 바뀐다 */
  const update = useCallback((tag: string, changes: Partial<Omit<ToastData, 'id'>>) => {
    setToasts((all) => (all.some((t) => t.tag === tag) ? all.map((t) => (t.tag === tag ? { ...t, ...changes } : t)) : all))
  }, [])
  /** 다른 화면으로 옮기면 성공 알림은 볼 일이 끝났다 */
  const clearSuccess = useCallback(() => {
    setToasts((all) => (all.some((t) => t.tone === 'success') ? all.filter((t) => t.tone !== 'success') : all))
  }, [])
  return { toasts, push, dismiss, dismissTag, update, clearSuccess }
}

/** 자리는 부모가 정한다. 확인 창의 막(z-40)보다 아래에 둔다. 최신이 아래. 넘친 오래된 것은 접어 두고 자리가 나면 다시 보여준다 */
export function ToastStack({
  toasts,
  onDismiss,
  closeLabel = '닫기'
}: {
  toasts: ToastData[]
  onDismiss: (id: string) => void
  closeLabel?: string
}) {
  const stack = useRef<HTMLDivElement>(null)
  // 키보드로 알림에 들어오기 전에 있던 자리
  const before = useRef<HTMLElement | null>(null)
  const outside = (target: EventTarget | null): target is HTMLElement =>
    target instanceof HTMLElement && !stack.current?.contains(target)
  const closeButtons = (): HTMLElement[] => [
    ...(stack.current?.querySelectorAll<HTMLElement>('[data-toast-close]') ?? [])
  ]

  // 키보드로 닫으면 누르던 버튼이 사라지므로 포커스를 옮겨 준다
  const closeByKeyboard = (id: string, button: HTMLElement): void => {
    const index = closeButtons().indexOf(button)
    flushSync(() => onDismiss(id))
    const rest = closeButtons()
    const next = rest[Math.min(index, rest.length - 1)] ?? before.current
    if (next?.isConnected) next.focus()
  }

  return (
    <div
      ref={stack}
      aria-live="polite"
      className="flex flex-col items-end gap-2"
      onFocus={(event) => {
        if (outside(event.relatedTarget)) before.current = event.relatedTarget
      }}
      onBlur={(event) => {
        if (outside(event.relatedTarget)) before.current = null
      }}
    >
      {toasts.slice(-toastMaxVisible).map((toast) => (
        <Toast
          key={toast.id}
          toast={toast}
          onDismiss={onDismiss}
          onCloseByKeyboard={closeByKeyboard}
          closeLabel={closeLabel}
        />
      ))}
    </div>
  )
}

function Toast({
  toast,
  onDismiss,
  onCloseByKeyboard,
  closeLabel
}: {
  toast: ToastData
  onDismiss: (id: string) => void
  onCloseByKeyboard: (id: string, button: HTMLElement) => void
  closeLabel: string
}) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const remaining = useRef(toast.undo ? toastUndoMs : toastSuccessMs)
  const paused = hovered || focused
  const [open, setOpen] = useState(false)
  const { id, tone } = toast

  useEffect(() => {
    if (tone !== 'success' || paused) return
    const started = Date.now()
    const timer = window.setTimeout(() => onDismiss(id), remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current -= Date.now() - started
    }
  }, [id, tone, paused, onDismiss])

  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
      className="flex w-85 max-w-full items-start gap-3 rounded-lg border border-line-pop bg-surface p-3 pl-3.5 text-ink shadow-pop motion-safe:animate-pop"
    >
      <span
        aria-hidden="true"
        className={cx('flex size-7 flex-none items-center justify-center rounded-full [&_svg]:size-3.5', tones[tone].className)}
      >
        {toast.icon ?? tones[tone].icon}
      </span>
      <div className="min-w-0 flex-1 break-words">
        <p className="pt-1 text-body-strong break-keep">{toast.title}</p>
        {toast.body && <p className={cx('mt-0.5 text-small break-keep text-ink-secondary', toast.clamp && 'select-text', toast.clamp && !open && 'line-clamp-2')}>{toast.body}</p>}
        {toast.clamp && toast.body && toast.body.length > toastClampChars && (
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-0.5 cursor-pointer text-small text-ink-muted underline">
            {open ? '접기' : '전체 보기'}
          </button>
        )}
        {toast.actions && (
          <div className="mt-2 flex gap-2">
            {toast.actions.slice(0, toastMaxActions).map((action) => (
              <Button key={action.label} size="sm" icon={action.icon} onClick={action.onClick}>
                {action.label}
              </Button>
            ))}
          </div>
        )}
      </div>
      <IconButton
        size="sm"
        label={closeLabel}
        icon={<X />}
        data-toast-close
        // 마우스로 닫을 때는 사용자가 있던 자리에서 포커스를 가져오지 않는다
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => (event.detail === 0 ? onCloseByKeyboard(id, event.currentTarget) : onDismiss(id))}
      />
    </div>
  )
}
