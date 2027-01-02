// 판의 어디에 놓을지. 화면 라이브러리를 모른다. 겹치지 않는 것이 첫째, 선이 적게 엇갈리는 것이 둘째.
// 영역은 목록의 차례로 위에서 아래로 놓다가 길어지면 다음 단으로. 영역 안은 depends_on의 깊이대로 왼쪽에서 오른쪽으로
import type { BoardPlaces, BoardPoint } from '../../../../../shared/models/containers'
import { EXTERNAL, type Graph } from './graph'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type Point = BoardPoint

export type Places = BoardPlaces

/** 자리의 단위. 끌 때도 같다 */
export const GRID = 4
export const CARD = { w: 180, h: 48 }
export const HUB = { w: 180, h: 32, outsideW: 112, outsideH: 48 }
/** roomyHead보다 좁은 영역의 머리는 단추를 줄여 이름 자리를 남긴다 */
export const AREA = { pad: 12, head: 32, minW: 204, roomyHead: 320 }
const GAP = { col: 40, row: 16, block: 20, column: 40, external: 60 }
/** 포트 번호 한 글자의 너비(11px 고정폭) */
const CHAR = 6.6
/** 통로: 네트워크와 볼륨은 칸(영역)에서 join만큼 왼쪽, 포트는 거기서 번호 자리만큼 더 왼쪽. depends_on은 나가는 칸에서 from만큼 */
const OFF = { join: 6, from: 10, clear: 8 }
/** 남의 칸을 돌아가는 depends_on: 칸에서 under만큼 아래(위)의 줄 사이로 가서, 닿는 칸 before만큼 앞에서 들어간다 */
const DETOUR = { under: GAP.row / 2, before: 14 }

export interface Layout {
  areas: Map<string, Rect>
  cards: Map<string, Rect>
  hubs: Map<string, Rect>
}

interface Inner {
  /** 영역의 왼쪽 위에서 */
  cards: Map<string, Point>
  w: number
  h: number
}

const top = AREA.head

/** 밖에서 들어오는 선의 번호가 놓일 너비. 두 통로 사이를 이만큼 벌린다 */
function labelRoom(graph: Graph): number {
  const longest = Math.max(0, ...graph.edges.map((edge) => (edge.kind === 'port' ? (edge.label?.length ?? 0) : 0)))
  return longest === 0 ? 0 : snap(longest * CHAR + OFF.clear)
}

const externalGap = (room: number): number => Math.max(GAP.external, snap(room + OFF.join + LANE + OFF.clear * 2))

