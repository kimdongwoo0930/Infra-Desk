// 컨테이너를 판으로: 무엇이 무엇에 이어져 있고 밖으로 열린 것이 어디인지. [판]을 열 때만 불러온다
import '@xyflow/react/dist/base.css'
import './board.css'

import { Background, BackgroundVariant, ConnectionMode, MarkerType, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge } from '@xyflow/react'
import { Ellipsis, Minus, Plus, SquareTerminal } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent } from 'react'
import type { Container, ContainersView } from '../../../../../shared/models/containers'
import { changesOf } from '../../../../../shared/rules/containers'
import { revealed } from '../../../../../shared/rules/text'
import { Button } from '../../../components/ui/Button'
import { cx } from '../../../components/ui/cx'
import { IconButton } from '../../../components/ui/IconButton'
import { Menu } from '../../../components/ui/Menu'
import type { MenuEntry } from '../../../components/ui/menuEntries'
import { OffReason } from '../../../components/ui/OffReason'
import { api } from '../../../api'
import { dialogOpen } from '../../../lib/focus'
import { closeNotices, notify } from '../../../stores/notices'
import { ICONS, reasonOf, shellOf, type ActsTarget } from '../Acts'
import { CHANGE_TEXT, request } from '../actions'
import type { StackCompose } from '../ListView'
import { Dot, State } from '../parts'
import { isProblem, type Stack } from '../rules'
import { connected, edgeWords, EXTERNAL, graphOf, portsLabel, shapeOf, type Graph } from './graph'
import { AREA, autoLayout, bounds, fitView, moved, nearest, place, routes, snapshot, type Layout, type Places, type Rect, type View } from './layout'
import { Asks, EDGE_TYPES, NODE_TYPES, type BoardAsks, type BoardNode } from './nodes'
import { memory, NO_PLACES, select, setPlaces, useBoard } from './store'
import { cardLine, cardName } from './text'

export interface BoardProps {
  serverId: string
  user: string
  /** 목록의 차례. "문제만 보기"로 거르지 않은 것 */
  stacks: Stack[]
  view: ContainersView
  stale: boolean
  /** "문제만 보기": 빼면 선이 끊겨서 흐리게 */
  only: boolean
  compose: (stack: Stack) => StackCompose | undefined
  menu: (container: Container) => MenuEntry[]
  acts: (container: Container) => ActsTarget
  onPick: (container: Container) => void
}

const ZOOM = { min: 0.25, max: 2 }
/** 움직임을 줄이기로 했으면 바로 */
const duration = (): number => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 150)

const ARIA = {
  'node.a11yDescription.default': '',
  'node.a11yDescription.keyboardDisabled': '',
  'node.a11yDescription.ariaLiveMessage': () => '',
  'edge.a11yDescription.default': '',
  'controls.ariaLabel': '보기 조절',
  'controls.zoomIn.ariaLabel': '크게',
  'controls.zoomOut.ariaLabel': '작게',
  'controls.fitView.ariaLabel': '맞춤',
  'controls.interactive.ariaLabel': '잠금',
  'minimap.ariaLabel': '작은 지도',
  'handle.ariaLabel': '연결점'
}

