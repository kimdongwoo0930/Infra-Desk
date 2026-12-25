import { Switch as Primitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cx } from './cx'

export interface SwitchProps extends Omit<ComponentProps<typeof Primitive.Root>, 'aria-label' | 'checked' | 'onCheckedChange'> {
  label: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}

export function Switch({ label, className, ...props }: SwitchProps) {
  return (
    <Primitive.Root
      aria-label={label}
      className={cx(
        'relative h-5 w-8.5 flex-none cursor-pointer rounded-full bg-control-off data-[state=checked]:bg-accent disabled:cursor-not-allowed disabled:opacity-45',
        className
      )}
      {...props}
    >
      <Primitive.Thumb className="block size-4 translate-x-0.5 rounded-full bg-ink motion-safe:transition-transform data-[state=checked]:translate-x-4 data-[state=checked]:bg-on-accent" />
    </Primitive.Root>
  )
}
