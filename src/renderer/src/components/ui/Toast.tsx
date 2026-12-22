import { Check, CircleAlert, Info, TriangleAlert, Unplug, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from './Button'
import { cx } from './cx'
import { IconButton } from './IconButton'

export type ToastTone = 'info' | 'success' | 'warning' | 'error' | 'neutral'

export interface ToastData {
  id: string
  tone: ToastTone
  title: string
  body?: string
  icon?: ReactNode
  /** 두 개까지 */
  actions?: { label: string; onClick: () => void }[]
}

/** 성공 알림이 떠 있는 시간 */
const SUCCESS_MS = 4000
const MAX_VISIBLE = 3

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
    setToasts((all) => [...all, { ...toast, id }])
  }, [])
  const dismiss = useCallback((id: string) => {
    setToasts((all) => all.filter((t) => t.id !== id))
  }, [])
  return { toasts, push, dismiss }
}

/** 자리는 부모가 정한다. 최신이 아래. 넘친 오래된 것은 접어 두고 자리가 나면 다시 보여준다 */
export function ToastStack({
  toasts,
  onDismiss,
  closeLabel = '닫기'
}: {
  toasts: ToastData[]
  onDismiss: (id: string) => void
  closeLabel?: string
}) {
  return (
    <div aria-live="polite" className="flex flex-col items-end gap-2">
      {toasts.slice(-MAX_VISIBLE).map((toast) => (
        <Toast key={toast.id} toast={toast} onDismiss={onDismiss} closeLabel={closeLabel} />
      ))}
    </div>
  )
}

function Toast({
  toast,
  onDismiss,
  closeLabel
}: {
  toast: ToastData
  onDismiss: (id: string) => void
  closeLabel: string
}) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const remaining = useRef(SUCCESS_MS)
  const paused = hovered || focused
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
      className="flex w-85 max-w-full items-start gap-3 rounded-lg border border-line bg-surface p-3 pl-3.5 text-ink shadow-pop motion-safe:animate-pop"
    >
      <span
        aria-hidden="true"
        className={cx('flex size-7 flex-none items-center justify-center rounded-full [&_svg]:size-3.5', tones[tone].className)}
      >
        {toast.icon ?? tones[tone].icon}
      </span>
      <div className="min-w-0 flex-1 break-words">
        <p className="pt-1 text-body-strong">{toast.title}</p>
        {toast.body && <p className="mt-0.5 text-small text-ink-secondary">{toast.body}</p>}
        {toast.actions && (
          <div className="mt-2 flex gap-2">
            {toast.actions.slice(0, 2).map((action) => (
              <Button key={action.label} size="sm" onClick={action.onClick}>
                {action.label}
              </Button>
            ))}
          </div>
        )}
      </div>
      <IconButton size="sm" label={closeLabel} icon={<X />} onClick={() => onDismiss(id)} />
    </div>
  )
}