/** 영역 안의 자리. 이어진 것은 깊이대로 단을 만들고, 이어진 것이 없는 것은 그 아래에 네모에 가깝게 */
function innerOf(graph: Graph, keys: readonly string[], publics: ReadonlySet<string>, room: number): Inner {
  const here = new Set(keys)
  const next = new Map<string, string[]>(keys.map((key) => [key, []]))
  const linked = new Set<string>()
  for (const edge of graph.edges) {
    if (edge.kind !== 'depends' || !here.has(edge.from) || !here.has(edge.to)) continue
    next.get(edge.from)!.push(edge.to)
    linked.add(edge.from).add(edge.to)
  }
  // 돌고 도는 것은 되돌아오는 선을 빼고 깊이를 잰다
  const order: string[] = []
  const state = new Map<string, 1 | 2>()
  const back = new Set<string>()
  for (const root of keys) {
    if (state.has(root)) continue
    const stack: [string, number][] = [[root, 0]]
    state.set(root, 1)
    while (stack.length > 0) {
      const frame = stack.at(-1)!
      const to = next.get(frame[0])![frame[1]++]
      if (to === undefined) {
        state.set(frame[0], 2)
        order.push(frame[0])
        stack.pop()
      } else if (!state.has(to)) {
        state.set(to, 1)
        stack.push([to, 0])
      } else if (state.get(to) === 1) back.add(JSON.stringify([frame[0], to]))
    }
  }
  const depth = new Map<string, number>()
  const parents = new Map<string, string[]>()
  for (const from of order.reverse()) {
    for (const to of next.get(from)!) {
      if (back.has(JSON.stringify([from, to]))) continue
      depth.set(to, Math.max(depth.get(to) ?? 0, (depth.get(from) ?? 0) + 1))
      parents.set(to, [...(parents.get(to) ?? []), from])
    }
  }

  const layers: string[][] = []
  for (const key of keys) {
    if (!linked.has(key)) continue
    const at = depth.get(key) ?? 0
    ;(layers[at] ??= []).push(key)
  }
  // 한 단이 아주 길면 여러 줄기로
  const tall = Math.max(6, Math.ceil(Math.sqrt(linked.size) * 1.5))
  const cards = new Map<string, Point>()
  const row = new Map<string, number>()
  let column = 0
  let rows = 0
  for (const layer of layers) {
    if (!layer) continue
    // 앞 단의 이어진 것 가까이(엇갈림을 줄인다). 같으면 목록의 차례
    const center = (key: string): number => {
      const from = (parents.get(key) ?? []).map((one) => row.get(one)).filter((one) => one !== undefined)
      return from.length === 0 ? Number.MAX_SAFE_INTEGER : from.reduce((sum, one) => sum + one, 0) / from.length
    }
    const sorted = column === 0 ? [...layer].sort((a, b) => Number(publics.has(b)) - Number(publics.has(a))) : [...layer].sort((a, b) => center(a) - center(b))
    sorted.forEach((key, i) => {
      row.set(key, i % tall)
      cards.set(key, [column + Math.floor(i / tall), top + (i % tall) * (CARD.h + GAP.row)])
    })
    rows = Math.max(rows, Math.min(sorted.length, tall))
    column += Math.ceil(sorted.length / tall)
  }

  const alone = keys.filter((key) => !linked.has(key)).sort((a, b) => Number(publics.has(b)) - Number(publics.has(a)))
  if (alone.length > 0) {
    const columns = Math.max(1, Math.round(Math.sqrt(alone.length / 2)))
    const each = Math.ceil(alone.length / columns)
    const from = top + rows * (CARD.h + GAP.row)
    // 밖에서 들어오는 것이 왼쪽 단에 오게 세로로 채운다
    alone.forEach((key, i) => cards.set(key, [Math.floor(i / each), from + (i % each) * (CARD.h + GAP.row)]))
  }

  // 지금까지의 x는 몇째 줄기인지다. 밖에서 들어오는 칸이 있는 줄기 앞은 번호 자리만큼 벌린다
  const wide = new Set([...cards].filter(([key]) => publics.has(key)).map(([, [at]]) => at))
  const xs = [AREA.pad]
  for (let at = 1; at <= Math.max(0, ...[...cards.values()].map(([c]) => c)); at++) xs[at] = xs[at - 1]! + CARD.w + (wide.has(at) ? Math.max(GAP.col, snap(room + OFF.join + OFF.from + OFF.clear)) : GAP.col)
  for (const [key, [at, y]] of cards) cards.set(key, [xs[at]!, y])

  let right = 0
  let bottom = 0
  for (const [x, y] of cards.values()) {
    right = Math.max(right, x + CARD.w)
    bottom = Math.max(bottom, y + CARD.h)
  }
  return { cards, w: Math.max(AREA.minW, right + AREA.pad), h: bottom + AREA.pad }
}

/** 네트워크와 볼륨은 그것을 처음 쓰는 영역의 아래에 */
function ownersOf(graph: Graph): Map<string, string[]> {
  const order = new Map(graph.areas.map((area, i) => [area.key, i]))
  const first = new Map<string, number>()
  for (const edge of graph.edges) {
    if (edge.kind !== 'network' && edge.kind !== 'volume') continue
    const [hub, card] = edge.kind === 'network' ? [edge.from, edge.to] : [edge.to, edge.from]
    const at = order.get(graph.cards.get(card)!.area)!
    first.set(hub, Math.min(first.get(hub) ?? at, at))
  }
  const owned = new Map<string, string[]>()
  for (const hub of graph.hubs) {
    const at = first.get(hub.key)
    if (at === undefined) continue
    const area = graph.areas[at]!.key
    owned.set(area, [...(owned.get(area) ?? []), hub.key])
  }
  return owned
}

