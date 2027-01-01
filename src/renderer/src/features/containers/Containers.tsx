// 서버의 컨테이너 탭. 머리 → 읽지 못하면 한 줄 → 목록이나 카드, 고르면 옆(좁거나 카드면 전체)에 상세
import { ArrowLeft, LoaderCircle, ShieldCheck, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Server, ServerStatus } from '../../../../shared/models'
import type { Container, ContainersView } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { IconButton } from '../../components/ui/IconButton'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { Skeleton } from '../../components/ui/Skeleton'
import { Tip } from '../../components/ui/Tip'
import { containersSplitMinPx } from '../../config/lists'
import { dialogOpen } from '../../lib/focus'
import { clock } from '../../lib/format'
import { osText } from '../../lib/osText'
import { changeSettings, useData } from '../../stores/data'
import { notify, shortName } from '../../stores/notices'
import { settledStatus } from '../../stores/statusWatch'
import { boxOf } from '../overview/statusBox'
import { askContainers } from '../sudo/ask'
import { CardView } from './CardView'
import { Info } from './Info'
import { ListView, type ViewProps } from './ListView'
import { Dot, Name, OneOff, State } from './parts'
import { follow, noticeOf, onlyProblems, problemCount, runningCount, shortWhy, stacksOf, staleWhy, step, cpuText, type Notice, type Stack } from './rules'
import { pick, useContainersUi } from './store'

const VIEWS = [
  { value: 'list', label: '목록' },
  { value: 'cards', label: '카드' }
] as const

