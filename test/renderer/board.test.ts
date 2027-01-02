// 컨테이너 판의 무엇을 잇고 어디에 놓을지
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connected, edgeWords, EXTERNAL, graphOf, shapeOf, type Graph } from '../../src/renderer/src/features/containers/board/graph'
import { autoLayout, bounds, CARD, fitView, GRID, moved, place, routes, snapshot, type Layout, type Rect } from '../../src/renderer/src/features/containers/board/layout'
import { makeContainers } from '../../src/renderer/src/mocks/containers'
import type { Container } from '../../src/shared/models/containers'

let made = 0
function one(name: string, project?: string, over: Partial<Container> & { service?: string; needs?: string[]; oneoff?: boolean } = {}): Container {
  const { service = name, needs = [], oneoff = false, ...rest } = over
  return {
    id: (++made).toString(16).padStart(64, '0'),
    name,
    image: name,
    state: 'running',
    exitCode: 0,
    oomKilled: false,
    restarts: 0,
    restartPolicy: 'no',
    hostNetwork: false,
    networks: [project === undefined ? 'bridge' : `${project}_default`],
    ports: [],
    mounts: [],
    ...(project !== undefined && { compose: { project, service, configFiles: [], dependsOn: needs.map((on) => ({ service: on, condition: '' })), oneoff } }),
    ...rest
  }
}
const open = (port: number, ip = '0.0.0.0'): Container['ports'][number] => ({ container: port, proto: 'tcp', host: { ip, port } })
const edgesOf = (graph: Graph, kind: string): [string, string][] => graph.edges.filter((e) => e.kind === kind).map((e) => [e.from, e.to])
const nameOf = (graph: Graph, containers: Container[], key: string): string => containers.find((c) => c.id === graph.cards.get(key)?.id)?.name ?? key
const named = (graph: Graph, containers: Container[], kind: string): string[] => edgesOf(graph, kind).map(([a, b]) => `${nameOf(graph, containers, a)}>${nameOf(graph, containers, b)}`).sort()

const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
function noOverlap(graph: Graph, layout: Layout): void {
  const within = (a: Rect, b: Rect): boolean => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h
  const areas = [...layout.areas.values()]
  const hubs = [...layout.hubs.values()]
  const cards = [...layout.cards]
  areas.forEach((a, i) => areas.slice(i + 1).forEach((b) => assert.ok(!overlap(a, b), '영역이 겹쳐요')))
  hubs.forEach((a, i) => {
    for (const b of [...hubs.slice(i + 1), ...areas]) assert.ok(!overlap(a, b), '작은 마디가 겹쳐요')
  })
  cards.forEach(([key, a], i) => {
    assert.ok(within(a, layout.areas.get(graph.cards.get(key)!.area)!), '칸이 영역 밖이에요')
    for (const [, b] of cards.slice(i + 1)) assert.ok(!overlap(a, b), '칸이 겹쳐요')
  })
}

test('depends_on은 같은 스택의 서비스 이름으로, 복제는 모두, 없는 서비스와 남의 스택은 그리지 않는다', () => {
  const list = [
    one('app-web-1', 'app', { service: 'web', needs: ['api', 'nothing'] }),
    one('app-api-1', 'app', { service: 'api', needs: ['db'] }),
    one('app-api-2', 'app', { service: 'api', needs: ['db'] }),
    one('app-db-1', 'app', { service: 'db' }),
    one('other-api-1', 'other', { service: 'api' })
  ]
  const graph = graphOf(list)
  assert.deepEqual(named(graph, list, 'depends'), ['app-api-1>app-db-1', 'app-api-2>app-db-1', 'app-web-1>app-api-1', 'app-web-1>app-api-2'])
})

