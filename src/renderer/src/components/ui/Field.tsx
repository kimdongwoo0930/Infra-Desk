import { useId, type ReactNode } from 'react'
import { cx } from './cx'

export interface FieldProps {
  label: string
  hint?: ReactNode
  error?: string
  className?: string
}

export interface ControlProps {
  id: string
  'aria-describedby': string | undefined
  'aria-invalid': true | undefined
}

/** 이름표는 위, 도움말과 오류는 아래. 오류가 있으면 도움말 자리에 오류를 보여준다 */
export function Field({
  label,
  hint,
  error,
  className,
  children
}: FieldProps & { children: (control: ControlProps) => ReactNode }) {
  const id = useId()
  const messageId = `${id}-message`
  const message = error || hint
  return (
    <div className={cx('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-label text-ink-secondary">
        {label}
      </label>
      {children({
        id,
        'aria-describedby': message ? messageId : undefined,
        'aria-invalid': error ? true : undefined
      })}
      {/* 나중에 생긴 오류도 읽히도록 자리는 항상 둔다 */}
      <p
        id={messageId}
        aria-live="polite"
        className={cx('text-small', error ? 'text-danger' : 'text-ink-muted', !message && 'sr-only')}
      >
        {message}
      </p>
    </div>
  )
}

export const inputClass =
  'h-control-md w-full min-w-0 rounded-md border border-line-control bg-surface-input px-2.5 text-ink placeholder:text-ink-muted focus:border-accent focus:ring-3 focus:ring-accent-soft aria-invalid:border-danger disabled:cursor-not-allowed disabled:opacity-45'