export function Containers({ server }: { server: Server }) {
  const status = useData((s) => s.statuses[server.id]) ?? ({ kind: 'checking' } as ServerStatus)
  const info = useData((s) => s.infos[server.id])
  const layout = useData((s) => s.settings?.containers.view)
  const [view, setView] = useState<ContainersView>()
  useLayoutEffect(() => api.containers.watch(server.id, 'tab', setView), [server.id])
  const [only, setOnly] = useState(false)
  const picked = useContainersUi((s) => s.picked[server.id])
  const [wide, root] = useWide()

  // 다시 확인하는 동안에는 보이던 화면 그대로 둔다
  const shown = status.kind === 'checking' ? (settledStatus(server.id) ?? status) : status
  const connected = shown.kind === 'connected' || shown.kind === 'checking'
  const containers = view?.containers
  const problem = view?.problem
  const stale = !connected || Boolean(problem)
  const now = view?.readAt ?? 0
  const mac = /^mac/i.test(info?.os ?? '')

  const problems = problemCount(containers ?? [])
  // 문제가 없어지면 저절로 꺼진다
  useEffect(() => {
    if (containers && problems === 0) setOnly(false)
  }, [containers, problems])

  // 고른 것을 따라간다
  useEffect(() => {
    if (!containers || !picked) return
    const next = follow(picked, containers)
    if (!next) {
      pick(server.id, undefined)
      notify({ tag: `container-gone:${server.id}`, tone: 'warning', title: `${shortName(revealed(picked.name))} 컨테이너가 없어졌어요` })
    } else if (next.id !== picked.id || next.name !== picked.name) pick(server.id, next)
  }, [containers, picked, server.id])

  const all = stacksOf(containers ?? [])
  const stacks = only && problems > 0 ? onlyProblems(all) : all
  const chosen = picked && containers?.find((c) => c.id === picked.id)
  const split = Boolean(chosen) && layout === 'list' && wide

  const main = useRef<HTMLDivElement>(null)
  /** 닫은 뒤에 포커스를 돌려줄 줄 */
  const back = useRef<string>(undefined)
  useEffect(() => {
    const id = chosen?.id ?? back.current
    if (!id) return
    main.current?.querySelector<HTMLElement>(chosen ? '[data-detail-focus]' : `[data-container="${id}"]`)?.focus()
    if (!chosen) back.current = undefined
    // 고른 것이 바뀔 때만. 읽을 때마다 포커스를 가져오지 않는다
  }, [chosen?.id, split])

  const close = (): void => {
    back.current = chosen?.id
    pick(server.id, undefined)
  }
  const onPick = (container: Container): void => pick(server.id, { id: container.id, name: container.name })

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!chosen || dialogOpen()) return
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    } else if (split && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && (event.target as HTMLElement).closest('[data-side]')) {
      event.preventDefault()
      const next = step(stacks, chosen.id, event.key === 'ArrowDown' ? 1 : -1)
      if (next) onPick(next)
    }
  }

  const offline = !connected ? (boxOf(server, shown, osText)?.title ?? (shown.kind === 'tailscale-off' ? 'Tailscale이 꺼져 있어요' : '연결돼 있지 않아요')) : undefined
  const common: ViewProps = { stacks, view: view ?? {}, now, stale, user: server.user, onPick }

  let body: ReactNode
  if (!containers) {
    body = problem && connected ? <Center server={server} notice={noticeOf(problem, server, mac)} /> : offline ? <Center server={server} notice={{ title: offline }} /> : <Ghost />
  } else if (containers.length === 0) {
    body = <Center server={server} notice={{ title: '컨테이너가 없어요' }} />
  } else if (!chosen) {
    body = <div className="@container relative min-h-0 flex-1 overflow-auto">{layout === 'cards' ? <CardView {...common} /> : <ListView {...common} />}</div>
  } else if (split) {
    body = (
      <div className="flex min-h-0 flex-1">
        <Side stacks={stacks} view={view!} chosen={chosen} stale={stale} onPick={onPick} />
        <section aria-label={revealed(chosen.name)} className="flex min-w-0 flex-1 flex-col bg-surface">
          <div className="flex h-13 flex-none items-center gap-2 border-b border-line pr-3 pl-5">
            <Dot container={chosen} stale={stale} />
            <h2 className="flex min-w-0 text-heading">
              <Name container={chosen} />
            </h2>
            <State container={chosen} now={now} stale={stale} className="flex-1 text-small" />
            <IconButton label="닫기" size="sm" icon={<X />} onClick={close} />
          </div>
          <div className="relative min-h-0 flex-1 overflow-auto">
            <Info container={chosen} usage={view?.usage?.[chosen.id]} now={now} stale={stale} server={server} />
          </div>
        </section>
      </div>
    )
  } else {
    const siblings = all.find((stack) => stack.project === chosen.compose?.project)
    body = (
      <div className="flex min-h-0 flex-1 flex-col bg-surface">
        <div className="flex h-13 flex-none items-center gap-2 border-b border-line px-3">
          <Button size="sm" variant="ghost" icon={<ArrowLeft />} data-detail-focus onClick={close}>
            컨테이너
          </Button>
          <Dot container={chosen} stale={stale} />
          <h2 className="flex min-w-0 text-heading">
            <Name container={chosen} />
          </h2>
          <State container={chosen} now={now} stale={stale} className="flex-1 text-small" />
        </div>
        {siblings && siblings.containers.length > 1 && (
          <nav aria-label="같은 스택" className="relative flex max-h-22 flex-none flex-wrap items-center gap-1 overflow-y-auto border-b border-line bg-surface-sunken px-3.5 py-2">
            <span title={revealed(siblings.title)} className="mr-1 max-w-40 truncate text-small text-ink-muted">
              {revealed(siblings.title)}
            </span>
            {siblings.containers.map((one) => (
              <button key={one.id} type="button" aria-current={one.id === chosen.id ? 'true' : undefined} onClick={() => onPick(one)} className={cx('flex h-control-sm max-w-52 cursor-pointer items-center gap-1.5 rounded-sm px-2.5 text-body', one.id === chosen.id ? 'bg-surface-selected font-semibold' : 'text-ink-secondary hover:bg-surface-hover')}>
                <Dot container={one} stale={stale} />
                <Name container={one} />
              </button>
            ))}
          </nav>
        )}
        <div className="relative min-h-0 flex-1 overflow-auto">
          <Info container={chosen} usage={view?.usage?.[chosen.id]} now={now} stale={stale} server={server} />
        </div>
      </div>
    )
  }

  return (
    <div ref={(element) => {
      main.current = element
      root(element)
    }} className="flex h-full min-w-0 flex-col" onKeyDown={onKeyDown}>
      <header className="flex min-h-13 flex-none flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line px-5 py-2">
        <h1 className="text-heading">컨테이너</h1>
        {containers && containers.length > 0 && (
          <span className="text-small text-ink-muted tabular-nums">
            실행 {runningCount(containers)} / {containers.length}
          </span>
        )}
        {view?.root && containers && !stale && (
          <Tip text="관리자 권한으로 읽고 있어요">
            <span tabIndex={0} role="img" aria-label="관리자 권한으로 읽고 있어요" className="flex text-ink-muted">
              <ShieldCheck aria-hidden="true" className="size-3.5" />
            </span>
          </Tip>
        )}
        {problems > 0 && (
          <Button size="sm" aria-pressed={only} onClick={() => setOnly(!only)} className={cx(only && 'border-accent bg-accent-soft')}>
            <span>
              <span className="text-warning">문제 {problems}</span>만 보기
            </span>
          </Button>
        )}
        {view?.capped && <span className="text-small text-ink-muted">200개까지만 보여요</span>}
        {layout && (
          <div className="ml-auto">
            <SegmentedControl label="보는 방식" value={layout} onValueChange={(next) => changeSettings(() => ({ containers: { view: next } }))} options={[...VIEWS]} />
          </div>
        )}
      </header>
      {containers && stale && <StaleLine server={server} view={view!} offline={offline} mac={mac} />}
      {body}
    </div>
  )
}

