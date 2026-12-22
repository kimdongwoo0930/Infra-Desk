import { getNonce } from 'get-nonce'
import { Check, ChevronDown } from 'lucide-react'
import { Select as Primitive } from 'radix-ui'
import { cx } from './cx'
import { Field, inputClass, type FieldProps } from './Field'
import { popupClass, popupItemClass } from './popup'

export type SelectProps = FieldProps & {
  value: string
  onValueChange: (value: string) => void
  options: { value: string; label: string; disabled?: boolean }[]
  placeholder?: string
  disabled?: boolean
}

export function Select({
  label,
  hint,
  hideLabel,
  error,
  className,
  value,
  onValueChange,
  options,
  placeholder,
  disabled
}: SelectProps) {
  return (
    <Field label={label} hideLabel={hideLabel} hint={hint} error={error} className={className}>
      {(control) => (
        <Primitive.Root value={value} onValueChange={onValueChange} disabled={disabled}>
          <Primitive.Trigger
            className={cx(inputClass, 'flex w-full cursor-pointer items-center justify-between gap-2 text-left text-body')}
            title={options.find((option) => option.value === value)?.label}
            {...control}
          >
            <span className="min-w-0 truncate">
              <Primitive.Value placeholder={placeholder} />
            </span>
            <ChevronDown className="size-3 flex-none text-ink-muted" />
          </Primitive.Trigger>
          <Primitive.Portal>
            <Primitive.Content
              position="popper"
              sideOffset={4}
              collisionPadding={8}
              className={cx(popupClass, 'max-h-(--radix-select-content-available-height) w-(--radix-select-trigger-width)')}
            >
              <Primitive.Viewport nonce={getNonce()}>
                {options.map((option) => (
                  <Primitive.Item
                    key={option.value}
                    value={option.value}
                    disabled={option.disabled}
                    className={cx(popupItemClass, 'min-h-control-sm py-1')}
                  >
                    <span className="flex w-3.5 flex-none">
                      <Primitive.ItemIndicator>
                        <Check className="size-3.5" />
                      </Primitive.ItemIndicator>
                    </span>
                    <span className="min-w-0 wrap-anywhere">
                      <Primitive.ItemText>{option.label}</Primitive.ItemText>
                    </span>
                  </Primitive.Item>
                ))}
              </Primitive.Viewport>
            </Primitive.Content>
          </Primitive.Portal>
        </Primitive.Root>
      )}
    </Field>
  )
}
