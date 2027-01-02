// 컨테이너의 예시. 보통은 discord-bot에 초안과 같은 열 개, 개발 메뉴의 "컨테이너 경우"에는 경우마다 서버 하나씩
import type { ChangeResult, ContainerChange, Container, ContainersView, ContainerUsage, EnvRow, LogLine } from '../../../shared/models/containers'
import { DAY, HOUR, MINUTE } from './timing'

const MB = 1024 ** 2

export const containerId = (n: number): string => n.toString(16).padStart(64, '0')

type Port = Container['ports'][number]
const published = (container: number, host = container, ip = '0.0.0.0', proto: Port['proto'] = 'tcp'): Port => ({ container, proto, host: { ip, port: host } })
const inner = (container: number): Port => ({ container, proto: 'tcp' })

const bind = (source: string, target: string, rw = true): Container['mounts'][number] => ({ type: 'bind', source, target, rw })

interface Spec {
  name: string
  image?: string
  project?: string
  days?: number
  over?: Partial<Container>
  cpu?: number
  mb?: number
}

const STACK_FILES: Record<string, string> = { app: '/home/ubuntu/app/docker-compose.yml', monitoring: '/home/ubuntu/monitoring/compose.yaml', blog: '/home/ubuntu/blog/compose.yaml', shop: '/home/ubuntu/shop/docker-compose.yml' }

function build(specs: Spec[], bornAt: number, readAt: number, more: Partial<ContainersView> = {}): ContainersView {
  const usage: Record<string, ContainerUsage> = {}
  const containers = specs.map(({ name, image = name, project, days = 9, over, cpu, mb }, index): Container => {
    const id = containerId(index + 1)
    const running = (over?.state ?? 'running') === 'running'
    if (running && cpu !== undefined) usage[id] = { id, cpuPercent: cpu, memoryBytes: (mb ?? 24) * MB }
    return {
      id,
      name,
      image,
      state: 'running',
      exitCode: 0,
      oomKilled: false,
      createdAt: bornAt - days * DAY,
      ...(running ? { startedAt: bornAt - days * DAY } : { finishedAt: bornAt - days * DAY }),
      restarts: 0,
      restartPolicy: 'unless-stopped',
      hostNetwork: false,
      networks: [project ? `${project}_default` : 'bridge'],
      ports: [],
      mounts: [],
      ...(project && { compose: { project, service: name, configFiles: [STACK_FILES[project] ?? `/home/ubuntu/${project}/compose.yaml`], dependsOn: [], oneoff: false } }),
      ...over
    }
  })
  return { containers, readAt, usage, usageAt: readAt, root: false, ...more }
}

const dependsOn = (name: string, project: string, ...services: string[]): Container['compose'] => ({
  project,
  service: name,
  configFiles: [STACK_FILES[project]!],
  dependsOn: services.map((service) => ({ service, condition: 'service_started' })),
  oneoff: false
})

const SHOWCASE: Spec[] = [
  { name: 'nginx', image: 'nginx:1.27-alpine', project: 'app', cpu: 0.4, mb: 38, over: { ports: [published(80), published(443), published(80, 80, '::')], compose: dependsOn('nginx', 'app', 'api'), mounts: [bind('/home/ubuntu/app/docker-compose.yml', '/etc/app/compose.yml', false), bind('/home/ubuntu/app/logs', '/var/log/nginx')] } },
  { name: 'api', image: 'app-api:latest', project: 'app', cpu: 12.8, mb: 212, over: { health: 'unhealthy', ports: [inner(8080)], compose: dependsOn('api', 'app', 'postgres', 'redis') } },
  { name: 'worker', image: 'app-worker:latest', project: 'app', cpu: 3.1, mb: 148 },
  { name: 'postgres', image: 'postgres:16', project: 'app', days: 14, cpu: 1.9, mb: 96, over: { health: 'healthy', ports: [inner(5432)], mounts: [{ type: 'volume', name: 'app_pgdata', source: '/var/lib/docker/volumes/app_pgdata/_data', target: '/var/lib/postgresql/data', rw: true }, { type: 'tmpfs', source: '', target: '/run/postgresql', rw: true }] } },
  { name: 'redis', image: 'redis:7-alpine', project: 'app', days: 14, cpu: 1.1, mb: 24, over: { ports: [published(6379, 6379, '127.0.0.1')] } },
  { name: 'grafana', image: 'grafana/grafana:11.2', project: 'monitoring', days: 30, cpu: 0.8, mb: 120, over: { ports: [published(3000)] } },
  { name: 'prometheus', image: 'prom/prometheus:v2', project: 'monitoring', days: 30, cpu: 2.2, mb: 310, over: { ports: [inner(9090)] } },
  { name: 'exporter', image: 'prom/node-exporter', project: 'monitoring', days: 30, cpu: 0.1, mb: 14, over: { hostNetwork: true, networks: [] } },
  { name: 'uptime-kuma', image: 'louislam/uptime-kuma:1', days: 5, cpu: 0.9, mb: 96, over: { ports: [published(3001)] } },
  { name: 'watchtower', image: 'containrrr/watchtower', days: 3, over: { state: 'exited', exitCode: 1, restartPolicy: 'no' } }
]

