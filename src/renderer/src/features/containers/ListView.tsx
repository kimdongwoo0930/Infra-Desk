// 넓은 목록(초안 1): 스택마다 묶고, 한 줄을 누르면 고른다
import { Button } from '../../components/ui/Button'
import { ContextMenu } from '../../components/ui/ContextMenu'
import { cx } from '../../components/ui/cx'
import { IconButton } from '../../components/ui/IconButton'
import { Menu } from '../../components/ui/Menu'
import { Tip } from '../../components/ui/Tip'
import type { MenuEntry } from '../../components/ui/menuEntries'
import type { ComposeStatus, Container, ContainersView } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { ChevronDown, CircleX, Ellipsis, LoaderCircle, ScrollText, TriangleAlert } from 'lucide-react'
import { verbOf } from './compose'
import { Dot, Name, OneOff, Ports, State } from './parts'
import { Mid } from '../../components/ui/Mid'
import { cpuText, memoryText, tilde, type Stack } from './rules'

/** 좁으면 포트, 메모리 차례로 뺀다 */
const GRID = 'grid grid-cols-[8px_minmax(0,1fr)_minmax(0,160px)_56px_28px] items-center gap-3.5 px-4 @[36rem]:grid-cols-[8px_minmax(0,1fr)_minmax(0,190px)_56px_64px_28px] @[46rem]:grid-cols-[8px_minmax(0,1fr)_minmax(0,190px)_56px_64px_minmax(0,170px)_28px]'
const MEMORY = 'hidden @[36rem]:block'
const PORTS = 'hidden min-w-0 @[46rem]:block'

/** 스택 머리의 compose 재배포 */
export interface StackCompose {
  /** 결과를 닫지 않은 것 */
  status?: ComposeStatus
  /** 컨테이너가 없는 것을 띄운 결과 */
  fresh?: boolean
  /** 확인하는 중 */
  working: boolean
  /** 누를 수 없는 까닭 */
  off?: string
  onRedeploy?: () => void
  /** 재배포 확인을 끈 사람이 옵션을 고르는 길 */
  onChoose?: () => void
  onOpen: () => void
}

export interface ViewProps {
  compose: (stack: Stack) => StackCompose | undefined
  stacks: Stack[]
  view: ContainersView
  now: number
  stale: boolean
  user: string
  onPick: (container: Container) => void
  /** 줄의 우클릭 메뉴 */
  menu: (container: Container) => MenuEntry[]
}

/** bare는 판의 영역 머리: 파일 경로 없이, 좁으면 이름을 줄인다 */
export function StackHead({ stack, user, count, compose, bare, narrow }: { stack: Stack; user: string; count?: boolean; compose?: StackCompose; bare?: boolean; /** 판의 한 줄 폭: 이름이 보이게 단추를 줄인다 */ narrow?: boolean }) {
  const file = stack.files[0]
  const path = file === undefined ? '' : `${revealed(tilde(file, user))}${stack.files.length > 1 ? ` 외 ${stack.files.length - 1}개` : ''}`
  const result = compose?.status && (compose.status === 'running' ? verbOf(compose.fresh).doing : `${verbOf(compose.fresh).name} 결과`)
  const resultClass = cx(bare && 'nodrag', compose?.status === 'failed' ? 'text-danger' : compose?.status === 'unknown' && 'text-warning')
  const Result = compose?.status === 'running' ? LoaderCircle : compose?.status === 'failed' ? CircleX : compose?.status === 'unknown' ? TriangleAlert : ScrollText
  const redeploy = (
    <>
        {compose?.onRedeploy && compose.status !== 'running' && (
          <Tip text={compose.off ?? (narrow ? 'compose 재배포' : undefined)}>
            {/* 꺼진 버튼은 말풍선을 못 띄워서 감싼다 */}
            <span tabIndex={compose.off ? 0 : undefined} className="flex flex-none">
              <Button size="sm" variant={bare ? 'ghost' : undefined} aria-label={narrow ? 'compose 재배포' : undefined} data-redeploy={stack.project} disabled={Boolean(compose.off) || compose.working} icon={compose.working ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : undefined} onClick={compose.onRedeploy}>
                {narrow ? '재배포' : 'compose 재배포'}
              </Button>
            </span>
          </Tip>
        )}
        {compose?.onChoose && compose.status !== 'running' && (
          <IconButton label="고르고 재배포" size="sm" className={bare ? 'flex-none' : '-ml-1.5 flex-none'} icon={<ChevronDown />} disabled={Boolean(compose.off) || compose.working} onClick={compose.onChoose} />
        )}
    </>
  )
  return (
    <>
      <h2 className={cx('flex text-body font-bold', bare ? 'min-w-[8ch] flex-1' : 'max-w-[60%] min-w-0 flex-none')}>
        {narrow ? (
          <span title={revealed(stack.title)} className="min-w-0 truncate">
            {revealed(stack.title)}
          </span>
        ) : (
          <Mid title={revealed(stack.title)} text={revealed(stack.title)} />
        )}
      </h2>
      {count && <span className="flex-none text-small text-ink-muted tabular-nums">{stack.containers.length}개</span>}
      {!bare && (
        <span title={stack.files.map(revealed).join('\n') || undefined} className="min-w-0 flex-1 truncate font-mono text-small text-ink-muted">
          {path}
        </span>
      )}
      {compose && result &&
        (narrow ? (
          <IconButton label={result} size="sm" className={cx('flex-none', resultClass)} icon={<Result aria-hidden="true" className={cx(compose.status === 'running' && 'motion-safe:animate-spin')} />} onClick={compose.onOpen} />
        ) : (
          <Button size="sm" variant="ghost" className={resultClass} icon={compose.status === 'running' ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : undefined} onClick={compose.onOpen}>
            {result}
          </Button>
        ))}
      {bare ? (
        <span className="board-act nodrag" data-busy={compose?.working || undefined}>
          {redeploy}
        </span>
      ) : (
        redeploy
      )}
    </>
  )
}

