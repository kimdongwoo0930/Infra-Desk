import type { ComponentProps, KeyboardEvent } from 'react'
import { cx } from './cx'
import { Field, inputClass, type FieldProps } from './Field'
import { isComposing } from './ime'

export type TextInputProps = FieldProps &
  Omit<ComponentProps<'input'>, 'className' | 'id'> & { mono?: boolean }

export function blockComposingEnter(event: KeyboardEvent<HTMLInputElement>): boolean {
  if (event.key !== 'Enter' || !isComposing(event.nativeEvent)) return false
  event.preventDefault() // 조합을 끝내는 Enter로 form이 제출되지 않게
  return true
}

export function TextInput({ label, hideLabel, hint, error, className, mono, onKeyDown, ...props }: TextInputProps) {
  return (
    <Field label={label} hideLabel={hideLabel} hint={hint} error={error} className={className}>
      {(control) => (
        <input
          type="text"
          spellCheck={false}
          className={cx(inputClass, 'w-full', mono ? 'text-code' : 'text-body')}
          onKeyDown={(event) => {
            if (!blockComposingEnter(event)) onKeyDown?.(event)
          }}
          {...control}
          {...props}
        />
      )}
    </Field>
  )
}