/** [다시 켜기]: 일부만 도는 스택과 모두 도는 스택 */
const REVIVE: Spec[] = [
  { name: 'blog-web-1', image: 'nginx:1.27-alpine', project: 'blog', cpu: 0.2 },
  { name: 'blog-db-1', image: 'postgres:16', project: 'blog', over: { state: 'exited', exitCode: 0 } },
  { name: 'shop-web-1', image: 'shop-web:latest', project: 'shop', cpu: 1.4 },
  { name: 'shop-db-1', image: 'postgres:16', project: 'shop', cpu: 0.6 }
]

/** 상태마다 하나씩 */
const STATES: Spec[] = [
  { name: 'starting', over: { health: 'starting' }, cpu: 1 },
  { name: 'restarting', over: { state: 'restarting', restarts: 14 } },
  { name: 'oom', days: 0.125, over: { state: 'exited', exitCode: 137, oomKilled: true } },
  { name: 'stopped', days: 3, over: { state: 'exited', exitCode: 143 } },
  { name: 'created', over: { state: 'created', startedAt: undefined, finishedAt: undefined } },
  { name: 'paused', over: { state: 'paused' } },
  { name: 'dead', over: { state: 'dead' } },
  { name: 'unknown', over: { state: 'unknown' } }
]

const many = (count: number): Spec[] =>
  Array.from({ length: count }, (_, i): Spec => ({ name: `job-${i + 1}`, image: 'busybox', project: `batch${(i % 4) + 1}`, cpu: 0.1, mb: 8 }))

const LONG = 'very-long-container-name-that-keeps-going-until-nothing-else-fits-on-the-line'
const LONG_SPECS: Spec[] = [
  {
    name: `${LONG}-1`,
    image: `registry.example.com/team/another/level/${LONG}:2026.12.31-abcdef0123456789`,
    project: `${LONG}-project`,
    cpu: 100,
    mb: 64000,
    over: { ports: [published(80), published(443), published(8000), published(9000), published(53, 53, '127.0.0.1', 'udp'), inner(5432)] }
  },
  { name: `${LONG}-2`, project: `${LONG}-project`, over: { manyPorts: true } },
  { name: `${LONG}-run`, project: `${LONG}-project`, over: { state: 'exited', exitCode: 2, compose: { project: `${LONG}-project`, service: 'run', configFiles: [`/home/ubuntu/${LONG}/${LONG}.yml`, `/home/ubuntu/${LONG}/override.yml`], dependsOn: [], oneoff: true } } }
]

const vol = (name: string, target = '/data'): Container['mounts'][number] => ({ type: 'volume', name, source: `/var/lib/docker/volumes/${name}/_data`, target, rw: true })
const needs = (service: string, project: string, ...services: string[]): Container['compose'] => ({ project, service, configFiles: [`/home/ubuntu/${project}/compose.yaml`], dependsOn: services.map((one) => ({ service: one, condition: 'service_started' })), oneoff: false })

