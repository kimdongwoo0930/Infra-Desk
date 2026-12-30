export interface ServerFacts {
  os: string
  arch: string
  cores: number
  bootedAt: number
}

export interface DiskUsage {
  mount: string
  used: number
  total: number
  /** 보통 계정이 더 쓸 수 있는 양 */
  available?: number
  inodes?: { used: number; total: number }
}

/** byte/초. 맥은 읽고 쓴 것을 나누지 못한다 */
export interface DiskIo {
  totalPerSec: number
  readPerSec?: number
  writePerSec?: number
}

/** 빠른 읽기 한 번의 값. 모르는 것은 없다(0이 아니다). 첫 읽기에는 앞의 것과 견줘야 하는 값이 없다 */
export interface MetricsValues {
  cores?: number
  /** 켜진 지 몇 초. 리눅스만 */
  uptime?: number
  load?: [number, number, number]
  /** percent는 쉬지 못한 몫(steal 포함, iowait 제외). iowait, steal은 리눅스만 */
  cpu?: { percent: number; iowait?: number; steal?: number }
  memory?: { used: number; total: number }
  swap?: { used: number; total: number }
  network?: { rxPerSec: number; txPerSec: number }
  diskIo?: DiskIo
  /** 보낸 TCP 조각 가운데 다시 보낸 몫. 리눅스만 */
  retransPercent?: number
}

export interface MetricsReading extends MetricsValues {
  readAt: number
  /** 서버의 값을 읽었는지. false여도 응답 시간은 있을 수 있다 */
  ok: boolean
  /** 이 컴퓨터와 서버 사이의 왕복 시간 */
  responseMs?: number
}

export interface OpenPort {
  port: number
  process: string | null // null = 알 수 없음
  docker: boolean
  address: string
}

export type ContainerSummary =
  | { kind: 'ok'; items: { name: string; running: boolean; since: number }[] }
  | { kind: 'no-docker' }
  | { kind: 'no-permission' }

export interface ServerSnapshot {
  readAt: number // 응답이 없으면 "마지막 14:19"에 쓴다
  facts: ServerFacts
  cpuPercent: number
  memory: { used: number; total: number }
  disks: DiskUsage[]
  network: { rxPerSec: number; txPerSec: number }
  ports: OpenPort[]
  containers: ContainerSummary
  responseMs?: number
  cpuSteal?: number
  cpuIowait?: number
  swap?: { used: number; total: number }
  diskIo?: DiskIo
  retransPercent?: number
}

export interface MetricPoint {
  at: number
  cpu: number
  memory: number
  disk: number
  rx: number
  tx: number
  /** 이 점을 남길 때의 읽는 간격(분). 빈 구간을 이 값으로 판단한다 */
  intervalMin: number
  responseMs?: number
  cpuSteal?: number
  cpuIowait?: number
  swap?: number
  retransPercent?: number
  diskRead?: number
  diskWrite?: number
  diskIo?: number
}

export interface ConnectionAttempt {
  at: number
  ok: boolean
  text: string
}

export interface ServerOverview {
  snapshot: ServerSnapshot | null // null = 아직 한 번도 못 읽음 → 고스트
  lastHour: MetricPoint[] // 비어 있는 시각은 점이 없다 → 빈 구간
  attempts: ConnectionAttempt[] // 응답 없는 서버의 "연결 기록"
}

/** 왼쪽 목록처럼 여러 서버의 값을 한 번에 볼 때 */
export interface ServerSummary {
  cpuPercent: number
  readAt: number
}