test('바깥에 연 포트만 "외부"에서 들어오고 번호는 셋까지', () => {
  const list = [
    one('a', undefined, { ports: [open(80), open(443), open(8080, '203.0.113.9'), open(9000), open(5432, '127.0.0.1')] }),
    one('b', undefined, { ports: [open(3000, '127.0.0.1'), open(3001, '::1'), { container: 1, proto: 'tcp' }] }),
    one('c', undefined, { hostNetwork: true, networks: [] }),
    one('d', undefined, { ports: [open(81, ''), open(82, '::')] })
  ]
  const graph = graphOf(list)
  const ports = graph.edges.filter((e) => e.kind === 'port').map((e) => [nameOf(graph, list, e.to), e.label])
  assert.deepEqual(ports.sort(), [['a', '80, 443, 8080 +1'], ['d', '81, 82']])
  assert.equal(graphOf([list[1]!]).hubs.length, 0, '바깥에 연 것이 없으면 "외부"도 없다')
})

test('네트워크는 두 영역이 같이 쓰는 것만. bridge·host·none과 한 스택 안의 것은 아니다', () => {
  const list = [
    one('a', 'one', { networks: ['one_default', 'shared', 'front'] }),
    one('b', 'one', { networks: ['one_default', 'bridge'] }),
    one('c', 'two', { networks: ['shared', 'bridge', 'none'] }),
    one('d', undefined, { networks: ['front', 'shared', 'one_default_x'] })
  ]
  const graph = graphOf(list)
  assert.deepEqual(graph.hubs.map((h) => h.key), ['net:front', 'net:shared'])
  assert.deepEqual(named(graph, list, 'network'), ['net:front>a', 'net:front>d', 'net:shared>a', 'net:shared>c', 'net:shared>d'])
  const around = connected(graph, graph.areas[0]!.cards[0]!)
  assert.equal(around.nodes.size, 5, '네트워크를 지나 붙은 것까지')
})

test('볼륨은 누른 때만. 같이 쓰면 마디 하나, 이름 없는 것은 그렇게, 경로는 마지막 칸', () => {
  const anonymous = 'f'.repeat(64)
  const vol = (name: string) => ({ type: 'volume' as const, name, source: `/v/${name}`, target: '/d', rw: true })
  const bind = (source: string) => ({ type: 'bind' as const, source, target: '/d', rw: true })
  const list = [one('a', 'one', { mounts: [vol('data'), vol(anonymous), bind('/srv/app/conf/'), { type: 'tmpfs', source: '', target: '/t', rw: true }] }), one('b', 'two', { mounts: [vol('data'), bind('/')] })]
  assert.equal(graphOf(list).hubs.length, 0)
  const graph = graphOf(list, { volumes: true })
  assert.deepEqual(graph.hubs.map((h) => h.label).sort(), ['/', 'conf', 'data', '이름 없는 볼륨'])
  assert.equal(edgesOf(graph, 'volume').length, 5)
  noOverlap(graph, place(graph, autoLayout(graph, 1.6)))
})

test('돌고 도는 depends_on과 이름이 constructor인 것도 그린다', () => {
  const list = [
    one('a', 'constructor', { needs: ['constructor'], networks: ['constructor'] }),
    one('constructor', 'constructor', { needs: ['a', '__proto__'] }),
    one('__proto__', 'constructor', { needs: ['__proto__', 'constructor'] }),
    one('toString', 'p', { networks: ['constructor'] })
  ]
  const graph = graphOf(list)
  assert.equal(edgesOf(graph, 'depends').length, 4)
  assert.deepEqual(graph.hubs.map((h) => h.key), ['net:constructor'])
  const layout = place(graph, autoLayout(graph, 1.6))
  noOverlap(graph, layout)
  assert.equal(layout.cards.size, 4)
})

function many(count: number, stacks: number): Container[] {
  return Array.from({ length: count }, (_, i) => {
    const project = i % (stacks + 1) === stacks ? undefined : `s${String(i % (stacks + 1)).padStart(2, '0')}`
    const at = Math.floor(i / (stacks + 1))
    return one(`${project ?? 'alone'}-${at}`, project, { service: `v${at}`, needs: at % 3 === 1 ? [`v${at - 1}`] : [], ports: i % 7 === 0 ? [open(8000 + i)] : [], networks: [project ? `${project}_default` : 'bridge', ...(i % 5 === 0 ? ['shared'] : [])] })
  })
}

