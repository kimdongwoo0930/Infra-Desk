// 트리 줄에서 바로 이름을 적는 칸. Enter나 다른 곳을 누르면 끝내고, Esc와 빈 칸, 그대로인 이름은 그만둔다
import { useEffect, useId, useRef, useState } from 'react'
import { splitName } from '../../../../shared/rules/fileName'
import { isComposing } from '../../components/ui/ime'
import { cancelEdit, submitEdit, useWork } from './store'

export function NameInput({ initial = '', label, folder = false, onDone }: { initial?: string; label: string; folder?: boolean; onDone: (path?: string) => void }) {
  const [value, setValue] = useState(initial)
  const error = useWork((s) => s.edit?.error)
  const sending = useWork((s) => s.edit?.sending === true)
  const input = useRef<HTMLInputElement>(null)
  const id = useId()

  useEffect(() => {
    // 메뉴가 닫히며 포커스를 돌려준 뒤에 잡는다
    const timer = setTimeout(() => {
      const box = input.current
      if (!box) return
      box.focus()
      // 확장자는 두고 이름만
      box.setSelectionRange(0, folder ? box.value.length : splitName(box.value)[0].length)
    })
    return () => clearTimeout(timer)
  }, [folder])

  // 비밀번호 창에서 그만두고 돌아왔으면 이어서 적게
  const waited = useRef(false)
  useEffect(() => {
    const back = waited.current && !sending
    waited.current = sending
    if (!back) return
    const timer = setTimeout(() => input.current?.focus())
    return () => clearTimeout(timer)
  }, [sending])

  return (
    <div className="relative min-w-0 flex-1">
      <input
        ref={input}
        type="text"
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? id : undefined}
        spellCheck={false}
        readOnly={sending}
        value={value}
        onChange={(event) => {
          setValue(event.target.value)
          if (error) useWork.setState((s) => ({ edit: s.edit && { ...s.edit, error: undefined } }))
        }}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          // 트리의 단축키가 받지 않게
          event.stopPropagation()
          if (isComposing(event.nativeEvent)) return
          if (event.key === 'Escape') {
            cancelEdit()
            onDone()
          }
          if (event.key === 'Enter') void submitEdit(value).then((path) => (path !== undefined || !useWork.getState().edit) && onDone(path))
        }}
        // 다른 곳을 누르면 Enter처럼. 창을 바꾼 것은 그대로 둔다
        onBlur={() => {
          const { edit } = useWork.getState()
          if (!document.hasFocus() || !edit || edit.sending) return
          if (!value.trim() || value === initial) return cancelEdit()
          void submitEdit(value, true)
        }}
        // 트리 줄에 들어가게 보통 입력칸보다 낮다
        className="h-6 w-full min-w-0 rounded-sm border border-accent bg-surface-input px-1 text-ink focus:outline-hidden aria-invalid:border-danger"
      />
      {error && (
        <p id={id} role="alert" className="absolute inset-x-0 top-full z-10 rounded-b-sm border border-line bg-surface px-2 py-1 text-small whitespace-normal text-danger shadow-dialog">
          {error}
        </p>
      )}
    </div>
  )
}
