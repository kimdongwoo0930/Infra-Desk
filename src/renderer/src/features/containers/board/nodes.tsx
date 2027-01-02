// 판의 마디 넷: 영역의 바탕과 머리, 컨테이너 칸, 영역 밖의 작은 것
import { BaseEdge, Handle, Position, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react'
import { createContext, useContext, useState, type FocusEvent, type KeyboardEvent, type RefObject } from 'react'
import type { Container, ContainerBusy } from '../../../../../shared/models/containers'
import { ContextMenu } from '../../../components/ui/ContextMenu'
import { cx } from '../../../components/ui/cx'
import { Mid } from '../../../components/ui/Mid'
import type { MenuEntry } from '../../../components/ui/menuEntries'
import { Tip } from '../../../components/ui/Tip'
import { StackHead, type StackCompose } from '../ListView'
import { Dot, Name, OneOff } from '../parts'
import type { Stack } from '../rules'
import type { Point, Route, Toward } from './layout'
import type { CardLine } from './text'

/** 마디가 판에 묻는 것. 늘 같은 객체라 이것 때문에 다시 그리지 않는다 */
export interface BoardAsks {
  user: string
  container: (id: string) => Container | undefined
  menu: (container: Container) => MenuEntry[]
  compose: (area: string) => { stack: Stack; compose: StackCompose | undefined } | undefined
  select: (key: string) => void
  open: (key: string) => void
  move: (key: string, toward: Toward) => void
  /** 자판으로 온 것이 보이지 않으면 밀어서 보인다 */
  reveal: (key: string) => void
}

export const Asks = createContext<RefObject<BoardAsks> | null>(null)

export type CardData = { key: string; id: string; line: CardLine; name: string; picked: boolean; stale: boolean; busy: ContainerBusy | undefined; stopped: boolean; /** 메뉴와 점이 달라지는 것 */ shown: string }
export type CardNode = Node<CardData, 'card'>
export type AreaNode = Node<{ picked?: undefined }, 'area'>
export type HeadNode = Node<{ area: string; narrow: boolean; shown: string }, 'head'>
export type HubNode = Node<{ key: string; kind: 'external' | 'network' | 'volume'; label: string; title?: string; picked: boolean }, 'hub'>
export type BoardNode = CardNode | AreaNode | HeadNode | HubNode

const Handles = () => (
  <>
    <Handle id="t" type="source" position={Position.Top} isConnectable={false} />
    <Handle id="r" type="source" position={Position.Right} isConnectable={false} />
    <Handle id="b" type="source" position={Position.Bottom} isConnectable={false} />
    <Handle id="l" type="source" position={Position.Left} isConnectable={false} />
  </>
)

const ARROWS: Record<string, Toward> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }

/** 고를 수 있는 마디의 자판과 누르기 */
function usePressed(key: string) {
  const asks = useContext(Asks)!
  return {
    'data-board-node': key,
    onClick: () => asks.current.select(key),
    onDoubleClick: () => asks.current.open(key),
    onFocus: (event: FocusEvent) => event.currentTarget.matches(':focus-visible') && asks.current.reveal(key),
    onKeyDown: (event: KeyboardEvent) => {
      const toward = ARROWS[event.key]
      if (toward) asks.current.move(key, toward)
      else if (event.key === 'Enter') asks.current.open(key)
      else return
      event.preventDefault()
    }
  }
}

function Card({ data }: NodeProps<CardNode>) {
  const asks = useContext(Asks)!
  const pressed = usePressed(data.key)
  // 메뉴를 열 때 지금 것으로 다시 만든다
  const [, setOpened] = useState(0)
  const container = asks.current.container(data.id)
  if (!container) return null
  return (
    <>
      <Handles />
      <ContextMenu entries={asks.current.menu(container)} onOpen={() => setOpened((n) => n + 1)}>
        <button
          type="button"
          data-container={data.id}
          aria-label={data.name}
          aria-pressed={data.picked}
          {...pressed}
          className={cx('nopan flex h-full w-full cursor-pointer flex-col justify-center gap-0.5 rounded-md border bg-surface px-2 text-left hover:bg-surface-hover', data.picked ? 'border-2 border-accent' : 'border-line-control', data.stopped && 'border-dashed')}
        >
          <span className="flex w-full min-w-0 items-center gap-2">
            <Dot container={container} stale={data.stale} busy={data.busy} />
            <Name container={container} className="min-w-0 flex-1 text-body font-semibold" />
            <OneOff container={container} />
          </span>
          <span title={data.line.title ?? data.line.text} className={cx('w-full truncate pl-4 text-small tabular-nums', data.line.tone === 'warning' && !data.stale ? 'text-warning' : data.line.tone === 'secondary' ? 'text-ink-secondary' : 'text-ink-muted')}>
            {data.line.text}
          </span>
        </button>
      </ContextMenu>
    </>
  )
}