for (const [count, stacks] of [[1, 1], [11, 1], [11, 12], [60, 1], [60, 12], [200, 1], [200, 12]] as const) {
  test(`겹치지 않는다: ${count}개, 스택 ${stacks}개`, () => {
    for (const aspect of [0.6, 1.6, 2.5]) {
      for (const volumes of [false, true]) {
        const list = many(count, stacks).map((c, i) => ({ ...c, mounts: [{ type: 'volume' as const, name: `vol${i % 9}`, source: '/x', target: '/d', rw: true }] }))
        const graph = graphOf(list, { volumes })
        const layout = place(graph, autoLayout(graph, aspect))
        noOverlap(graph, layout)
        for (const rect of [...layout.cards.values(), ...layout.areas.values()]) assert.ok(rect.x % GRID === 0 && rect.y % GRID === 0, '4px 단위가 아니에요')
      }
    }
  })
}

test('차례가 달라져 와도 같은 자리, 사용량과 상태로는 다시 계산하지 않는다', () => {
  const list = many(40, 6)
  const draw = (containers: Container[]) => {
    const graph = graphOf(containers)
    const layout = place(graph, autoLayout(graph, 1.6))
    return [[...layout.cards], [...layout.areas], [...layout.hubs], graph.edges]
  }
  assert.deepEqual(draw([...list].reverse()), draw(list))
  assert.equal(shapeOf([...list].reverse()), shapeOf(list))
  assert.equal(shapeOf(list.map((c) => ({ ...c, restarts: 3 }))), shapeOf(list))
  assert.notEqual(shapeOf(list.map((c) => ({ ...c, state: 'exited' as const }))), shapeOf(list))
  assert.notEqual(shapeOf(list.slice(1)), shapeOf(list))
})

test('다시 만들어 번호가 바뀌어도 같은 마디. 복제 번호로 가른다', () => {
  const before = [one('app-web-1', 'app', { service: 'web' }), one('app-web-2', 'app', { service: 'web' }), one('tool')]
  const after = before.map((c, i) => ({ ...c, id: String(i).repeat(64) }))
  assert.deepEqual([...graphOf(after).cards.keys()], [...graphOf(before).cards.keys()])
  assert.equal(graphOf(before).cards.size, 3)
})

test('옮긴 자리는 그대로 두고, 새로 생긴 것은 겹치지 않게', () => {
  const list = [one('a-x-1', 'a', { service: 'x' }), one('b-y-1', 'b', { service: 'y' })]
  const graph = graphOf(list)
  const auto = autoLayout(graph, 1.6)
  const first = place(graph, auto)
  const saved = snapshot(graph, first)
  assert.deepEqual([...place(graph, auto, saved).cards], [...first.cards])
  // 앞의 영역을 뒤의 영역 자리 가까이로 옮겨 두고, 스택 하나와 칸 하나가 새로 생긴다
  const moved = { areas: { ...saved.areas, 'p:b': [600, 200] as const }, cards: saved.cards }
  const grown = [...list, one('a-z-1', 'a', { service: 'z' }), one('0-n-1', '0', { service: 'n' }), one('c-w-1', 'c', { service: 'w' })]
  const next = graphOf(grown)
  const layout = place(next, autoLayout(next, 1.6), moved)
  noOverlap(next, layout)
  assert.deepEqual(layout.areas.get('p:b'), { ...first.areas.get('p:b')!, x: 600, y: 200 })
  assert.equal(layout.cards.size, 5)
})

test('200개를 50ms 안에', () => {
  const list = many(200, 12)
  const times = Array.from({ length: 5 }, () => {
    const from = performance.now()
    const graph = graphOf(list)
    place(graph, autoLayout(graph, 1.6))
    return performance.now() - from
  })
  const middle = times.sort((a, b) => a - b)[2]!
  assert.ok(middle < 50, `${middle.toFixed(1)}ms`)
  console.log(`200개의 배치 ${middle.toFixed(1)}ms`)
})

test('"외부"는 영역의 왼쪽에', () => {
  const graph = graphOf([one('web', undefined, { ports: [open(80)] })])
  const layout = place(graph, autoLayout(graph, 1.6))
  assert.ok(layout.hubs.get(EXTERNAL)!.x + layout.hubs.get(EXTERNAL)!.w < layout.areas.get('alone')!.x)
  assert.equal(layout.cards.values().next().value!.w, CARD.w)
})

