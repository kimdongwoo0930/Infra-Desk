import type { ComponentProps, ReactNode } from 'react'
import { cx } from './cx'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-outline'
export type ButtonSize = 'md' | 'sm'

const variants: Record<ButtonVariant, string> = {
  primary: 'border-transparent bg-primary text-on-primary',
  secondary: 'border-line-control text-ink enabled:not-aria-disabled:hover:bg-surface-hover',
  ghost: 'border-transparent font-medium text-ink-secondary enabled:not-aria-disabled:hover:bg-surface-hover enabled:not-aria-disabled:hover:text-ink',
  /** 채운 빨강은 확인 창 안에서만 */
  danger: 'border-transparent bg-danger text-on-danger',
  'danger-outline': 'border-danger text-danger enabled:not-aria-disabled:hover:bg-danger-soft'
}

const base =
  'inline-flex flex-none cursor-pointer items-center justify-center gap-1.5 border whitespace-nowrap select-none disabled:cursor-not-allowed disabled:opacity-45 motion-safe:transition-colors [&_svg]:size-3.5 [&_svg]:flex-none'

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: ReactNode
  /** 아이콘만 있는 정사각형. 좌우 여백이 없다 */
  square?: boolean
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  square,
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type="button"
      className={cx(
        base,
        size === 'md' ? 'h-control-md rounded-md text-body-strong' : 'h-control-sm rounded-sm text-label',
        square ? (size === 'md' ? 'w-control-md' : 'w-control-sm') : size === 'md' ? 'px-3' : 'px-2.5',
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
