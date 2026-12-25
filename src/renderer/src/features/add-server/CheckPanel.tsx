// 연결 확인 5단계. 입력 자리를 대신한다
import { Check, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { CheckStep, CheckStepId, ConnectionCheck, DraftAuth } from '../../../../shared/models'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { useData } from '../../stores/data'
import { authLabel } from './authLabel'
import { editInput, failureText, groupOf, manualDraft, saveManual, startCheck, trustHost, useAdd, type Field } from './store'

const STEPS: Record<CheckStepId, string> = {
  dns: '주소 찾기',
  port: '포트 연결',
  'host-key': '호스트 키',
  auth: '인증',
  facts: '서버 정보'
}
const ORDER = Object.keys(STEPS) as CheckStepId[]

const STATE_NAMES: Record<CheckStep['state'], string> = {
  waiting: '기다림',
  running: '진행 중',
  'needs-trust': '확인 필요',
  'needs-secret': '입력 필요',
  ok: '통과',
  failed: '실패',
  skipped: '건너뜀'
}

/** 실패한 단계에서 고칠 만한 칸 */
function fixField(step: CheckStepId, auth: DraftAuth['kind']): Field {
  if (step === 'auth') return auth === 'password' ? 'password' : auth === 'key' ? 'key' : 'user'
  return ({ dns: 'host', port: 'port', 'host-key': 'host', facts: 'name' } as const)[step]
}

export function CheckPanel() {
  const check = useAdd((s) => s.manual.check)
  const saving = useAdd((s) => s.manual.saving)
  const keys = useData((s) => s.keys)
  const groups = useData((s) => s.groups)
  const draft = check?.draft ?? manualDraft()
  const root = useRef<HTMLDivElement>(null)

  const steps: CheckStep[] = check?.steps ?? ORDER.map((id) => ({ id, state: 'waiting' }))
  const result = check?.result ?? 'running'
  const failed = steps.find((s) => s.state === 'failed')
  const changed = failed?.changedKey
  const current = steps.find((s) => s.state === 'failed' || s.state === 'needs-trust' || s.state === 'running')
  const at = current ? steps.indexOf(current) + 1 : 0

  // 상태가 바뀔 때마다 알맞은 곳으로. 지문은 실수로 Enter를 눌러도 신뢰되지 않게 안내 글에 둔다
  useEffect(() => {
    const target = result === 'failed' ? '[data-focus=failed]' : result === 'needs-trust' ? '[data-focus=trust]' : '[data-focus=title]'
    root.current?.querySelector<HTMLElement>(target)?.focus()
  }, [result])

  const back = (): void => editInput(failed ? fixField(failed.id, draft.auth.kind) : null)
  const groupName = groups.find((g) => g.id === groupOf(draft.groupId))?.name
  const badge =
    result === 'failed' ? (
      <Badge tone="danger">실패</Badge>
    ) : result === 'needs-trust' ? (
      <Badge tone="accent">확인 필요</Badge>
    ) : result === 'ok' ? (
      <Badge tone="success">통과</Badge>
    ) : (
      <Badge tone="accent">확인 중</Badge>
    )

  return (
    <div ref={root} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-line bg-surface px-4.5 py-2.5">
        <span title={draft.name} className="max-w-60 truncate text-body-strong">
          {draft.name}
        </span>
        <span className="text-body text-ink-secondary">{groupName} 그룹</span>
        <span title={authLabel(draft.auth, keys)} className="min-w-0 flex-1 truncate text-body text-ink-secondary">
          {authLabel(draft.auth, keys)}
        </span>
        <Button variant="ghost" size="sm" onClick={back}>
          입력 고치기
        </Button>
      </div>

      <section aria-label="연결 확인" className="rounded-lg border border-line bg-surface px-5 py-4">
        <header className="flex flex-wrap items-center gap-2 pb-2">
          <h2 tabIndex={-1} data-focus="title" className="rounded-sm text-heading">
            연결 확인
          </h2>
          {badge}
          <code
            title={`${draft.user}@${draft.host}:${draft.port}`}
            className="ml-auto min-w-0 truncate text-code text-ink-muted"
          >
            {draft.user}@{draft.host}:{draft.port}
          </code>
        </header>
        <p aria-live="polite" className="sr-only">
          {current ? `${at}단계 ${STEPS[current.id]} ${STATE_NAMES[current.state]}` : result === 'ok' ? '모두 통과' : ''}
        </p>
        <ol className="divide-y divide-line">
          {steps.map((step, index) => {
            // 인증 실패는 여러 대와 같이 쉬운 말을 먼저, 서버가 준 말은 작게
            const plain = step.state === 'failed' && step.id === 'auth' ? failureText(step, draft.auth) : null
            return (
            <li
              key={step.id}
              tabIndex={step.state === 'failed' ? -1 : undefined}
              data-focus={step.state === 'failed' ? 'failed' : undefined}
              className="flex gap-3 rounded-sm py-3"
            >
              <StepMark state={step.state} number={index + 1} />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-baseline gap-x-2.5 text-body">
                  <span className={cx(step.state === 'waiting' || step.state === 'skipped' ? 'text-ink-muted' : 'font-semibold')}>
                    {STEPS[step.id]}
                  </span>
                  {step.state !== 'skipped' && <span className="sr-only">{STATE_NAMES[step.state]}</span>}
                  <span className={cx('min-w-0 break-words', step.state === 'failed' ? 'text-danger' : 'text-ink-muted')}>
                    {step.state === 'needs-trust'
                      ? '내 확인을 기다리는 중'
                      : step.state === 'skipped'
                        ? '건너뜀'
                        : step.changedKey
                          ? ''
                          : plain
                            ? plain.title
                            : (step.detail ?? (step.id === 'facts' && step.state === 'waiting' ? 'hostname, OS, 아키텍처, 업타임만 읽어요' : ''))}
                  </span>
                </p>
                {plain?.detail && <p className="text-small break-words text-ink-muted">{plain.detail}</p>}
                {step.state === 'needs-trust' && check && <Trust check={check} message={step.detail} onCancel={back} />}
                {step.changedKey && <Changed message={step.detail} {...step.changedKey} />}
                {step.hints && (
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
              </div>
            </li>
            )
          })}
        </ol>
      </section>

      {result === 'failed' && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!changed && (
            <p className="mr-auto text-small text-ink-muted">
              확인 없이 저장하면 목록에 {failed?.id === 'auth'
                ? '"인증 실패"로'
                : failed?.reason === 'tailscale-off'
                  ? '"Tailscale 꺼짐"으로'
                  : '"응답 없음"으로'}{' '}
              들어가요
            </p>
          )}
          <Button onClick={back}>
            입력 고치기
          </Button>
          {!changed && check && (
            <>
              <Button aria-disabled={saving} onClick={() => void saveManual(check.id)}>
                확인 없이 저장
              </Button>
              <Button variant="primary" onClick={() => void startCheck()}>
                다시 확인
              </Button>
            </>
          )}
        </div>
      )}
    </div>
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
        (state === 'running' || state === 'needs-trust') && 'bg-accent-soft text-accent-ink',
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

function Fingerprint({ label, type, value }: { label: string; type: string; value: string }) {
  return (
    <>
      <dt className="text-small text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-code break-all select-text">
        {type} {value}
      </dd>
    </>
  )
}

function Trust({ check, message, onCancel }: { check: ConnectionCheck; message?: string; onCancel: () => void }) {
  return (
    <div className="mt-2 flex flex-col gap-2.5 rounded-md border border-accent bg-bg p-3.5">
      <p tabIndex={-1} data-focus="trust" className="rounded-sm text-body">
        {message}
      </p>
      <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-1">
        <dt className="text-small text-ink-muted">종류</dt>
        <dd className="text-code">{check.hostKey?.type}</dd>
        <dt className="text-small text-ink-muted">지문</dt>
        <dd className="min-w-0 text-code break-all select-text">{check.hostKey?.fingerprint}</dd>
      </dl>
      <p className="text-small text-ink-muted">
        OCI 콘솔의 인스턴스 → 콘솔 연결에서 같은 지문을 볼 수 있어요. 신뢰하면 <code className="text-code">~/.ssh/known_hosts</code>에도
        적어요.
      </p>
      <div className="flex gap-2">
        <Button variant="primary" icon={<Check />} onClick={() => trustHost(check.id)}>
          신뢰하고 계속
        </Button>
        <Button onClick={onCancel}>취소</Button>
      </div>
    </div>
  )
}

function Changed({
  message,
  trusted,
  received
}: NonNullable<CheckStep['changedKey']> & { message?: string }) {
  return (
    <div role="alert" className="mt-2 flex flex-col gap-2.5 rounded-md border border-danger bg-bg p-3.5">
      <p className="text-body-strong text-danger">{message}</p>
      <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1">
        <Fingerprint
          label={
            trusted.trustedAt
              ? `전에 신뢰 (${new Date(trusted.trustedAt).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })})`
              : '전에 알던 키'
          }
          type={trusted.type}
          value={trusted.fingerprint}
        />
        <Fingerprint label="지금 받은 키" type={received.type} value={received.fingerprint} />
      </dl>
      <div className="text-small text-ink-secondary">
        <p>키가 바뀌는 이유</p>
        <ul>
          {['서버를 다시 설치함', '주소가 다른 서버로 넘어감', '누군가 가로챔'].map((reason) => (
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
