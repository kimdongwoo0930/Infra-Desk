// inspect의 한 줄(JSON)을 컨테이너 하나로. 이름·이미지·라벨은 컨테이너를 만든 사람이 정하는 것이라
// 글자를 거르고 길이와 수를 자른다. 깨진 줄은 그 컨테이너만 빠진다
import type { ComposeInfo, Container, ContainerMount, ContainerPort, ContainerState } from '../../../shared/models/containers'
import { printable } from '../../../shared/rules/text'
import { containerItemsMax, containerLabelMaxChars, containerMountPathMaxChars, containerMountsMax, containerNameMaxChars, containerPortsMax, containersMax } from '../../config/containers'
import type { Listed } from '../tool'
import { body } from './answer'

const STATES: readonly ContainerState[] = ['created', 'running', 'paused', 'restarting', 'removing', 'exited', 'dead']
const POLICIES: readonly string[] = ['no', 'always', 'unless-stopped', 'on-failure']

type Fields = Record<string, unknown>
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

/** 거른 글. 자른 것이 있으면 cut을 부른다 */
function clean(value: unknown, cut: () => void, max = containerNameMaxChars): string {
  if (typeof value !== 'string') return ''
  const letters = [...printable(value.slice(0, (max + 1) * 2))]
  if (letters.length <= max) return letters.join('')
  cut()
  return letters.slice(0, max).join('')
}

function some<T>(all: T[], max: number, cut: () => void): T[] {
  if (all.length > max) cut()
  return all.slice(0, max)
}

const whole = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) ? value : 0)

/** "2026-01-02T03:04:05.123456789Z". docker가 없는 때로 적는 0001년은 없다 */
function time(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?(Z|[+-]\d\d:\d\d)$/.test(value)) return undefined
  const at = Date.parse(value)
  return Number.isFinite(at) && at > 0 ? at : undefined
}

const portNumber = (text: unknown): number | undefined => {
  if (typeof text !== 'string' || !/^\d{1,5}$/.test(text)) return undefined
  const port = Number(text)
  return port > 0 && port <= 65_535 ? port : undefined
}

/** {"80/tcp": null | [{"HostIp": "0.0.0.0", "HostPort": "8080"}]}. 안쪽과 바깥 번호가 같이 이어지면 한 줄로 */
function portsOf(value: unknown, cut: () => void): ContainerPort[] {
  if (!isRecord(value)) return []
  const all: ContainerPort[] = []
  for (const [key, bindings] of Object.entries(value)) {
    const match = /^(\d{1,5})\/(tcp|udp|sctp)$/.exec(key)
    const container = portNumber(match?.[1])
    if (!match || container === undefined) continue
    const proto = match[2] as ContainerPort['proto']
    const published = (Array.isArray(bindings) ? bindings.slice(0, containerItemsMax) : []).flatMap((binding) => {
      if (!isRecord(binding)) return []
      const port = portNumber(binding['HostPort'])
      const ip = binding['HostIp']
      return port === undefined || typeof ip !== 'string' || !/^[0-9A-Za-z.:%_-]{0,64}$/.test(ip) ? [] : [{ ip, port }]
    })
    if (published.length === 0) all.push({ container, proto })
    for (const host of published) all.push({ container, proto, host })
  }
  const order = (p: ContainerPort): string => `${p.proto} ${p.host ? `1 ${p.host.ip}` : '0'}`
  // 글자 번호의 차례라 IPv4가 IPv6(::)보다 앞선다
  all.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0) || a.container - b.container || (a.host?.port ?? 0) - (b.host?.port ?? 0))
  const joined: ContainerPort[] = []
  for (const next of all) {
    const last = joined.at(-1)
    const length = last && (last.containerTo ?? last.container) - last.container + 1
    if (last && order(last) === order(next) && next.container === last.container + length! && (!next.host || next.host.port === last.host!.port + length!)) last.containerTo = next.container
    else joined.push(next)
  }
  joined.sort((a, b) => a.container - b.container)
  return some(joined, containerPortsMax, cut)
}

function mountsOf(value: unknown): ContainerMount[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, containerMountsMax).flatMap((one): ContainerMount[] => {
    if (!isRecord(one)) return []
    const found = { inexact: false }
    /** 거른 글자가 있어도 서버의 경로와 다르다 */
    const read = (key: string, max: number): string => {
      const got = clean(one[key], () => (found.inexact = true), max)
      if (typeof one[key] === 'string' && got !== one[key]) found.inexact = true
      return got
    }
    const type = (['bind', 'volume', 'tmpfs'] as const).find((known) => known === one['t']) ?? 'other'
    const source = read('s', containerMountPathMaxChars)
    const target = read('d', containerMountPathMaxChars)
    const name = clean(one['n'], () => {})
    if (!target) return []
    return [{ type, source, target, rw: one['w'] === true, ...(name && { name }), ...(found.inexact && { inexact: true as const }) }]
  }).sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0))
}

