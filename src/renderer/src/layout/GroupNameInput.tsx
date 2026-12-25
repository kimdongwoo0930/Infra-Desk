// 그룹 이름을 그 자리에서 입력한다. Enter나 다른 곳 누르기로 저장, Esc 취소
import { useEffect, useId, useRef, useState } from 'react'
import { isComposing } from '../components/ui/ime'
import { cx } from '../components/ui/cx'
import { inputClass } from '../components/ui/Field'
import { nameMaxChars } from '../../../shared/config/limits'

export function GroupNameInput({
  label,
  initial,
  onSubmit,
  onClose,
  emptyMessage = '그룹 이름을 넣어주세요'
}: {
  emptyMessage?: string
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
  /** 끝난 뒤에 오는 blur는 무시한다 */
  const done = useRef(false)
  const id = useId()

  useEffect(() => input.current?.select(), [])

  const close = (restore: boolean): void => {
    done.current = true
    onClose(restore)
  }

  /** byBlur: 다른 곳을 눌러서 저장. 비었거나 겹치면 저장하지 않고 닫는다 */
  const submit = async (byBlur: boolean): Promise<void> => {
    if (busy.current || done.current) return
    if (byBlur && (!name.trim() || name.trim() === initial)) return close(false)
    busy.current = true
    const message = name.trim() ? await onSubmit(name) : emptyMessage
    busy.current = false
    // 저장하는 사이에 다른 곳을 눌렀는지
    const left = byBlur || document.activeElement !== input.current
    if (!message) close(!left)
    else if (left) close(false)
    else setError(message)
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
        maxLength={nameMaxChars}
        value={name}
        onChange={(event) => {
          setName(event.target.value)
          setError(null)
        }}
        onBlur={() => {
          // 다른 앱으로 넘어갈 때는 입력 중인 채로 둔다
          if (document.activeElement !== input.current) void submit(true)
        }}
        onKeyDown={(event) => {
          if (isComposing(event.nativeEvent)) return
          if (event.key === 'Enter') void submit(false)
          if (event.key === 'Escape') {
            event.stopPropagation()
            close(true)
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