/** 탭의 폭이 둘로 나눌 만한지 */
function useWide(): [boolean, (element: HTMLElement | null) => void] {
  const [wide, setWide] = useState(true)
  const [element, setElement] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!element) return
    const measure = (): void => setWide(element.offsetWidth >= containersSplitMinPx)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [wide, setElement]
}

function Side({ stacks, view, chosen, stale, onPick }: { stacks: Stack[]; view: ContainersView; chosen: Container; stale: boolean; onPick: (c: Container) => void }) {
  return (
    <nav data-side aria-label="컨테이너 목록" className="relative w-58 flex-none overflow-y-auto border-r border-line bg-surface-sunken p-2">
      {stacks.map((stack) => (
        <section key={stack.project ?? ''}>
          <h2 title={revealed(stack.title)} className="mx-2 mt-2.5 mb-1 truncate text-caption font-semibold text-ink-muted">
            {revealed(stack.title)}
          </h2>
          <ul>
            {stack.containers.map((one) => {
              const on = one.id === chosen.id
              const why = shortWhy(one)
              return (
                <li key={one.id}>
                  <button type="button" aria-current={on ? 'true' : undefined} tabIndex={on ? 0 : -1} {...(on && { 'data-detail-focus': true })} onClick={() => onPick(one)} className={cx('flex h-control-md w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-body -outline-offset-2', on ? 'bg-surface-selected font-semibold' : 'hover:bg-surface-hover')}>
                    <Dot container={one} stale={stale} />
                    <Name container={one} className="flex-1" />
                    <OneOff container={one} />
                    <span className={cx('flex-none text-small font-normal tabular-nums', why && !stale ? 'text-warning' : 'text-ink-muted')}>{why ?? (one.state === 'running' ? cpuText(view.usage?.[one.id]) : '멈춤')}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </nav>
  )
}

/** [다시 확인]과 [비밀번호 입력] */
function Act({ server, action }: { server: Server; action: Notice['action'] }) {
  const [busy, setBusy] = useState(false)
  if (action === 'password')
    return (
      <Button size="sm" onClick={() => void askContainers(server.id)}>
        비밀번호 입력
      </Button>
    )
  if (action !== 'retry') return null
  return (
    <Button
      size="sm"
      disabled={busy}
      icon={busy ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : undefined}
      onClick={() => {
        setBusy(true)
        void api.containers.refresh(server.id).finally(() => setBusy(false))
      }}
    >
      다시 확인
    </Button>
  )
}

function Center({ server, notice }: { server: Server; notice: Notice }) {
  return (
    <div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-auto p-8 text-center">
      <Tip text={notice.tip}>
        <p tabIndex={notice.tip ? 0 : undefined} className={`text-body font-semibold break-keep ${notice.tip ? 'cursor-help' : ''}`}>
          {notice.title}
        </p>
      </Tip>
      {notice.detail && <p className={cx('text-small break-keep text-ink-muted', notice.detail.startsWith('sudo ') && 'font-mono select-text')}>{notice.detail}</p>}
      <div className="mt-1">
        <Act server={server} action={notice.action} />
      </div>
    </div>
  )
}

/** 앞의 값을 두고 붙이는 얇은 한 줄 */
function StaleLine({ server, view, offline, mac }: { server: Server; view: ContainersView; offline: string | undefined; mac: boolean }) {
  const why = offline ?? (view.problem ? staleWhy(view.problem, server, mac) : '')
  const action: Notice['action'] = offline || !view.problem ? undefined : noticeOf(view.problem, server, mac).action
  return (
    <div role="status" className="flex min-h-9 flex-none flex-wrap items-center gap-x-2 border-b border-line bg-surface-sunken px-5 py-1 text-small text-ink-secondary">
      <p className="min-w-0 flex-1 break-keep">
        {view.readAt !== undefined && `${clock(view.readAt)}에 읽은 값이에요 · `}
        {why}
      </p>
      <Act server={server} action={action} />
    </div>
  )
}

function Ghost() {
  return (
    <div aria-label="컨테이너를 읽는 중" role="status" className="flex flex-col gap-3 px-5 py-4">
      {[0, 1].map((stack) => (
        <div key={stack} className="rounded-lg border border-line bg-surface p-4">
          <Skeleton className="h-3 w-32" />
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} className="mt-5 h-3 w-full" />
          ))}
        </div>
      ))}
    </div>
  )
}
