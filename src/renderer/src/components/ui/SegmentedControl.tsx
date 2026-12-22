// 둘 이상 중 하나를 고르는 칸. 화살표로 옮기면 바로 골라진다
import { RadioGroup } from 'radix-ui'
import type { ReactNode } from 'react'

export interface SegmentedControlProps<T extends string> {
  /** 무엇을 고르는지 (화면 읽기 프로그램용) */
  label: string
  value: T
  onValueChange: (value: T) => void
  options: { value: T; label: string; icon?: ReactNode; badge?: ReactNode; disabled?: boolean }[]
}

export function SegmentedControl<T extends string>({ label, value, onValueChange, options }: SegmentedControlProps<T>) {
  return (
    <RadioGroup.Root
      aria-label={label}
      value={value}
      orientation="horizontal"
      onValueChange={(next) => onValueChange(next as T)}
      className="inline-flex max-w-full flex-wrap gap-0.5 rounded-md border border-line bg-surface-sunken p-px"
    >
      {options.map((option) => (
        <RadioGroup.Item
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className="inline-flex h-control-sm cursor-pointer items-center gap-1.5 rounded-sm border border-transparent px-3 text-body whitespace-nowrap text-ink-secondary disabled:cursor-not-allowed disabled:opacity-45 data-[state=checked]:border-line-control data-[state=checked]:bg-surface-hover data-[state=checked]:font-semibold data-[state=checked]:text-ink [&_svg]:size-3.5"
        >
          {option.icon}
          {option.label}
          {option.badge}
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  )
}
