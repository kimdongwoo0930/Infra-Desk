import { Eye, EyeOff } from 'lucide-react'
import { useState, type ComponentProps } from 'react'
import { cx } from './cx'
import { Field, inputClass, type FieldProps } from './Field'
import { blockComposingEnter } from './TextInput'

export type PasswordInputProps = FieldProps &
  Omit<ComponentProps<'input'>, 'className' | 'id' | 'type'> & {
    /** 눈 아이콘 버튼의 이름 */
    revealLabel: string
  }

export function PasswordInput({
  label,
  hideLabel,
  hint,
  error,
  className,
  revealLabel,
  onKeyDown,
  disabled,
  ...props
}: PasswordInputProps) {
  // 누르고 있는 동안만 보인다. 손을 떼거나 벗어나면 바로 가린다
  const [shown, setShown] = useState(false)
  const hide = (): void => setShown(false)
  return (
    <Field label={label} hideLabel={hideLabel} hint={hint} error={error} className={className}>
      {(control) => (
        <div className="relative">
          <input
            type={shown ? 'text' : 'password'}
            spellCheck={false}
            autoComplete="off"
            disabled={disabled}
            className={cx(inputClass, 'w-full pr-9 text-body')}
            onKeyDown={(event) => {
              if (!blockComposingEnter(event)) onKeyDown?.(event)
            }}
            {...control}
            {...props}
          />
          <button
            type="button"
            aria-label={revealLabel}
            title={revealLabel}
            aria-pressed={shown}
            disabled={disabled}
            onPointerDown={() => setShown(true)}
            onPointerUp={hide}
            onPointerLeave={hide}
            onPointerCancel={hide}
            onBlur={hide}
            onKeyDown={(event) => {
              if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault()
                setShown(true)
              }
            }}
            onKeyUp={hide}
            className="absolute top-0.5 right-0.5 flex size-control-sm cursor-pointer items-center justify-center rounded-sm text-ink-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            {shown ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
          </button>
        </div>
      )}
    </Field>
  )
}