test('영역을 건너가는 선은 남의 칸 뒤를 지나지 않는다', () => {
  for (const [count, stacks, aspect] of [[11, 6, 1.6], [60, 12, 1.6], [60, 12, 0.7], [200, 12, 2.2], [40, 1, 1.4]] as const) {
    const list = many(count, stacks).map((c, i) => ({ ...c, mounts: i % 6 === 0 ? [{ type: 'volume' as const, name: `v${i % 4}`, source: '/x', target: '/d', rw: true }] : [] }))
    const graph = graphOf(list, { volumes: true })
    const layout = place(graph, autoLayout(graph, aspect))
    const found = routes(graph, layout)
    assert.equal(found.size, graph.edges.length)
    const boxes = [...layout.cards, ...layout.hubs]
    // depends_on은 한 영역 안이라 이어진 줄에서 남의 칸을 지날 수 있다
    for (const edge of graph.edges.filter((e) => e.kind !== 'depends')) {
      for (const [i, from] of (found.get(edge.id)?.points ?? []).slice(0, -1).entries()) {
        const to = found.get(edge.id)!.points[i + 1]!
        assert.ok(from[0] === to[0] || from[1] === to[1], '비스듬한 선')
        const line: Rect = { x: Math.min(from[0], to[0]), y: Math.min(from[1], to[1]), w: Math.abs(from[0] - to[0]), h: Math.abs(from[1] - to[1]) }
        for (const [key, box] of boxes) {
          if (key !== edge.from && key !== edge.to) assert.ok(!overlap(line, box), `${count}개 ${edge.id}가 ${key} 뒤를 지나요`)
        }
      }
    }
  }
})

test('포트 번호 위로 어떤 선의 세로 구간도 지나지 않는다', () => {
  for (const [list, aspect] of [[makeContainers('ct-board', 0, 0, false).containers!, 1.2], [many(60, 12), 1.6], [many(200, 12), 0.7], [many(40, 1), 1.4]] as const) {
    const graph = graphOf(list, { volumes: true })
    const layout = place(graph, autoLayout(graph, aspect))
    const found = routes(graph, layout)
    for (const edge of graph.edges.filter((e) => e.kind === 'port')) {
      const [x, y] = found.get(edge.id)!.label!
      // 글의 자리: 11px 고정폭, 선 위 5px
      const text: Rect = { x: x - edge.label!.length * 6.6, y: y - 14, w: edge.label!.length * 6.6, h: 10 }
      for (const [id, { points }] of found) {
        for (let i = 1; i < points.length; i++) {
          const [from, to] = [points[i - 1]!, points[i]!]
          if (from[0] !== to[0]) continue
          assert.ok(!overlap(text, { x: from[0], y: Math.min(from[1], to[1]), w: 0.5, h: Math.abs(from[1] - to[1]) }), `${id}가 ${edge.label} 위를 지나요`)
        }
      }
      for (const [, card] of layout.cards) assert.ok(!overlap(text, card), `${edge.label}이 칸에 겹쳐요`)
    }
  }
})

/** 선의 구간 하나라도 남의 칸 네모를 지나면 그 선 */
function hidden(graph: Graph, layout: Layout): string[] {
  const found = routes(graph, layout)
  return graph.edges.filter((edge) => edge.kind === 'depends').flatMap((edge) => {
    const { points } = found.get(edge.id)!
    return points.slice(1).some((to, i) => {
      const from = points[i]!
      const line: Rect = { x: Math.min(from[0], to[0]), y: Math.min(from[1], to[1]), w: Math.abs(from[0] - to[0]), h: Math.abs(from[1] - to[1]) }
      return [...layout.cards].some(([key, card]) => key !== edge.from && key !== edge.to && overlap(line, card))
    })
      ? [edge.id]
      : []
  })
}

const stack = (needs: Record<string, string[]>): Container[] => Object.entries(needs).map(([name, on]) => one(`s-${name}-1`, 's', { service: name, needs: on, ports: name === 'a' ? [open(8000)] : [], networks: ['s_default'] }))

