import { useEffect, useState } from 'react'
import { cx } from './cx'
import { Field, inputClass, type FieldProps } from './Field'
import { isComposing } from './ime'

export type NumberInputProps = FieldProps & {
  value: number
  min: number
  max: number
  unit: string
  /** 범위를 벗어났을 때 보여줄 글 */
  rangeError: string
  disabled?: boolean
  /** 칸을 벗어나거나 Enter를 눌렀을 때, 범위 안의 정수만 알린다 */
  onCommit: (value: number) => void
}

export function NumberInput({
  label,
  hint,
  error,
  className,
  value,
  min,
  max,
  unit,
  rangeError,
  disabled,
  onCommit
}: NumberInputProps) {
  // 입력 중에는 글자 그대로 둔다. 빈 칸을 0으로 바꾸지 않는다
  const [draft, setDraft] = useState(String(value))
  const [invalid, setInvalid] = useState(false)

  useEffect(() => {
    setDraft(String(value))
    setInvalid(false)
  }, [value])

  const commit = (): void => {
    if (draft.trim() === '') {
      setDraft(String(value))
      setInvalid(false)
      return
    }
    // 1e2, 0x10 같은 표기는 받지 않는다
    const next = /^-?\d+(\.0+)?$/.test(draft.trim()) ? Number(draft) : NaN
    const ok = next >= min && next <= max
    setInvalid(!ok)
    if (!ok) return
    setDraft(String(next)) // 10.0처럼 같은 값을 넣어도 정리한다
    if (next !== value) onCommit(next)
  }

  return (
    <Field label={label} hint={hint} error={invalid ? rangeError : error} className={className}>
      {(control) => (
        <div className="flex items-center gap-2">
          <input
            type="text"
            inputMode="numeric"
            disabled={disabled}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
              setInvalid(false)
            }}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !isComposing(event.nativeEvent)) commit()
            }}
            className={cx(inputClass, 'w-18 flex-none text-code')}
            {...control}
          />
          <span className="text-body text-ink-muted">{unit}</span>
        </div>
      )}
    </Field>
  )
}
