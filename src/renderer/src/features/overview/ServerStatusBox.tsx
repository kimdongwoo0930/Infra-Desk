// 저장한 서버의 개요 위쪽. 상태의 안내 상자 하나를 보이고, 사용자가 답해야 하는 확인이 도는 동안은 단계 목록으로 바꾼다
import { openEdit } from '../edit-server/store'
import { Check, Fingerprint, KeyRound, Lock, Minus, PlugZap, RefreshCw, Unplug, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Server, ServerStatus } from '../../../../shared/models'
import { api } from '../../api'
import { retryStepsMin } from '../../../../shared/config/settings'
import { minuteMs, secondMs } from '../../../../shared/config/time'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { dialogOpen, recoverFocus } from '../../lib/focus'
import { useData } from '../../stores/data'
import { ChangeReasons } from '../check/ChangeReasons'
import { ChangedKeyDialog } from '../check/ChangedKeyDialog'
import { CheckSteps } from '../check/CheckSteps'
import { forgetServerCheck, startServerCheck, trustChangedKey, useChecks } from '../check/store'
import { announce } from '../check/text'
import { osText } from '../../lib/osText'
import { boxOf, type BoxAction, type StatusBox } from './statusBox'
import { useStatusRequest } from './statusRequest'

/** 누른 뒤 상태가 "확인 중"으로 바뀌기 전에 또 누른 것은 버린다 */
const rechecking = new Set<string>()
export async function recheck(id: string): Promise<void> {
  if (rechecking.has(id)) return
  rechecking.add(id)
  await api.servers.recheck(id)
  rechecking.delete(id)
}

const lost = (): boolean => !document.activeElement || document.activeElement === document.body

/** status는 지금 보여줄 상태(확인 중이면 앞 상태), checking은 main이 다시 확인하는 중 */
export function ServerStatusBox({ server, status, checking }: { server: Server; status: ServerStatus; checking: boolean }) {
  const entry = useChecks((s) => s.byServer[server.id])
  const check = entry?.check
  // 사용자가 누른 확인이 도는 중이거나 답을 기다리는 중
  const running = Boolean(entry && !entry.error && (!check || (check.result !== 'ok' && check.result !== 'failed')))
  const box = boxOf(server, status, osText)
  const shown = running ? 'check' : (box?.kind ?? 'none')

  // [바뀐 키 보기]를 누른 화면에서만 연다. 다른 서버로 옮기면 이 값은 버려진다
  const [wanted, setWanted] = useState(false)
  const changed = running ? undefined : check?.steps.find((s) => s.blocked === 'changed-app' || s.blocked === 'changed-known')

  const root = useRef<HTMLDivElement>(null)
  /** 이 안에 포커스가 있었는지. 상자가 바뀌어 누르던 것이 사라져도 이어 간다 */
  const inside = useRef(false)
  const heading = (): HTMLElement | null => root.current?.querySelector<HTMLElement>('[data-box-heading]') ?? null

  useLayoutEffect(() => {
    // 단계 목록은 스스로 옮긴다
    if (shown === 'check' || !inside.current || !lost() || dialogOpen()) return
    const next = heading()
    if (next) return next.focus()
    inside.current = false
    recoverFocus()
  }, [shown])

  const closeDialog = (): void => {
    setWanted(false)
    // 창이 포커스를 돌려줄 곳이 사라졌으면 상자의 제목으로
    window.setTimeout(() => {
      if (!lost()) return
      const next = heading()
      if (next) next.focus()
      // 상자까지 사라졌으면 다른 길과 같은 곳으로
      else recoverFocus()
    }, 50)
  }

  // 창을 연 사이에 저절로 지문을 통과했으면(네트워크가 돌아옴) 옛 키를 묻는 창은 닫는다
  const passed = status.kind === 'connected' || status.kind === 'auth-failed' || status.kind === 'input-needed'
  useEffect(() => {
    if (passed && wanted && changed) closeDialog()
  }, [passed])

  const act = (id: BoxAction['id']): void => {
    if (id === 'recheck') return void (checking || recheck(server.id))
    if (id === 'reset-auth') return openEdit(server.id, true)
    setWanted(id === 'show-changed')
    void startServerCheck(server.id, id === 'ask-password')
  }

  // 홈의 카드에서 누른 것. 도는 확인이 있으면 그것을 보여주는 것으로 충분하다
  const pending = useStatusRequest((s) => s.pending)
  useEffect(() => {
    const request = useStatusRequest.getState().pending
    if (request?.serverId !== server.id) return
    useStatusRequest.setState({ pending: null })
    if (!running && box?.actions.some((a) => a.id === request.action)) act(request.action)
  }, [pending, server.id])

  const said = running || !box ? announce(check) : box.title

  return (
    <div
      ref={root}
      className={shown === 'none' && !entry?.error ? 'sr-only' : 'flex flex-col gap-3'}
      onFocus={() => (inside.current = true)}
      onBlur={(event) => {
        // 버튼이 사라져서 생긴 blur는 relatedTarget이 없다
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) inside.current = false
      }}
    >
      {/* 상자의 모습이 바뀌어도 알림이 들리게 늘 둔다 */}
      <p aria-live="polite" className="sr-only">
        {said}
      </p>
      {running ? (
        <CheckSteps
          draft={check?.draft ?? { ...server }}
          check={check ?? null}
          onTrust={(id) => void api.check.trustHostKey(id)}
          onCancel={() => forgetServerCheck(server.id)}
          onShowChanged={() => setWanted(true)}
        />
      ) : (
        box && <Box server={server} status={status} box={box} checking={checking} onAct={act} />
      )}
      {entry?.error && (
        <p role="alert" className="text-small text-danger">
          {entry.error}
        </p>
      )}
      {wanted && changed?.changedKey && (
        <ChangedKeyDialog
          name={server.name}
          host={server.host}
          step={changed}
          onClose={closeDialog}
          onTrust={(fingerprint) => {
            closeDialog()
            void trustChangedKey(server.id, fingerprint)
          }}
        />
      )}
    </div>
  )
}