/** 영역 아래에 줄지어. 영역의 왼쪽 아래에서 잰 자리와 덮는 크기 */
function strip(hubs: readonly string[], areaW: number): { at: Map<string, Point>; w: number; h: number } {
  const step = { x: HUB.w + GAP.row, y: HUB.h + GAP.row }
  const per = Math.max(1, Math.floor((areaW + GAP.row) / step.x))
  const at = new Map<string, Point>(hubs.map((key, i) => [key, [(i % per) * step.x, GAP.block + Math.floor(i / per) * step.y]]))
  const rows = Math.ceil(hubs.length / per)
  return { at, w: hubs.length === 0 ? 0 : Math.min(per, hubs.length) * step.x - GAP.row, h: rows === 0 ? 0 : GAP.block + rows * step.y - GAP.row }
}

export interface Auto {
  /** 영역의 왼쪽 위 */
  anchors: Map<string, Point>
  /** 영역의 왼쪽 위에서 */
  offsets: Map<string, Point>
}

/** 영역의 왼쪽과 위의 통로가 영역에서 떨어진 만큼 */
const LANE = 20

const snap = (n: number): number => Math.ceil(n / GRID) * GRID

/** aspect는 보이는 칸의 가로 ÷ 세로 */
export function autoLayout(graph: Graph, aspect: number): Auto {
  const publics = new Set(graph.edges.filter((edge) => edge.kind === 'port').map((edge) => edge.to))
  const owned = ownersOf(graph)
  const room = labelRoom(graph)
  const blocks = graph.areas.map((area) => {
    const inner = innerOf(graph, area.cards, publics, room)
    const under = strip(owned.get(area.key) ?? [], inner.w)
    return { key: area.key, inner, open: area.cards.some((key) => publics.has(key)), w: snap(Math.max(inner.w, under.w)), h: snap(inner.h + under.h) }
  })

  /** 한 단의 높이를 limit로 했을 때의 단들. backward면 뒤에서부터 채워 앞의 단이 가볍다. 차례는 어느 쪽이든 목록대로 */
  const pack = (limit: number, backward: boolean): { xs: number[]; ys: number[]; w: number; h: number; columns: number } => {
    const columns: number[][] = []
    let filled = 0
    for (let n = 0; n < blocks.length; n++) {
      const i = backward ? blocks.length - 1 - n : n
      if (columns.length === 0 || filled + GAP.block + blocks[i]!.h > limit) {
        columns.push([i])
        filled = blocks[i]!.h
      } else {
        columns.at(-1)!.push(i)
        filled += GAP.block + blocks[i]!.h
      }
    }
    if (backward) {
      columns.reverse()
      for (const column of columns) column.reverse()
    }
    const xs: number[] = []
    const ys: number[] = []
    let x = 0
    let height = 0
    for (const column of columns) {
      // 첫 단의 번호 자리는 "외부"와의 틈에 있다
      if (x > 0 && column.some((i) => blocks[i]!.open)) x += Math.max(0, snap(room + OFF.join + OFF.clear * 2) - GAP.column)
      let y = 0
      let width = 0
      for (const i of column) {
        xs[i] = x
        ys[i] = y
        width = Math.max(width, blocks[i]!.w)
        height = Math.max(height, y + blocks[i]!.h)
        y += blocks[i]!.h + GAP.block
      }
      x += width + GAP.column
    }
    return { xs, ys, w: Math.max(0, x - GAP.column), h: height, columns: columns.length }
  }
  // "외부"가 서면 그 자리도 칸에 든다. 단이 여럿이면 위의 통로도
  const outside = publics.size > 0 ? HUB.outsideW + externalGap(room) : 0
  const scaleOf = ({ w, h, columns }: { w: number; h: number; columns: number }): number => Math.min(aspect / Math.max(1, w + outside), 1 / Math.max(1, h + (columns > 1 ? LANE : 0)))
  // 단이 어디서 끊기는지에 따라 높이의 후보는 이어진 영역들의 합이다. 칸에 맞췄을 때 가장 크게 보이는 것
  const limits = new Set<number>([Infinity])
  blocks.forEach((_, from) => {
    let sum = -GAP.block
    for (let i = from; i < blocks.length; i++) limits.add((sum += blocks[i]!.h + GAP.block))
  })
  let best = pack(Infinity, false)
  let score = scaleOf(best)
  for (const backward of [false, true]) {
    for (const limit of limits) {
      const tried = pack(limit, backward)
      const scale = scaleOf(tried)
      if (scale > score) [best, score] = [tried, scale]
    }
  }

  const anchors = new Map<string, Point>()
  const offsets = new Map<string, Point>()
  blocks.forEach((block, i) => {
    anchors.set(block.key, [best.xs[i]!, best.ys[i]!])
    for (const [key, at] of block.inner.cards) offsets.set(key, at)
  })
  return { anchors, offsets }
}

