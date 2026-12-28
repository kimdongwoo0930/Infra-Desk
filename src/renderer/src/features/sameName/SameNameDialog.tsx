// 같은 이름이 있을 때. 하나씩 묻고, 남은 것에도 같게 할 수 있다
import { RadioGroup } from 'radix-ui'
import { useEffect, useId, useRef, useState } from 'react'
import { splitName } from '../../../../shared/rules/fileName'
import { revealed } from '../../../../shared/rules/text'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { cx } from '../../components/ui/cx'
import { DialogFrame } from '../../components/ui/DialogFrame'
import { inputClass } from '../../components/ui/Field'
import { isComposing } from '../../components/ui/ime'
import { serverLabel } from '../../lib/serverAddress'
import { useData } from '../../stores/data'
import type { Do } from '../transfer/answers'
import { useSameName, type Asked } from './store'

export function SameNameDialog() {
  const asked = useSameName((s) => s.asked)
  const server = useData((s) => s.servers.find((one) => one.id === asked?.serverId))
  // 창이 뜬 채 서버가 목록에서 지워지면 닫는다
  const removed = asked !== null && !server
  useEffect(() => {
    if (removed) asked.answer(undefined)
  }, [removed])
  return asked && server ? <Question key={asked.id} asked={asked} server={serverLabel(server)} /> : null
}

function whenText(at: number): string {
  if (!at) return '알 수 없음'
  const date = new Date(at)
  const time = date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  if (date.toDateString() === new Date().toDateString()) return `오늘 ${time}`
  return date.toLocaleDateString('ko-KR', { ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }), month: 'long', day: 'numeric' })
}

function Question({ asked, server }: { asked: Asked; server: string }) {
  const { there, coming, rename, options, answer } = asked
  const [choice, setChoice] = useState<Do>(asked.initial)
  const [all, setAll] = useState(false)
  const [name, setName] = useState(rename.suggested)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const rest = asked.rest(choice)
  const newer = coming.modifiedAt > there.modifiedAt
  /** 늦게 온 검사의 답은 버린다 */
  const checked = useRef(0)

  const check = async (value: string): Promise<boolean | undefined> => {
    const mine = ++checked.current
    const why = await rename.check(value)
    if (mine !== checked.current) return undefined
    setError(why)
    return why === null
  }

  /** 확장자는 두고 이름만 고른다 */
  const enter = (): void => {
    const box = input.current
    if (!box) return
    box.focus()
    box.setSelectionRange(0, rename.isFolder ? box.value.length : splitName(box.value)[0].length)
  }

  const submit = async (): Promise<void> => {
    if (choice === 'rename' && !(await check(name))) return
    answer({ do: choice, name: name.trim(), all: all && rest > 0 })
  }

  return (
    <DialogFrame
      open
      onClose={() => answer(undefined)}
      title={asked.title}
      className="w-110"
      onOpenAutoFocus={(event) => {
        if (asked.initial !== 'rename') return
        event.preventDefault()
        enter()
      }}
    >
      <p className="text-small break-all text-ink-muted">{asked.place ?? server}</p>
      <p className="text-body break-all text-ink-secondary">
        <span className="font-mono text-small text-ink">{revealed(asked.path)}</span>
        {asked.note && ` · ${asked.note}`}
      </p>
      <div className="grid grid-cols-[56px_1fr_1fr] gap-x-3 gap-y-1 rounded-md border border-line bg-bg px-3 py-2.5 text-small">
        <span />
        <span className="text-ink-muted">{there.label}</span>
        <span className="text-ink-muted">{coming.label}</span>
        <span className="text-ink-muted">크기</span>
        <span>{there.what}</span>
        <span>{coming.what}</span>
        <span className="text-ink-muted">수정</span>
        <span>{whenText(there.modifiedAt)}</span>
        <span className={cx(newer && 'text-accent-ink')}>
          {whenText(coming.modifiedAt)}
          {newer && ' (더 새것)'}
        </span>
      </div>
      <RadioGroup.Root aria-label="어떻게 할지" value={choice} onValueChange={(value) => setChoice(value as Do)} className="flex flex-col gap-1.5">
        {options.map((option) => (
          <div
            key={option.value}
            className={cx('flex flex-col rounded-md border bg-bg', choice === option.value ? 'border-accent bg-accent-soft' : 'border-line', option.off && 'opacity-45')}
          >
            <RadioGroup.Item
              value={option.value}
              disabled={option.off}
              // 화살표로 고를 때는 칸으로 가지 않는다. 눌렀을 때만
              onClick={(event) => option.value === 'rename' && event.detail > 0 && setTimeout(enter)}
              className="flex cursor-pointer items-start gap-2.5 rounded-md px-3 py-2.5 text-left disabled:cursor-default"
            >
              <span className="mt-0.5 flex size-3.5 flex-none items-center justify-center rounded-full border border-line-control">
                <RadioGroup.Indicator className="size-2 rounded-full bg-accent" />
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-body-strong">{option.label}</span>
                <span className="text-small break-all text-ink-muted">
                  {option.value !== 'rename' ? option.hint : choice === 'rename' ? `아래 이름으로 ${rename.verb}` : `${revealed(name.trim() || rename.suggested)}로 ${rename.verb}`}
                </span>
              </span>
            </RadioGroup.Item>
            {option.value === 'rename' && choice === 'rename' && (
              <div className="flex flex-col gap-1 pr-3 pb-2.5 pl-9">
                <input
                  ref={input}
                  type="text"
                  aria-label="새 이름"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                  spellCheck={false}
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value)
                    void check(event.target.value)
                  }}
                  onKeyDown={(event) => {
                    if (isComposing(event.nativeEvent) || event.key !== 'Enter') return
                    event.preventDefault()
                    if (!event.repeat) void submit()
                  }}
                  className={cx(inputClass, 'w-full min-w-0')}
                />
                {error && (
                  <p id={errorId} role="alert" className="text-small text-danger">
                    {error}
                  </p>
                )}
              </div>
            )}
          </div>
        ))}
      </RadioGroup.Root>
      {rest > 0 && <Checkbox label={`같은 이름인 남은 ${rest}개에도 적용`} checked={all} onCheckedChange={setAll} />}
      {rest > 0 && all && choice === 'rename' && <p className="text-small text-ink-muted">적은 이름은 이것에만 써요. 남은 것은 번호를 붙여요</p>}
      <div className="mt-1 flex items-center justify-end gap-2">
        <Button onClick={() => answer(undefined)}>{asked.many ? '모두 취소' : '취소'}</Button>
        <Button variant="primary" disabled={choice === 'rename' && error !== null} onClick={() => void submit()}>
          계속
        </Button>
      </div>
    </DialogFrame>
  )
}
