import type { ComponentProps, ReactNode } from 'react'
import { cx } from './cx'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-outline'
export type ButtonSize = 'md' | 'sm'

const variants: Record<ButtonVariant, string> = {
  primary: 'border-transparent bg-primary text-on-primary',
  secondary: 'border-line-control text-ink enabled:hover:bg-surface-hover',
  ghost: 'border-transparent font-medium text-ink-secondary enabled:hover:bg-surface-hover enabled:hover:text-ink',
  /** 채운 빨강은 확인 창 안에서만 */
  danger: 'border-transparent bg-danger text-on-danger',
  'danger-outline': 'border-danger text-danger enabled:hover:bg-danger-soft'
}

const base =
  'inline-flex flex-none cursor-pointer items-center justify-center gap-1.5 border whitespace-nowrap select-none disabled:cursor-not-allowed disabled:opacity-45 motion-safe:transition-colors [&_svg]:size-3.5 [&_svg]:flex-none'

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: ReactNode
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type="button"
      className={cx(
        base,
        size === 'md'
          ? 'h-control-md rounded-md px-3 text-body-strong'
          : 'h-control-sm rounded-sm px-2.5 text-label',
        variants[variant],
        className
      )}
      {...props}
    >
      {icon}
      {children}
    </button>
  )
}
