// 판에 무엇을 놓고 무엇을 이을지. 지금 목록이 가진 것(compose의 depends_on, 네트워크, 포트, 마운트)만 본다.
// 화면 라이브러리를 모른다. 같은 컨테이너들이면 온 차례와 상관없이 같은 것이 나온다
import type { Container } from '../../../../../shared/models/containers'
import { revealed } from '../../../../../shared/rules/text'
import { compareNames } from '../../../lib/fileOrder'
import { portItems, stacksOf, topicMark } from '../rules'

export interface BoardArea {
  key: string
  /** compose 프로젝트. 따로 띄운 것은 없다 */
  project?: string
  title: string
  /** 목록의 차례 */
  cards: string[]
}

export interface BoardCard {
  /** 컨테이너를 다시 만들어도 같은 것: 스택·서비스·복제 번호, 따로 띄운 것은 이름 */
  key: string
  id: string
  area: string
}

/** 영역 밖에 놓는 작은 마디 */
export interface BoardHub {
  key: string
  kind: 'external' | 'network' | 'volume'
  label: string
  /** 말풍선. 경로의 전부 */
  title?: string
}

export interface BoardEdge {
  id: string
  from: string
  to: string
  kind: 'depends' | 'port' | 'network' | 'volume'
  /** 포트 번호 */
  label?: string
}

export interface Graph {
  areas: BoardArea[]
  cards: Map<string, BoardCard>
  hubs: BoardHub[]
  edges: BoardEdge[]
}

export const EXTERNAL = 'x'
/** 이어 주는 것이 아닌 네트워크: 기본 bridge는 이름으로 서로 찾지 못한다 */
const PLAIN_NETWORKS = new Set(['bridge', 'host', 'none'])
const ANONYMOUS = /^[0-9a-f]{64}$/
const PORT_LABELS = 3

/** compose가 붙인 이름(스택-서비스-번호, v1은 _)의 번호. 이름을 정해 준 것은 하나뿐이라 1 */
function replica({ name, compose }: Container): string {
  const found = /^(.*)[-_](\d+)$/.exec(name)
  return found && (found[1] === `${compose!.project}-${compose!.service}` || found[1] === `${compose!.project}_${compose!.service}`) ? found[2]! : '1'
}

const keyOf = (c: Container): string => (c.compose && !c.compose.oneoff ? `c${JSON.stringify([c.compose.project, c.compose.service, replica(c)])}` : `n${c.name}`)

/** 포트를 쥐고 있는 상태. 멈춘 것은 열려 있지 않다 */
const holds = (state: Container['state']): boolean => state === 'running' || state === 'restarting' || state === 'paused'

/** 모든 주소나 바깥 주소로 연 포트의 글 */
export function outsidePorts(c: Pick<Container, 'ports' | 'state'>): string[] {
  if (!holds(c.state)) return []
  return portItems(c.ports)
    .filter((one) => one.reach === 'public')
    .map((one) => one.text)
}

export const portsLabel = (ports: readonly string[]): string => `${ports.slice(0, PORT_LABELS).join(', ')}${ports.length > PORT_LABELS ? ` +${ports.length - PORT_LABELS}` : ''}`

interface Volume {
  key: string
  label: string
  title: string
}

function volumesOf(c: Container): Volume[] {
  const found = new Map<string, Volume>()
  for (const mount of c.mounts) {
    if (mount.type === 'volume') {
      const name = mount.name ?? mount.source
      found.set(`vol:${name}`, { key: `vol:${name}`, label: ANONYMOUS.test(name) ? '이름 없는 볼륨' : revealed(name), title: revealed(name) })
    } else if (mount.type === 'bind') {
      const last = mount.source.replace(/\/+$/, '').split('/').at(-1) || '/'
      found.set(`dir:${mount.source}`, { key: `dir:${mount.source}`, label: revealed(last), title: revealed(mount.source) })
    }
  }
  return [...found.values()]
}

