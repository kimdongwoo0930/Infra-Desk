// 붙일 폴더에 같은 이름이 있을 때. 하나씩 묻고, 남은 것에도 같게 할 수 있다
import { RadioGroup } from 'radix-ui'
import { useEffect, useState } from 'react'
import { joinPath } from '../../../../shared/rules/path'
import { freeName, sameNameKey } from '../../../../shared/rules/fileName'
import { revealed } from '../../../../shared/rules/text'
import type { PasteInfo } from '../../../../shared/models'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { cx } from '../../components/ui/cx'
import { DialogFrame } from '../../components/ui/DialogFrame'
import { sizeText } from '../editor/describe'
import { serverLabel } from '../../lib/serverAddress'
import { useData } from '../../stores/data'
import { cancelPaste, useWork, type SameChoice, type SameName } from './store'

export function SameNameDialog() {
  const question = useWork((s) => s.sameName)
  const server = useData((s) => s.servers.find((one) => one.id === question?.serverId))
  // 창이 뜬 채 서버가 목록에서 지워지면 닫는다
  const removed = question !== null && !server
  useEffect(() => {
    if (removed) cancelPaste(question.serverId)
  }, [removed])
  return question && server ? <Question key={question.look.source} question={question} server={serverLabel(server)} /> : null
}

function whenText(at: number): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  if (date.toDateString() === new Date().toDateString()) return `오늘 ${time}`
  return date.toLocaleDateString('ko-KR', { ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }), month: 'long', day: 'numeric' })
}

function Question({ question, server }: { question: SameName; server: string }) {
  const { look, folder, index, total, rest, answer } = question
  const from = look.from
  const to = look.to!
  const overwritable = from.kind === 'file' && to.kind === 'file'
  const [choice, setChoice] = useState<SameChoice>(overwritable ? 'skip' : 'rename')
  const [all, setAll] = useState(false)
  // 그사이 생긴 이름이 있으면 main이 다음 번호를 쓴다
  const renamed = freeName(look.name, new Set([sameNameKey(look.name)]), from.kind === 'dir')

  const what = (info: PasteInfo): string => (info.kind === 'dir' ? '폴더' : info.kind === 'link' ? '링크' : sizeText(info.size))
  const newer = from.modifiedAt > to.modifiedAt

  const options: { value: SameChoice; label: string; hint: string; off?: boolean }[] = [
    { value: 'overwrite', label: '덮어쓰기', hint: overwritable ? '서버 파일의 권한과 소유자는 그대로 둬요' : from.kind === 'dir' || to.kind === 'dir' ? '폴더는 덮어쓰지 않아요' : '파일끼리만 덮어써요', off: !overwritable },
    { value: 'skip', label: '건너뛰기', hint: '이 항목은 붙여넣지 않아요' },
    { value: 'rename', label: '이름 바꿔서 붙여넣기', hint: `${revealed(renamed)}로 붙여넣어요` }
  ]

  return (
    <DialogFrame open onClose={() => answer(undefined)} title="같은 이름의 파일이 있어요" className="w-110">
      <p className="text-small break-all text-ink-muted">{server}</p>
      <p className="text-body break-all text-ink-secondary">
        <span className="font-mono text-small text-ink">{revealed(joinPath(folder, look.name))}</span>
        {total > 1 && ` · 붙여넣는 ${total}개 중 ${index}번째`}
      </p>
      <div className="grid grid-cols-[56px_1fr_1fr] gap-x-3 gap-y-1 rounded-md border border-line bg-bg px-3 py-2.5 text-small">
        <span />
        <span className="text-ink-muted">서버에 있는 것</span>
        <span className="text-ink-muted">붙여넣을 파일</span>
        <span className="text-ink-muted">크기</span>
        <span>{what(to)}</span>
        <span>{what(from)}</span>
        <span className="text-ink-muted">수정</span>
        <span>{whenText(to.modifiedAt)}</span>
        <span className={cx(newer && 'text-accent-ink')}>
          {whenText(from.modifiedAt)}
          {newer && ' (더 새것)'}
        </span>
      </div>
      <RadioGroup.Root aria-label="어떻게 할지" value={choice} onValueChange={(value) => setChoice(value as SameChoice)} className="flex flex-col gap-1.5">
        {options.map((option) => (
          <RadioGroup.Item
            key={option.value}
            value={option.value}
            disabled={option.off}
            className="flex cursor-pointer items-start gap-2.5 rounded-md border border-line bg-bg px-3 py-2.5 text-left data-[state=checked]:border-accent data-[state=checked]:bg-accent-soft disabled:cursor-default disabled:opacity-45"
          >
            <span className="mt-0.5 flex size-3.5 flex-none items-center justify-center rounded-full border border-line-control">
              <RadioGroup.Indicator className="size-2 rounded-full bg-accent" />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-body-strong">{option.label}</span>
              <span className="text-small break-all text-ink-muted">{option.hint}</span>
            </span>
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
      {rest > 0 && <Checkbox label={`같은 이름인 남은 ${rest}개에도 적용`} checked={all} onCheckedChange={setAll} />}
      <div className="mt-1 flex items-center justify-end gap-2">
        <Button onClick={() => answer(undefined)}>{total > 1 ? '모두 취소' : '취소'}</Button>
        <Button variant="primary" onClick={() => answer(choice, all)}>
          계속
        </Button>
      </div>
    </DialogFrame>
  )
}
