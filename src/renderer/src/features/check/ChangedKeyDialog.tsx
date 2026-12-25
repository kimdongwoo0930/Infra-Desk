// 저장한 서버의 지문이 바뀌었을 때의 확인 창 (시안 HostKeyChanged). Enter와 처음 포커스는 [연결하지 않기]
import { ShieldAlert } from 'lucide-react'
import { Fragment, useRef } from 'react'
import type { CheckStep } from '../../../../shared/models'
import { Button } from '../../components/ui/Button'
import { DialogFrame } from '../../components/ui/DialogFrame'
import { ChangeReasons } from './ChangeReasons'
import { changeGroups, hostKeyFile, trustedDay, trustedLabel } from './text'

export function ChangedKeyDialog({
  name,
  host,
  step,
  onTrust,
  onClose
}: {
  name: string
  host: string
  step: CheckStep
  onTrust: (fingerprint: string) => void
  onClose: () => void
}) {
  const keep = useRef<HTMLButtonElement>(null)
  const { trusted, received, servers } = step.changedKey!

  return (
    <DialogFrame
      open
      onClose={onClose}
      role="alertdialog"
      className="w-130 border-danger"
      title={
        <span className="flex items-center gap-2.5">
          <span aria-hidden="true" className="flex size-8 flex-none items-center justify-center rounded-full bg-danger-soft text-danger">
            <ShieldAlert className="size-4" />
          </span>
          <span className="min-w-0 break-words">{name}의 호스트 키가 바뀌었어요</span>
        </span>
      }
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        keep.current?.focus()
      }}
    >
      <p className="text-body text-ink-secondary">안전을 위해 연결을 멈췄어요. 이 확인은 끌 수 없어요.</p>
      <dl className="grid grid-cols-[minmax(76px,auto)_1fr] gap-x-3 gap-y-2 rounded-md border border-line bg-bg p-3">
        <dt className="max-w-30 text-small text-ink-muted">{trustedLabel(step)}</dt>
        <dd className="min-w-0 text-code break-all select-text">
          {trusted.type} · {trusted.fingerprint}
          {trusted.trustedAt && <span className="block font-sans text-small text-ink-muted">{trustedDay(trusted.trustedAt)}</span>}
          {servers && (
            <span className="block font-sans text-small break-words text-ink-muted">{servers.map((s) => `'${s}'`).join(', ')} 서버의 지문</span>
          )}
        </dd>
        <dt className="text-small text-danger">지금 받은 키</dt>
        <dd className="min-w-0 text-code break-all select-text">
          {received.type} · {received.fingerprint}
        </dd>
      </dl>
      <ChangeReasons groups={changeGroups(host, true)} className="text-body text-ink-secondary" />
      <p className="text-small text-ink-muted">
        내가 다시 설치하거나 새로 만든 게 아니면 연결하지 마세요. 서버에 들어갈 수 있는 다른 방법으로{' '}
        {/* 낱말마다 묶어 띄어쓴 곳에서 먼저 바뀐다. 한 줄보다 긴 낱말만 가운데서 끊는다 */}
        <code className="text-code select-text">
          {['ssh-keygen', '-lf', hostKeyFile(received.type)].map((word, i) => (
            <Fragment key={word}>
              {i > 0 && ' '}
              <span className="inline-block max-w-full break-all">{word}</span>
            </Fragment>
          ))}
        </code>
        를 실행해 지문을 확인할 수 있어요.
      </p>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <Button variant="danger" onClick={() => onTrust(received.fingerprint)}>
          새 키를 신뢰하고 연결
        </Button>
        <Button ref={keep} variant="primary" onClick={onClose}>
          연결하지 않기
        </Button>
      </div>
    </DialogFrame>
  )
}
