// Tailscale 네트워크의 기기에서 가져오기
import { Check } from 'lucide-react'
import { Fragment, useEffect, type MouseEvent } from 'react'
import type { DraftAuth, SshKey, TailscaleDevice } from '../../../../shared/models'
import { api } from '../../api'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { cx } from '../../components/ui/cx'
import { EmptyState } from '../../components/ui/EmptyState'
import { TailscaleIcon } from '../../components/ui/icons'
import { PasswordInput } from '../../components/ui/PasswordInput'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { StatusDot } from '../../components/ui/StatusDot'
import { TextInput } from '../../components/ui/TextInput'
import { useData } from '../../stores/data'
import { closeAddServer } from '../../stores/ui'
import { BatchResult } from './BatchResult'
import { GroupSelect } from './GroupSelect'
import { useGrab } from './useGrab'
import { groupOf, patchTailscale, startBatch, useAdd } from './store'
import { dayMs } from '../../../../shared/config/time'

const ago = (at?: number): string => {
  if (!at) return '꺼짐'
  const days = Math.floor((Date.now() - at) / dayMs)
  return days > 0 ? `${days}일 전` : '오늘'
}

const userOf = (device: TailscaleDevice, users: Record<string, string>): string => users[device.name] ?? device.suggestedUser

/** 고른 적이 없거나 그 키가 지워졌으면 id_ed25519, 없으면 첫 키, 키가 없으면 ssh-agent */
function authOf(name: string, auths: Record<string, string>, keys: SshKey[]): string {
  const chosen = auths[name]
  if (chosen === 'agent' || chosen === 'password' || keys.some((k) => k.id === chosen)) return chosen!
  return (keys.find((k) => k.name === 'id_ed25519') ?? keys[0])?.id ?? 'agent'
}

function start(devices: TailscaleDevice[]): void {
  const { tailscale, groupIds } = useAdd.getState()
  const { keys } = useData.getState()
  const errors: (typeof tailscale)['errors'] = {}
  for (const device of devices) {
    const user = userOf(device, tailscale.users).trim()
    const needsPassword = !device.ssh && authOf(device.name, tailscale.auths, keys) === 'password'
    const error = {
      ...(!user ? { user: '사용자를 넣어주세요' } : /\s/.test(user) && { user: '빈칸 없이 넣어주세요' }),
      ...(needsPassword && !tailscale.passwords[device.name] && { password: '비밀번호를 넣어주세요' })
    }
    if (error.user || error.password) errors[device.name] = error
  }
  patchTailscale({ errors })
  if (Object.keys(errors).length) {
    requestAnimationFrame(() => document.querySelector<HTMLElement>('main input[aria-invalid=true]')?.focus())
    return
  }
  const groupId = groupOf(groupIds.tailscale)
  startBatch(
    'tailscale',
    devices.map((device) => {
      const chosen = authOf(device.name, tailscale.auths, keys)
      const auth: DraftAuth = device.ssh
        ? { kind: 'tailscale-ssh' }
        : chosen === 'agent'
          ? { kind: 'agent' }
          : chosen === 'password'
            ? { kind: 'password', saved: false }
            : { kind: 'key', keyId: chosen }
      return {
        name: device.name,
        offline: !device.online,
        draft: {
          name: device.name,
          groupId,
          host: device.ip,
          port: 22,
          user: userOf(device, tailscale.users).trim(),
          auth,
          source: 'tailscale' as const,
          ...(auth.kind === 'password' && { password: tailscale.passwords[device.name] })
        }
      }
    })
  )
  // 비밀번호는 넘긴 뒤 남기지 않는다
  patchTailscale({ passwords: {} })
}

