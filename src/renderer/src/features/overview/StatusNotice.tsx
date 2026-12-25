// 응답 없음, 인증 실패, 지문 바뀜의 안내 상자
import { Check, KeyRound, Lock, Minus, RefreshCw, Unplug, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { type Server, type ServerStatus } from '../../../../shared/models'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { useReturnFocus } from '../../lib/focus'
import { clock } from '../../lib/format'
import { useData } from '../../stores/data'
import { changeReasons } from '../check/text'
import { minuteMs, secondMs } from '../../../../shared/config/time'
import { retryStepsMin } from '../../../../shared/config/settings'

type Unreachable = Extract<ServerStatus, { kind: 'unreachable' }>
type AuthFailed = Extract<ServerStatus, { kind: 'auth-failed' }>

/** 누른 뒤 상태가 "확인 중"으로 바뀌기 전에 또 누른 것은 버린다 */
const rechecking = new Set<string>()
async function recheck(id: string): Promise<void> {
  if (rechecking.has(id)) return
  rechecking.add(id)
  await api.servers.recheck(id)
  rechecking.delete(id)
}

function Recheck({ serverId, checking, label }: { serverId: string; checking: boolean; label: string }) {
  return (
    <Button icon={<RefreshCw />} aria-disabled={checking} onClick={() => !checking && void recheck(serverId)}>
      {checking ? '확인 중' : label}
    </Button>
  )
}

function Box({
  icon,
  tone,
  title,
  description,
  actions,
  children
}: {
  icon: ReactNode
  tone: string
  title: string
  description: ReactNode
  actions: ReactNode
  children?: ReactNode
}) {
  // 다시 연결되면 상자가 사라진다
  const ref = useReturnFocus<HTMLElement>()
  return (
    <section ref={ref} aria-label="연결 상태" className="rounded-lg border border-line bg-surface px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span aria-hidden="true" className={cx('flex size-7 flex-none items-center justify-center rounded-full [&_svg]:size-3.5', tone)}>
          {icon}
        </span>
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="text-body-strong">{title}</h2>
          <div className="text-small break-words text-ink-secondary">{description}</div>
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-3">{actions}</div>
      </div>
      {children}
    </section>
  )
}

export function UnreachableNotice({ server, status, checking }: { server: Server; status: Unreachable; checking: boolean }) {
  const settings = useData((s) => s.settings)
  const seconds = settings?.servers.checkTimeoutSec ?? 0
  const max = settings?.servers.retryMaxMin ?? 1
  const steps = [...new Set([...retryStepsMin, max].map((m) => Math.min(m, max)))]
  const label = (m: number): string => `${m}분`
  // 길어지면 가운데를 줄인다
  const chain = steps.length > 4 ? [label(steps[0]!), label(steps[1]!), '…', label(max)] : steps.map(label)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), secondMs)
    return () => window.clearInterval(timer)
  }, [status.nextCheckAt])
  // 다시 확인하는 기능이 없으면 다음 확인 시각도 없다
  const wait = status.nextCheckAt === undefined ? undefined : Math.ceil((status.nextCheckAt - now) / minuteMs)

  const reason = {
    dns: `주소 ${server.host}를 찾을 수 없어요. 주소가 바뀌었거나 DNS·Tailscale 이름이 맞지 않을 수 있어요`,
    timeout: `${server.port}번 포트에 ${seconds}초 동안 연결하지 못했어요. 서버가 꺼졌거나, 방화벽이나 네트워크가 막혔을 수 있어요`,
    refused: `${server.port}번 포트가 연결을 거부했어요. SSH 서버가 꺼졌거나 다른 포트를 쓰고 있을 수 있어요`,
    offline: status.detail,
    dropped: status.detail
  }[status.reason]

  return (
    <Box
      icon={<Unplug />}
      tone="bg-surface-hover text-ink-secondary"
      title={`${clock(status.since)}부터 응답이 없어요`}
      description={reason}
      actions={
        <>
          {wait !== undefined && (
            <p className="text-right text-small text-ink-muted tabular-nums">
              <span className="block">
                {steps.length > 1 ? `확인 간격을 늘리는 중 (${chain.join(' → ')})` : `${max}분마다 다시 확인해요`}
              </span>
              <span className="block">{wait > 0 ? `다음 확인 ${wait}분 뒤` : '곧 다시 확인해요'}</span>
            </p>
          )}
          <Recheck serverId={server.id} checking={checking} label="지금 다시 확인" />
        </>
      }
    />
  )
}

export function AuthFailedNotice({ server, status, checking }: { server: Server; status: AuthFailed; checking: boolean }) {
  const keyName = useData((s) => (server.auth.kind === 'key' ? s.keys.find((k) => server.auth.kind === 'key' && k.id === server.auth.keyId)?.name : undefined))
    const why = {
    key: `키 ${keyName ?? ''}를 서버가 받아주지 않아요. 서버에서 authorized_keys가 바뀌었거나 키 파일이 바뀌었을 수 있어요`,
    agent: 'ssh-agent의 키를 서버가 받아주지 않아요. ssh-agent에 키가 등록돼 있는지 확인해 주세요',
    password: '비밀번호를 서버가 받아주지 않아요. 서버의 비밀번호가 바뀌었거나 비밀번호 로그인이 꺼졌을 수 있어요',
    'tailscale-ssh': 'Tailscale SSH가 접속을 거절했어요. 서버에서 Tailscale SSH가 켜져 있는지, tailnet ACL이 허용하는지 확인해 주세요'
  }[server.auth.kind]
  const steps = ['주소 찾기', '포트 연결', '호스트 키', '인증']

  return (
    <Box
      icon={<Lock />}
      tone="bg-warning-soft text-warning"
      title="서버는 켜져 있는데 로그인하지 못했어요"
      description={why}
      actions={
        <>
          {/* 서버 편집을 만들 때까지 꺼 둔다 */}
          <Button icon={<KeyRound />} disabled>
            인증 재설정
          </Button>
          <Recheck serverId={server.id} checking={checking} label="다시 확인" />
        </>
      }
    >
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-2.5 text-small">
        <ol className="flex flex-wrap gap-x-4 gap-y-1">
          {steps.map((step, i) => {
            const failed = i === steps.length - 1
            // 신뢰한 키가 없으면 호스트 키는 확인한 적이 없다
            const unchecked = !failed && step === '호스트 키' && !server.hostKey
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
        <code className="ml-auto min-w-0 text-code break-all text-ink-muted">{status.detail}</code>
      </div>
      <p className="mt-2 text-small text-ink-muted">
        인증 실패는 다시 시도해도 같은 결과라 자동으로 다시 확인하지 않아요. 고친 뒤 [다시 확인]을 눌러주세요
      </p>
    </Box>
  )
}

export function KeyChangedNotice({ server, checking }: { server: Server; checking: boolean }) {
  return (
    <Box
      icon={<Lock />}
      tone="bg-danger-soft text-danger"
      title="호스트 키가 전과 달라서 연결을 막았어요"
      description={
        <>
          키가 바뀌는 이유
          <ul>
            {changeReasons(server.host).map((reason) => (
              <li key={reason}>• {reason}</li>
            ))}
          </ul>
        </>
      }
      actions={<Recheck serverId={server.id} checking={checking} label="다시 확인" />}
    />
  )
}
