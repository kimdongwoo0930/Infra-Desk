import { Check, Minus } from 'lucide-react'
import { Checkbox as Primitive } from 'radix-ui'
import { useId, type ReactNode } from 'react'
import { cx } from './cx'

export interface CheckboxProps {
  checked: boolean | 'indeterminate'
  onCheckedChange: (checked: boolean) => void
  /** 글이 없으면 aria-label을 꼭 준다 */
  label?: ReactNode
  hint?: ReactNode
  'aria-label'?: string
  disabled?: boolean
  className?: string
}

export function Checkbox({ checked, onCheckedChange, label, hint, disabled, className, ...props }: CheckboxProps) {
  const id = useId()
  return (
    <div className={cx('flex items-start gap-2', disabled && 'opacity-45', className)}>
      <Primitive.Root
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onCheckedChange(value === true)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="mt-0.5 flex size-4 flex-none cursor-pointer items-center justify-center rounded-sm border border-line-control bg-surface-input text-on-accent data-[state=checked]:border-accent data-[state=checked]:bg-accent data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent disabled:cursor-not-allowed"
        {...props}
      >
        <Primitive.Indicator>
          {checked === 'indeterminate' ? (
            <Minus className="size-3" strokeWidth={3} />
          ) : (
            <Check className="size-3" strokeWidth={3} />
          )}
        </Primitive.Indicator>
      </Primitive.Root>
      {label && (
        <div className="min-w-0">
          <label htmlFor={id} className={cx('block text-body', !disabled && 'cursor-pointer')}>
            {label}
          </label>
          {hint && (
            <p id={`${id}-hint`} className="text-small text-ink-muted">
              {hint}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
