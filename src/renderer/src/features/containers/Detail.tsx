// 상세의 탭: 로그 · 정보 · 환경변수. 두 보기(옆, 전체)가 같이 쓴다. 고른 탭은 앱이 켜진 동안 기억한다
import { useState, type KeyboardEvent } from 'react'
import type { Server } from '../../../../shared/models'
import type { Container, ContainerUsage } from '../../../../shared/models/containers'
import { cx } from '../../components/ui/cx'
import { Env } from './Env'
import { Info } from './Info'
import { Logs } from './Logs'
import { useContainersUi, type DetailTab } from './store'

const TABS: readonly (readonly [DetailTab, string])[] = [
  ['logs', '로그'],
  ['info', '정보'],
  ['env', '환경변수']
]

interface Props {
  server: Server
  container: Container
  usage: ContainerUsage | undefined
  now: number
  stale: boolean
  /** 목록에서 없어져 마지막 값을 보여주는 중 */
  gone: boolean
  connected: boolean
  readAt: number | undefined
  mac: boolean
  /** 관리자 비밀번호가 필요해 읽지 못하는 중 */
  denied: boolean
}

export function Detail({ server, container, usage, now, stale, gone, connected, readAt, mac, denied }: Props) {
  const tab = useContainersUi((s) => s.tab)
  /** 로그의 도구가 탭 옆에 선다 */
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null)
  const choose = (next: DetailTab): void => useContainersUi.setState({ tab: next })
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const next = TABS[(TABS.findIndex(([id]) => id === tab) + (event.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]![0]
    choose(next)
    event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus()
  }
  return (
    <>
      <div className="relative flex min-h-10.5 flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1">
        <div role="tablist" aria-label="상세" className="flex gap-1" onKeyDown={onKeyDown}>
          {TABS.map(([id, label]) => (
            <button key={id} type="button" role="tab" data-tab={id} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => choose(id)} className={cx('h-control-sm cursor-pointer rounded-sm px-2.5 text-body', tab === id ? 'bg-surface-selected font-semibold' : 'text-ink-secondary hover:bg-surface-hover')}>
              {label}
            </button>
          ))}
        </div>
        <div ref={setToolbar} className="ml-auto flex flex-wrap items-center justify-end gap-2" />
      </div>
      <div role="tabpanel" aria-label={TABS.find(([id]) => id === tab)![1]} className="flex min-h-0 flex-1 flex-col">
        {tab === 'logs' ? (
          <Logs key={`${server.id} ${container.id}`} server={server} container={container} connected={connected} gone={gone} readAt={readAt} mac={mac} toolbar={toolbar} denied={denied} />
        ) : tab === 'env' ? (
          <Env key={`${server.id} ${container.id}`} server={server} container={container} connected={connected} gone={gone} mac={mac} denied={denied} />
        ) : (
          <div className="relative min-h-0 flex-1 overflow-auto pb-[var(--notice-space,0px)]">
            <Info container={container} usage={usage} now={now} stale={stale} server={server} mac={mac} />
          </div>
        )}
      </div>
    </>
  )
}
