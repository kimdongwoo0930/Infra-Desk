// 그룹 이름을 그 자리에서 입력한다. Enter 저장, Esc 취소
import { useEffect, useId, useRef, useState } from 'react'
import { isComposing } from '../components/ui/ime'
import { cx } from '../components/ui/cx'
import { inputClass } from '../components/ui/Field'

export function GroupNameInput({
  label,
  initial,
  onSubmit,
  onClose
}: {
  label: string
  initial: string
  /** 실패하면 칸 아래에 보여줄 글 */
  onSubmit: (name: string) => Promise<string | null>
  /** restore: 키보드로 끝내서 포커스를 돌려줘야 하는지 */
  onClose: (restore: boolean) => void
}) {
  const [name, setName] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const busy = useRef(false)
  const id = useId()

  useEffect(() => input.current?.select(), [])

  const submit = async (): Promise<void> => {
    if (busy.current) return
    busy.current = true
    const message = name.trim() ? await onSubmit(name) : '그룹 이름을 넣어주세요'
    busy.current = false
    if (message) setError(message)
    else onClose(true)
  }

  return (
    <div className="px-1 py-0.5">
      <input
        ref={input}
        autoFocus
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? id : undefined}
        spellCheck={false}
        value={name}
        onChange={(event) => {
          setName(event.target.value)
          setError(null)
        }}
        onBlur={() => !busy.current && onClose(false)}
        onKeyDown={(event) => {
          if (isComposing(event.nativeEvent)) return
          if (event.key === 'Enter') void submit()
          if (event.key === 'Escape') {
            event.stopPropagation()
            onClose(true)
          }
        }}
        className={cx(inputClass, 'w-full text-body')}
      />
      {error && (
        <p id={id} role="alert" className="mt-1 px-1 text-small text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