/** [판]: 스택 여섯에 열한 개, 두 스택이 같이 쓰는 네트워크 하나 */
const BOARD: Spec[] = [
  { name: 'proxy', image: 'caddy:2', cpu: 0.3, mb: 12, over: { ports: [published(80), published(443)], mounts: [bind('/home/ubuntu/proxy/Caddyfile', '/etc/caddy/Caddyfile', false)] } },
  { name: 'front', image: 'storefront:latest', project: 'store', cpu: 0.6, mb: 60, over: { ports: [published(3000, 3000, '127.0.0.1')], compose: needs('front', 'store', 'api') } },
  { name: 'api', image: 'store-api:latest', project: 'store', cpu: 4.2, mb: 420, over: { ports: [published(8888, 8888, '127.0.0.1')], networks: ['store_default', 'shared-db'], compose: needs('api', 'store') } },
  { name: 'ledger', image: 'mysql:8', project: 'records', cpu: 0.4, mb: 380, over: { networks: ['records_default', 'shared-db'], ports: [inner(3306)], mounts: [vol('ledger-data', '/var/lib/mysql')] } },
  { name: 'ledger-cache', image: 'redis:7-alpine', project: 'records', cpu: 0.1, mb: 9, over: { networks: ['records_default', 'shared-db'], mounts: [vol('cache-data')] } },
  { name: 'notes-app', image: 'notes:latest', project: 'notes', cpu: 0.2, mb: 70, over: { ports: [published(18417, 18417, '127.0.0.1')], compose: needs('notes-app', 'notes', 'notes-db') } },
  { name: 'notes-db', image: 'postgres:16', project: 'notes', cpu: 0, mb: 33, over: { mounts: [vol('pg-data', '/var/lib/postgresql/data'), vol('f'.repeat(64), '/tmp/cache')] } },
  { name: 'draft', image: 'draft:latest', project: 'sandbox', over: { state: 'created', startedAt: undefined, finishedAt: undefined } },
  { name: 'metrics', image: 'prom/node-exporter', project: 'monitor', cpu: 0.1, mb: 14, over: { hostNetwork: true, networks: [] } },
  { name: 'dash', image: 'grafana/grafana:11.2', project: 'monitor', over: { state: 'exited', exitCode: 1, restartPolicy: 'no', ports: [published(3001)] } },
  { name: 'kuma', image: 'louislam/uptime-kuma:1', days: 3, over: { state: 'exited', exitCode: 0, mounts: [vol('kuma-data')] } }
]

/** [판]: 스택 열두 개에 예순 개. 하나는 depends_on이 돌고 돈다 */
const STACKS: Spec[] = Array.from({ length: 60 }, (_, i): Spec => {
  const project = `svc-${String((i % 12) + 1).padStart(2, '0')}`
  const at = Math.floor(i / 12)
  const name = `${project}-part${at + 1}`
  const cycle = project === 'svc-03'
  const on = cycle ? [`${project}-part${((at + 1) % 5) + 1}`] : at === 1 || at === 2 ? [`${project}-part1`] : []
  return { name, image: 'busybox', project, cpu: (i % 7) / 10, mb: 8 + i, over: { compose: needs(name, project, ...on), ...(i % 13 === 0 && { ports: [published(8000 + i)] }), ...(i % 9 === 0 && { networks: [`${project}_default`, 'backbone'] }), ...(i % 23 === 5 && { state: 'exited', exitCode: 1 }), ...(i % 11 === 3 && { mounts: [vol(`data-${i % 4}`)] }) } }
})

/** 재배포해서 번호가 바뀐 스택. "서버\nproject" */
const remade = new Set<string>()
export const mockRemade = (serverId: string, project: string): void => void remade.add(`${serverId}\n${project}`)

export interface ContainerCase {
  id: string
  /** 서버 이름 */
  name: string
  make: (bornAt: number, readAt: number, unlocked: boolean) => ContainersView
}

const denied = { state: 'denied', sudo: 'password' } as const