export function graphOf(containers: readonly Container[], { volumes = false }: { volumes?: boolean } = {}): Graph {
  const cards = new Map<string, BoardCard>()
  const byKey = new Map<string, Container>()
  const areas: BoardArea[] = stacksOf(containers).map((stack) => {
    const key = stack.project === undefined ? 'alone' : `p:${stack.project}`
    const keys = stack.containers.map((c) => {
      let card = keyOf(c)
      // 라벨이 같게 적힌 것이 있어도 마디는 따로
      if (cards.has(card)) card = `n${c.name}`
      if (cards.has(card)) card = `i${c.id}`
      cards.set(card, { key: card, id: c.id, area: key })
      byKey.set(card, c)
      return card
    })
    return { key, ...(stack.project !== undefined && { project: stack.project }), title: stack.title, cards: keys }
  })

  const edges = new Map<string, BoardEdge>()
  const link = (from: string, to: string, kind: BoardEdge['kind'], label?: string): void => {
    const id = JSON.stringify([kind, from, to])
    edges.set(id, { id, from, to, kind, ...(label !== undefined && { label }) })
  }

  /** 스택의 서비스 → 마디. 한 번 실행한 것은 depends_on의 끝이 아니다 */
  const services = new Map<string, string[]>()
  for (const [key, c] of byKey) {
    if (!c.compose || c.compose.oneoff) continue
    const service = JSON.stringify([c.compose.project, c.compose.service])
    services.set(service, [...(services.get(service) ?? []), key])
  }
  /** 네트워크 → 붙은 마디 */
  const networks = new Map<string, string[]>()
  const mounted = new Map<string, { volume: Volume; cards: string[] }>()
  let external = false
  for (const [key, c] of byKey) {
    for (const { service } of c.compose?.dependsOn ?? []) {
      for (const to of services.get(JSON.stringify([c.compose!.project, service])) ?? []) if (to !== key) link(key, to, 'depends')
    }
    const ports = outsidePorts(c)
    if (ports.length > 0) {
      external = true
      link(EXTERNAL, key, 'port', portsLabel(ports))
    }
    if (!c.hostNetwork) for (const name of new Set(c.networks)) if (!PLAIN_NETWORKS.has(name)) networks.set(name, [...(networks.get(name) ?? []), key])
    if (volumes) {
      for (const volume of volumesOf(c)) {
        const one = mounted.get(volume.key) ?? { volume, cards: [] }
        one.cards.push(key)
        mounted.set(volume.key, one)
      }
    }
  }

  const hubs: BoardHub[] = external ? [{ key: EXTERNAL, kind: 'external', label: '외부' }] : []
  for (const [name, members] of [...networks].sort(([a], [b]) => compareNames(a, b))) {
    // 한 영역 안의 것은 그리지 않는다
    if (new Set(members.map((key) => cards.get(key)!.area)).size < 2) continue
    hubs.push({ key: `net:${name}`, kind: 'network', label: revealed(name) })
    for (const key of members) link(`net:${name}`, key, 'network')
  }
  for (const [key, { volume, cards: members }] of [...mounted].sort(([a], [b]) => compareNames(a, b))) {
    hubs.push({ key, kind: 'volume', label: volume.label, title: volume.title })
    for (const card of members) link(card, key, 'volume')
  }
  return { areas, cards, hubs, edges: [...edges.values()].sort((a, b) => compareNames(a.id, b.id)) }
}

/** 그림이 달라지는 것만 이은 글. 같으면 다시 계산하지 않는다(사용량, 상태는 들지 않는다) */
export function shapeOf(containers: readonly Container[]): string {
  return JSON.stringify(
    containers
      .map((c) => [c.id, c.name, c.compose?.project, c.compose?.service, c.compose?.oneoff, c.compose?.dependsOn.map((one) => one.service), c.hostNetwork, c.networks, outsidePorts(c), c.mounts.map((m) => [m.type, m.name, m.source])] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  )
}

/** 고른 것과 함께 진하게 보일 마디와 선. 네트워크와 볼륨은 지나서 그 너머까지 */
export function connected(graph: Graph, key: string): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set([key])
  const edges = new Set<string>()
  const through = new Set(graph.hubs.filter((hub) => hub.kind !== 'external').map((hub) => hub.key))
  const passed: string[] = []
  const take = (from: string, each: (other: string) => void): void => {
    for (const edge of graph.edges) {
      if (edge.from !== from && edge.to !== from) continue
      const other = edge.from === from ? edge.to : edge.from
      edges.add(edge.id)
      nodes.add(other)
      each(other)
    }
  }
  take(key, (other) => through.has(other) && passed.push(other))
  for (const hub of passed) take(hub, () => {})
  return { nodes, edges }
}

/** 낱말 뒤의 로·으로. ㄹ 받침과 l은 로. 숫자는 읽는 소리로 */
export function towardMark(word: string): '로' | '으로' {
  const last = [...word.replace(/[^0-9A-Za-z가-힣]/g, '')].pop() ?? ''
  const code = last.charCodeAt(0) - 0xac00
  if (code >= 0 && code <= 11171) return code % 28 === 0 || code % 28 === 8 ? '로' : '으로'
  return /[036mnMN]/.test(last) ? '으로' : '로'
}

/** 선에 올렸을 때의 말. from과 to는 양 끝의 이름. 볼륨 선에는 없다 */
export function edgeWords({ kind, label }: BoardEdge, from: string, to: string): string | undefined {
  if (kind === 'depends') return `${from}${topicMark(from)} ${to}${topicMark(to) === '은' ? '이' : '가'} 먼저 떠야 해요 (depends_on)`
  if (kind === 'port') return `밖에서 ${label}${towardMark(label!)} 들어와요`
  return kind === 'network' ? `${from} 네트워크를 같이 써요` : undefined
}
