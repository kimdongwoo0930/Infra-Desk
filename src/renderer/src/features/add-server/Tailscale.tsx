// Tailscale 네트워크의 기기에서 가져오기
import { Check, RefreshCw } from 'lucide-react'
import { Fragment, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { DraftAuth, SshKey } from '../../../../shared/models'
import { dayMs } from '../../../../shared/config/time'
import { checkTarget } from '../../../../shared/rules/serverRules'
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
import { tailscaleReadMs } from '../../config/importFrom'
import { useData, whenData } from '../../stores/data'
import { closeAddServer } from '../../stores/ui'
import { KeyDialog } from '../keys/KeyDialog'
import { BatchResult } from './BatchResult'
import { blockedLabel, ownerNote } from './blockedLabel'
import { RowNote } from './RowNote'
import { GroupSelect } from './GroupSelect'
import { afterRead, deviceRows, type DeviceRow } from './tailscaleRows'
import { TailscaleOpen } from './TailscaleOpen'
import { focusLate } from '../../lib/focus'
import { useGrab } from './useGrab'
import { useTailscale } from './useTailscale'
import { groupOf, patchTailscale, startBatch, useAdd, type TailscaleForm } from './store'

const ago = (at?: number): string => {
  if (!at) return '꺼짐'
  const days = Math.floor((Date.now() - at) / dayMs)
  return days > 0 ? `${days}일 전` : '오늘'
}

/** 고른 적이 없거나 그 키가 지워졌으면 id_ed25519, 없으면 첫 키, 키가 없으면 ssh-agent */
function authOf(ip: string, auths: Record<string, string>, keys: SshKey[]): string {
  const chosen = auths[ip]
  if (chosen === 'agent' || chosen === 'password' || keys.some((k) => k.id === chosen)) return chosen!
  return (keys.find((k) => k.name === 'id_ed25519') ?? keys[0])?.id ?? 'agent'
}

/** 사용자가 고친 것. 그 뒤로는 다시 읽어도 골라 둔 것을 바꾸지 않는다 */
const edit = (patch: Partial<TailscaleForm>): void => patchTailscale({ picked: true, ...patch })

function start(rows: DeviceRow[], suggestedUser: string): void {
  const { tailscale, groupIds } = useAdd.getState()
  const { keys } = useData.getState()
  const userOf = (ip: string): string => (tailscale.users[ip] ?? suggestedUser).trim()
  const errors: TailscaleForm['errors'] = {}
  for (const { device } of rows) {
    const { ip } = device
    const wrong = checkTarget({ host: ip, user: userOf(ip), port: 22 })?.message
    const needsPassword = !device.ssh && authOf(ip, tailscale.auths, keys) === 'password'
    const error = {
      ...(wrong && { user: wrong }),
      ...(needsPassword && !tailscale.passwords[ip] && { password: '비밀번호를 넣어주세요' })
    }
    if (error.user || error.password) errors[ip] = error
  }
  patchTailscale({ errors })
  if (Object.keys(errors).length) {
    requestAnimationFrame(() => document.querySelector<HTMLElement>('main input[aria-invalid=true]')?.focus())
    return
  }
  const groupId = groupOf(groupIds.tailscale)
  startBatch(
    'tailscale',
    rows.map(({ device, name }) => {
      const chosen = authOf(device.ip, tailscale.auths, keys)
      const auth: DraftAuth = device.ssh
        ? { kind: 'tailscale-ssh' }
        : chosen === 'agent'
          ? { kind: 'agent' }
          : chosen === 'password'
            ? { kind: 'password', saved: false }
            : { kind: 'key', keyId: chosen }
      return {
        name,
        offline: !device.online,
        draft: {
          name,
          groupId,
          host: device.ip,
          port: 22,
          user: userOf(device.ip),
          auth,
          source: 'tailscale' as const,
          ...(auth.kind === 'password' && { password: tailscale.passwords[device.ip] })
        }
      }
    })
  )
  // 비밀번호는 넘긴 뒤 남기지 않는다
  patchTailscale({ passwords: {} })
}

/** 휴대폰·태블릿과 Windows는 관리하는 서버가 될 수 없어서 접어 둔다. "이 기기"는 늘 보인다 */
const isHidden = ({ device }: DeviceRow): boolean => device.blocked?.reason === 'mobile' || device.blocked?.reason === 'windows'

/** 인증 선택의 마지막 항목. 고르면 값은 그대로 두고 [키 추가] 창을 연다 */
const ADD_KEY = 'add-key'

/** 화면이 저절로 바뀌어 누르던 것이 사라졌을 때 갈 곳: 첫 고를 수 있는 줄, 없으면 머리글이나 안내 */
const FIRST = 'main [role=checkbox]:not([disabled]), main [data-grab]'

/** 목록을 보일 수 없는 상태마다 할 말 */
function Unavailable({ title, description, action }: { title: string; description: string; action?: React.ReactNode }) {
  return (
    <div tabIndex={-1} data-grab className="rounded-lg border border-line bg-surface outline-none">
      <EmptyState icon={<TailscaleIcon />} title={title} description={description} action={action} />
    </div>
  )
}

export function Tailscale() {
  const form = useAdd((s) => s.tailscale)
  const keys = useData((s) => s.keys)
  const servers = useData((s) => s.servers)
  const { list, stale, batch, selected, users, auths, passwords, errors, showHidden } = form

  const root = useRef<HTMLDivElement>(null)
  /** 마지막으로 읽었을 때 포커스가 이 화면 안에 있었다. 밖에 있으면 가져오지 않는다 */
  const hadFocus = useRef(false)
  /** [키 추가]를 고른 기기 */
  const [adding, setAdding] = useState<{ ip: string; identity: string | undefined } | null>(null)

  // 이 탭이 보이는 동안에만 다시 읽는다. 결과 화면에서는 읽지 않는다
  const reread = useTailscale((next) => {
    hadFocus.current = Boolean(root.current?.contains(document.activeElement))
    patchTailscale(afterRead(useAdd.getState().tailscale, next, useData.getState().servers))
  }, {
    everyMs: tailscaleReadMs,
    enabled: !batch
  })

  useGrab(FIRST, Boolean(list))

  // 꺼지거나 켜져서 화면이 통째로 바뀐 때
  useLayoutEffect(() => {
    if (!hadFocus.current) return
    const frame = requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) document.querySelector<HTMLElement>(FIRST)?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [list?.state])

  /** keyId가 있으면 추가한 것. 그사이 그 IP가 다른 기기가 됐으면 고르지 않는다 */
  function closeKeyDialog(keyId?: string): void {
    if (!adding) return
    const { ip, identity } = adding
    const { tailscale } = useAdd.getState()
    if (keyId && tailscale.seen?.devices[ip] === identity) edit({ auths: { ...tailscale.auths, [ip]: keyId }, errors: { ...tailscale.errors, [ip]: {} } })
    setAdding(null)
    // 창이 포커스를 돌려준 뒤에 그 기기의 인증 선택으로. 키 목록이 늦게 올 수 있다
    void whenData((d) => !keyId || d.keys.some((k) => k.id === keyId)).then(() =>
      window.setTimeout(() => focusLate(document.querySelector<HTMLElement>(`[data-auth="${ip}"] [role=combobox]`)), 50)
    )
  }

  if (batch) return <BatchResult method="tailscale" />

  const view = (): ReactNode => {
    if (!list) {
      return (
        <div aria-busy="true" aria-label="Tailscale 읽는 중" className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4.5">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-7" />
          ))}
        </div>
      )
    }

    if (list.state === 'off') {
      return <Unavailable title="Tailscale이 꺼져 있어요" description="켜면 목록이 바로 나와요" action={<TailscaleOpen takeFocus={hadFocus.current} />} />
    }
    if (list.state === 'logged-out') {
      return list.approval ? (
        <Unavailable title="관리자의 승인을 기다리고 있어요" description="tailnet 관리자가 이 기기를 승인하면 목록이 나와요" />
      ) : (
        <Unavailable title="Tailscale에 로그인하지 않았어요" description="로그인하면 목록이 바로 나와요" action={<TailscaleOpen takeFocus={hadFocus.current} />} />
      )
    }
    if (list.state === 'not-installed') {
      return <Unavailable title="Tailscale이 설치되지 않았어요" description="설치하고 로그인하면 기기 목록이 나와요" />
    }
    if (list.state === 'unreadable') {
      return (
        <Unavailable
          title="Tailscale 목록을 읽지 못했어요"
          description="직접 입력으로도 추가할 수 있어요"
          action={
            <Button icon={<RefreshCw />} onClick={reread}>
              다시 읽기
            </Button>
          }
        />
      )
    }

    const all = deviceRows(list.devices, servers)
    const hidden = all.filter(isHidden)
    const rows = [...all.filter((row) => !isHidden(row)), ...(showHidden ? hidden : [])]
    const chosen = rows.filter((row) => row.state === 'addable' && selected.includes(row.device.ip))
    const manualAuth = rows.filter((row) => row.state === 'addable' && !row.device.ssh).map((row) => row.device.name)

    const toggle = (ip: string): void =>
      edit({
        selected: selected.includes(ip) ? selected.filter((other) => other !== ip) : [...selected, ip],
        errors: { ...errors, [ip]: {} }
      })

    const onRow = (event: MouseEvent, row: DeviceRow): void => {
      if (row.state === 'addable' && !(event.target as Element).closest('button, label, input, [role=combobox]')) toggle(row.device.ip)
    }

    const head = 'px-2 py-2 text-label whitespace-nowrap text-ink-muted first:pl-4.5 last:pr-4.5'
    const cellClass = 'px-2 py-1.5 align-middle first:pl-4.5 last:pr-4.5'

    return (
      <>
        <section aria-label="Tailscale 기기" className="overflow-hidden rounded-lg border border-line bg-surface">
          <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4.5 py-3">
            <p tabIndex={-1} data-grab={all.some((row) => row.state === 'addable') ? undefined : true} className="flex min-w-0 flex-1 items-center gap-2 text-body outline-none">
              <StatusDot status="connected" label="연결됨" decorative />
              <span className="min-w-0 truncate">
                Tailscale 연결됨 <code className="text-code text-ink-muted">{list.tailnet}</code> · 기기{' '}
                {all.length - hidden.length}대 · {chosen.length}대 선택
              </span>
            </p>
            {hidden.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-small text-ink-muted">
                  추가할 수 없는 기기 {hidden.length}대 {showHidden ? '보는 중' : '숨김'}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => patchTailscale({ showHidden: !showHidden })}
                >
                  {showHidden ? '숨기기' : '보기'}
                </Button>
              </div>
            )}
          </header>
          {!all.some((row) => row.state === 'addable') && <p className="border-t border-line px-4.5 py-2 text-small text-ink-muted">지금 추가할 수 있는 기기가 없어요</p>}
          {stale && <p className="border-t border-line px-4.5 py-2 text-small text-warning">다시 읽지 못했어요 · 조금 전의 목록이에요</p>}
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
                {rows.map((row) => {
                  const { device } = row
                  const { ip, name } = device
                  const can = row.state === 'addable'
                  const on = can && selected.includes(ip)
                  const auth = authOf(ip, auths, keys)
                  const needsPassword = on && !device.ssh && auth === 'password'
                  const note = row.state === 'blocked' ? blockedLabel(device.blocked!) : row.state === 'added' ? { label: '이미 추가됨' } : null
                  const owner = ownerNote(device.owner)
                  return (
                    <Fragment key={ip}>
                      <tr
                        aria-disabled={!can || undefined}
                        onClick={(event) => onRow(event, row)}
                        className={cx('border-t border-line', can ? 'cursor-pointer' : 'text-ink-muted')}
                      >
                        <td className={cellClass}>
                          <Checkbox aria-label={`${name} 선택`} disabled={!can} checked={on} onCheckedChange={() => toggle(ip)} />
                        </td>
                        <td className={cx(cellClass, 'h-11')}>
                          <span className="flex max-w-44 flex-col items-start gap-0.5">
                            <span className="font-semibold break-all">{name}</span>
                            {owner && <RowNote {...owner} />}
                            {note && <RowNote {...note} />}
                            {can && row.name !== name && (
                              <span title={row.name} className="max-w-full truncate text-small text-ink-muted">
                                {row.name}
                                {/[036]$/.test(row.name) ? '으로' : '로'} 저장해요
                              </span>
                            )}
                          </span>
                        </td>
                        <td className={cellClass}>
                          <code className="text-code">{ip}</code>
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
                        <td className={cellClass} data-auth={ip}>
                          {!can ? null : device.ssh ? (
                            <Badge tone="accent">Tailscale SSH</Badge>
                          ) : (
                            <Select
                              label={`${name} 인증`}
                              hideLabel
                              className="w-36"
                              value={auth}
                              onValueChange={(next) =>
                                next === ADD_KEY
                                  ? setAdding({ ip, identity: form.seen?.devices[ip] })
                                  : edit({ auths: { ...auths, [ip]: next }, errors: { ...errors, [ip]: {} } })
                              }
                              options={[
                                ...keys.map((k) => ({ value: k.id, label: `키 · ${k.name}` })),
                                { value: 'agent', label: 'ssh-agent' },
                                { value: 'password', label: '비밀번호' },
                              { value: ADD_KEY, label: '키 추가…' }
                              ]}
                            />
                          )}
                        </td>
                        <td className={cellClass}>
                          {can && (
                            <TextInput
                              label={`${name} 사용자`}
                              hideLabel
                              mono
                              className="w-28"
                              value={users[ip] ?? list.suggestedUser}
                              error={errors[ip]?.user}
                              onChange={(event) =>
                                edit({
                                  users: { ...users, [ip]: event.target.value },
                                  errors: { ...errors, [ip]: { ...errors[ip], user: undefined } }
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
                              label={`${name} 비밀번호`}
                              revealLabel="비밀번호 보기"
                              className="max-w-80"
                              value={passwords[ip] ?? ''}
                              error={errors[ip]?.password}
                              onChange={(event) =>
                                edit({
                                  passwords: { ...passwords, [ip]: event.target.value },
                                  errors: { ...errors, [ip]: { ...errors[ip], password: undefined } }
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
          <Button variant="primary" icon={<Check />} disabled={!chosen.length} onClick={() => start(chosen, list.suggestedUser)}>
            선택한 {chosen.length}대 확인 후 추가
          </Button>
        </div>
      </>
    )
  }

  return (
    <>
      <div ref={root} className="contents">
        {view()}
      </div>
      {adding && <KeyDialog onClose={() => closeKeyDialog()} onAdded={(key) => closeKeyDialog(key.id)} />}
    </>
  )
}
