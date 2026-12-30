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
  /** 듣고 있는 주소. 밖에서 접속할 수 있는 것 먼저 */
  addresses: string[]
  /** systemd 유닛 */
  unit?: string
  /** 포트를 연 계정 */
  user?: string
}

export type ContainerSummary =
  | { kind: 'ok'; items: { name: string; running: boolean; since: number }[] }
  | { kind: 'no-docker' }
  | { kind: 'no-permission' }

/** 많이 쓰는 프로그램의 한 줄. 이름·유닛·계정이 같은 것을 합친 것 */
export interface ProgramRow {
  name: string
  /** systemd 유닛 */
  unit?: string
  user?: string
  count: number
  /** 서버 전체에서의 몫(%). 처음 읽기에는 없다 */
  cpu?: number
  /** byte */
  memory: number
}

/** 읽은 것만 있다. 없는 칸은 "아직·읽지 못함"이다. 빈 목록("열린 포트 없음")과 다르다 */
export interface ServerSnapshot {
  readAt: number // 응답이 없으면 "마지막 14:19"에 쓴다
  facts: Partial<ServerFacts>
  cpuPercent?: number
  memory?: { used: number; total: number }
  disks?: DiskUsage[]
  /** disks를 읽은 때. 다른 값보다 덜 자주 읽는다 */
  disksAt?: number
  /** 마지막으로 디스크를 읽지 못했다. disks가 있으면 앞의 값이다 */
  disksFailed?: boolean
  network?: { rxPerSec: number; txPerSec: number }
  ports?: OpenPort[]
  /** ports를 읽은 때. 개요를 보는 동안에만 따로 읽는다 */
  portsAt?: number
  /** 마지막으로 포트를 읽지 못했다. ports가 있으면 앞의 값이다 */
  portsFailed?: boolean
  /** 서버에 포트가 더 있는데 정한 수까지만 읽었다 */
  portsCapped?: boolean
  /** 'ask': 이름을 모르는 포트가 있고 sudo 비밀번호로 볼 수 있다 */
  portNames?: 'ask'
  /** 모니터링 탭을 보는 동안에만 읽는다. own이면 내 계정의 것만 보이는 서버 */
  programs?: {
    rows: ProgramRow[]
    own?: boolean
    /** 프로그램이 많아서 상한까지만 읽었다 */
    capped?: boolean
    /** 두 읽기 사이에 시작하고 끝난 것이 쓴 몫(%). 눈에 띌 때만 */
    unseen?: number
  }
  /** 마지막으로 읽지 못했다. programs가 있으면 앞의 값이다 */
  programsFailed?: boolean
  containers?: ContainerSummary
  responseMs?: number
  cpuSteal?: number
  cpuIowait?: number
  swap?: { used: number; total: number }
  diskIo?: DiskIo
  retransPercent?: number
}