const LOOKS: Partial<Record<ServerStatus['kind'], { icon: ReactNode; tone: string }>> = {
  unreachable: { icon: <Unplug />, tone: 'bg-surface-hover text-ink-secondary' },
  'auth-failed': { icon: <Lock />, tone: 'bg-warning-soft text-warning' },
  'input-needed': { icon: <KeyRound />, tone: 'bg-warning-soft text-warning' },
  'trust-needed': { icon: <Fingerprint />, tone: 'bg-warning-soft text-warning' },
  'key-changed': { icon: <Lock />, tone: 'bg-danger-soft text-danger' },
  unknown: { icon: <PlugZap />, tone: 'bg-surface-hover text-ink-secondary' }
}

const ACTION_ICONS: Partial<Record<BoxAction['id'], ReactNode>> = {
  recheck: <RefreshCw />,
  'ask-password': <KeyRound />,
  'reset-auth': <KeyRound />
}

function Box({
  server,
  status,
  box,
  checking,
  onAct
}: {
  server: Server
  status: ServerStatus
  box: StatusBox
  checking: boolean
  onAct: (id: BoxAction['id']) => void
}) {
  const look = LOOKS[box.kind]!
  return (
    <section aria-label="연결 상태" className="rounded-lg border border-line bg-surface px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span aria-hidden="true" className={cx('flex size-7 flex-none items-center justify-center rounded-full [&_svg]:size-3.5', look.tone)}>
          {look.icon}
        </span>
        <div className="min-w-0 flex-1 basis-60">
          <h2 tabIndex={-1} data-box-heading className="text-body-strong outline-none">
            {box.title}
          </h2>
          {box.detail && <p className="text-small break-words text-ink-secondary">{box.detail}</p>}
          {box.groups.length > 0 && <ChangeReasons groups={box.groups} className="mt-1 text-small text-ink-secondary" />}
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
          {status.kind === 'unreachable' && <NextCheck at={status.nextCheckAt} returning={status.returning} />}
          {box.actions.map((action) => {
            const busy = checking && action.id === 'recheck'
            return (
              <Button
                key={action.id}
                variant={action.primary ? 'primary' : 'secondary'}
                icon={ACTION_ICONS[action.id]}
                disabled={action.disabled}
                aria-disabled={busy || undefined}
                data-check-start
                onClick={() => onAct(action.id)}
              >
                {busy ? '확인 중' : action.label}
              </Button>
            )
          })}
        </div>
      </div>
      {(box.hints.length > 0 || box.todo.length > 0) && (
        <div className="mt-3 border-t border-line pt-2.5 text-small text-ink-secondary">
          {box.hints.length > 0 && (
            <ul>
              <li className="text-ink-muted">이럴 때 많이 막혀요</li>
              {box.hints.map((hint) => (
                <li key={hint} className="break-words">
                  • {hint}
                </li>
              ))}
            </ul>
          )}
          {box.todo.map((line) => (
            <p key={line} className="mt-1 break-words select-text">
              {line}
            </p>
          ))}
        </div>
      )}
      {box.kind === 'auth-failed' && <LoginSteps trusted={Boolean(server.hostKey)} refused={status.kind === 'auth-failed' && status.agentRefused} />}
    </section>
  )
}