export const CONTAINER_CASES: readonly ContainerCase[] = [
  { id: 'ct-board', name: '판-이어진것', make: (born, at) => build(BOARD, born, at) },
  { id: 'ct-stacks', name: '판-스택12개', make: (born, at) => build(STACKS, born, at) },
  { id: 'ct-states', name: '상태-여러가지', make: (born, at) => build([...SHOWCASE.slice(0, 2), ...STATES], born, at) },
  { id: 'ct-revive', name: '다시-켜기', make: (born, at) => build(REVIVE, born, at) },
  { id: 'ct-zero', name: '컨테이너-0개', make: (born, at) => build([], born, at) },
  { id: 'ct-one', name: '컨테이너-1개', make: (born, at) => build(SHOWCASE.slice(8, 9), born, at) },
  { id: 'ct-many', name: '컨테이너-200개', make: (born, at) => build(many(200), born, at, { total: 230 }) },
  { id: 'ct-long', name: '긴-이름', make: (born, at) => build(LONG_SPECS, born, at) },
  { id: 'ct-loading', name: '처음-읽는-중', make: () => ({}) },
  { id: 'ct-none', name: 'docker-없음', make: () => ({ problem: { state: 'none', searched: ['PATH', '/usr/bin', '/usr/local/bin', '/snap/bin'] } }) },
  { id: 'ct-podman', name: 'podman', make: () => ({ problem: { state: 'podman' } }) },
  { id: 'ct-down', name: 'docker-꺼짐', make: () => ({ problem: { state: 'down' } }) },
  // 비밀번호를 넣으면 보인다
  { id: 'ct-password', name: '비밀번호-필요', make: (born, at, unlocked) => (unlocked ? build(SHOWCASE, born, at, { root: true }) : { problem: denied }) },
  { id: 'ct-denied', name: '권한-없음', make: () => ({ problem: { state: 'denied', sudo: 'none' } }) },
  { id: 'ct-remote', name: '다른-컴퓨터', make: () => ({ problem: { state: 'remote', over: 'ssh' } }) },
  { id: 'ct-failed', name: '읽기-실패', make: () => ({ problem: { state: 'failed', why: 'no-timeout' } }) },
  { id: 'ct-stale', name: '늦은-서버', make: (born, at) => build(SHOWCASE, born, at - 5 * MINUTE, { problem: { state: 'failed', why: 'timeout' } }) },
  { id: 'ct-expired', name: '비밀번호-다시', make: (born, at, unlocked) => build(SHOWCASE, born, unlocked ? at : at - HOUR, { root: true, ...(!unlocked && { problem: denied }) }) }
]

/** 예시에서 시작·정지한 것. 서버 → 컨테이너 → 바뀐 모양 */
const changed = new Map<string, Map<string, Partial<Container>>>()
const busy = new Map<string, Map<string, ContainerChange | 'remove'>>()
const gone = new Map<string, Set<string>>()

const created = new Map<string, Container[]>()
/** 띄웠는데 바로 꺼진 것 */
const quick = new Set<string>()

/** [띄우기]로 만든 것 */
export function mockCreated(serverId: string, { id, name, crashed }: { id: string; name: string; crashed: boolean }): void {
  const at = Date.now()
  const one: Container = { id, name, image: 'louislam/uptime-kuma:1', state: crashed ? 'exited' : 'running', exitCode: crashed ? 1 : 0, oomKilled: false, createdAt: at, ...(crashed ? { finishedAt: at } : { startedAt: at }), restarts: 0, restartPolicy: 'no', hostNetwork: false, networks: ['bridge'], ports: [], mounts: [] }
  created.set(serverId, [...(created.get(serverId) ?? []), one])
  if (crashed) quick.add(id)
}

export async function mockRemove(serverId: string, containerId: string, send: () => void, wait: () => Promise<unknown>): Promise<ChangeResult> {
  const doing = busy.get(serverId) ?? new Map<string, ContainerChange | 'remove'>()
  if (doing.has(containerId)) return { state: 'busy' }
  busy.set(serverId, doing.set(containerId, 'remove'))
  send()
  await wait()
  doing.delete(containerId)
  gone.set(serverId, (gone.get(serverId) ?? new Set()).add(containerId))
  send()
  return { state: 'done' }
}

/** 시작·정지를 흉내 낸다. watchtower의 시작은 포트가 겹쳐서 안 된다 */
export async function mockChange(serverId: string, containerId: string, change: ContainerChange, view: ContainersView, send: () => void, wait: () => Promise<unknown>): Promise<ChangeResult> {
  const doing = busy.get(serverId) ?? new Map<string, ContainerChange | 'remove'>()
  if (doing.has(containerId)) return { state: 'busy' }
  if (change !== 'stop') quick.delete(containerId)
  busy.set(serverId, doing.set(containerId, change))
  send()
  await wait()
  doing.delete(containerId)
  const failed = change === 'start' && view.containers?.find((c) => c.id === containerId)?.name === 'watchtower'
  if (!failed) {
    const mine = changed.get(serverId) ?? new Map<string, Partial<Container>>()
    const at = Date.now()
    changed.set(serverId, mine.set(containerId, change === 'stop' ? { state: 'exited', exitCode: 0, finishedAt: at, health: undefined } : { state: 'running', startedAt: at, health: undefined }))
  }
  send()
  return failed ? { state: 'failed', message: '80번 포트를 이미 쓰고 있어요' } : { state: 'done' }
}