/** 작은 그래프의 점. CPU·메모리·디스크는 %, rx·tx·diskRead·diskWrite·diskIo는 byte/초, swap은 % */
export interface MetricPoint {
  at: number
  cpu?: number
  memory?: number
  disk?: number
  rx?: number
  tx?: number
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

export type HistoryRange = '1h' | '24h' | '7d'

/** 값 대신 남는 까닭. off는 줄이 없는 구간(앱이 꺼져 있었거나 컴퓨터가 잠듦) */
export type HistoryGap = 'off' | 'down' | 'auth' | 'tailscale' | 'offline' | 'read'

export type HistoryMetric = 'cpu' | 'memory' | 'disk' | 'rx' | 'tx' | 'diskRead' | 'diskWrite' | 'diskIo' | 'responseMs' | 'cpuSteal' | 'cpuIowait' | 'swap' | 'retransPercent'

export interface HistoryBucket {
  /** 칸이 시작하는 때. 1h는 줄을 적은 때 */
  at: number
  /** 칸의 [평균, 최고] */
  values?: Partial<Record<HistoryMetric, [number, number]>>
  /** 값이 하나도 없는 칸의 까닭 */
  gap?: HistoryGap
}

export interface MonitoringHistory {
  from: number
  to: number
  /** 칸의 길이. 1h는 0(적은 그대로) */
  stepMs: number
  buckets: HistoryBucket[]
  /** 이 서버의 첫 기록. 그 앞의 칸은 값도 까닭도 없다. 기록이 하나도 없으면 없다 */
  first?: number
  /** 24h, 7d만. 쓴 양이 꾸준히 느는 디스크가 있을 때 */
  growth?: DiskGrowth
  /** 이 기간에 접속하는 곳(주소·포트)이 바뀐 때. 그 앞의 값과는 견주지 않는다 */
  moved?: number
}

export interface DiskGrowth {
  mount: string
  bytesPerDay: number
  /** 이대로면 가득 차기까지 남은 날. 기록이 충분하고 가까울 때만 */
  fullInDays?: number
}

/** 같은 결과·같은 글이 이어진 것은 한 줄이다 */
export interface ConnectionAttempt {
  /** 마지막으로 해 본 때 */
  at: number
  /** 이 줄이 처음 나온 때 */
  since: number
  count: number
  ok: boolean
  text: string
}

export type CheckKind = 'drops' | 'disk' | 'inode' | 'memory' | 'cpu' | 'slow' | 'loss' | 'iowait' | 'steal' | 'growth'

/** "확인할 것" 한 줄의 값. 글은 화면이 만든다 */
export interface ServerCheck {
  kind: CheckKind
  /** 해당하게 된 때. 켜지는 것을 본 것만 있다. 처음부터 그랬거나 선을 바꿔 켜진 것은 모른다 */
  since?: number
  /** 빨갛게 보일 만큼 심하다 */
  danger?: boolean
  /** %. cpu, steal, iowait, memory, disk, inode, loss */
  percent?: number
  /** disk, inode, growth */
  mount?: string
  /** disk: 남은 byte */
  free?: number
  /** disk, growth: 이대로면 가득 차기까지 */
  fullInDays?: number
  bytesPerDay?: number
  /** memory: 쓴 스왑(byte) */
  swap?: number
  /** slow */
  usualMs?: number
  nowMs?: number
  /** drops */
  count?: number
  /** drops: 끊긴 때(벽시계), 오래된 것부터. 마지막 몇 개만 */
  times?: number[]
  /** slow, loss, drops: 여러 서버가 같이 그렇다 */
  shared?: boolean
}

export interface ServerOverview {
  /** 지금 해당하는 것. 심한 차례. 없으면 빠진다 */
  checks?: ServerCheck[]
  snapshot: ServerSnapshot | null // null = 아직 한 번도 못 읽음 → 고스트
  /** 이어서 못 읽고 있는 까닭. 연결은 돼 있다 */
  unread?: 'timeout' | 'failed'
  lastHour: MetricPoint[] // 비어 있는 시각은 점이 없다 → 빈 구간
  attempts: ConnectionAttempt[] // 응답 없는 서버의 "연결 기록"
}

/** 홈의 카드가 요약 말고 더 보는 것. monitor가 쥔 것만이라 더 읽지 않는다 */
export interface HomeCard {
  /** 마지막으로 읽은 때. 한 번도 못 읽었으면 없다 */
  readAt?: number
  bootedAt?: number
  unread?: ServerOverview['unread']
  /**
   * 읽어 둔 값. 연결이 끊겨도 남는다(다시 확인하는 동안 앞의 값을 둔다). 지금 보일지는 화면이 상태를 보고 정한다.
   * 접속하는 곳이 바뀌거나 서버를 지우면 없어진다
   */
  cpuPercent?: number
  memoryPercent?: number
  /** "/"의 것 */
  diskPercent?: number
  /** 지난 1시간의 CPU·메모리 */
  lastHour: Pick<MetricPoint, 'at' | 'cpu' | 'memory' | 'intervalMin'>[]
}

/** 왼쪽 목록처럼 여러 서버의 값을 한 번에 볼 때 */
export interface ServerSummary {
  cpuPercent?: number
  memoryPercent?: number
  /** "/"의 것 */
  diskPercent?: number
  /** 끊긴 서버에는 끊김만 있다 */
  checks?: ServerCheck[]
  readAt: number
}
