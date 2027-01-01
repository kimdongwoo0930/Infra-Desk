// design/screens의 Mon*, Add*, Set* 화면과 같은 값
import type { ContainersView } from '../../../shared/models/containers'
import type {
  ConnectionAttempt,
  MetricPoint,
  Server,
  ServerGroup,
  ServerSnapshot,
  ServerStatus,
  SshKey
} from '../../../shared/models'
import { DAY, HISTORY_POINTS, MINUTE } from './timing'

const GB = 1024 ** 3
const MB = 1024 ** 2

export interface Detail {
  snapshot: ServerSnapshot | null
  base: ServerSnapshot | null // 값이 흔들리는 기준
  history: MetricPoint[]
  attempts: ConnectionAttempt[]
  /** 연달아 실패한 수. 다시 확인 간격을 정한다 */
  failures: number
}

export const DEFAULT_GROUP_ID = 'home'

/** ~/.ssh/known_hosts에 이미 있다고 치는 주소 (oci-a1, oci-a2) */
export const KNOWN_HOSTS = ['129.154.52.10', '129.154.60.211']

export function seedGroups(): ServerGroup[] {
  return [
    { id: DEFAULT_GROUP_ID, name: '집', order: 0, isDefault: true, collapsed: false },
    { id: 'oci', name: 'OCI', order: 1, isDefault: false, collapsed: false }
  ]
}

export function seedKeys(): SshKey[] {
  return [
    { id: 'oci-default', name: 'oci-default', path: '~/.ssh/oci_ed25519', type: 'ED25519', fingerprint: 'SHA256:Vd3kP8mZ…a1Qe', passphrase: 'none' },
    { id: 'oci-db', name: 'oci-db', path: '~/.ssh/oci-db.key', type: 'RSA 4096', fingerprint: 'SHA256:9fQ2…kX0w', passphrase: 'session' },
    { id: 'id_ed25519', name: 'id_ed25519', path: '~/.ssh/id_ed25519', type: 'ED25519', fingerprint: 'SHA256:r7Ls0YbN…m4Ct', passphrase: 'keychain' }
  ]
}

const trusted = (month: number, day: number): NonNullable<Server['hostKey']> => ({
  type: 'ED25519',
  fingerprint: 'SHA256:Hn5cT2wQ…p9Lk',
  trustedAt: new Date(new Date().getFullYear(), month - 1, day).getTime()
})

export function seedServers(): Server[] {
  return [
    { id: 'mac-mini', name: 'mac-mini', groupId: DEFAULT_GROUP_ID, order: 0, host: '192.168.0.10', port: 22, user: 'dongwoo', auth: { kind: 'key', keyId: 'id_ed25519' }, source: 'ssh-config', viaTailscale: true, hostKey: trusted(10, 2) },
    { id: 'discord-bot', name: 'discord-bot', groupId: 'oci', order: 0, host: 'discord-bot', port: 22, user: 'ubuntu', auth: { kind: 'key', keyId: 'oci-default' }, source: 'tailscale', viaTailscale: true, hostKey: trusted(11, 12) },
    { id: 'api-gateway', name: 'api-gateway', groupId: 'oci', order: 1, host: '132.145.88.19', port: 22, user: 'ubuntu', auth: { kind: 'key', keyId: 'oci-db' }, source: 'manual', viaTailscale: false, hostKey: trusted(11, 3) },
    { id: 'batch-worker', name: 'batch-worker', groupId: 'oci', order: 2, host: '140.238.10.5', port: 22, user: 'ubuntu', auth: { kind: 'key', keyId: 'oci-default' }, source: 'manual', viaTailscale: false, hostKey: trusted(10, 30) }
  ]
}

/** 인증 실패 상태에서만 목록에 있는 서버 (MonAuthFail) */
export function seedAuthFailServer(): Server {
  return { id: 'oci-db', name: 'oci-db', groupId: 'oci', order: 3, host: '158.180.71.42', port: 22, user: 'ubuntu', auth: { kind: 'key', keyId: 'oci-db' }, source: 'manual', viaTailscale: false, hostKey: trusted(12, 20) }
}