export default function Board(props: BoardProps) {
  const [size, setSize] = useState<{ w: number; h: number }>()
  const root = useRef<HTMLDivElement>(null)
  const loaded = useBoard((s) => s.places[props.serverId] !== undefined)
  // 열 때마다 다시 읽는다. 서버의 주소가 바뀌었으면 main이 주지 않는다
  useEffect(() => {
    void api.containers
      .boardPlaces(props.serverId)
      .catch(() => NO_PLACES)
      .then((places) => setPlaces(props.serverId, places))
  }, [props.serverId])
  useLayoutEffect(() => {
    const element = root.current!
    const measure = (): void => {
      if (element.clientWidth > 0 && element.clientHeight > 0) setSize({ w: element.clientWidth, h: element.clientHeight })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return (
    <div
      ref={root}
      className="board @container relative min-h-0 flex-1 overflow-hidden"
      // 포커스가 간 것을 보이려고 브라우저가 밀면 판의 자리와 어긋난다
      onScrollCapture={(event) => {
        const box = event.target as HTMLElement
        box.scrollTop = box.scrollLeft = 0
      }}
    >
      {size && loaded && (
        <ReactFlowProvider key={props.serverId}>
          <Flow {...props} size={size} />
        </ReactFlowProvider>
      )}
    </div>
  )
}

/** 선의 끝이 닿는 자리: 네 변의 가운데. 크기를 우리가 정해 화면에서 재지 않는다 */
const handlesOf = ({ w, h }: Rect) =>
  (
    [
      ['t', Position.Top, w / 2, 0],
      ['r', Position.Right, w, h / 2],
      ['b', Position.Bottom, w / 2, h],
      ['l', Position.Left, 0, h / 2]
    ] as const
  ).map(([id, position, x, y]) => ({ id, type: 'source' as const, position, x, y, width: 1, height: 1 }))

/** 두 칸의 자리를 보고 선이 나가고 들어오는 쪽을 고른다 */
function sides(from: Rect, to: Rect): { sourceHandle: string; targetHandle: string } {
  if (to.x >= from.x + from.w) return { sourceHandle: 'r', targetHandle: 'l' }
  if (to.x + to.w <= from.x) return { sourceHandle: 'l', targetHandle: 'r' }
  return to.y >= from.y ? { sourceHandle: 'b', targetHandle: 't' } : { sourceHandle: 't', targetHandle: 'b' }
}

function Flow({ serverId, user, stacks, view, stale, only, compose, menu, acts, onPick, size }: BoardProps & { size: { w: number; h: number } }) {
  const flow = useReactFlow()
  const root = useRef<HTMLDivElement>(null)
  /** 마우스가 올라간 영역 */
  const [over, setOver] = useState<string>()
  /** 마우스가 올라간 선의 말 */
  const [tip, setTip] = useState<{ x: number; y: number; text: string }>()
  const containers = useMemo(() => stacks.flatMap((stack) => stack.containers), [stacks])
  const volumes = useBoard((s) => Boolean(s.volumes[serverId]))
  const picked = useBoard((s) => s.selected[serverId])
  // 사용량과 상태가 바뀐 것으로는 다시 계산하지 않는다
  const shape = shapeOf(containers)
  const graph: Graph = useMemo(() => graphOf(containers, { volumes }), [shape, volumes])
  if (!memory.aspects.has(serverId)) memory.aspects.set(serverId, size.w / size.h)
  const auto = useMemo(() => autoLayout(graph, memory.aspects.get(serverId)!), [graph, serverId])
  const saved = useBoard((s) => s.places[serverId]) ?? NO_PLACES
  /** 끄는 동안의 자리 */
  const [live, setLive] = useState<Places>()
  const drag = useRef<{ base: Places; x: number; y: number }>(undefined)
  const layout: Layout = useMemo(() => place(graph, auto, live ?? saved), [graph, auto, live, saved])

  const byId = new Map(containers.map((c) => [c.id, c]))
  const containerOf = (key: string): Container | undefined => byId.get(graph.cards.get(key)?.id ?? '')
  const selected = picked !== undefined && (graph.cards.has(picked) || graph.hubs.some((hub) => hub.key === picked)) ? picked : undefined
  const lit = useMemo(() => (selected === undefined ? undefined : connected(graph, selected)), [graph, selected])
  const faded = (key: string): boolean => {
    if (lit) return !lit.nodes.has(key)
    const container = only ? containerOf(key) : undefined
    return only && !(container && isProblem(container))
  }

  const open = (key: string): void => {
    const container = containerOf(key)
    if (!container) return
    select(serverId, key)
    memory.returns.set(serverId, key)
    onPick(container)
  }
  const rects = new Map([...layout.cards, ...layout.hubs])
  // 화면 밖이거나 고른 것의 상자에 가려졌으면 조금만 밀어서 보인다
  const reveal = (key: string): void => {
    const rect = rects.get(key)
    const element = root.current
    if (!rect || !element) return
    const view = flow.getViewport()
    const gap = 8
    const at = { x: rect.x * view.zoom + view.x, y: rect.y * view.zoom + view.y, w: rect.w * view.zoom, h: rect.h * view.zoom }
    const into = (start: number, length: number, size: number): number => (start < gap ? gap - start : Math.min(0, size - gap - length - start))
    let dx = into(at.x, at.w, element.clientWidth)
    let dy = into(at.y, at.h, element.clientHeight)
    // 아래에 떠 있는 것(왼쪽의 크기 단추, 오른쪽의 상자)에 가렸으면 옆과 위 가운데 덜 미는 쪽으로
    const boxes = [...element.querySelectorAll<HTMLElement>('[data-board-tools], [data-board-picked]')]
    const covers = (box: HTMLElement, x: number): boolean => at.y + dy + at.h > box.offsetTop - gap && x < box.offsetLeft + box.offsetWidth + gap && x + at.w > box.offsetLeft - gap
    for (const box of boxes) {
      const x = at.x + dx
      const overY = at.y + dy + at.h - (box.offsetTop - gap)
      if (!covers(box, x)) continue
      const onRight = box.offsetLeft + box.offsetWidth / 2 > element.clientWidth / 2
      const aside = onRight ? box.offsetLeft - gap - (x + at.w) : box.offsetLeft + box.offsetWidth + gap - x
      // 옆으로 밀어 다른 것에 가리면 단추와 상자 사이에 자리가 없는 것이다
      const side = x + aside >= gap && x + aside + at.w <= element.clientWidth - gap && !boxes.some((other) => other !== box && covers(other, x + aside))
      const up = at.y + dy - overY >= gap
      if (side && (!up || Math.abs(aside) <= overY)) dx += aside
      else if (up) dy -= overY
    }
    if (dx !== 0 || dy !== 0) void flow.setViewport({ x: view.x + dx, y: view.y + dy, zoom: view.zoom }, { duration: duration() })
  }
  const focusNode = (key: string): void => document.querySelector<HTMLElement>(`[data-board-node="${CSS.escape(key)}"]`)?.focus({ preventScroll: true })

  const asks = useRef<BoardAsks>(undefined as never)
  asks.current = {
    user,
    container: (id) => byId.get(id),
    menu,
    compose: (area) => {
      const project = graph.areas.find((one) => one.key === area)?.project
      const stack = stacks.find((one) => one.project === project)
      return stack && { stack, compose: compose(stack) }
    },
    select: (key) => select(serverId, key),
    open,
    move: (key, toward) => {
      const next = nearest(rects, key, toward)
      if (next !== undefined) focusNode(next)
    },
    reveal
  }

  // 바뀌지 않은 마디는 앞의 것을 그대로 둬서 다시 그리지 않는다
  const cache = useRef(new Map<string, { as: string; node: BoardNode }>())
  const kept = new Map<string, { as: string; node: BoardNode }>()
  const keep = (id: string, type: BoardNode['type'], rect: Rect, data: object, more: Partial<BoardNode> = {}): BoardNode => {
    const as = JSON.stringify([rect, data, more])
    const before = cache.current.get(id)
    const node = before?.as === as ? before.node : ({ id, type, data, zIndex: 1, position: { x: rect.x, y: rect.y }, width: rect.w, height: rect.h, measured: { width: rect.w, height: rect.h }, handles: handlesOf(rect), style: { pointerEvents: type === 'area' ? 'none' : 'all' }, domAttributes: { 'aria-roledescription': undefined }, ...more } as BoardNode)
    kept.set(id, { as, node })
    return node
  }

  const nodes: BoardNode[] = []
  for (const area of graph.areas) {
    const rect = layout.areas.get(area.key)!
    const stack = stacks.find((one) => one.project === area.project)!
    const head = compose(stack)
    const dim = area.cards.every(faded)
    const className = dim ? 'opacity-45' : undefined
    nodes.push(keep(`a:${area.key}`, 'area', rect, {}, { zIndex: -1, ...(className && { className }) }))
    // 머리의 버튼이 달라지는 것을 모두
    const active = over === area.key || (selected !== undefined && area.cards.includes(selected))
    const headClass = [className, active && 'shown'].filter(Boolean).join(' ')
    const shown = JSON.stringify([stack.title, stack.files, stack.containers.map((c) => c.id), head?.status, head?.fresh, head?.off, head?.working, Boolean(head?.onRedeploy), Boolean(head?.onChoose), shape])
    nodes.push(keep(`h:${area.key}`, 'head', { ...rect, h: AREA.head }, { area: area.key, narrow: rect.w < AREA.roomyHead, shown }, { draggable: true, ...(headClass && { className: headClass }) }))
    for (const key of area.cards) {
      const container = containerOf(key)!
      const busy = view.busy?.[container.id]
      const needs = graph.edges.filter((edge) => edge.kind === 'depends' && edge.from === key).map((edge) => containerOf(edge.to)!.name)
      const line = cardLine(container, view.usage?.[container.id], view.readAt ?? 0, busy)
      const data = { key, id: container.id, line, name: cardName(container, view.readAt ?? 0, busy, needs), picked: selected === key, stale, busy, stopped: container.state !== 'running' && container.state !== 'restarting', shown: JSON.stringify([container.name, container.state, container.health, container.exitCode, container.oomKilled, container.compose?.oneoff, acts(container).off]) }
      nodes.push(keep(key, 'card', layout.cards.get(key)!, data, { draggable: true, ...(faded(key) && { className: 'opacity-45' }) }))
    }
  }
  for (const hub of graph.hubs) {
    nodes.push(keep(hub.key, 'hub', layout.hubs.get(hub.key)!, { ...hub, picked: selected === hub.key }, { ...(faded(hub.key) && { className: 'opacity-45' }) }))
  }
  cache.current = kept

  const roads = useMemo(() => routes(graph, layout), [graph, layout])
  const edges: Edge[] = graph.edges.map((edge) => {
    const road = roads.get(edge.id)
    const on = lit?.edges.has(edge.id)
    const color = on ? 'var(--color-accent)' : 'var(--color-line-control)'
    return {
      id: edge.id,
      source: edge.from,
      target: edge.to,
      ...sides(rects.get(edge.from)!, rects.get(edge.to)!),
      ...(road ? { type: 'routed', data: { ...road, ...(edge.label !== undefined && { text: edge.label }) } } : { type: 'smoothstep' }),
      // "문제만 보기"에서는 문제 있는 칸에 닿지 않는 선도 흐리게
      className: [edge.kind, on && 'lit', (lit ? !on : only && faded(edge.from) && faded(edge.to)) && 'faded'].filter(Boolean).join(' '),
      ...((edge.kind === 'depends' || edge.kind === 'port') && { markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 } }),
      domAttributes: { 'aria-hidden': true }
    }
  })
  const nameOf = (key: string): string => revealed(containerOf(key)?.name ?? graph.hubs.find((hub) => hub.key === key)?.label ?? '')
  const say = (event: ReactMouseEvent, { id }: Edge): void => {
    const edge = graph.edges.find((one) => one.id === id)!
    const text = edgeWords(edge, nameOf(edge.from), nameOf(edge.to))
    const box = root.current!.getBoundingClientRect()
    setTip(text === undefined ? undefined : { x: event.clientX - box.left, y: event.clientY - box.top, text })
  }
  // 같은 통로를 지나는 선 가운데 고른 것이 위에 그려지게
  edges.sort((a, b) => Number(lit?.edges.has(a.id) ?? false) - Number(lit?.edges.has(b.id) ?? false))

  // [볼륨]으로 배치가 커지거나 작아지면, 보던 자리를 바꾼 적이 없을 때만 다시 맞춘다. 주기로 읽는 것으로는 움직이지 않는다
  const shownVolumes = useRef(volumes)
  useEffect(() => {
    if (shownVolumes.current === volumes) return
    shownVolumes.current = volumes
    if (!memory.touched.has(serverId)) void flow.setViewport(fitted(), { duration: duration() })
  }, [volumes])
  const touch = (): void => void memory.touched.add(serverId)

  // 누른 뒤 잠깐 기다린다. 바로 밀면 두 번 누르기의 두 번째가 빗나간다
  useEffect(() => {
    if (selected === undefined) return
    const timer = setTimeout(() => reveal(selected), 300)
    return () => clearTimeout(timer)
  }, [selected, volumes, size.w, size.h])

  const hover = (event: PointerEvent): void => {
    const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    const found = [...layout.areas].find(([, r]) => at.x >= r.x && at.x <= r.x + r.w && at.y >= r.y && at.y <= r.y + r.h)
    setOver(found?.[0])
  }

  const fitted = (of: Layout = layout): View => fitView(bounds(of, routes(graph, of)), size.w, size.h)

  const noticeTag = `board-auto:${serverId}`
  const keepPlaces = (next: Places, all: Places | null): void => {
    setPlaces(serverId, next)
    void api.containers.saveBoardPlaces(serverId, all).catch(() => notify({ tone: 'warning', title: '판의 자리를 저장하지 못했어요' }))
  }
  /** 끈 것이 칸이면 그 칸, 머리면 그 영역 */
  const dragged = (node: BoardNode, from: { base: Places; x: number; y: number }): Places => moved(from.base, node.type === 'card' ? 'card' : 'area', node.type === 'head' ? node.data.area : node.id, node.position.x - from.x, node.position.y - from.y)
  const dragStop = (_: unknown, node: BoardNode): void => {
    const from = drag.current
    drag.current = undefined
    setLive(undefined)
    if (!from) return
    const next = dragged(node, from)
    if (next === from.base) return
    // 영역이 늘거나 줄면 잰 자리가 달라진다. 놓인 그대로를 적는다
    const now = snapshot(graph, place(graph, auto, next))
    closeNotices(noticeTag)
    keepPlaces({ areas: { ...saved.areas, ...now.areas }, cards: { ...saved.cards, ...now.cards } }, now)
  }
  const movedAny = Object.keys(saved.areas).length + Object.keys(saved.cards).length > 0
  const autoArrange = (): void => {
    const before = saved
    keepPlaces(NO_PLACES, null)
    memory.touched.delete(serverId)
    void flow.setViewport(fitted(place(graph, auto)), { duration: duration() })
    notify({
      tag: noticeTag,
      tone: 'success',
      title: '자동 배치로 바꿨어요',
      undo: true,
      actions: [{ label: '되돌리기', onClick: () => (closeNotices(noticeTag), keepPlaces(before, before)) }]
    })
  }
  const first = useRef<View>(undefined)
  first.current ??= memory.views.get(serverId) ?? fitted()

  // [자세히]에서 돌아왔으면 그 칸으로
  useEffect(() => {
    const key = memory.returns.get(serverId)
    if (key === undefined) return
    memory.returns.delete(serverId)
    const timer = setTimeout(() => {
      const now = document.activeElement
      if (!dialogOpen() && (!now || now === document.body || now.tagName === 'H1')) focusNode(key)
    }, 60)
    return () => clearTimeout(timer)
  }, [serverId])

  // 상자의 단추를 눌러 하는 중이 되면 그 단추가 꺼져 포커스를 잃는다. 고른 칸으로
  const doing = selected === undefined ? undefined : view.busy?.[containerOf(selected)?.id ?? '']
  useEffect(() => {
    if (!doing) return
    const timer = setTimeout(() => {
      if (document.activeElement === document.body && !dialogOpen() && selected !== undefined) focusNode(selected)
    }, 100)
    return () => clearTimeout(timer)
  }, [doing])

  return (
    <Asks.Provider value={asks}>
      <div ref={root} className="h-full w-full" onPointerMove={hover} onPointerLeave={() => setOver(undefined)}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          defaultViewport={first.current}
          onViewportChange={(next) => memory.views.set(serverId, next)}
          // 손으로 한 것만 event가 있다. 두 손가락으로 한 번 민 것은 start만 온다
          onMove={(event) => event && touch()}
          onMoveStart={(event) => event?.type === 'wheel' && touch()}
          onPaneClick={() => select(serverId, undefined)}
          onEdgeMouseEnter={say}
          onEdgeMouseMove={say}
          onEdgeMouseLeave={() => setTip(undefined)}
          minZoom={ZOOM.min}
          maxZoom={ZOOM.max}
          panOnScroll
          zoomOnScroll={false}
          zoomOnPinch
          zoomActivationKeyCode={['Meta', 'Control']}
          zoomOnDoubleClick={false}
          panActivationKeyCode={null}
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          elementsSelectable={false}
          nodesDraggable={false}
          nodeDragThreshold={4}
          onNodeDragStart={(_, node) => (drag.current = { base: snapshot(graph, layout), x: node.position.x, y: node.position.y })}
          onNodeDrag={(_, node) => drag.current && setLive(dragged(node, drag.current))}
          onNodeDragStop={dragStop}
          nodesConnectable={false}
          // 선의 끝을 나가고 들어오는 것으로 가르지 않는다
          connectionMode={ConnectionMode.Loose}
          nodesFocusable={false}
          edgesFocusable={false}
          disableKeyboardA11y
          ariaLabelConfig={ARIA}
          attributionPosition="top-right"
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
        </ReactFlow>
        {tip && (
          // 오른쪽 절반에서는 왼쪽으로 펴서 잘리지 않게
          <div role="tooltip" className={cx('pointer-events-none absolute z-10 w-max max-w-80 rounded-md border border-line-pop bg-surface px-2.5 py-1.5 text-small break-keep shadow-pop', tip.x > size.w / 2 && '-translate-x-full')} style={{ left: tip.x + (tip.x > size.w / 2 ? -12 : 12), top: tip.y + 12 }}>
            {tip.text}
          </div>
        )}
        <div data-board-tools role="group" aria-label="크기" className="absolute bottom-[calc(var(--notice-space,0px)+12px)] left-3 flex items-center gap-0.5 rounded-md border border-line bg-surface p-0.5">
          <IconButton label="작게" size="sm" icon={<Minus />} onClick={() => (touch(), void flow.zoomOut({ duration: duration() }))} />
          <Button size="sm" variant="ghost" onClick={() => (memory.touched.delete(serverId), void flow.setViewport(fitted(), { duration: duration() }))}>
            맞춤
          </Button>
          <IconButton label="크게" size="sm" icon={<Plus />} onClick={() => (touch(), void flow.zoomIn({ duration: duration() }))} />
          <Button size="sm" variant="ghost" disabled={!movedAny} onClick={autoArrange}>
            자동 배치
          </Button>
        </div>
        {selected !== undefined && <Picked needs={graph.edges.filter((edge) => edge.kind === 'depends' && edge.from === selected).map((edge) => nameOf(edge.to))} graph={graph} selected={selected} container={containerOf(selected)} view={view} stale={stale} menu={menu} acts={acts} onOpen={() => open(selected)} />}
      </div>
    </Asks.Provider>
  )
}

interface PickedProps {
  /** 먼저 떠야 하는 것의 이름 */
  needs: string[]
  graph: Graph
  selected: string
  container: Container | undefined
  view: ContainersView
  stale: boolean
  menu: BoardProps['menu']
  acts: BoardProps['acts']
  onOpen: () => void
}

/** 고른 것의 작은 상자 */
function Picked({ needs, graph, selected, container, view, stale, menu, acts, onOpen }: PickedProps) {
  const target = container && acts(container)
  const reason = target && reasonOf(target)
  const shell = target && shellOf(target)
  const change = container && changesOf(container).find((one) => one !== 'stop')
  const hub = container ? undefined : graph.hubs.find((one) => one.key === selected)
  const attached = graph.edges.filter((edge) => edge.from === selected || edge.to === selected).length
  const busy = container && view.busy?.[container.id]
  return (
    <section
      aria-label="고른 것"
      data-board-picked
      className="absolute right-3 bottom-[calc(var(--notice-space,0px)+12px)] flex w-78 max-w-[calc(100%-24px)] flex-col gap-2 rounded-lg border border-line-pop bg-surface p-3 shadow-pop @max-[34rem]:bottom-[calc(var(--notice-space,0px)+56px)]"
    >
      <h2 className="flex min-w-0 items-center gap-2 text-body font-bold">
        {container && <Dot container={container} stale={stale} busy={busy} />}
        <span className="min-w-0 break-all">{container ? revealed(container.name) : hub!.kind === 'volume' ? (hub!.title ?? hub!.label) : hub!.label}</span>
      </h2>
      {container ? (
        <>
          <State container={container} now={view.readAt ?? 0} stale={stale} busy={busy} className="text-small" />
          {needs.length > 0 && <p className="text-small break-words text-ink-muted">먼저 떠야 하는 것: {portsLabel(needs)}</p>}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" onClick={onOpen}>
              자세히
            </Button>
            {shell && (
              <OffReason reason={reason}>
                <Button size="sm" icon={<SquareTerminal />} onClick={shell}>
                  셸 열기
                </Button>
              </OffReason>
            )}
            {change && (
              <OffReason reason={reason}>
                <Button size="sm" icon={ICONS[change]} onClick={() => request(target!.serverId, container, target!.all, change)}>
                  {CHANGE_TEXT[change].label}
                </Button>
              </OffReason>
            )}
            <Menu align="end" trigger={<IconButton label="더 보기" size="sm" icon={<Ellipsis />} />} entries={menu(container)} />
          </div>
        </>
      ) : (
        <p className="text-small text-ink-muted">{selected === EXTERNAL ? `열린 컨테이너 ${attached}개` : `${hub!.kind === 'network' ? '네트워크' : '볼륨'} · 붙은 컨테이너 ${attached}개`}</p>
      )}
    </section>
  )
}
