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
  /** --env-file로 준 파일의 경로. 없으면 없다 */
  envFiles?: string[]
  /** 거르거나 자른 env 파일 경로가 있다 */
  envInexact?: true
  /** 거르거나 자른 파일 경로가 있어 서버의 것과 다르다 */
  inexact?: true
  dependsOn: { service: string; condition: string }[]
  /** docker compose run으로 띄운 한 번짜리 */
  oneoff: boolean
  configHash?: string
  /** 만든 compose의 판. '1.'로 시작하면 v1 */
  version?: string
}

export interface ContainerMount {
  type: 'bind' | 'volume' | 'tmpfs' | 'other'
  /** 서버 쪽 자리. tmpfs는 빈 글 */
  source: string
  /** 컨테이너 쪽 자리 */
  target: string
  rw: boolean
  /** 볼륨의 이름 */
  name?: string
  /** 거르거나 자른 글이 있어 서버의 경로와 다를 수 있다 */
  inexact?: true
}

export interface Container {
  /** 이미지의 번호(sha256:…). 이미지 목록의 '쓰는 컨테이너'에 쓴다 */
  imageId?: string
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
  /** 연 포트가 아주 많아 받지 않았다. ports는 빈다 */
  manyPorts?: true
  mounts: ContainerMount[]
  /** 마운트가 아주 많아 받지 않았다. mounts는 빈다 */
  manyMounts?: true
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
 * 읽지 못한 것. resting은 앞에서 안 된 뒤 쉬는 중이라 보내지 않은 것. no-timeout은 서버에 timeout 명령이 없어
 * 관리자 권한의 통로를 열지 않은 것.
 * timeout·failed는 앞의 값을 두면 된다
 */
export type ContainersFailure = { state: 'failed'; why: 'timeout' | 'resting' | 'lost' | 'too-big' | 'no-timeout' | 'failed' }

export type ContainerList =
  /** total: 컨테이너가 상한보다 많아 다 읽지 않았을 때의 전체 수. root: 관리자 권한으로 읽었다 */
  { state: 'ok'; client: string; server: string; root: boolean; containers: Container[]; total?: number } | DockerUnavailable | ContainersFailure

export type ContainerUsages = { state: 'ok'; usage: ContainerUsage[] } | DockerUnavailable | ContainersFailure

export type ContainerChange = 'start' | 'stop' | 'restart'
/** 컨테이너에 하는 중인 일. redeploy는 그 스택의 compose 재배포 */
export type ContainerBusy = ContainerChange | 'remove' | 'redeploy'

/** 시작·정지·재시작의 결과. 상태는 다시 읽은 목록이 답이다 */
export type ChangeResult =
  | { state: 'done' }
  /** 시작·재시작했는데 다시 읽으니 꺼져 있다 */
  | { state: 'exited' }
  | { state: 'failed'; message?: string }
  /** 시간을 넘겼거나 끊겨서 끝났는지 모른다 */
  | { state: 'unknown' }
  /** 관리자 비밀번호를 받은 뒤 다시 */
  | { state: 'password' }
  /** 하는 중이라 아무것도 하지 않았다 */
  | { state: 'busy' }

/** compose 재배포를 하면 서비스가 어떻게 되는지 */
export type ComposeAction =
  /** 설정이 바뀌어 다시 만듦 */
  | 'config'
  /** 이미지가 바뀌어 다시 만듦 */
  | 'image'
  /** 꺼져 있어 시작함 */
  | 'start'
  /** 파일에만 있어 새로 만듦 */
  | 'create'
  /** 파일에 없어 그대로 둠 */
  | 'orphan'
  | 'same'
  /** 체크를 켜서: 새 이미지가 있으면 다시 만듦 */
  | 'newer'
  /** 미리 볼 수 없음 */
  | 'unknown'

export interface ComposeService {
  name: string
  action: ComposeAction
}

export interface ComposePlan {
  /** 그 파일을 고칠 수 있는 다른 스택의 컨테이너 */
  writableBy?: string
  project: string
  /** 확인한 계획의 번호. 시작할 때 돌려준다 */
  ticket: string
  /** 보낼 명령과 같은 뜻의 한 줄. 경로는 서버의 것 그대로 */
  command: string
  services: ComposeService[]
  /** 고친 내용을 미리 볼 수 없다: 파일을 읽을 권한이 없거나, compose가 파일에서 해시를 내지 못했다 */
  blind?: 'unreadable' | 'failed'
  /** 서버에 값이 없어 빈 값이 되는 변수의 이름. 다시 만들거나 새로 만드는 것이 있을 때만 */
  unset?: string[]
  /** 이름을 다 받지 않았다 */
  unsetMore?: true
  /** 컨테이너가 없는 것을 띄운다(재배포가 아니라 띄우기) */
  fresh?: true
  /** Dockerfile로 만드는(build:) 서비스. 없으면 [이미지 새로 빌드]가 없다 */
  builds?: string[]
  /** 그 서버의 compose가 --pull을 안다. 아니면 [새 이미지 받기]가 없다 */
  canPull?: true
}

/** 재배포할 수 없는 까닭 */
export type ComposeRefusal =
  /** compose v1로 만든 스택 */
  | 'v1'
  /** 앞의 재배포가 서버에서 아직 돈다 */
  | 'busy'
  /** 컨테이너가 없어졌거나 라벨이 서비스끼리 다르다 */
  | 'gone'
  | 'differs'
  | 'path'
  | 'image-labels'
  | 'unsafe'
  | 'notfile'
  | 'nocompose'
  | 'untrusted'
  | 'many'
  /** 남의 파일이나 폴더 */
  | 'owner'
  /** 같은 이름의 다른 스택이 있다 */
  | 'taken'
  /** compose 파일의 이름을 알 수 없다 */
  | 'noname'
  /** compose 파일이 아니거나 틀린 곳이 있다 */
  | 'badfile'

export type ComposeCheck =
  | { state: 'ok'; plan: ComposePlan }
  /** file은 unsafe·notfile일 때 그 자리. 우리가 보낸 목록의 것. folder면 폴더다 */
  | { state: 'refused'; why: ComposeRefusal; file?: string; folder?: true }
  | { state: 'password' }
  | { state: 'busy' }
  | { state: 'failed' }

export type ComposeStarted =
  | { state: 'started' }
  | { state: 'password' }
  | { state: 'busy' }
  | { state: 'failed' }

export type ComposeStatus = 'running' | 'done' | 'failed' | 'unknown'

export type Lost = 'waiting' | 'password' | 'held'

/** 이미지 받기 하나. 앱이 켜진 동안 main이 갖는다 */
export interface PullRun {
  /** 받기 전과 뒤의 이미지가 같은지. 읽지 못했으면 없다 */
  same?: boolean
  /** 받는 이름 */
  image: string
  status: ComposeStatus
  /** 마지막 줄 */
  line?: string
  /** 안 된 까닭 */
  message?: string
  lost?: Lost
}

export type PullStarted = ComposeStarted

/** [결과 보기]: 끊긴 일에 다시 붙은 것 */
export type Resumed = { state: 'started' } | { state: 'password' } | { state: 'failed' }

/** 재배포 하나. 결과를 닫을 때까지 main이 갖는다 */
/** 끝난 뒤의 목록이 시작할 때와 달라진 서비스 */
export interface ComposeChanges {
  remade: string[]
  created: string[]
  started: string[]
}

export interface ComposeRun {
  /** 잘 끝난 뒤에 다시 읽은 목록과 견준 것. 읽지 못했으면 없다 */
  changes?: ComposeChanges
  project: string
  /** 컨테이너가 없는 것을 띄운 것 */
  fresh?: true
  status: ComposeStatus
  /** ms */
  startedAt: number
  /** 끝났으면 걸린 ms */
  ms?: number
  command: string
  services: ComposeService[]
  /** 거른 출력의 뒤쪽 */
  lines: string[]
  /** 앞에서 버린 줄 수 */
  dropped: number
  /** status가 unknown인데 연결이 끊긴 것이 아니면 그 까닭: 오래 걸려 그만 봄, 종료 코드 없이 끝남 */
  unseen?: 'late' | 'noend'
  /** 안 된 까닭(우리 말) */
  message?: string
  /**
   * 도는 중에 끊겼다(status는 'running'). waiting: 다시 붙으면 저절로 이어 본다.
   * password: 관리자 권한으로 돈 것이라 [결과 보기]를 눌러 비밀번호를 넣어야 이어 본다
   */
  lost?: Lost
  /** 끝난 뒤 바로 꺼진 서비스 */
  exited?: string[]
}

/** 화면이 보는 서버 하나의 컨테이너. 컨테이너 탭과 개요의 카드가 같이 쓴다 */
export interface ContainersView {
  /** [지우고 다시 띄우기]를 할 수 있는 것: 띄웠는데 바로 꺼졌고 그 뒤로 켠 적이 없는 컨테이너의 번호 */
  replaceable?: string[]
  /** 마지막으로 읽은 목록. 지금 못 읽어도(problem) 앞의 것을 둔다 */
  containers?: Container[]
  /** containers를 읽은 때(ms) */
  readAt?: number
  /** 컨테이너가 상한보다 많아 일부만일 때의 전체 수 */
  total?: number
  /** 컨테이너 번호마다. 목록에 있고 도는 것만 */
  usage?: Record<string, ContainerUsage>
  usageAt?: number
  /** 지금 못 읽는 까닭 */
  problem?: DockerUnavailable | ContainersFailure
  /** 관리자 권한으로 읽는다 */
  root?: boolean
  /** 시작·정지·재시작을 하는 중인 컨테이너 */
  busy?: Record<string, ContainerBusy>
  /** 결과를 닫지 않은 compose 재배포. project마다 */
  redeploys?: Record<string, ComposeStatus>
}

/** 보는 곳. tab은 컨테이너 탭(자주 읽고 사용량도), summary는 개요의 카드(평소 간격으로 목록만) */
export type ContainersWatchKind = 'tab' | 'summary'

/** 로그 한 줄 */
export interface LogLine {
  /** docker가 적은 때(RFC3339, 나노초까지). 없으면 docker가 한 말 */
  at?: string
  /** 색과 안 보이는 글자를 거른 글 */
  text: string
  /** 너무 길어 잘랐다 */
  cut?: true
  /** 줄이 아니라, 너무 빨라 여기서 버린 줄 수 */
  skipped?: number
}

export interface LogBatch {
  /** 화면이 연 때 정한 번호 */
  key: number
  lines: LogLine[]
  /** 더 오지 않는다. stopped: 컨테이너가 멈췄거나 따라가지 않기로 한 끝, lost: 연결이 끊겼거나 잠겼다 */
  ended?: 'stopped' | 'lost'
  /** ended일 때 docker의 종료 코드 */
  exit?: number
  /** root로 여는 차례를 기다린다. 이만큼 뒤에 연다(ms) */
  waitMs?: number
}

/** 로그나 환경변수를 읽지 못한 것. gone은 그 컨테이너가 목록에 없다 */
export type ContainerReadProblem = DockerUnavailable | ContainersFailure | { state: 'gone' }

export type LogOpened = { state: 'ok' } | ContainerReadProblem

export interface LogRequest {
  key: number
  follow: boolean
  /** 이 때부터(같은 때 포함). 없으면 마지막 몇 줄 */
  since?: string
}

/** 환경변수 하나. 가린 것의 값은 담지 않는다 */
export interface EnvRow {
  /** main이 읽은 차례. 눈 단추는 이것으로 묻는다 */
  at: number
  name: string
  source: 'image' | 'compose' | 'run'
  /** 가리지 않은 것만 */
  value?: string
  /** 눈 단추로 볼 수 있다. value가 있거나 비밀값이면 false */
  revealable: boolean
  /** 늘 가리는 것. 확인을 통과하기 전에는 눈 단추가 없다 */
  locked?: true
  /** 값이 길어 잘랐다 */
  cut?: true
}

export type EnvOpened = { state: 'ok'; rows: EnvRow[]; capped?: true } | ContainerReadProblem

/** 잠긴 값을 보기 전에 물을 것 */
export type SecretsAsk = 'password' | 'confirm' | 'failed' | 'lost'

/** main이 환경변수의 값을 지웠다. all이 아니면 잠긴 값만(정한 시간이 지남) */
export interface EnvCleared {
  serverId: string
  containerId: string
  all: boolean
}

export type SecretsOpened =
  /** ms 뒤에 다시 잠긴다 */
  | { state: 'ok'; rows: EnvRow[]; ms: number }
  /** 물을 비밀번호가 없다. 확인 창으로 */
  | { state: 'confirm' }
  | { state: 'failed'; message: string }

/** [다시 켜기]의 compose 파일 한 줄. at은 main이 준 번호: 띄울 때 경로 대신 보낸다 */
export interface ReviveFile {
  at: number
  /** 스택 이름. 모르면 폴더 이름 */
  name: string
  /** 첫 번째가 기본 파일 */
  files: string[]
  /** 스택 이름을 안다(컨테이너가 있거나 앞에 본 것) */
  project?: string
  /** 이 파일로 만든 컨테이너 */
  running: number
  total: number
  /** 기억한 것인데 파일이 없다 */
  missing?: true
  /** 앱이 기억해서만 있는 줄이라 목록에서 지우면 사라진다 */
  known?: true
}

/** 앱에서 지운 컨테이너 가운데 compose로 만든 것. at은 그 파일 줄의 번호 */
export interface ReviveRemoved {
  at: number
  name: string
  service: string
  project: string
  file: string
  removedAt: number
}

/** 앱에서 지운 컨테이너 가운데 `docker run`으로 따로 띄운 것 */
export interface ReviveRun {
  at: number
  name: string
  image: string
  removedAt: number
}

export interface ReviveList {
  files: ReviveFile[]
  removed: ReviveRemoved[]
  /** compose가 아닌 것 */
  runs?: ReviveRun[]
  /** 찾은 끝. 없으면 아직 찾지 않았다. more: 시간이나 수에 걸려 더 있을 수 있다 */
  searched?: 'done' | 'more' | 'failed'
}

/** [다시 켜기]의 이미지 한 줄. 이름이 여럿인 이미지는 이름마다 */
export interface ImageRow {
  at: number
  name: string
  /** 바이트 */
  size: number
  createdAt?: number
  /** 이 이미지로 만든 컨테이너의 이름 */
  usedBy: string[]
  /** 이 이름으로 만들었지만 옛 이미지로 도는 것 */
  stale?: { name: string; compose?: true }[]
}

export interface ImageList {
  state: 'ok' | 'failed'
  images: ImageRow[]
  /** 이름 없는 이미지의 수 */
  unnamed: number
  /** 상한에서 잘랐다 */
  more?: true
}

export type RestartChoice = 'no' | 'on-failure' | 'unless-stopped' | 'always'

/** host가 비어 있으면 열지 않는다. ip가 비어 있으면 모든 주소 */
export interface RunPort {
  host: string
  container: string
  proto: 'tcp' | 'udp'
  ip: string
}

/** source가 '/'로 시작하면 폴더나 파일, 아니면 볼륨의 이름. 비어 있으면 넣지 않는다 */
export interface RunMount {
  source: string
  target: string
  readonly: boolean
}

/** 화면이 채워 보내는 칸. 이미지는 없다: main이 번호로 안다 */
export interface RunSpec {
  name: string
  ports: RunPort[]
  mounts: RunMount[]
  /** 값이 빈 것은 넣지 않는다. 값은 명령 줄·기록·디스크에 남기지 않는다 */
  env: { name: string; value: string; /** 화면 잠금이 값을 지웠다. 화면에만 있고 보내지 않는다 */ wiped?: true }[]
  /** 비어 있으면 기본. 'host'와 'none'은 혼자만 */
  networks: string[]
  restart: RestartChoice
  /** 비어 있으면 이미지의 것 */
  command: string
}

/** 연 칸: main이 채워 준 것 */
export interface RunDraft extends Omit<RunSpec, 'env'> {
  at: number
  image: string
  /** 환경변수의 이름만 */
  env: string[]
  /** 앱이 채우지 않는 설정의 낱말 */
  missing: string[]
  /** 고를 수 있는 네트워크의 이름(host, bridge, none 말고) */
  networkOptions?: string[]
  /** 띄울 때 명령을 주었다 */
  hadCommand?: true
  /** 앞의 판에서 지워 환경변수를 기억하지 못한다 */
  envUnknown?: true
  /** 옛 기록이거나 지우기 전에 읽지 못해 연 포트를 모른다 */
  portsUnknown?: true
  /** 기록이 다 담지 못했다 */
  partial?: true
  /** 열 때 서버에 확인한 것. 확인하지 못한 것은 없다 */
  check: { nameTaken?: boolean; imageMissing?: boolean; volumes: Record<string, boolean>; folders: Record<string, boolean> }
}

export type RunOpened = { state: 'ok'; draft: RunDraft } | { state: 'password' } | { state: 'failed' }

/** exited: 띄웠는데 바로 꺼졌다. unknown: 끝났는지 모른다. invalid: 칸이 틀렸다(칸마다 까닭) */
export type RunResult =
  | { state: 'done' | 'exited'; id: string }
  /** errors: docker의 말에서 어느 칸인지 안 것 */
  /** imageMissing: 확인한 뒤에 이미지가 지워졌다 */
  | { state: 'failed'; message?: string; errors?: Record<string, string>; imageMissing?: true; restarted?: true }
  | { state: 'unknown' | 'password' | 'busy' }
  | { state: 'invalid'; errors: Record<string, string> }

/** 판에서의 한 점 */
export type BoardPoint = readonly [number, number]

/** 판에서 옮긴 자리. areas는 영역의 왼쪽 위, cards는 영역의 왼쪽 위에서 잰 자리 */
export interface BoardPlaces {
  areas: Record<string, BoardPoint>
  cards: Record<string, BoardPoint>
}