interface Spec {
  os: string
  arch: string
  cores: number
  uptimeDays: number
  cpu: number
  memory: [used: number, total: number]
  disks: [mount: string, used: number, total: number][]
  rxMB: number
  ports: [port: number, process: string | null, docker: boolean, address: string][]
  containers?: [name: string, running: boolean, days: number][] | 'no-permission'
}

const specs: Record<string, Spec> = {
  'mac-mini': { os: 'macOS 15.5', arch: 'arm64', cores: 10, uptimeDays: 21, cpu: 8, memory: [9.1, 16], disks: [['/', 212, 460]], rxMB: 0.4, containers: [], ports: [[22, 'sshd', false, '0.0.0.0'], [88, 'kdc', false, '0.0.0.0'], [445, 'smbd', false, '0.0.0.0'], [548, 'afpd', false, '0.0.0.0'], [3000, 'node', false, '127.0.0.1'], [5000, 'ControlCenter', false, '0.0.0.0'], [5900, 'screensharingd', false, '0.0.0.0'], [8080, null, false, '0.0.0.0']] },
  'discord-bot': {
    os: 'Ubuntu 24.04', arch: 'aarch64', cores: 4, uptimeDays: 9, cpu: 14, memory: [10.8, 24],
    disks: [['/', 19.6, 46.6], ['/data', 141, 200]], rxMB: 2.6,
    ports: [[22, 'sshd', false, '0.0.0.0'], [80, 'nginx', true, '0.0.0.0'], [443, 'nginx', true, '0.0.0.0'], [6379, 'redis', true, '127.0.0.1']],
    containers: [['bot', true, 14], ['nginx', true, 9], ['redis', true, 14], ['watchtower', false, 3]]
  },
  'api-gateway': { os: 'Ubuntu 22.04', arch: 'x86_64', cores: 2, uptimeDays: 44, cpu: 11, memory: [1.9, 8], disks: [['/', 12.2, 46.6]], rxMB: 0.8, containers: 'no-permission', ports: [[22, 'sshd', false, '0.0.0.0'], [443, 'nginx', false, '0.0.0.0']] },
  'batch-worker': { os: 'Ubuntu 22.04', arch: 'x86_64', cores: 2, uptimeDays: 31, cpu: 71, memory: [5.9, 8], disks: [['/', 41, 46.6]], rxMB: 1.1, ports: [[22, 'sshd', false, '0.0.0.0'], [9100, 'node_exporter', false, '0.0.0.0']] },
  'oci-db': { os: 'Ubuntu 22.04', arch: 'x86_64', cores: 2, uptimeDays: 2, cpu: 12, memory: [1.2, 4], disks: [['/', 8.4, 46.6]], rxMB: 0.1, ports: [[22, 'sshd', false, '0.0.0.0'], [5432, 'postgres', false, '127.0.0.1']] }
}

/** 시안에 없는(새로 추가한) 서버의 값 */
const newServerSpec: Spec = { os: 'Ubuntu 22.04', arch: 'x86_64', cores: 2, uptimeDays: 2, cpu: 3, memory: [0.8, 4], disks: [['/', 8.4, 46.6]], rxMB: 0.1, ports: [[22, 'sshd', false, '0.0.0.0']] }

export function makeSnapshot(id: string, readAt: number): ServerSnapshot {
  const spec = specs[id] ?? newServerSpec
  return {
    readAt,
    facts: { os: spec.os, arch: spec.arch, cores: spec.cores, bootedAt: readAt - spec.uptimeDays * DAY },
    cpuPercent: spec.cpu,
    memory: { used: spec.memory[0] * GB, total: spec.memory[1] * GB },
    disks: spec.disks.map(([mount, used, total]) => ({ mount, used: used * GB, total: total * GB })),
    network: { rxPerSec: spec.rxMB * MB, txPerSec: spec.rxMB * 0.3 * MB },
    ports: spec.ports.map(([port, process, docker, address]) => ({ port, process, docker, addresses: [address] }))
  }
}