/** 다음에 저절로 확인하는 때. 예약이 없으면(네트워크 없음 등) 비운다 */
function NextCheck({ at, returning }: { at: number | undefined; returning?: boolean }) {
  const max = useData((s) => s.settings?.servers.retryMaxMin ?? 1)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), secondMs)
    return () => window.clearInterval(timer)
  }, [at])
  if (at === undefined) return null
  const steps = [...new Set([...retryStepsMin, max].map((m) => Math.min(m, max)))]
  const label = (m: number): string => `${m}분`
  // 길어지면 가운데를 줄인다
  const chain = steps.length > 4 ? [label(steps[0]!), label(steps[1]!), '…', label(max)] : steps.map(label)
  const wait = Math.ceil((at - now) / minuteMs)
  return (
    <p className="text-right text-small text-ink-muted tabular-nums">
      {/* 네트워크가 막 돌아와 기다리는 것은 간격을 늘리는 중이 아니다 */}
      {!returning && <span className="block">{steps.length > 1 ? `확인 간격을 늘리는 중 (${chain.join(' → ')})` : `${max}분마다 다시 확인해요`}</span>}
      <span className="block">{wait > 0 ? `다음 확인 ${wait}분 뒤` : '곧 다시 확인해요'}</span>
    </p>
  )
}

function LoginSteps({ trusted, refused }: { trusted: boolean; refused?: boolean }) {
  const steps = ['주소 찾기', '포트 연결', '호스트 키', '인증']
  return (
    <>
      <ol className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-2.5 text-small">
        {steps.map((step, i) => {
          const failed = i === steps.length - 1
          // 신뢰한 키가 없으면 호스트 키는 확인한 적이 없다
          const unchecked = !failed && step === '호스트 키' && !trusted
          const [icon, word, color] = failed
            ? [<X aria-hidden="true" className="size-3" />, '실패', 'text-warning']
            : unchecked
              ? [<Minus aria-hidden="true" className="size-3" />, '확인 안 함', 'text-ink-muted']
              : [<Check aria-hidden="true" className="size-3 text-success" />, '통과', 'text-ink-secondary']
          return (
            <li key={step} className={cx('flex items-center gap-1', color)}>
              {icon}
              {step}
              <span className={unchecked ? undefined : 'sr-only'}>{word}</span>
            </li>
          )
        })}
      </ol>
      <p className="mt-2 text-small text-ink-muted">
        {refused
          ? '승인 창이 거듭 뜨지 않게 자동으로 다시 확인하지 않아요'
          : '인증 실패는 다시 시도해도 같은 결과라 자동으로 다시 확인하지 않아요. 고친 뒤 [다시 확인]을 눌러주세요'}
      </p>
    </>
  )
}
