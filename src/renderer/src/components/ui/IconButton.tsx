import type { ComponentProps, ReactNode } from 'react'
import type { ButtonSize, ButtonVariant } from './Button'
import { Button } from './Button'
import { cx } from './cx'

export interface IconButtonProps extends Omit<ComponentProps<'button'>, 'children' | 'aria-label'> {
  /** 화면 읽기 프로그램과 마우스 올림에 쓰는 이름 */
  label: string
  icon: ReactNode
  variant?: ButtonVariant
  size?: ButtonSize
}

export function IconButton({
  label,
  icon,
  variant = 'ghost',
  size = 'md',
  className,
  ...props
}: IconButtonProps) {
  return (
    <Button
      variant={variant}
      size={size}
      aria-label={label}
      title={label}
      icon={icon}
      className={cx(size === 'md' ? 'w-control-md px-0' : 'w-control-sm px-0', className)}
      {...props}
    />
  )
}
