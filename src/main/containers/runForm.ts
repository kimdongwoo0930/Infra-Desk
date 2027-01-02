// 칸을 처음 채운다: 지운 기록이나 이미지에서. 순수한 함수만. 환경변수는 이름만 있고 값은 어디에도 없다
import { runEnvMax, runMountsMax, runPortsMax } from '../../shared/config/limits'
import type { Container, RestartChoice, RunDraft, RunMount, RunPort } from '../../shared/models/containers'
import { ENV_NAME, RESTARTS } from '../../shared/rules/runSpec'
import type { RemovedContainer } from '../store/removedContainers'
import { MISSING_WORDS } from './docker/revival'
import type { ImageInfo } from './tool'

export type Filled = Omit<RunDraft, 'at' | 'check'>

const NETWORK = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/
const NONE = { env: [], missing: [], networks: [], restart: 'no' as const, command: '' }

function portsOf({ bindings, ports }: RemovedContainer): RunPort[] {
  const found = new Map<string, RunPort>()
  const add = (host: number | string | undefined, container: number, proto: string, ip: string): void => {
    if ((proto !== 'tcp' && proto !== 'udp') || !Number.isSafeInteger(container) || found.size >= runPortsMax) return
    // docker가 0.0.0.0과 ::를 따로 적은 것은 '모든 주소' 하나
    const at = ip === '0.0.0.0' || ip === '::' ? '' : ip
    const one: RunPort = { host: host === undefined ? '' : String(host), container: String(container), proto, ip: at }
    found.set(`${one.ip} ${one.host} ${one.container} ${proto}`, one)
  }
  const published = ports.filter((port) => port.host)
  if (bindings?.length) {
    // 번호를 docker가 고른 것(-p 80)은 목록에서 본 번호로
    for (const one of bindings) add(one.host || published.find((p) => p.container === one.container && p.proto === one.proto)?.host?.port, one.container, one.proto, one.ip)
  } else
    for (const port of published) {
      for (let i = 0; i <= (port.containerTo ?? port.container) - port.container && i < runPortsMax; i++) add(port.host!.port + i, port.container + i, port.proto, port.host!.ip)
    }
  return [...found.values()]
}

export function fromRemoved(record: RemovedContainer): Filled {
  const mounts: RunMount[] = []
  let partial = record.partial === true
  for (const one of record.mounts.slice(0, runMountsMax)) {
    if (one.inexact || (one.type !== 'volume' && one.type !== 'bind')) {
      partial ||= one.type !== 'tmpfs'
      continue
    }
    mounts.push({ source: one.type === 'volume' ? (one.name ?? one.source) : one.source, target: one.target, readonly: !one.rw })
  }
  const networks = record.networks.filter((name) => NETWORK.test(name))
  const missing = Array.isArray(record.missing) ? MISSING_WORDS.filter((word) => record.missing!.includes(word)) : []
  if (record.mounts.some((one) => one.type === 'tmpfs') && !missing.includes('tmpfs')) missing.push('tmpfs')
  const known = Array.isArray(record.env)
  // 멈춘 컨테이너는 목록의 포트가 비어 있다. -p를 읽지 못했으면 열었는지도 모른다
  const blind = !known && record.bindings === undefined && !record.ports.some((port) => port.host)
  partial ||= !known
  return {
    name: record.name,
    image: record.image,
    ports: portsOf(record),
    mounts,
    env: known ? record.env!.filter((name) => typeof name === 'string' && ENV_NAME.test(name)).slice(0, runEnvMax) : [],
    networks: networks.length === 1 && networks[0] === 'bridge' ? [] : networks,
    restart: RESTARTS.includes(record.restartPolicy as RestartChoice) ? (record.restartPolicy as RestartChoice) : 'no',
    command: '',
    missing,
    ...(record.command === true && { hadCommand: true }),
    ...(!known && { envUnknown: true }),
    ...(blind && { portsUnknown: true }),
    ...(partial && { partial: true })
  }
}

/** 이미지의 이름에서 컨테이너 이름을 짓는다: 'louislam/uptime-kuma:1' → 'uptime-kuma'. 같은 이름이 있으면 -2, -3 */
export function nameFor(image: string, containers: readonly Container[]): string {
  const base = (image.split('@')[0]!.split('/').pop()!.split(':')[0]!.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^[_.-]+/, '') || 'app').padEnd(2, '1')
  const taken = new Set(containers.map((c) => c.name))
  let name = base
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`
  return name
}

/** 여는 포트는 같은 번호로 이 서버에만, 볼륨 자리는 빈 칸으로 */
export function fromImage(name: string, image: ImageInfo, containers: readonly Container[]): Filled {
  return {
    ...NONE,
    name: nameFor(name, containers),
    image: name,
    ports: image.ports.slice(0, runPortsMax).map(({ container, proto }) => ({ host: String(container), container: String(container), proto, ip: '127.0.0.1' })),
    mounts: image.volumes.slice(0, runMountsMax).map((target) => ({ source: '', target, readonly: false }))
  }
}
