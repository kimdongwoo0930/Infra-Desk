// 서버의 컨테이너 탭. 머리 → 읽지 못하면 한 줄 → 목록, 카드나 판, 고르면 옆(좁거나 카드면 전체)에 상세
import { ArrowLeft, LoaderCircle, ShieldCheck, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Server, ServerStatus } from '../../../../shared/models'
import type { Container, ContainersView } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { ContextMenu } from '../../components/ui/ContextMenu'
import type { MenuEntry } from '../../components/ui/menuEntries'
import { cx } from '../../components/ui/cx'
import { IconButton } from '../../components/ui/IconButton'
import { Mid } from '../../components/ui/Mid'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { Skeleton } from '../../components/ui/Skeleton'
import { Tip } from '../../components/ui/Tip'
import { containersSplitMinPx } from '../../config/lists'
import { dialogOpen } from '../../lib/focus'
import { clock } from '../../lib/format'
import { osText } from '../../lib/osText'
import { changeSettings, useData } from '../../stores/data'
import { settledStatus } from '../../stores/statusWatch'
import { recheck } from '../overview/ServerStatusBox'
import { boxOf } from '../overview/statusBox'
import { askContainers } from '../sudo/ask'
import { Acts, rowEntries, type ActsTarget } from './Acts'
import { BUSY_TEXT, settle } from './actions'
import { select as selectOnBoard, toggleVolumes, useBoard } from './board/store'
import { CardView } from './CardView'
import { hideResult, listenCompose, load, openResult, redeploy, runKey, useCompose } from './compose'
import { ComposeConfirm } from './ComposeConfirm'
import { ComposeResult } from './ComposeResult'
import { ConfirmChange } from './ConfirmChange'
import { ConfirmRemove } from './ConfirmRemove'
import { Detail } from './Detail'
import { ListView, type StackCompose, type ViewProps } from './ListView'
import { Dot, Name, OneOff, State } from './parts'
import { Revive } from './Revive'
import { openRevive, useRevive } from './reviveOpen'
import { follow, idleText, noticeOf, onlyProblems, problemCount, runningCount, shortWhy, stacksOf, staleWhy, step, cpuText, type Notice, type Stack } from './rules'
import { pick, removalKey, useContainersUi } from './store'

const VIEWS = [
  { value: 'list', label: '목록' },
  { value: 'cards', label: '카드' },
  { value: 'board', label: '판' }
] as const

/** [판]을 열 때만 불러온다. 목록만 쓰면 켜는 데 드는 것이 늘지 않게 */
const Board = lazy(() => import('./board/Board'))

/** 서버마다 고른 것을 마지막으로 본 값. 없어져도 닫을 때까지 이것을 보여준다 */
const lastSeen = new Map<string, Container>()

