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
