// 저장한 서버의 개요 위쪽 연결 확인 상자
import { Check, KeyRound, Lock, PlugZap, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ConnectionCheck, Server, ServerStatus } from '../../../../shared/models'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { clock } from '../../lib/format'
import { statusText } from '../../lib/status'
import { ChangedKeyDialog } from './ChangedKeyDialog'
import { CheckSteps } from './CheckSteps'
import { forgetServerCheck, startServerCheck, trustChangedKey, useChecks, type ServerCheck } from './store'
import { announce } from './text'

export function ServerCheckBox({ server, status }: { server: Server; status: ServerStatus }) {
  const entry = useChecks((s) => s.byServer[server.id])
  return (
    <div className="flex flex-col gap-3">
      {/* 상자의 모습이 바뀌어도 알림이 들리게 늘 둔다 */}
      <p aria-live="polite" className="sr-only">
        {announce(entry?.check)}
      </p>
      <Body server={server} status={status} entry={entry} />
      {entry?.error && (
        <p role="alert" className="text-small text-danger">
          {entry.error}
        </p>
      )}
    </div>
  )
}

function Body({ server, status, entry }: { server: Server; status: ServerStatus; entry: ServerCheck | undefined }) {
  const [showing, setShowing] = useState(false)
  const check = entry?.check
  const start = (askPassword?: boolean): void => void startServerCheck(server.id, askPassword)

  // 시작하지 못했으면 처음 모습 그대로
  if (!entry || (!check && entry.error)) {
    if (status.kind === 'key-changed') {
      return (
        <Line
          icon={<Lock />}
          tone="bg-danger-soft text-danger"
          title="호스트 키가 달라서 연결을 막았어요"
          detail="다시 확인하면 바뀐 키를 볼 수 있어요"
          action={
            <Button variant="primary" icon={<RefreshCw />} data-check-start onClick={() => start()}>
              다시 확인
            </Button>
          }
        />
      )
    }
    const known = status.kind !== 'unknown' && status.kind !== 'checking'
    return (
      <Line
        icon={<PlugZap />}
        tone="bg-surface-hover text-ink-secondary"
        title={known ? `지난 확인 결과: ${statusText[status.kind]}` : '아직 연결을 확인하지 않았어요'}
        detail={known ? '다시 확인하면 단계별 결과를 볼 수 있어요' : '주소, 포트, 지문, 로그인을 차례로 확인해요'}
        action={
          <Button variant="primary" data-check-start onClick={() => start()}>
            연결 확인
          </Button>
        }
      />
    )
  }

  if (check?.result === 'ok') return <Passed check={check} at={entry.at} onAgain={() => start()} />

  const failed = check?.steps.find((s) => s.state === 'failed')
  // 저장한 비밀번호가 정말 거절됐을 때만. 받지 않는 서버나 끊김, 지문 때문이면 다시 넣어도 소용없다
  const rejected = failed?.reason === 'password-rejected' && server.auth.kind === 'password' && server.auth.saved
  const changed = check?.steps.find((s) => s.blocked === 'changed-app' || s.blocked === 'changed-known')

  return (
    <>
      <CheckSteps
        draft={check?.draft ?? { ...server }}
        check={check ?? null}
        onTrust={(id) => void api.check.trustHostKey(id)}
        onCancel={() => forgetServerCheck(server.id)}
        onShowChanged={() => setShowing(true)}
      />
      {check?.result === 'failed' && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant={rejected || changed ? 'secondary' : 'primary'} icon={<RefreshCw />} data-check-start onClick={() => start()}>
            다시 확인
          </Button>
          {rejected && (
            <Button variant="primary" icon={<KeyRound />} data-check-start onClick={() => start(true)}>
              비밀번호 다시 입력
            </Button>
          )}
        </div>
      )}
      {showing && changed?.changedKey && (
        <ChangedKeyDialog
          name={server.name}
          host={server.host}
          step={changed}
          onClose={() => setShowing(false)}
          onTrust={(fingerprint) => {
            setShowing(false)
            void trustChangedKey(server.id, fingerprint)
          }}
        />
      )}
    </>
  )
}

/** 통과하면 한 줄로 접는다 */
function Passed({ check, at, onAgain }: { check: ConnectionCheck; at: number | undefined; onAgain: () => void }) {
  const line = useRef<HTMLHeadingElement>(null)
  // 단계 목록에 있던 포커스가 사라졌으면 여기로
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) line.current?.focus()
  }, [])
  const facts = check.steps.find((s) => s.id === 'facts')?.detail
  const notes = check.steps.flatMap((s) => s.notes ?? [])
  return (
    <Line
      heading={line}
      icon={<Check />}
      tone="bg-success-soft text-success"
      title={`연결을 확인했어요${at ? ` · ${clock(at)}` : ''}`}
      detail={facts}
      notes={notes}
      action={
        <Button icon={<RefreshCw />} data-check-start onClick={onAgain}>
          다시 확인
        </Button>
      }
    />
  )
}

function Line({
  heading,
  icon,
  tone,
  title,
  detail,
  notes,
  action
}: {
  heading?: React.Ref<HTMLHeadingElement>
  icon: ReactNode
  tone: string
  title: string
  detail?: string
  notes?: string[]
  action: ReactNode
}) {
  return (
    <section aria-label="연결 확인" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-line bg-surface px-4 py-3.5">
      <span aria-hidden="true" className={cx('flex size-7 flex-none items-center justify-center rounded-full [&_svg]:size-3.5', tone)}>
        {icon}
      </span>
      <div className="min-w-0 flex-1 basis-60">
        <h2 ref={heading} tabIndex={-1} className="text-body-strong outline-none">
          {title}
        </h2>
        {detail && <p className="text-small break-words text-ink-secondary">{detail}</p>}
        {notes?.map((note) => (
          <p key={note} className="text-small break-words text-warning">
            {note}
          </p>
        ))}
      </div>
      <div className="ml-auto">{action}</div>
    </section>
  )
}