/** bornAt은 컨테이너들의 때를 세는 기준. 읽을 때마다 같아야 "○일째"가 흐른다 */
export function makeContainers(id: string, bornAt: number, readAt: number): ContainersView {
  const { containers } = specs[id] ?? newServerSpec
  if (containers === 'no-permission') return { problem: { state: 'denied', sudo: 'none' } }
  if (!containers) return { problem: { state: 'none', searched: [] } }
  return {
    readAt,
    containers: containers.map(([name, running, days], index) => ({
      id: index.toString(16).padStart(64, '0'),
      name,
      image: name,
      state: running ? 'running' : 'exited',
      exitCode: 0,
      oomKilled: false,
      createdAt: bornAt - days * DAY,
      ...(running ? { startedAt: bornAt - days * DAY } : { finishedAt: bornAt - days * DAY }),
      restarts: 0,
      restartPolicy: 'unless-stopped',
      hostNetwork: false,
      networks: ['bridge'],
      ports: []
    }))
  }
}

export function toPoint(s: ServerSnapshot, at: number, intervalMin: number): MetricPoint {
  return {
    at,
    cpu: s.cpuPercent,
    memory: s.memory && (s.memory.used / s.memory.total) * 100,
    disk: s.disks?.[0] ? (s.disks[0].used / s.disks[0].total) * 100 : 0,
    rx: s.network?.rxPerSec,
    tx: s.network?.txPerSec,
    intervalMin
  }
}

export function makeDetail(id: string, readAt: number, withHistory = true): Detail {
  const snapshot = makeSnapshot(id, readAt)
  const count = withHistory ? HISTORY_POINTS : 1
  const history = Array.from({ length: count }, (_, i) => {
    const point = toPoint(snapshot, readAt - (count - 1 - i) * MINUTE, 1)
    const wave = i === count - 1 ? 1 : 1 + Math.sin(i / 3) * 0.12
    return { ...point, cpu: point.cpu! * wave, rx: point.rx! * wave, tx: point.tx! * wave }
  })
  return { snapshot, base: snapshot, history, attempts: [], failures: 0 }
}

/** 응답 없음의 이유. main이 주는 글과 같은 모양 */
export const DOWN = {
  detail: '22번 포트에 연결할 수 없어요 · 10초 동안 응답이 없었어요',
  hints: ['OCI라면 보안 목록(Security List)에서 22번 포트가 열려 있는지', '서버가 켜져 있고 주소가 바뀌지 않았는지']
}

export function unreachable(now: number): {
  status: ServerStatus
  readAt: number
  attempts: ConnectionAttempt[]
  failures: number
} {
  const readAt = now - 9 * MINUTE
  const fail = (minutes: number, next: number): ConnectionAttempt => ({
    at: readAt + minutes * MINUTE,
    since: readAt + minutes * MINUTE,
    count: 1,
    ok: false,
    text: `포트 연결 시간 초과 · 다음은 ${next}분 뒤`
  })
  return {
    status: { kind: 'unreachable', since: readAt + MINUTE, reason: 'timeout', nextCheckAt: now + 3 * MINUTE, ...DOWN },
    readAt,
    // 최신이 앞
    attempts: [fail(9, 5), fail(4, 5), fail(2, 2), fail(1, 1), { at: readAt, since: readAt, count: 1, ok: true, text: '정상 응답 · 38ms' }],
    failures: 4
  }
}

/** 바뀐 키로 막힌 상태의 모습. 나머지 이유는 개발 메뉴에서 본다 */
export const KEY_BLOCKS = {
  'changed-app': { detail: '전에 신뢰한 키와 달라서 연결을 막았어요' },
  revoked: { detail: 'known_hosts에서 취소한(@revoked) 키라서 연결을 막았어요', todo: ['서버의 호스트 키를 새로 만들거나, 잘못 취소했으면 ~/.ssh/known_hosts의 @revoked 줄을 지워 주세요'] },
  'stored-broken': { detail: '저장된 지문의 형식이 잘못돼서 연결을 막았어요', todo: ['이 서버를 목록에서 삭제한 뒤 다시 추가해 주세요'] },
  'changed-while-trusting': {
    detail: '신뢰하는 사이에 서버의 지문이 달라져서 연결을 막았어요',
    todo: ['누군가 연결을 가로채는 것일 수 있어요. 처음부터 다시 확인해 주세요']
  }
}