const Area = () => <div aria-hidden="true" className="h-full w-full rounded-lg border border-line bg-surface-sunken" />

function Head({ data }: NodeProps<HeadNode>) {
  const asks = useContext(Asks)!
  const found = asks.current.compose(data.area)
  if (!found) return null
  return (
    <div className={cx('board-head flex h-full w-full cursor-grab items-center pl-3', data.narrow ? 'gap-1 pr-1' : 'gap-2 pr-3')}>
      <StackHead stack={found.stack} user={asks.current.user} compose={found.compose} bare narrow={data.narrow} />
    </div>
  )
}

function Hub({ data }: NodeProps<HubNode>) {
  const pressed = usePressed(data.key)
  const picked = data.picked ? 'border-2 border-accent' : 'border-line-control'
  return (
    <>
      <Handles />
      {data.kind === 'external' ? (
        <button type="button" aria-label="외부, 열린 포트" aria-pressed={data.picked} {...pressed} className={cx('nopan flex h-full w-full cursor-pointer flex-col justify-center rounded-md border bg-surface px-3 text-left', picked)}>
          <span className="text-body font-semibold">{data.label}</span>
          <span className="text-small text-ink-muted">열린 포트</span>
        </button>
      ) : (
        <Tip text={data.title}>
          <button
            type="button"
            aria-label={data.kind === 'network' ? `${data.label} 네트워크` : `볼륨 ${data.title ?? data.label}`}
            aria-pressed={data.picked}
            {...pressed}
            className={cx('nopan flex h-full w-full cursor-pointer items-center justify-center gap-1 border bg-surface px-3 text-small', data.kind === 'network' ? 'rounded-full' : 'rounded-md border-dashed', picked)}
          >
            <Mid title={data.title ?? data.label} text={data.label} />
            {data.kind === 'network' && <span className="flex-none text-ink-muted">네트워크</span>}
          </button>
        </Tip>
      )}
    </>
  )
}

/** 점들을 잇는 길. 꺾이는 곳만 살짝 둥글게 */
function pathOf(all: readonly Point[]): string {
  const points = all.filter((p, i) => i === 0 || p[0] !== all[i - 1]![0] || p[1] !== all[i - 1]![1])
  const toward = (from: Point, to: Point): string => {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1])
    const part = Math.min(6, length / 2) / length
    return `${from[0] + (to[0] - from[0]) * part} ${from[1] + (to[1] - from[1]) * part}`
  }
  let d = `M ${points[0]![0]} ${points[0]![1]}`
  for (let i = 1; i < points.length - 1; i++) d += ` L ${toward(points[i]!, points[i - 1]!)} Q ${points[i]![0]} ${points[i]![1]} ${toward(points[i]!, points[i + 1]!)}`
  return `${d} L ${points.at(-1)![0]} ${points.at(-1)![1]}`
}

export type RoutedEdge = Edge<Route & { text?: string }, 'routed'>

function Routed({ id, data, markerEnd }: EdgeProps<RoutedEdge>) {
  return (
    <>
      <BaseEdge id={id} path={pathOf(data!.points)} {...(markerEnd && { markerEnd })} />
      {data!.label && (
        <text className="board-port" x={data!.label[0]} y={data!.label[1] - 5} textAnchor="end">
          {data!.text}
        </text>
      )}
    </>
  )
}

export const EDGE_TYPES = { routed: Routed }

export const NODE_TYPES = { card: Card, area: Area, head: Head, hub: Hub }