const overlaps = (a: Rect, b: Rect, gap: number): boolean => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap

/** 아무것과도 겹치지 않을 때까지 아래로 */
function settle(rect: Rect, placed: readonly Rect[], gap: number): Rect {
  let now = rect
  for (let hit; (hit = placed.find((other) => overlaps(now, other, gap))); ) now = { ...now, y: snap(hit.y + hit.h + gap) }
  return now
}

/** 카드들을 감싼 영역 */
export function areaRect(cards: readonly Rect[]): Rect {
  const x = Math.min(...cards.map((c) => c.x)) - AREA.pad
  const y = Math.min(...cards.map((c) => c.y)) - top
  return { x, y, w: Math.max(AREA.minW, Math.max(...cards.map((c) => c.x + c.w)) + AREA.pad - x), h: Math.max(...cards.map((c) => c.y + c.h)) + AREA.pad - y }
}

const own = (record: Record<string, Point> | undefined, key: string): Point | undefined => (record && Object.hasOwn(record, key) ? record[key] : undefined)

/**
 * 옮겨 둔 것을 먼저 놓고, 새로 생긴 것(옮긴 적 없는 칸이 있는 영역)은 겹치면 아래로 민다. 옮긴 것이 없으면 auto 그대로다
 */
export function place(graph: Graph, auto: Auto, saved?: Places): Layout {
  const areas = new Map<string, Rect>()
  const cards = new Map<string, Rect>()
  const hubs = new Map<string, Rect>()
  const owned = ownersOf(graph)
  const taken: Rect[] = []

  const built = graph.areas.map((area) => {
    const anchor = own(saved?.areas, area.key) ?? auto.anchors.get(area.key)!
    const rects = new Map<string, Rect>()
    const kept: Rect[] = []
    const fresh: string[] = []
    for (const key of area.cards) {
      const at = own(saved?.cards, key)
      if (!at) {
        fresh.push(key)
        continue
      }
      const rect = { x: anchor[0] + at[0], y: anchor[1] + at[1], ...CARD }
      rects.set(key, rect)
      kept.push(rect)
    }
    // 옮겨 둔 칸을 새 칸이 덮지 않게
    for (const key of fresh) {
      const [x, y] = auto.offsets.get(key)!
      const rect = { x: anchor[0] + x, y: anchor[1] + y, ...CARD }
      const free = kept.length === 0 ? rect : settle(rect, [...rects.values()], GAP.row)
      rects.set(key, free)
    }
    return { key: area.key, rects, fixed: own(saved?.areas, area.key) !== undefined && fresh.length === 0 }
  })

  const sized = built.map((one) => {
    const box = areaRect([...one.rects.values()])
    const under = strip(owned.get(one.key) ?? [], box.w)
    return { ...one, box, under, block: { x: box.x, y: box.y, w: Math.max(box.w, under.w), h: box.h + under.h } }
  })
  /** 옮겨 둔 영역은 그 자리에. 다만 아래에 붙는 것(볼륨)이 켜져 다른 영역을 덮게 되면 아래의 것이 비킨다 */
  const boxes: Rect[] = []
  const yieldTo = (block: Rect, box: Rect): Rect => {
    let now = block
    // 사람이 겹쳐 둔 것(옮긴 자리끼리 겹친 것)은 그대로 둔다
    for (let at; (at = taken.findIndex((other, i) => overlaps(now, other, 0) && !overlaps(box, boxes[i]!, 0))) >= 0; ) now = { ...now, y: snap(taken[at]!.y + taken[at]!.h + GAP.block) }
    return now
  }

  for (const one of [...sized.filter((b) => b.fixed).sort((a, b) => a.box.y - b.box.y), ...sized.filter((b) => !b.fixed)]) {
    const { box, under, block } = one
    const free = one.fixed ? yieldTo(block, box) : settle(block, taken, GAP.block)
    taken.push(free)
    boxes.push(box)
    const [dx, dy] = [free.x - block.x, free.y - block.y]
    areas.set(one.key, { ...box, x: box.x + dx, y: box.y + dy })
    for (const [key, rect] of one.rects) cards.set(key, { ...rect, x: rect.x + dx, y: rect.y + dy })
    for (const [key, [x, y]] of under.at) hubs.set(key, { x: free.x + x, y: free.y + box.h + y, w: HUB.w, h: HUB.h })
  }

  if (graph.hubs.some((hub) => hub.key === EXTERNAL)) {
    const first = graph.edges.filter((edge) => edge.kind === 'port').map((edge) => cards.get(edge.to)!)
    const left = Math.min(...[...areas.values()].map((a) => a.x))
    // 가장 위의 열린 것 옆에
    hubs.set(EXTERNAL, { x: left - externalGap(labelRoom(graph)) - HUB.outsideW, y: Math.min(...first.map((c) => c.y)), w: HUB.outsideW, h: HUB.outsideH })
  }
  return { areas, cards, hubs }
}