export function Tailscale() {
  const form = useAdd((s) => s.tailscale)
  const keys = useData((s) => s.keys)
  const { state, batch, selected, users, auths, passwords, errors, showMobile } = form

  useEffect(
    () =>
      api.importFrom.tailscale((next) => {
        const chosen = useAdd.getState().tailscale.selected
        patchTailscale({
          state: next,
          // 처음에는 켜져 있고 추가할 수 있는 것만
          selected:
            chosen ??
            (next.running ? next.devices.filter((d) => !d.mobile && d.online && d.selectable === 'yes').map((d) => d.name) : null)
        })
      }),
    []
  )

  useGrab('main [role=checkbox]:not([disabled]), main [data-grab]', Boolean(state))

  if (batch) return <BatchResult method="tailscale" />

  if (!state) {
    return (
      <div aria-busy="true" aria-label="Tailscale 읽는 중" className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4.5">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-7" />
        ))}
      </div>
    )
  }

  if (!state.running) {
    return (
      <div tabIndex={-1} data-grab className="rounded-lg border border-line bg-surface outline-none">
        <EmptyState
          icon={<TailscaleIcon />}
          title="Tailscale이 꺼져 있어요"
          description="켜면 목록이 바로 나와요"
          action={
            <Button disabled icon={<TailscaleIcon />}>
              Tailscale 열기
            </Button>
          }
        />
      </div>
    )
  }

  const hidden = state.devices.filter((d) => d.mobile)
  const devices = [...state.devices.filter((d) => !d.mobile), ...(showMobile ? hidden : [])]
  const usable = (d: TailscaleDevice): boolean => !d.mobile && d.selectable === 'yes'
  const chosen = devices.filter((d) => usable(d) && selected?.includes(d.name))
  const manualAuth = devices.filter((d) => usable(d) && !d.ssh).map((d) => d.name)

  const toggle = (name: string): void =>
    patchTailscale({
      selected: selected?.includes(name) ? selected.filter((n) => n !== name) : [...(selected ?? []), name],
      errors: { ...errors, [name]: {} }
    })

  const onRow = (event: MouseEvent, device: TailscaleDevice): void => {
    if (usable(device) && !(event.target as Element).closest('button, label, input, [role=combobox]')) toggle(device.name)
  }

  const head = 'px-2 py-2 text-label whitespace-nowrap text-ink-muted first:pl-4.5 last:pr-4.5'
  const cellClass = 'px-2 py-1.5 align-middle first:pl-4.5 last:pr-4.5'

  return (
    <>
      <section aria-label="Tailscale 기기" className="overflow-hidden rounded-lg border border-line bg-surface">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4.5 py-3">
          <p className="flex min-w-0 flex-1 items-center gap-2 text-body">
            <StatusDot status="connected" label="연결됨" decorative />
            <span className="min-w-0 truncate">
              Tailscale 연결됨 <code className="text-code text-ink-muted">{state.tailnet}</code> · 기기{' '}
              {state.devices.length - hidden.length}대 · {chosen.length}대 선택
            </span>
          </p>
          {hidden.length > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-small text-ink-muted">
                휴대폰·태블릿 {hidden.length}대 {showMobile ? '보는 중' : '숨김'}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => patchTailscale({ showMobile: !showMobile })}
              >
                {showMobile ? '숨기기' : '보기'}
              </Button>
            </div>
          )}
        </header>
        <div className="overflow-x-auto border-t border-line">
          <table aria-label="Tailscale 기기" className="w-full border-collapse text-left text-body">
            <thead>
              <tr>
                <th scope="col" className={cx(head, 'w-10')}>
                  <span className="sr-only">선택</span>
                </th>
                {['기기', 'Tailscale IP', 'OS', '상태', '인증', '사용자'].map((title) => (
                  <th key={title} scope="col" className={head}>
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => {
                const can = usable(device)
                const on = can && Boolean(selected?.includes(device.name))
                const auth = authOf(device.name, auths, keys)
                const needsPassword = on && !device.ssh && auth === 'password'
                return (
                  <Fragment key={device.name}>
                    <tr
                      aria-disabled={!can || undefined}
                      onClick={(event) => onRow(event, device)}
                      className={cx('border-t border-line', can ? 'cursor-pointer' : 'text-ink-muted')}
                    >
                      <td className={cellClass}>
                        <Checkbox
                          aria-label={`${device.name} 선택`}
                          disabled={!can}
                          checked={on}
                          onCheckedChange={() => toggle(device.name)}
                        />
                      </td>
                      <td className={cx(cellClass, 'h-11')}>
                        <span title={device.name} className="block max-w-28 truncate font-semibold">
                          {device.name}
                        </span>
                        {device.selectable !== 'yes' && (
                          <span className="block text-small">{device.selectable === 'this-device' ? '이 기기' : '이미 추가됨'}</span>
                        )}
                      </td>
                      <td className={cellClass}>
                        <code className="text-code">{device.ip}</code>
                      </td>
                      <td className={cellClass}>{device.os}</td>
                      <td className={cellClass}>
                        <span className="flex items-center gap-1.5 whitespace-nowrap">
                          <StatusDot
                            status={device.online ? 'connected' : 'unreachable'}
                            label={device.online ? '온라인' : '꺼짐'}
                            decorative
                          />
                          {device.online ? '온라인' : ago(device.lastSeenAt)}
                        </span>
                      </td>
                      <td className={cellClass}>
                        {!can ? null : device.ssh ? (
                          <Badge tone="accent">Tailscale SSH</Badge>
                        ) : (
                          <Select
                            label={`${device.name} 인증`}
                            hideLabel
                            className="w-36"
                            value={auth}
                            onValueChange={(next) =>
                              patchTailscale({
                                auths: { ...auths, [device.name]: next },
                                errors: { ...errors, [device.name]: {} }
                              })
                            }
                            options={[
                              ...keys.map((k) => ({ value: k.id, label: `키 · ${k.name}` })),
                              { value: 'agent', label: 'ssh-agent' },
                              { value: 'password', label: '비밀번호' }
                            ]}
                          />
                        )}
                      </td>
                      <td className={cellClass}>
                        {can && (
                          <TextInput
                            label={`${device.name} 사용자`}
                            hideLabel
                            mono
                            className="w-28"
                            value={userOf(device, users)}
                            error={errors[device.name]?.user}
                            onChange={(event) =>
                              patchTailscale({
                                users: { ...users, [device.name]: event.target.value },
                                errors: { ...errors, [device.name]: { ...errors[device.name], user: undefined } }
                              })
                            }
                          />
                        )}
                      </td>
                    </tr>
                    {needsPassword && (
                      <tr>
                        <td />
                        <td colSpan={6} className="px-2 pb-2.5">
                          <PasswordInput
                            label={`${device.name} 비밀번호`}
                            revealLabel="비밀번호 보기"
                            className="max-w-80"
                            value={passwords[device.name] ?? ''}
                            error={errors[device.name]?.password}
                            onChange={(event) =>
                              patchTailscale({
                                passwords: { ...passwords, [device.name]: event.target.value },
                                errors: { ...errors, [device.name]: { ...errors[device.name], password: undefined } }
                              })
                            }
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
        <div className="border-t border-line px-4.5 py-3">
          <div className="rounded-md border border-line bg-bg px-3 py-2 text-small text-ink-secondary">
            Tailscale SSH를 켠 기기는 키 없이 연결돼요. ACL이 check 모드면 처음 연결할 때 브라우저에서 한 번 더 로그인해야 해요.
            {manualAuth.length > 0 && ` Tailscale SSH가 꺼진 기기(${manualAuth.join(', ')})는 키나 비밀번호를 골라주세요.`}
          </div>
        </div>
        <footer className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4.5 py-3">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="text-label text-ink-secondary">
              넣을 그룹
            </span>
            <GroupSelect method="tailscale" label="넣을 그룹" hideLabel className="w-40" />
          </div>
          <p className="min-w-0 flex-1 basis-60 text-small text-ink-muted">
            꺼진 기기는 확인할 수 없어서 고르면 "응답 없음"으로 저장돼요
          </p>
        </footer>
      </section>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="mr-auto text-small text-ink-muted">3대씩 동시에 확인하고, 통과한 서버만 저장해요</p>
        <Button variant="ghost" onClick={closeAddServer}>
          취소
        </Button>
        <Button variant="primary" icon={<Check />} disabled={!chosen.length} onClick={() => start(chosen)}>
          선택한 {chosen.length}대 확인 후 추가
        </Button>
      </div>
    </>
  )
}