test('depends_on 선은 남의 칸 뒤로 숨지 않고 영역 안에 있다', () => {
  const chain = (count: number): Record<string, string[]> => Object.fromEntries(Array.from({ length: count }, (_, i) => [`v${i}`, [i + 1, i + 7].filter((to) => to < count).map((to) => `v${to}`)]))
  const shapes: Container[][] = [
    stack({ a: ['b', 'c'], b: ['c'], c: [] }),
    stack({ a: ['b', 'c', 'd'], b: ['c'], c: ['d'], d: [] }),
    stack({ a: ['b', 'c', 'd'], b: ['c', 'e'], c: ['d', 'f'], d: [], e: ['f'], f: ['g'], g: [], h: ['d', 'g'] }),
    stack({ a: ['b'], b: ['c'], c: ['d'], d: ['a', 'b'] }),
    stack(chain(40)),
    many(200, 1),
    many(200, 12)
  ]
  for (const list of shapes) {
    const graph = graphOf(list)
    for (const aspect of [0.6, 1.6, 2.5]) {
      const layout = place(graph, autoLayout(graph, aspect))
      assert.deepEqual(hidden(graph, layout), [])
      for (const edge of graph.edges.filter((e) => e.kind === 'depends')) {
        const area = layout.areas.get(graph.cards.get(edge.from)!.area)!
        for (const [x, y] of routes(graph, layout).get(edge.id)!.points) assert.ok(x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h, '영역 밖으로 나가요')
      }
    }
  }
})

test('돌아가는 선은 네트워크·포트의 통로와 4px 넘게 떨어진다', () => {
  const list = [...stack({ a: ['b', 'c'], b: ['c'], c: [] }).map((c) => ({ ...c, networks: ['shared'], ports: [open(80)] })), one('other', 'o', { networks: ['shared'] })]
  const graph = graphOf(list)
  const found = routes(graph, place(graph, autoLayout(graph, 1.6)))
  const segments = graph.edges.flatMap((edge) => found.get(edge.id)!.points.slice(1).map((to, i) => ({ edge, from: found.get(edge.id)!.points[i]!, to })))
  for (const a of segments.filter((s) => s.edge.kind === 'depends')) {
    for (const b of segments.filter((s) => s.edge.kind !== 'depends')) {
      for (const axis of [0, 1] as const) {
        const along = axis === 0 ? 1 : 0
        if (a.from[axis] !== a.to[axis] || b.from[axis] !== b.to[axis]) continue
        const shared = Math.min(Math.max(a.from[along], a.to[along]), Math.max(b.from[along], b.to[along])) - Math.max(Math.min(a.from[along], a.to[along]), Math.min(b.from[along], b.to[along]))
        if (shared > 0) assert.ok(Math.abs(a.from[axis] - b.from[axis]) >= 4, `${a.edge.id}와 ${b.edge.id}가 겹쳐 읽혀요`)
      }
    }
  }
})

test('한 칸에서 나가는 depends_on은 같은 세로 줄에서 갈라진다', () => {
  const list = [one('s-api-1', 's', { service: 'api', needs: ['cache', 'db', 'queue'], ports: [open(8000)] }), one('s-cache-1', 's', { service: 'cache' }), one('s-db-1', 's', { service: 'db' }), one('s-queue-1', 's', { service: 'queue', ports: [open(9000)] })]
  const graph = graphOf(list)
  const found = routes(graph, place(graph, autoLayout(graph, 1.6)))
  const lanes = graph.edges.filter((e) => e.kind === 'depends').map((e) => found.get(e.id)!.points[1]![0])
  assert.deepEqual([lanes.length, new Set(lanes).size], [3, 1])
})