/** 지금 놓인 것을 통째로 기억할 모양으로. 하나를 옮겨도 다른 것이 따라 움직이지 않게 */
export function snapshot(graph: Graph, layout: Layout): Places {
  const areas: Record<string, Point> = {}
  const cards: Record<string, Point> = {}
  for (const area of graph.areas) {
    const rect = layout.areas.get(area.key)!
    areas[area.key] = [rect.x, rect.y]
    for (const key of area.cards) {
      const card = layout.cards.get(key)!
      cards[key] = [card.x - rect.x, card.y - rect.y]
    }
  }
  return { areas, cards }
}

/** 끌 때의 단위 */
export const DRAG_STEP = 20

/** 칸이나 영역 하나를 끈 만큼 옮긴 자리. base는 끌기 전의 snapshot */
export function moved(base: Places, kind: 'card' | 'area', key: string, dx: number, dy: number): Places {
  const step = (n: number): number => Math.round(n / DRAG_STEP) * DRAG_STEP
  const record = kind === 'card' ? base.cards : base.areas
  const at = own(record, key)
  if (!at || (step(dx) === 0 && step(dy) === 0)) return base
  const next = { ...record, [key]: [Math.round(at[0] + step(dx)), Math.round(at[1] + step(dy))] as const }
  return kind === 'card' ? { ...base, cards: next } : { ...base, areas: next }
}

/** 선이 지나갈 점들. 글(포트 번호)이 있으면 놓을 자리(글의 오른쪽 끝) */
export type Route = {
  points: Point[]
  label?: Point
}


/**
 * 선의 종류마다 칸에 닿는 높이와 통로를 나눠 한 선으로 읽히지 않게 한다. depends_on은 가운데,
 * 포트는 위, 네트워크와 볼륨(join)은 아래. under는 줄 사이 통로에서 비키는 만큼
 */
