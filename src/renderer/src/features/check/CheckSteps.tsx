// 연결 확인 5단계. 서버 추가와 개요가 같이 쓴다. 지문, 비밀번호, 브라우저 로그인은 멈춘 단계 자리에서 묻는다
import { formatAddress } from '../../lib/address'
import { sameKeyNote } from './sameKey'
import { Check, ExternalLink, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { CheckStep, ConnectionCheck, SecretKind } from '../../../../shared/models'
import { api } from '../../api'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { cx } from '../../components/ui/cx'
import { PasswordInput } from '../../components/ui/PasswordInput'
import { dialogOpen, mayTakeFocus } from '../../lib/focus'
import { ChangeReasons } from './ChangeReasons'
import { changeGroups, failureText, STATE_NAMES, STEP_NAMES, STEP_ORDER, trustedDay, trustedLabel } from './text'
import { DIFFERENT_NOTE, trustText } from './trustText'
import { thisComputer } from '../../lib/osText'

export interface CheckStepsProps {
  draft: ConnectionCheck['draft']
  /** 아직 시작한 답이 없으면 null */
  check: ConnectionCheck | null
  onTrust: (checkId: string) => void
  /** 지문, 비밀번호, 브라우저 로그인을 묻는 곳의 [취소] */
  onCancel: () => void
  /** 있으면 바뀐 키를 펼치지 않고 확인 창을 여는 버튼을 둔다 */
  onShowChanged?: () => void
}

/** 확인 상태가 바뀔 때마다 알맞은 곳으로 포커스를 옮긴다 */
function useStepFocus(check: ConnectionCheck | null) {
  const root = useRef<HTMLElement>(null)
  const seen = useRef<string | null>(null)
  const result = check?.result ?? 'running'
  const login = check?.steps.some((s) => s.loginUrl) ?? false
  const key = `${result} ${login}`

  useEffect(() => {
    const active = document.activeElement
    const lost = !active || active === document.body
    // 옮기지 않을 때도 화면 읽기에는 알림(announce)으로 전한다. 같은 모습이면 다시 옮기지 않는다
    if (!mayTakeFocus(root.current) || (!lost && seen.current === key)) {
      seen.current = key
      return
    }
    if (dialogOpen()) return
    seen.current = key
    // 지문은 실수로 Enter를 눌러도 신뢰되지 않게 안내 글에 둔다
    const target =
      result === 'failed' ? 'failed' : result === 'needs-trust' ? 'trust' : result === 'needs-secret' ? 'secret' : login ? 'login' : 'title'
    const found = root.current?.querySelector<HTMLElement>(`[data-focus=${target}]`)
    const control = target === 'secret' ? found?.querySelector('input') : found
    control?.focus()
  }, [key, result, login])

  return root
}

export function CheckSteps({ draft, check, onTrust, onCancel, onShowChanged }: CheckStepsProps) {
  const steps: CheckStep[] = check?.steps ?? STEP_ORDER.map((id) => ({ id, state: 'waiting' }))
  const result = check?.result ?? 'running'
  const login = steps.some((s) => s.loginUrl)
  const root = useStepFocus(check)
  const target = `${draft.user}@${formatAddress(draft.host, draft.port)}`

  return (
    <section ref={root} aria-label="연결 확인" className="rounded-lg border border-line bg-surface px-5 py-4">
      <header className="flex flex-wrap items-center gap-2 pb-2">
        <h2 tabIndex={-1} data-focus="title" className="text-heading outline-none">
          연결 확인
        </h2>
        {result === 'failed' ? (
          <Badge tone="danger">실패</Badge>
        ) : result === 'ok' ? (
          <Badge tone="success">통과</Badge>
        ) : (
          <Badge tone="accent">
            {result === 'needs-trust' ? '확인 필요' : result === 'needs-secret' ? '입력 필요' : login ? '로그인 필요' : '확인 중'}
          </Badge>
        )}
        <code title={target} className="ml-auto min-w-0 truncate text-code text-ink-muted">
          {target}
        </code>
      </header>
      <ol className="divide-y divide-line">
        {steps.map((step, index) => {
          // 인증 실패는 원인을 먼저, 키 파일 경로는 작게
          const plain = step.state === 'failed' && step.id === 'auth' ? failureText(step) : null
          const showButton = Boolean(onShowChanged) && (step.blocked === 'changed-app' || step.blocked === 'changed-known')
          const line =
            step.state === 'needs-trust'
              ? '내 확인을 기다리는 중'
              : step.state === 'needs-secret'
                ? '내 입력을 기다리는 중'
                : step.loginUrl
                  ? '브라우저 로그인을 기다리는 중'
                  : step.state === 'skipped'
                    ? '건너뜀'
                    : step.changedKey && !showButton
                      ? ''
                      : plain
                        ? plain.title
                        : (step.detail ?? (step.id === 'facts' && step.state === 'waiting' ? 'hostname, OS, 아키텍처, 업타임만 읽어요' : ''))
          return (
            <li
              key={step.id}
              tabIndex={step.state === 'failed' ? -1 : undefined}
              data-focus={step.state === 'failed' ? 'failed' : undefined}
              className="flex gap-3 py-3 outline-none"
            >
              <StepMark state={step.state} number={index + 1} />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-baseline gap-x-2.5 text-body">
                  <span className={step.state === 'waiting' || step.state === 'skipped' ? 'text-ink-muted' : 'font-semibold'}>
                    {STEP_NAMES[step.id]}
                  </span>
                  {step.state !== 'skipped' && <span className="sr-only">{STATE_NAMES[step.state]}</span>}
                  <span className={cx('min-w-0 break-words', step.state === 'failed' ? 'text-danger' : 'text-ink-muted')}>{line}</span>
                </p>
                {plain?.detail && <p className="text-small break-words text-ink-muted">{plain.detail}</p>}
                {step.state === 'needs-trust' && check && <Trust check={check} message={step.detail} onTrust={onTrust} onCancel={onCancel} />}
                {step.state === 'needs-secret' && step.secret && check && (
                  <SecretForm key={step.secret} checkId={check.id} secret={step.secret} message={step.detail} retry={step.retry} onCancel={onCancel} />
                )}
                {step.loginUrl && check && <Login checkId={check.id} message={step.detail} onCancel={onCancel} />}
                {step.changedKey &&
                  (showButton ? (
                    <div className="mt-2">
                      <Button variant="danger-outline" onClick={onShowChanged}>
                        바뀐 키 보기
                      </Button>
                    </div>
                  ) : (
                    // 확인 창을 여는 곳이 없으면 서버 추가다
                    <Changed step={step} host={draft.host} saved={Boolean(onShowChanged)} />
                  ))}
                {/* 바뀐 키 상자를 펼치면 같은 이유가 그 안에 있다 */}
                <FailureGuide hints={step.changedKey && !showButton ? undefined : step.hints} todo={step.todo} command={step.command} />
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/** 흔한 원인과 할 일. 여러 대 확인의 줄도 같이 쓴다 */
export function FailureGuide({ hints, todo, command }: { hints?: string[]; todo?: string[]; command?: string }) {
  return (
    <>
      {hints && hints.length > 0 && (
        <ul className="mt-2 rounded-md border border-line bg-bg px-3 py-2 text-body text-ink-secondary">
          <li className="text-ink-muted">이럴 때 많이 막혀요</li>
          {hints.map((hint) => (
            <li key={hint} className="flex gap-2">
              <span aria-hidden="true">•</span>
              <span className="min-w-0 break-words">{hint}</span>
            </li>
          ))}
        </ul>
      )}
      {todo?.map((line) => (
        <p key={line} className="mt-2 text-body break-words text-ink-secondary">
          <Todo line={line} command={command} />
        </p>
      ))}
    </>
  )
}

/** 터미널에 칠 부분은 골라서 복사할 수 있게 */
export function Todo({ line, command }: { line: string; command?: string }) {
  const at = command ? line.indexOf(command) : -1
  if (!command || at < 0) return line
  return (
    <>
      {line.slice(0, at)}
      <code className="text-code break-all select-text">{command}</code>
      {line.slice(at + command.length)}
    </>
  )
}

function StepMark({ state, number }: { state: CheckStep['state']; number: number }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'flex size-6 flex-none items-center justify-center rounded-full text-small',
        state === 'ok' && 'bg-success-soft text-success',
        state === 'failed' && 'bg-danger-soft text-danger',
        (state === 'running' || state === 'needs-trust' || state === 'needs-secret') && 'bg-accent-soft text-accent-ink',
        (state === 'waiting' || state === 'skipped') && 'border border-line text-ink-muted'
      )}
    >
      {state === 'ok' ? (
        <Check className="size-3.5" />
      ) : state === 'failed' ? (
        <X className="size-3.5" />
      ) : state === 'running' ? (
        <LoaderCircle className="size-3.5 motion-safe:animate-spin" />
      ) : (
        number
      )}
    </span>
  )
}

const ASK_BOX = 'mt-2 flex flex-col gap-2.5 rounded-md border border-accent bg-bg p-3.5'

function Trust({ check, message, onTrust, onCancel }: { check: ConnectionCheck; message?: string; onTrust: (id: string) => void; onCancel: () => void }) {
  const { first, different, sameKey } = trustText(check, message)
  const previous = different ? check.previousKey : undefined
  return (
    <div className={ASK_BOX}>
      <div tabIndex={-1} data-focus="trust" className="outline-none">
        <p className={cx('text-body', different && 'text-warning')}>{first}</p>
        {different && <p className="text-small text-ink-secondary">{DIFFERENT_NOTE}</p>}
      </div>
      <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-1">
        <dt className="text-small text-ink-muted">종류</dt>
        <dd className="text-code">{check.hostKey?.type}</dd>
        {previous && (
          <>
            <dt className="text-small text-ink-muted">전의 지문</dt>
            <dd className="min-w-0 text-code break-all text-ink-muted select-text">
              {/* 종류가 다르면 그것도 */}
              {previous.type !== check.hostKey?.type && `${previous.type} `}
              {previous.fingerprint}
            </dd>
          </>
        )}
        <dt className="text-small text-ink-muted">{previous ? '새 지문' : '지문'}</dt>
        <dd className="min-w-0 text-code break-all select-text">{check.hostKey?.fingerprint}</dd>
      </dl>
      {sameKey && <p className="text-small text-warning">{sameKeyNote(sameKey)}</p>}
      <HostKeyHelp command={check.steps.find((s) => s.state === 'needs-trust')?.verifyCommand} />
      <div className="flex gap-2">
        <Button variant="primary" icon={<Check />} onClick={() => onTrust(check.id)}>
          신뢰하고 계속
        </Button>
        <Button onClick={onCancel}>취소</Button>
      </div>
    </div>
  )
}

/** 지문을 직접 확인하는 방법 */
export function HostKeyHelp({ command }: { command: string | undefined }) {
  return (
    <p className="text-small text-ink-muted">
      서버에 들어갈 수 있는 다른 방법이 있으면, 거기서 <code className="text-code break-all select-text">{command}</code>
      를 실행해 같은 지문인지 확인해 주세요. 확인할 방법이 없으면 적은 주소가 내 서버가 맞는지 다시 봐 주세요.
    </p>
  )
}

/** 적은 값은 이 칸에만 있고, 보내는 즉시 지운다. 여러 대 확인의 작은 창도 같이 쓴다 */
export function SecretForm({
  checkId,
  secret,
  message,
  retry,
  onCancel,
  dialog
}: {
  checkId: string
  secret: SecretKind
  message?: string
  retry?: boolean
  onCancel: () => void
  /** 작은 창 안: 버튼을 지문 창과 같은 자리(오른쪽, [취소][계속])에 */
  dialog?: boolean
}) {
  const [value, setValue] = useState('')
  const [remember, setRemember] = useState(secret === 'password')
  const form = useRef<HTMLFormElement>(null)
  const name = secret === 'password' ? '비밀번호' : '키 암호'

  const send = (event: FormEvent): void => {
    event.preventDefault()
    form.current?.querySelector('input')?.focus()
    if (!value) return
    setValue('')
    void api.check.answer(checkId, value, remember)
  }

  return (
    <form ref={form} onSubmit={send} className={dialog ? 'flex flex-col gap-2.5' : ASK_BOX}>
      <div data-focus="secret">
        <PasswordInput
          label={name}
          revealLabel={`${name} 보기`}
          value={value}
          hint={retry ? undefined : message}
          error={retry ? message : undefined}
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
      <Checkbox
        label={`${name} 저장`}
        hint={secret === 'password' ? `로그인에 성공하면 ${thisComputer}에 암호화해 저장해요` : '끄면 앱이 켜져 있는 동안만 기억해요'}
        checked={remember}
        onCheckedChange={setRemember}
      />
      <div className={cx('flex gap-2', dialog && 'mt-1 justify-end')}>
        {/* 작은 창에서는 [취소]가 앞 */}
        {dialog && <Button onClick={onCancel}>취소</Button>}
        <Button type="submit" variant="primary">
          계속
        </Button>
        {!dialog && <Button onClick={onCancel}>취소</Button>}
      </div>
    </form>
  )
}

function Login({ checkId, message, onCancel }: { checkId: string; message?: string; onCancel: () => void }) {
  return (
    <div className={ASK_BOX}>
      <p className="text-body">{message}</p>
      <p className="text-small text-ink-muted">Tailscale이 한 번 더 확인해요. 로그인을 마치면 이어서 진행해요.</p>
      <p id={`${checkId}-login-warning`} className="text-small text-warning">
        기기를 추가하라는 화면이 나오면 승인하지 마세요
      </p>
      <div className="flex gap-2">
        <Button
          variant="primary"
          icon={<ExternalLink />}
          data-focus="login"
          aria-describedby={`${checkId}-login-warning`}
          onClick={() => void api.check.openLogin(checkId)}
        >
          브라우저에서 로그인
        </Button>
        <Button onClick={onCancel}>취소</Button>
      </div>
    </div>
  )
}

/** 여기서는 신뢰할 수 없는 바뀐 키 */
function Changed({ step, host, saved }: { step: CheckStep; host: string; saved: boolean }) {
  const { trusted, received } = step.changedKey!
  return (
    <div role="alert" className="mt-2 flex flex-col gap-2.5 rounded-md border border-danger bg-bg p-3.5">
      <p className="text-body-strong text-danger">{step.detail}</p>
      <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1">
        <dt className="text-small text-ink-muted">{trustedLabel(step)}</dt>
        <dd className="min-w-0 text-code break-all select-text">
          {trusted.type} {trusted.fingerprint}
          {trusted.trustedAt && <span className="block font-sans text-small text-ink-muted">{trustedDay(trusted.trustedAt)}</span>}
        </dd>
        <dt className="text-small text-danger">지금 받은 키</dt>
        <dd className="min-w-0 text-code break-all select-text">
          {received.type} {received.fingerprint}
        </dd>
      </dl>
      <ChangeReasons groups={changeGroups(host, saved)} className="text-small text-ink-secondary" />
    </div>
  )
}
