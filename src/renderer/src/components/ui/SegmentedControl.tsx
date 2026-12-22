import { ToggleGroup } from 'radix-ui'
import type { ReactNode } from 'react'

export interface SegmentedControlProps<T extends string> {
  /** 무엇을 고르는지 (화면 읽기 프로그램용) */
  label: string
  value: T
  onValueChange: (value: T) => void
  options: { value: T; label: string; icon?: ReactNode; disabled?: boolean }[]
}

export function SegmentedControl<T extends string>({ label, value, onValueChange, options }: SegmentedControlProps<T>) {
  return (
    <ToggleGroup.Root
      type="single"
      aria-label={label}
      value={value}
      // 고른 것을 다시 눌러도 비지 않게
      onValueChange={(next) => next && onValueChange(next as T)}
      className="inline-flex gap-0.5 rounded-md border border-line bg-surface-sunken p-px"
    >
      {options.map((option) => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className="inline-flex h-control-sm cursor-pointer items-center gap-1.5 rounded-sm border border-transparent px-3 text-body whitespace-nowrap text-ink-secondary disabled:cursor-not-allowed disabled:opacity-45 data-[state=on]:border-line-control data-[state=on]:bg-surface-hover data-[state=on]:font-semibold data-[state=on]:text-ink [&_svg]:size-3.5"
        >
          {option.icon}
          {option.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  )
}