const ENTRY = { port: { at: -12, under: -4 }, join: { at: 12, under: 4 } }

/** 왼쪽 줄기의 칸은 왼쪽에서 곧장, 그 밖은 줄 사이의 통로로 가서 칸 왼쪽의 틈에서 들어간다. back은 통로가 왼쪽으로 떨어진 만큼 */
function entry(card: Rect, area: Rect, kind: 'port' | 'join', back: number): Point[] {
  const { at, under: shift } = ENTRY[kind]
  const lane = area.x - back
  const middle = card.y + card.h / 2 + at
  if (card.x <= area.x + AREA.pad) return [[lane, middle], [card.x, middle]]
  const under = card.y + card.h + GAP.row / 2 + shift
  const before = card.x - back
  return [[lane, under], [before, under], [before, middle], [card.x, middle]]
}

/**
 * depends_on: 나가는 칸 바로 옆의 세로 줄에서 갈라진다. 같은 줄기면 왼쪽으로 돌아 들어간다.
 * 닿는 칸까지의 가로 구간에 남의 칸이 있으면 뒤로 숨어서, 닿는 칸의 아래(거기도 막혔으면 위) 줄 사이로 돌린다
 */
function needed(from: Rect, to: Rect, cards: readonly Rect[]): Point[] {
  const y = from.y + from.h / 2
  const end = to.y + to.h / 2
  const right = to.x >= from.x + from.w + OFF.from
  const leftward = to.x + to.w + OFF.from <= from.x
  const lane = right ? from.x + from.w + OFF.from : Math.min(from.x, leftward ? from.x : to.x) - OFF.from
  const start: Point = [right ? from.x + from.w : from.x, y]
  const into: Point = [leftward ? to.x + to.w : to.x, end]
  const blocked = (at: number, a: number, b: number): boolean => cards.some((card) => card !== from && card !== to && at > card.y && at < card.y + card.h && Math.max(a, b) > card.x && Math.min(a, b) < card.x + card.w)
  if (!blocked(end, lane, into[0])) return [start, [lane, y], [lane, end], into]
  const before = leftward ? into[0] + DETOUR.before : into[0] - DETOUR.before
  const under = to.y + to.h + DETOUR.under
  const over = to.y - DETOUR.under
  const through = blocked(under, lane, before) && !blocked(over, lane, before) ? over : under
  return [start, [lane, y], [lane, through], [before, through], [before, end], into]
}

/**
 * 영역을 건너가는 선(밖에서 들어오는 것, 네트워크, 볼륨)은 남의 칸 뒤를 지나면 이어진 것처럼 보여서
 * 영역 사이의 통로로 돌린다
 */
export function routes(graph: Graph, layout: Layout): Map<string, Route> {
  const out = new Map<string, Route>()
  const areaOf = (card: string): Rect => layout.areas.get(graph.cards.get(card)!.area)!
  const topLane = Math.min(...[...layout.areas.values()].map((a) => a.y)) - LANE
  const left = Math.min(...[...layout.areas.values()].map((a) => a.x))
  const homes = new Map<string, Rect>()
  for (const [area, hubs] of ownersOf(graph)) for (const hub of hubs) homes.set(hub, layout.areas.get(area)!)
  /** 같은 단이면 곧장, 다른 단이면 맨 위의 통로로 */
  const across = (from: number, to: number): Point[] => (from === to ? [] : [[from, topLane + OFF.join], [to, topLane + OFF.join]])
  const portBack = OFF.join + labelRoom(graph)
  const cards = [...layout.cards.values()]

  for (const edge of graph.edges) {
    if (edge.kind === 'depends') {
      out.set(edge.id, { points: needed(layout.cards.get(edge.from)!, layout.cards.get(edge.to)!, cards) })
      continue
    }
    if (edge.kind === 'port') {
      const external = layout.hubs.get(EXTERNAL)!
      const card = layout.cards.get(edge.to)!
      const area = areaOf(edge.to)
      const into = entry(card, area, 'port', portBack)
      const start: Point = [external.x + external.w, external.y + external.h / 2]
      const turn = start[0] + LANE
      const points: Point[] = [start, [turn, start[1]]]
      if (area.x === left) points.push([turn, into[0]![1]])
      else points.push([turn, topLane - OFF.join], [into[0]![0], topLane - OFF.join])
      points.push(...into)
      // 번호는 선 위, 네트워크 통로의 왼쪽에
      const first = card.x <= area.x + AREA.pad
      out.set(edge.id, { points, label: [(first ? area.x : card.x) - OFF.join - OFF.clear / 2, into.at(-1)![1]] })
      continue
    }
    const [hubKey, cardKey] = edge.kind === 'network' ? [edge.from, edge.to] : [edge.to, edge.from]
    const hub = layout.hubs.get(hubKey)!
    const card = layout.cards.get(cardKey)!
    const area = areaOf(cardKey)
    const into = entry(card, area, 'join', OFF.join)
    const lane = homes.get(hubKey)!.x - OFF.join
    const above = hub.y - GAP.block / 2
    const points: Point[] = [[hub.x + hub.w / 2, hub.y], [hub.x + hub.w / 2, above], [lane, above], ...across(lane, into[0]![0]), ...into]
    // 선의 방향(from → to)대로
    out.set(edge.id, { points: edge.kind === 'network' ? points : [...points].reverse() })
  }
  return out
}

