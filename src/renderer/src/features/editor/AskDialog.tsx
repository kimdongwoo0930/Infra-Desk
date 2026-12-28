// 저장하다가 고르게 하는 창(ask.ts). 다툼이면 바뀐 곳을 같이 보인다
import { useEffect, useRef } from 'react'
import { revealedLine } from '../../../../shared/rules/text'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { DialogFrame } from '../../components/ui/DialogFrame'
import { useAsk, type Question } from './ask'

export function AskDialog() {
  const asking = useAsk((s) => s.asking)
  // 닫히는 동안에도 글이 남게
  const last = useRef(asking)
  if (asking) last.current = asking
  const shown = last.current
  const first = useRef<HTMLButtonElement>(null)

  useEffect(() => first.current?.focus(), [asking])

  return (
    <DialogFrame
      open={asking !== null}
      onClose={() => asking?.answer('cancel')}
      title={shown?.title}
      role="alertdialog"
      className={shown?.changes ? 'w-130' : 'w-110'}
      // 실수로 Enter를 눌러도 안전하게 취소에 포커스
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        first.current?.focus()
      }}
    >
      <p className="text-body break-words text-ink-secondary">{shown?.body}</p>
      {shown?.items && (
        <ul className="max-h-40 flex-none overflow-y-auto rounded-md border border-line bg-bg px-3 py-2 text-body break-all">
          {shown.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
      {shown?.changes && <Changes changes={shown.changes} />}
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        {shown?.choices.map((choice, index) => (
          <Button key={choice.id} ref={index === 0 ? first : undefined} variant={choice.variant} onClick={() => asking?.answer(choice.id)}>
            {choice.label}
          </Button>
        ))}
      </div>
    </DialogFrame>
  )
}

const LOOK = {
  same: { mark: ' ', row: '', ink: 'text-ink-muted' },
  removed: { mark: '-', row: 'bg-danger-soft', ink: 'text-danger' },
  added: { mark: '+', row: 'bg-success-soft', ink: 'text-success' }
} as const

function Changes({ changes }: { changes: NonNullable<Question['changes']> }) {
  if ('why' in changes) {
    return (
      <p className="text-small text-ink-muted">
        {changes.why === 'too-big' ? '지금 서버의 파일은 너무 커서 견주어 보여줄 수 없어요' : '지금 서버의 파일은 글자가 아니라서 견주어 보여줄 수 없어요'}
      </p>
    )
  }
  const { diff } = changes
  if (!diff) return <p className="text-small text-ink-muted">서버에서 줄바꿈 방식이 바뀌었어요</p>
  return (
    <div className="flex min-h-0 flex-col gap-1.5">
      <span className="text-small text-ink-secondary">
        서버에서 바뀐 부분 <span className="text-ink-muted">(줄 {diff.from === diff.to ? diff.from : `${diff.from}~${diff.to}`})</span>
      </span>
      <div className="overflow-x-auto rounded-md border border-line bg-bg py-1.5 font-mono text-small leading-5">
        {diff.lines.map((line, index) => (
          <div key={index} className={cx('flex min-w-max gap-2.5 px-2.5 whitespace-pre', LOOK[line.kind].row)}>
            <span className={cx('w-2.5 flex-none', LOOK[line.kind].ink)}>{LOOK[line.kind].mark}</span>
            <span>{revealedLine(line.text.replaceAll('\t', '    '))}</span>
          </div>
        ))}
        {diff.more > 0 && <div className="px-2.5 text-ink-muted">외 {diff.more}줄</div>}
      </div>
      <span className="text-small text-ink-muted">덮어쓰면 서버에서 바뀐 이 내용은 사라져요</span>
    </div>
  )
}