export function Containers({ server }: { server: Server }) {
  const status = useData((s) => s.statuses[server.id]) ?? ({ kind: 'checking' } as ServerStatus)
  const info = useData((s) => s.infos[server.id])
  const layout = useData((s) => s.settings?.containers.view)
  const [view, setView] = useState<ContainersView>()
  useLayoutEffect(() => api.containers.watch(server.id, 'tab', setView), [server.id])
  useEffect(() => {
    if (view) settle(server.id, view)
  }, [view])
  const [only, setOnly] = useState(false)
  const volumes = useBoard((s) => Boolean(s.volumes[server.id]))
  const boardPicked = useBoard((s) => s.selected[server.id])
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

  // 고른 것을 따라간다. 다시 만들어져 번호가 바뀌면 이름으로
  const next = picked && containers && follow(picked, containers)
  const found = next && containers.find((c) => c.id === next.id)
  if (found) lastSeen.set(server.id, found)
  const removals = useContainersUi((s) => s.removals)
  /** 잠깐 없어진 것. 닫는 것은 사용자가. 삭제를 시킨 것은 바로 닫는다 */
  const gone = picked && containers && !found && !removals[removalKey(server.id, picked.id)] && lastSeen.get(server.id)?.id === picked.id ? lastSeen.get(server.id) : undefined
  const chosen = found || gone
  const result = useCompose((s) => s.open[server.id])
  const working = useCompose((s) => s.working)
  const redeploys = view?.redeploys
  const runs = useCompose((s) => s.runs)
  const confirms = useData((s) => s.settings?.confirm.composeRedeploy ?? true)
  const reviving = Boolean(useRevive((s) => s.open[server.id]))
  // 돌고 있거나 닫지 않은 것이 있으면(창을 새로 고친 뒤에도) 결과를 받는다
  const deploying = Object.keys(redeploys ?? {})
  useEffect(() => {
    listenCompose()
    for (const project of deploying) void load(server.id, project)
  }, [server.id, deploying.join(' ')])
  useEffect(() => {
    if (!containers || !picked) return
    // 한 번도 못 본 것(개요에서 누른 사이에 없어짐)은 고른 것에서 뺀다
    if (!next) {
      if (!gone) pick(server.id, undefined)
    } else if (next.id !== picked.id || next.name !== picked.name) pick(server.id, next)
  }, [containers, picked, server.id])

  const all = stacksOf(gone ? [...containers!, gone] : (containers ?? []))
  const stacks = only && problems > 0 ? onlyProblems(all, chosen?.id) : all
  const faded = stale || Boolean(gone)
  const split = Boolean(chosen || result) && layout !== 'cards' && wide

  const main = useRef<HTMLDivElement>(null)

  // 삭제한 것의 줄이 사라지면 다음 줄로(마지막이면 앞의 줄, 없으면 탭의 제목)
  const order = stacks.flatMap((stack) => stack.containers).filter((c) => containers?.some((one) => one.id === c.id)).map((c) => c.id)
  const rows = useRef<{ serverId: string; order: string[] }>(undefined)
  const removedRow = useRef<{ id: string; next: string | undefined }>(undefined)
  useEffect(() => {
    const was = rows.current
    if (!containers) return
    rows.current = { serverId: server.id, order }
    if (was?.serverId === server.id) {
      const at = was.order.findIndex((id) => removals[removalKey(server.id, id)] && !containers.some((c) => c.id === id))
      if (at >= 0) removedRow.current = { id: was.order[at]!, next: was.order.slice(at + 1).find((id) => order.includes(id)) ?? was.order.slice(0, at).reverse().find((id) => order.includes(id)) }
    }
    const lost = removedRow.current
    // 상세가 닫힌 뒤에 줄이 생긴다
    if (!lost || chosen?.id === lost.id) return
    removedRow.current = undefined
    // 확인 창이 닫히며 포커스를 돌려줄 곳을 찾은 뒤에. 그사이 다른 곳에서 쓰고 있으면 두고
    setTimeout(() => {
      if ((document.activeElement && document.activeElement !== document.body) || dialogOpen()) return
      ;(main.current?.querySelector<HTMLElement>(`[data-container="${lost.next}"]`) ?? title.current)?.focus()
    }, 100)
  })
  /** 닫은 뒤에 포커스를 돌려줄 줄 */
  const back = useRef<string>(undefined)
  useEffect(() => {
    const id = chosen?.id ?? back.current
    if (!id) return
    // 배치만 바뀌었고 상세 안에서 쓰는 중(찾는 칸)이면 옮기지 않는다
    if (chosen && document.activeElement?.closest('[role="tabpanel"], [role="tablist"], input')) return
    // 돌아갈 줄이 없으면(없어진 것, 문제만 보기에서 빠진 것) 탭의 제목으로
    ;(main.current?.querySelector<HTMLElement>(chosen ? '[data-detail-focus]' : `[data-container="${id}"]`) ?? title.current)?.focus()
    if (!chosen) back.current = undefined
    // 고른 것이 바뀔 때만. 읽을 때마다 포커스를 가져오지 않는다
  }, [chosen?.id, split])

  // 결과를 닫으면 눌렀던 [compose 재배포]로, 없으면 그 스택의 줄로
  const wasResult = useRef<{ serverId: string; project?: string }>({ serverId: server.id })
  /** 도는 중에 닫았다. 끝나면 버튼이 생긴다 */
  const closedRunning = useRef<{ serverId: string; project: string; held: Element | null }>(undefined)
  const redeployButton = (project: string): HTMLButtonElement | undefined => [...(main.current?.querySelectorAll<HTMLButtonElement>('[data-redeploy]') ?? [])].find((one) => one.dataset['redeploy'] === project && !one.disabled)
  useEffect(() => {
    const was = wasResult.current
    wasResult.current = { serverId: server.id, project: result }
    if (was.serverId !== server.id || was.project === undefined || result !== undefined || (document.activeElement && document.activeElement !== document.body)) return
    const button = redeployButton(was.project)
    const first = stacks.find((stack) => stack.project === was.project)?.containers[0]?.id
    ;(chosen ? main.current?.querySelector<HTMLElement>('[data-detail-focus]') : (button ?? main.current?.querySelector<HTMLElement>(`[data-container="${first}"]`) ?? title.current))?.focus()
    if (!chosen && redeploys?.[was.project] === 'running') closedRunning.current = { serverId: server.id, project: was.project, held: document.activeElement }
  }, [server.id, result])
  const closedStatus = closedRunning.current && redeploys?.[closedRunning.current.project]
  useEffect(() => {
    const closed = closedRunning.current
    if (!closed || closed.serverId !== server.id || closedStatus === 'running') return
    closedRunning.current = undefined
    // 그사이 다른 곳으로 옮겼으면 두고, 잃었거나 우리가 둔 자리면 버튼으로
    const now = document.activeElement
    if (!now || now === document.body || now === closed.held) redeployButton(closed.project)?.focus()
  }, [server.id, closedStatus])

  // 누른 것([다시 확인], 비밀번호 입력, [컨테이너 열기])이 사라져 포커스를 잃었으면 탭의 제목으로
  const title = useRef<HTMLHeadingElement>(null)
  const listed = Boolean(containers)
  // 비밀번호가 필요하다는 안내만 있는 때도
  const settled = listed ? !stale : Boolean(problem) && connected
  useEffect(() => {
    if (!settled) return
    // 비밀번호 창이 닫히며 포커스를 돌려줄 곳을 찾은 뒤에
    const timer = setTimeout(() => {
      if ((!document.activeElement || document.activeElement === document.body) && !dialogOpen()) title.current?.focus()
    }, 100)
    return () => clearTimeout(timer)
  }, [settled])

  const close = (): void => {
    back.current = chosen?.id
    pick(server.id, undefined)
  }
  const onPick = (container: Container): void => {
    hideResult(server.id)
    pick(server.id, { id: container.id, name: container.name })
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (result && event.key === 'Escape' && !dialogOpen()) {
      event.preventDefault()
      hideResult(server.id)
    } else if (!chosen && !result && layout === 'board' && boardPicked !== undefined && event.key === 'Escape' && !event.defaultPrevented && !dialogOpen()) {
      event.preventDefault()
      selectOnBoard(server.id, undefined)
    } else if (!chosen || dialogOpen()) return
    else if (event.key === 'Escape') {
      event.preventDefault()
      close()
    } else if (split && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && (event.target as HTMLElement).closest('[data-side]')) {
      event.preventDefault()
      const next = step(stacks, chosen.id, event.key === 'ArrowDown' ? 1 : -1)
      if (next) onPick(next)
    }
  }

  const busy = view?.busy
  /** 시작·정지할 수 없는 까닭 */
  const offOf = (container: Container): string | undefined => (!connected ? '연결돼 있지 않아요' : problem ? '지금은 읽을 수 없어요' : container.id === gone?.id ? '지금은 없는 컨테이너예요' : container.compose && redeploys?.[container.compose.project] === 'running' ? runs[runKey(server.id, container.compose.project)]?.fresh ? 'compose를 띄우는 중이에요' : 'compose를 재배포하는 중이에요' : undefined)
  const actsOf = (container: Container): ActsTarget => ({ serverId: server.id, container, all: containers ?? [], busy: busy?.[container.id], off: offOf(container) })
  const menu = (container: Container): MenuEntry[] => rowEntries(actsOf(container))

  const offline = !connected ? (boxOf(server, shown, osText)?.title ?? (shown.kind === 'tailscale-off' ? 'Tailscale이 꺼져 있어요' : '연결돼 있지 않아요')) : undefined
  const compose = (stack: Stack): StackCompose | undefined => {
    const { project } = stack
    if (project === undefined) return undefined
    // project는 서버의 라벨이 준 낱말이라 constructor 같은 것도 온다
    const status = redeploys && Object.hasOwn(redeploys, project) ? redeploys[project] : undefined
    // 경로를 알 수 없으면 버튼이 없다
    const known = stack.files.length > 0 && !stack.inexact
    const differs = stack.differs && !stack.inexact
    if (!known && !status && !differs) return undefined
    const off = differs ? '서비스끼리 compose 파일이 달라요' : !connected ? '연결돼 있지 않아요' : problem ? '지금은 읽을 수 없어요' : stack.containers.some((c) => busy?.[c.id]) ? '이 스택에 하는 중인 일이 있어요' : undefined
    return { status, fresh: runs[runKey(server.id, project)]?.fresh, off, working: Boolean(working[runKey(server.id, project)]), ...((known || differs) && { onRedeploy: () => void redeploy(server.id, project, containers ?? []), ...(!confirms && { onChoose: () => void redeploy(server.id, project, containers ?? [], true) }) }), onOpen: () => openResult(server.id, project) }
  }
  const common: ViewProps = { stacks, view: view ?? {}, now, stale, user: server.user, onPick, menu, compose }

  let body: ReactNode
  if (!containers) {
    body = problem && connected ? <Center server={server} notice={noticeOf(problem, server, mac)} lost={problem.state === 'failed' && problem.why === 'lost'} /> : offline ? <Center server={server} notice={{ title: offline }} /> : <Ghost />
  } else if (result) {
    body = (
      <div className="flex min-h-0 flex-1">
        {split && <Side stacks={stacks} view={view!} chosen={chosen} gone={gone?.id} stale={stale} menu={menu} onPick={onPick} />}
        <ComposeResult serverId={server.id} project={result} user={server.user} split={split} />
      </div>
    )
  } else if (containers.length === 0 && !chosen) {
    body = <Center server={server} notice={{ title: '컨테이너가 없어요' }} />
  } else if (!chosen && layout === 'board') {
    body = (
      <Suspense fallback={<Ghost />}>
        <Board serverId={server.id} user={server.user} stacks={all} view={view!} stale={stale} only={only && problems > 0} compose={compose} menu={menu} acts={actsOf} onPick={onPick} />
      </Suspense>
    )
  } else if (!chosen) {
    body = <div className="@container relative min-h-0 flex-1 overflow-auto pb-[var(--notice-space,0px)]">{layout === 'cards' ? <CardView {...common} /> : <ListView {...common} />}</div>
  } else {
    // 폭이 바뀌어 배치가 달라져도 상세를 새로 만들지 않는다(찾는 글과 읽던 자리). 자식의 차례를 같게 둔다
    const siblings = all.find((stack) => stack.project === chosen.compose?.project)
    body = (
      <div className="flex min-h-0 flex-1">
        {split && <Side stacks={stacks} view={view!} chosen={chosen} gone={gone?.id} stale={stale} menu={menu} onPick={onPick} />}
        <section aria-label={revealed(chosen.name)} className="flex min-w-0 flex-1 flex-col bg-surface">
          <div className={cx('@container flex h-13 flex-none items-center gap-2 border-b border-line', split ? 'pr-3 pl-5' : 'px-3')}>
            {!split && (
              <Button size="sm" variant="ghost" icon={<ArrowLeft />} data-detail-focus onClick={close}>
                컨테이너
              </Button>
            )}
            <Dot container={chosen} stale={faded} busy={busy?.[chosen.id]} />
            <h2 className="flex min-w-0 text-heading">
              <Name container={chosen} />
            </h2>
            {gone ? split && <span className="flex-1" /> : <State container={chosen} now={now} stale={stale} busy={busy?.[chosen.id]} className="flex-1 text-small" />}
            {!gone && <Acts {...actsOf(chosen)} />}
            {split && <IconButton label="닫기" size="sm" icon={<X />} onClick={close} />}
          </div>
          {gone && <GoneLine />}
          {!split && siblings && siblings.containers.length > 1 && (
            <nav aria-label="같은 스택" className="relative flex max-h-22 flex-none flex-wrap items-center gap-1 overflow-y-auto border-b border-line bg-surface-sunken px-3.5 py-2">
              <Mid title={revealed(siblings.title)} text={revealed(siblings.title)} className="mr-1 max-w-40 text-small text-ink-muted" />
              {siblings.containers.map((one) => (
                <button key={one.id} type="button" aria-current={one.id === chosen.id ? 'true' : undefined} onClick={() => onPick(one)} className={cx('flex h-control-sm max-w-52 cursor-pointer items-center gap-1.5 rounded-sm px-2.5 text-body', one.id === chosen.id ? 'bg-surface-selected font-semibold' : 'text-ink-secondary hover:bg-surface-hover')}>
                  <Dot container={one} stale={stale || one.id === gone?.id} busy={busy?.[one.id]} />
                  <Name container={one} />
                </button>
              ))}
            </nav>
          )}
          <Detail server={server} container={chosen} usage={view?.usage?.[chosen.id]} now={now} stale={faded} gone={Boolean(gone)} connected={connected} readAt={view?.readAt} mac={mac} denied={problem?.state === 'denied' && problem.sudo === 'password'} />
        </section>
      </div>
    )
  }

  // [다시 켜기]를 닫으면 눌렀던 버튼으로
  const reviveButton = useRef<HTMLButtonElement>(null)
  const wasReviving = useRef(reviving)
  useEffect(() => {
    if (wasReviving.current && !reviving && !result && (!document.activeElement || document.activeElement === document.body)) reviveButton.current?.focus()
    wasReviving.current = reviving
  }, [reviving])
  // 띄우면 결과가 앞에 온다
  const revive = reviving && !result && view

  return (
    <div ref={(element) => {
      main.current = element
      root(element)
    }} className="flex h-full min-w-0 flex-col" onKeyDown={revive ? undefined : onKeyDown}>
      {revive ? (
        <>
          {containers && stale && <StaleLine server={server} view={view} offline={offline} mac={mac} />}
          <Revive server={server} view={view} off={!connected ? '연결돼 있지 않아요' : problem ? '지금은 읽을 수 없어요' : undefined} />
        </>
      ) : (
        <>
      <header className="flex min-h-13 flex-none flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line px-5 py-2">
        <h1 ref={title} tabIndex={-1} className="text-heading">컨테이너</h1>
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
        {view?.total !== undefined && containers && (
          <span className="text-small text-ink-muted tabular-nums">
            {view.total}개 중 {containers.length}개만 보여요
          </span>
        )}
        <div className="ml-auto flex items-center gap-2.5">
          {containers && (
            <Button ref={reviveButton} size="sm" disabled={stale} onClick={() => (hideResult(server.id), openRevive(server.id))}>
              다시 켜기
            </Button>
          )}
          {layout === 'board' && containers && containers.length > 0 && !chosen && !result && (
            <Button size="sm" aria-pressed={volumes} onClick={() => toggleVolumes(server.id)} className={cx(volumes && 'border-accent bg-accent-soft')}>
              볼륨
            </Button>
          )}
          {layout && <SegmentedControl label="보는 방식" value={layout} onValueChange={(next) => changeSettings(() => ({ containers: { view: next } }))} options={[...VIEWS]} />}
        </div>
      </header>
      {containers && stale && <StaleLine server={server} view={view!} offline={offline} mac={mac} />}
      {body}
        </>
      )}
      <ConfirmChange partial={view?.total !== undefined} />
      <ConfirmRemove user={server.user} partial={view?.total !== undefined} />
      <ComposeConfirm user={server.user} />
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

function Side({ stacks, view, chosen, gone, stale, menu, onPick }: { stacks: Stack[]; view: ContainersView; chosen: Container | undefined; gone: string | undefined; stale: boolean; menu: (c: Container) => MenuEntry[]; onPick: (c: Container) => void }) {
  return (
    <nav data-side aria-label="컨테이너 목록" className="relative w-58 flex-none overflow-y-auto border-r border-line bg-surface-sunken p-2 pb-[calc(var(--notice-space,0px)+8px)]">
      {stacks.map((stack) => (
        <section key={stack.project ?? ''}>
          <h2 className="mx-2 mt-2.5 mb-1 flex min-w-0 text-caption font-semibold text-ink-muted">
            <Mid title={revealed(stack.title)} text={revealed(stack.title)} />
          </h2>
          <ul>
            {stack.containers.map((one) => {
              const on = one.id === chosen?.id
              const missing = one.id === gone
              const why = missing ? undefined : shortWhy(one)
              return (
                <li key={one.id}>
                  <ContextMenu entries={menu(one)}>
                  <button type="button" data-container={one.id} aria-current={on ? 'true' : undefined} tabIndex={on || (!chosen && one === stacks[0]?.containers[0]) ? 0 : -1} {...(on && { 'data-detail-focus': true })} onClick={() => onPick(one)} className={cx('flex h-control-md w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-body -outline-offset-2', on ? 'bg-surface-selected font-semibold' : 'hover:bg-surface-hover')}>
                    <Dot container={one} stale={stale || missing} busy={view.busy?.[one.id]} />
                    <Name container={one} className="flex-1" />
                    <OneOff container={one} />
                    <span className={cx('relative flex-none text-small font-normal tabular-nums', why && !stale ? 'text-warning' : 'text-ink-muted')}>
                      {why === undefined && !missing && one.state === 'running' && <span className="sr-only">CPU </span>}
                      {missing ? '없음' : view.busy?.[one.id] ? BUSY_TEXT(view.busy[one.id]!) : (why ?? (one.state === 'running' ? cpuText(view.usage?.[one.id]) : idleText(one)))}
                    </span>
                  </button>
                  </ContextMenu>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </nav>
  )
}

const GoneLine = () => (
  <p role="status" className="flex-none border-b border-line bg-surface-sunken px-5 py-1 text-small text-ink-secondary">
    지금은 없는 컨테이너예요
  </p>
)

/** 연결이 없으면 다시 읽을 수 없어 개요의 [지금 다시 확인]과 같은 길로 연결부터 확인한다 */
async function retry(id: string, lost: boolean): Promise<void> {
  if (lost || useData.getState().statuses[id]?.kind !== 'connected') await recheck(id)
  await api.containers.refresh(id)
}

/** [다시 확인]과 [비밀번호 입력] */
function Act({ server, action, lost = false }: { server: Server; action: Notice['action']; lost?: boolean }) {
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
        void retry(server.id, lost).finally(() => setBusy(false))
      }}
    >
      다시 확인
    </Button>
  )
}

function Center({ server, notice, lost }: { server: Server; notice: Notice; lost?: boolean }) {
  return (
    <div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-auto p-8 pb-[calc(var(--notice-space,0px)+32px)] text-center">
      <Tip text={notice.tip}>
        <p tabIndex={notice.tip ? 0 : undefined} className={`text-body font-semibold break-keep ${notice.tip ? 'cursor-help' : ''}`}>
          {notice.title}
        </p>
      </Tip>
      {notice.detail && <p className={cx('text-small break-keep text-ink-muted', notice.detail.startsWith('sudo ') && 'font-mono select-text')}>{notice.detail}</p>}
      <div className="mt-1">
        <Act server={server} action={notice.action} lost={lost} />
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
      <Act server={server} action={action} lost={view.problem?.state === 'failed' && view.problem.why === 'lost'} />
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