/** 영역과 작은 마디, 그리고 선까지 감싼 것 */
export function bounds(layout: Layout, roads?: ReadonlyMap<string, Route>): Rect {
  const lines = [...(roads?.values() ?? [])].flatMap((road) => road.points.map(([x, y]) => ({ x, y, w: 0, h: 0 })))
  const all = [...layout.areas.values(), ...layout.hubs.values(), ...lines]
  if (all.length === 0) return { x: 0, y: 0, w: 0, h: 0 }
  const x = Math.min(...all.map((r) => r.x))
  const y = Math.min(...all.map((r) => r.y))
  return { x, y, w: Math.max(...all.map((r) => r.x + r.w)) - x, h: Math.max(...all.map((r) => r.y + r.h)) - y }
}

export interface View {
  x: number
  y: number
  zoom: number
}

/** 글이 읽히는 크기. 처음과 [맞춤]은 이보다 줄이지 않고 밀어서 본다 */
export const FIT = { min: 0.75, max: 1, pad: 24 }

/** 다 들어가면 가운데, 그보다 줄여야 하면 왼쪽 위부터 */
export function fitView(rect: Rect, width: number, height: number): View {
  const wanted = Math.min((width - FIT.pad * 2) / Math.max(1, rect.w), (height - FIT.pad * 2) / Math.max(1, rect.h))
  const zoom = Math.min(FIT.max, Math.max(FIT.min, wanted))
  const along = (size: number, from: number, length: number): number => (wanted >= FIT.min ? (size - length * zoom) / 2 : FIT.pad) - from * zoom
  return { x: along(width, rect.x, rect.w), y: along(height, rect.y, rect.h), zoom }
}

export type Toward = 'left' | 'right' | 'up' | 'down'

/** 화살표로 옮길 곳: 그 쪽의 것 가운데 가장 가까운 것. 옆으로 벗어난 만큼은 멀게 친다 */
export function nearest(rects: ReadonlyMap<string, Rect>, from: string, toward: Toward): string | undefined {
  const here = rects.get(from)
  if (!here) return undefined
  let best: string | undefined
  let score = Infinity
  for (const [key, there] of rects) {
    const dx = there.x + there.w / 2 - here.x - here.w / 2
    const dy = there.y + there.h / 2 - here.y - here.h / 2
    const [ahead, aside] = toward === 'left' ? [-dx, dy] : toward === 'right' ? [dx, dy] : toward === 'up' ? [-dy, dx] : [dy, dx]
    if (key === from || ahead <= 0) continue
    const far = ahead + Math.abs(aside) * 2
    if (far < score) [best, score] = [key, far]
  }
  return best
}
