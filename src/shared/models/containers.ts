// 컨테이너에서 화면까지 가는 모양. 환경변수, 명령과 인자, 헬스체크의 출력은 담는 칸이 없다

export type ContainerState = 'created' | 'running' | 'paused' | 'restarting' | 'removing' | 'exited' | 'dead' | 'unknown'
export type ContainerHealth = 'starting' | 'healthy' | 'unhealthy'

/** 이어진 번호는 한 줄로 묶는다(containerTo) */
export interface ContainerPort {
  container: number
  containerTo?: number
  proto: 'tcp' | 'udp' | 'sctp'
  /** 없으면 컨테이너 안쪽에만 연 것. ip가 빈 글이면 docker가 주소를 말하지 않은 것 */
  host?: { ip: string; port: number }
}

export interface ComposeInfo {
  project: string
  service: string
  workingDir?: string
  configFiles: string[]
  dependsOn: { service: string; condition: string }[]
  /** docker compose run으로 띄운 한 번짜리 */
  oneoff: boolean
  configHash?: string
  /** 만든 compose의 판. '1.'로 시작하면 v1 */
  version?: string
}

export interface Container {
  /** 16진수 64자 */
  id: string
  name: string
  image: string
  state: ContainerState
  /** 헬스체크가 없으면 없다 */
  health?: ContainerHealth
  exitCode: number
  oomKilled: boolean
  /** ms. 없는 때(0001-01-01)는 없다 */
  createdAt?: number
  startedAt?: number
  finishedAt?: number
  restarts: number
  /** 'no', 'always', 'unless-stopped', 'on-failure'. 모르면 빈 글 */
  restartPolicy: string
  hostNetwork: boolean
  networks: string[]
  ports: ContainerPort[]
  compose?: ComposeInfo
  /** 상한을 넘겨 자른 것이 있다 */
  cut?: true
}

export interface ContainerUsage {
  id: string
  /** 서버 전체에서의 몫(0~100) */
  cpuPercent?: number
  memoryBytes?: number
  memoryLimitBytes?: number
}

/** 이 서버의 Docker를 읽을 수 없는 까닭 */
export type DockerUnavailable =
  /** searched는 찾아본 자리 */
  | { state: 'none'; searched: string[] }
  | { state: 'podman' }
  /** sudo가 password면 비밀번호를 받으면 읽을 수 있다 */
  | { state: 'denied'; sudo: 'password' | 'none' }
  /** 데몬에 닿지 않는다 */
  | { state: 'down' }
  /** docker가 다른 컴퓨터를 보고 있어 읽지 않는다 */
  | { state: 'remote'; over: 'ssh' | 'tcp' }

/**
 * 읽지 못한 것. resting은 앞에서 시간을 넘겨 쉬는 중이라 보내지 않은 것.
 * timeout·failed는 앞의 값을 두면 된다
 */
export type ContainersFailure = { state: 'failed'; why: 'timeout' | 'resting' | 'lost' | 'too-big' | 'failed' }

export type ContainerList =
  /** capped: 컨테이너가 상한보다 많아 다 읽지 않았다. root: 관리자 권한으로 읽었다 */
  { state: 'ok'; client: string; server: string; root: boolean; containers: Container[]; capped?: true } | DockerUnavailable | ContainersFailure

export type ContainerUsages = { state: 'ok'; usage: ContainerUsage[] } | DockerUnavailable | ContainersFailure