/** 서버의 컨테이너. 예시의 경우가 아니면 서버 이름마다의 것 */
export function makeContainers(id: string, bornAt: number, readAt: number, unlocked: boolean): ContainersView {
  const base = read(id, bornAt, readAt, unlocked)
  const all = created.has(id) && base.containers ? { ...base, containers: [...base.containers, ...created.get(id)!] } : base
  const dropped = gone.get(id)
  const kept = dropped && all.containers ? { ...all, containers: all.containers.filter((c) => !dropped.has(c.id)) } : all
  const view = kept.containers ? { ...kept, containers: kept.containers.map((c) => (c.compose && remade.has(`${id}\n${c.compose.project}`) ? { ...c, id: `f${c.id.slice(1)}` } : c)) } : kept
  const mine = changed.get(id)
  const doing = busy.get(id)
  const replaceable = view.containers?.filter((c) => quick.has(c.id)).map((c) => c.id)
  return { ...view, ...(replaceable?.length && { replaceable }), ...(mine && view.containers && { containers: view.containers.map((c) => ({ ...c, ...mine.get(c.id) })) }), ...(doing?.size && { busy: Object.fromEntries(doing) }) }
}

function read(id: string, bornAt: number, readAt: number, unlocked: boolean): ContainersView {
  const special = CONTAINER_CASES.find((one) => one.id === id)
  if (special) return special.make(bornAt, readAt, unlocked)
  if (id === 'discord-bot' || id === 'batch-worker') return build(SHOWCASE, bornAt, readAt)
  if (id === 'mac-mini') return build([], bornAt, readAt)
  if (id === 'api-gateway') return { problem: { state: 'denied', sudo: 'none' } }
  return { problem: { state: 'none', searched: ['PATH', '/usr/bin'] } }
}

const stamp = (at: number, n = 0): string => new Date(at).toISOString().replace('Z', `${String(n % 1_000_000).padStart(6, '0')}Z`)

const SAMPLE = [
  'GET /api/health 200 4ms',
  'GET /api/channels 200 18ms',
  'WARN slow query: SELECT * FROM messages WHERE channel_id = $1 took 812ms',
  'ERROR connect ECONNREFUSED 172.18.0.4:6379',
  '    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)',
  'retrying in 5s (attempt 2 of 10)',
  'POST /api/messages 201 31ms',
  'INFO job finished: cleanup (removed 12 rows)',
  'FATAL worker exited unexpectedly, restarting'
]

/** 지난 로그. 이틀에 걸친다 */
export const mockLog = (count: number, now: number): LogLine[] =>
  Array.from({ length: count }, (_, i): LogLine => ({ at: stamp(now - (count - i) * (i < count / 3 ? 40_000 : 2_000) - (i < count / 3 ? DAY : 0), i), text: SAMPLE[i % SAMPLE.length]! }))

export const mockLine = (n: number, now: number): LogLine => ({ at: stamp(now, n), text: SAMPLE[n % SAMPLE.length]! })

export const MOCK_ENV: EnvRow[] = [
  { at: 0, name: 'NODE_ENV', source: 'compose', revealable: true },
  { at: 1, name: 'PORT', source: 'compose', revealable: true },
  { at: 2, name: 'PATH', source: 'image', revealable: true },
  { at: 3, name: 'NODE_VERSION', source: 'image', revealable: true },
  { at: 4, name: 'DATABASE_URL', source: 'compose', revealable: false, locked: true },
  { at: 5, name: 'REDIS_HOST', source: 'compose', revealable: true },
  { at: 6, name: 'JWT_SECRET', source: 'compose', revealable: false, locked: true },
  { at: 7, name: 'DISCORD_BOT_TOKEN', source: 'compose', revealable: false, locked: true },
  { at: 8, name: 'TZ', source: 'run', revealable: true }
]

const VALUES: Record<string, string> = {
  NODE_ENV: 'production',
  PORT: '8080',
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  NODE_VERSION: '22.11.0',
  REDIS_HOST: 'redis',
  TZ: 'Asia/Seoul'
}
/** 눈 단추는 줄의 차례로 묻는다 */
export const MOCK_ENV_VALUES: Record<number, string> = Object.fromEntries(MOCK_ENV.flatMap((row) => (VALUES[row.name] === undefined ? [] : [[row.at, VALUES[row.name]!]])))