export function ListView({ stacks, view, now, stale, user, onPick, menu, compose }: ViewProps) {
  return (
    <div className="flex flex-col gap-4 px-5 py-4">
      <div aria-hidden="true" className={`${GRID} -mb-2 text-small text-ink-muted`}>
        <span />
        <span>이름</span>
        <span>상태</span>
        <span className="text-right">CPU</span>
        <span className={`${MEMORY} text-right`}>메모리</span>
        <span className={PORTS}>포트</span>
        <span />
      </div>
      {stacks.map((stack) => (
        <section key={stack.project ?? ''} className="flex-none overflow-hidden rounded-lg border border-line bg-surface">
          <div className="flex h-11 items-center gap-2.5 px-4">
            <StackHead stack={stack} user={user} count compose={compose(stack)} />
          </div>
          <ul>
            {stack.containers.map((container) => (
              <li key={container.id} className="group relative">
                {/* 줄 전체를 누른다. 말풍선이 있는 칸이 버튼 안에 있다 */}
                <ContextMenu entries={menu(container)}>
                  <button type="button" data-container={container.id} onClick={() => onPick(container)} className={`${GRID} h-14 w-full cursor-pointer border-t border-line text-left text-body -outline-offset-2 group-hover:bg-surface-hover`}>
                    <Dot container={container} stale={stale} busy={view.busy?.[container.id]} />
                    <span className="flex min-w-0 flex-col">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Name container={container} className="font-semibold" />
                        <OneOff container={container} />
                      </span>
                      <span title={revealed(container.image)} className="truncate font-mono text-small text-ink-muted">
                        {revealed(container.image)}
                      </span>
                    </span>
                    <State container={container} now={now} stale={stale} busy={view.busy?.[container.id]} />
                    <span className="relative text-right tabular-nums">
                      <span className="sr-only">CPU </span>
                      {cpuText(view.usage?.[container.id])}
                    </span>
                    <span className={`${MEMORY} relative text-right whitespace-nowrap tabular-nums`}>
                      <span className="sr-only">메모리 </span>
                      {memoryText(view.usage?.[container.id])}
                    </span>
                    <span className={PORTS}>
                      <Ports container={container} />
                    </span>
                    <span />
                  </button>
                </ContextMenu>
                {/* 가만히 있을 때는 조용하게. 올렸거나 포커스가 왔을 때만 */}
                <span className="absolute top-1/2 right-3 flex -translate-y-1/2 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-data-[state=open]:opacity-100">
                  <Menu align="end" trigger={<IconButton label={`${revealed(container.name)} 더 보기`} size="sm" icon={<Ellipsis />} />} entries={menu(container)} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
