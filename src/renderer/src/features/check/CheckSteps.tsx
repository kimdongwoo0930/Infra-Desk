// 연결 확인 5단계. 서버 추가와 개요가 같이 쓴다. 지문, 비밀번호, 브라우저 로그인은 멈춘 단계 자리에서 묻는다
import { Check, ExternalLink, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { CheckStep, ConnectionCheck, SecretKind } from '../../../../shared/models'
import { api } from '../../api'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { cx } from '../../components/ui/cx'
import { PasswordInput } from '../../components/ui/PasswordInput'
import { dialogOpen } from '../../lib/focus'
import { CHANGE_REASONS, failureText, hostKeyFile, STATE_NAMES, STEP_NAMES, STEP_ORDER, trustedDay, trustedLabel } from './text'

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
    // 확인 상자 안, 이 확인을 시작한 버튼, 아무 데도 아닌 때만 옮긴다. 다른 칸에 적는 글자를 가져오면
    // 그 글이 비밀번호로 서버에 갈 수 있다. 화면 읽기에는 알림(announce)으로 전한다
    const ours = lost || Boolean(root.current?.contains(active)) || active.hasAttribute('data-check-start')
    // 같은 모습이면 다시 옮기지 않는다
    if (!ours || (!lost && seen.current === key)) {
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
        <code title={`${draft.user}@${draft.host}:${draft.port}`} className="ml-auto min-w-0 truncate text-code text-ink-muted">
          {draft.user}@{draft.host}:{draft.port}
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
                    <Changed step={step} />
                  ))}
                {/* 바뀐 키 상자를 펼치면 같은 이유가 그 안에 있다 */}
                {step.hints && step.hints.length > 0 && !(step.changedKey && !showButton) && (
                  <ul className="mt-2 rounded-md border border-line bg-bg px-3 py-2 text-body text-ink-secondary">
                    <li className="text-ink-muted">이럴 때 많이 막혀요</li>
                    {step.hints.map((hint) => (
                      <li key={hint} className="flex gap-2">
                        <span aria-hidden="true">•</span>
                        <span className="min-w-0 break-words">{hint}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {step.todo?.map((line) => (
                  <p key={line} className="mt-2 text-body break-words text-ink-secondary">
                    <Todo line={line} command={step.command} />
                  </p>
                ))}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/** 터미널에 칠 부분은 골라서 복사할 수 있게 */
function Todo({ line, command }: { line: string; command?: string }) {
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
  return (
    <div className={ASK_BOX}>
      <p tabIndex={-1} data-focus="trust" className="text-body outline-none">
        {message}
      </p>
      <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-1">
        <dt className="text-small text-ink-muted">종류</dt>
        <dd className="text-code">{check.hostKey?.type}</dd>
        <dt className="text-small text-ink-muted">지문</dt>
        <dd className="min-w-0 text-code break-all select-text">{check.hostKey?.fingerprint}</dd>
      </dl>
      <p className="text-small text-ink-muted">
        서버에 들어갈 수 있는 다른 방법이 있으면, 거기서 <code className="text-code break-all select-text">ssh-keygen -lf {hostKeyFile(check.hostKey?.type)}</code>
        를 실행해 같은 지문인지 확인해 주세요. 확인할 방법이 없으면 적은 주소가 내 서버가 맞는지 다시 봐 주세요.
      </p>
      <div className="flex gap-2">
        <Button variant="primary" icon={<Check />} onClick={() => onTrust(check.id)}>
          신뢰하고 계속
        </Button>
        <Button onClick={onCancel}>취소</Button>
      </div>
    </div>
  )
}

/** 적은 값은 이 칸에만 있고, 보내는 즉시 지운다 */
function SecretForm({
  checkId,
  secret,
  message,
  retry,
  onCancel
}: {
  checkId: string
  secret: SecretKind
  message?: string
  retry?: boolean
  onCancel: () => void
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
    <form ref={form} onSubmit={send} className={ASK_BOX}>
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
        hint={secret === 'password' ? '로그인에 성공하면 이 PC에 암호화해 저장해요' : '끄면 앱이 켜져 있는 동안만 기억해요'}
        checked={remember}
        onCheckedChange={setRemember}
      />
      <div className="flex gap-2">
        <Button type="submit" variant="primary">
          계속
        </Button>
        <Button onClick={onCancel}>취소</Button>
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
function Changed({ step }: { step: CheckStep }) {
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
      <div className="text-small text-ink-secondary">
        <p>이럴 때 바뀌어요</p>
        <ul>
          {CHANGE_REASONS.map((reason) => (
            <li key={reason} className="flex gap-2">
              <span aria-hidden="true">•</span>
              {reason}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