test('열한 개·스택 여섯은 1440×900에서 양쪽 패널을 연 처음 화면에 모두, 0.85 이상으로', () => {
  const list = makeContainers('ct-board', 0, 0, false).containers!
  assert.equal(list.length, 11)
  const graph = graphOf(list)
  const layout = place(graph, autoLayout(graph, 900 / 740))
  noOverlap(graph, layout)
  const all = bounds(layout, routes(graph, layout))
  const view = fitView(all, 900, 740)
  assert.ok(view.zoom >= 0.85, `${view.zoom}`)
  assert.ok(all.x * view.zoom + view.x >= 0 && all.y * view.zoom + view.y >= 0 && (all.x + all.w) * view.zoom + view.x <= 900 && (all.y + all.h) * view.zoom + view.y <= 740)
  console.log(`배율 ${view.zoom.toFixed(2)}, ${all.w}×${all.h}`)
})

test('멈춘 컨테이너의 포트는 "외부"에서 오지 않는다', () => {
  assert.equal(graphOf([one('off', undefined, { state: 'exited', ports: [open(80)] })]).hubs.length, 0)
  const graph = graphOf([one('off', undefined, { state: 'exited', ports: [open(80)] }), one('on', undefined, { state: 'restarting', ports: [open(81)] })])
  assert.equal(graph.edges.filter((e) => e.kind === 'port').length, 1)
})

test('처음의 맞춤은 0.75까지만 줄이고, 더 줄여야 하면 왼쪽 위부터', () => {
  assert.equal(fitView({ x: 0, y: 0, w: 1000, h: 100 }, 848, 500).zoom, 0.8)
  assert.deepEqual(fitView({ x: 0, y: 0, w: 4000, h: 100 }, 848, 500), { x: 24, y: 24, zoom: 0.75 })
})

test('끈 만큼 20px 단위로 옮기고, 칸은 영역 안에 남아 영역이 늘어난다', () => {
  const list = [one('app-web-1', 'app', { service: 'web' }), one('app-api-1', 'app', { service: 'api' })]
  const graph = graphOf(list)
  const auto = autoLayout(graph, 1.6)
  const first = place(graph, auto)
  const base = snapshot(graph, first)
  const [a, b] = graph.areas[0]!.cards as [string, string]
  assert.equal(moved(base, 'card', a, 9, -9), base)
  const layout = place(graph, auto, moved(base, 'card', a, -101, 0))
  assert.equal(layout.cards.get(a)!.x, first.cards.get(a)!.x - 100)
  assert.deepEqual(layout.cards.get(b), first.cards.get(b))
  assert.ok(layout.areas.get('p:app')!.x < first.areas.get('p:app')!.x)
  noOverlap(graph, layout)
  // 놓은 뒤에 다시 적어도 같은 자리
  assert.deepEqual(place(graph, auto, snapshot(graph, layout)), layout)
  const shifted = place(graph, auto, moved(base, 'area', 'p:app', 60, 40))
  for (const key of [a, b]) assert.deepEqual([shifted.cards.get(key)!.x - first.cards.get(key)!.x, shifted.cards.get(key)!.y - first.cards.get(key)!.y], [60, 40])
})

test('자리를 옮겨 둔 채 [볼륨]을 켜도 볼륨이 아래 영역을 덮지 않는다', () => {
  const list = makeContainers('ct-board', 0, 0, false).containers!
  const plain = graphOf(list)
  const saved = snapshot(plain, place(plain, autoLayout(plain, 1.2)))
  const graph = graphOf(list, { volumes: true })
  const layout = place(graph, autoLayout(graph, 1.2), saved)
  noOverlap(graph, layout)
})

test('선의 말: 조사까지', () => {
  const edge = (kind: 'depends' | 'port' | 'network' | 'volume', label?: string) => ({ id: '', from: '', to: '', kind, ...(label && { label }) })
  assert.equal(edgeWords(edge('depends'), 'web', 'api'), 'web은 api가 먼저 떠야 해요 (depends_on)')
  assert.equal(edgeWords(edge('depends'), 'db', 'nginx'), 'db는 nginx가 먼저 떠야 해요 (depends_on)')
  assert.equal(edgeWords(edge('port', '80, 443'), '외부', 'web'), '밖에서 80, 443으로 들어와요')
  assert.equal(edgeWords(edge('network'), 'edge', 'web'), 'edge 네트워크를 같이 써요')
  assert.equal(edgeWords(edge('volume'), 'web', 'data'), undefined)
})