function composeOf(fields: Fields, cut: () => void): ComposeInfo | undefined {
  const label = (key: string, max = containerNameMaxChars): string => clean(fields[key], cut, max)
  const project = label('project')
  const service = label('service')
  if (!project || !service) return undefined
  const parts = (key: string): string[] => label(key, containerLabelMaxChars).split(',').filter(Boolean)
  const workingDir = label('dir', containerLabelMaxChars)
  const configHash = label('hash')
  const version = label('version')
  const envFiles = some(parts('env'), containerItemsMax, cut)
  return {
    project,
    service,
    ...(workingDir && { workingDir }),
    configFiles: some(parts('files'), containerItemsMax, cut),
    // 거르거나 자른 경로는 서버의 것과 다르다
    ...(typeof fields['files'] === 'string' && (label('files', containerLabelMaxChars) !== fields['files'] || parts('files').length > containerItemsMax) && { inexact: true as const }),
    ...(envFiles.length > 0 && { envFiles }),
    ...(typeof fields['env'] === 'string' && (label('env', containerLabelMaxChars) !== fields['env'] || parts('env').length > containerItemsMax) && { envInexact: true as const }),
    // "redis:service_started:false"
    dependsOn: some(parts('depends'), containerItemsMax, cut).flatMap((one) => {
      const [on = '', condition = ''] = one.split(':')
      return on ? [{ service: on, condition }] : []
    }),
    oneoff: label('oneoff') === 'True',
    ...(/^[0-9a-f]{64}$/.test(configHash) && { configHash }),
    ...(version && { version })
  }
}

function containerOf(line: string): Container | undefined {
  let fields: unknown
  try {
    fields = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!isRecord(fields)) return undefined
  const id = fields['id']
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) return undefined
  let long = false
  const cut = (): void => void (long = true)
  const state = STATES.find((known) => known === fields['state']) ?? 'unknown'
  const health = (['starting', 'healthy', 'unhealthy'] as const).find((known) => known === fields['health'])
  const policy = clean(fields['policy'], cut)
  const createdAt = time(fields['created'])
  const startedAt = time(fields['started'])
  const finishedAt = time(fields['finished'])
  const networks = Array.isArray(fields['networks']) ? fields['networks'] : []
  const compose = composeOf(fields, cut)
  const container: Container = {
    id,
    name: clean(fields['name'], cut).replace(/^\//, ''),
    image: clean(fields['image'], cut),
    ...(typeof fields['imageId'] === 'string' && /^sha256:[0-9a-f]{64}$/.test(fields['imageId']) && { imageId: fields['imageId'] }),
    state,
    ...(health && { health }),
    exitCode: whole(fields['exit']),
    oomKilled: fields['oom'] === true,
    ...(createdAt !== undefined && { createdAt }),
    ...(startedAt !== undefined && { startedAt }),
    ...(finishedAt !== undefined && { finishedAt }),
    restarts: Math.max(0, whole(fields['restarts'])),
    restartPolicy: POLICIES.includes(policy) ? policy : '',
    hostNetwork: fields['mode'] === 'host',
    networks: some(networks.map((name) => clean(name, cut)).filter(Boolean), containerItemsMax, cut),
    ports: portsOf(fields['ports'], cut),
    ...(fields['ports'] === 'many' && { manyPorts: true as const }),
    mounts: mountsOf(fields['mounts']),
    ...(fields['mounts'] === 'many' && { manyMounts: true as const }),
    ...(compose && { compose })
  }
  return long ? { ...container, cut: true } : container
}

export function readList(stdout: string): Listed | undefined {
  const lines = body(stdout)
  if (!lines) return undefined
  for (const problem of ['untrusted', 'slow', 'gone'] as const) if (lines.includes(problem)) return { count: 0, containers: [], problem }
  let count: number | undefined
  let exit = '0'
  const found = new Map<string, Container>()
  for (const line of lines) {
    if (line.startsWith('ids ')) count = Number(line.slice(4))
    else if (line.startsWith('rc ')) exit = line.slice(3)
    else if (line.startsWith('c ') && found.size < containersMax) {
      const container = containerOf(line.slice(2))
      if (container) found.set(container.id, container)
    }
  }
  if (count === undefined || !Number.isSafeInteger(count) || count < 0) return { count: 0, containers: [], problem: 'failed' }
  // 하나도 못 읽고 실패한 것은 "컨테이너 없음"이 아니다
  if (count > 0 && found.size === 0 && exit !== '0') return { count, containers: [], problem: 'failed' }
  return { count, containers: [...found.values()] }
}
