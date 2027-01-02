// 컨테이너 도구 하나가 할 일. 지금은 docker뿐이고 Podman은 나중에 이 모양으로 더한다.
// 서버에 보내는 글을 만들고 그 답을 읽는다. 보내는 것, 쉬는 것, 관리자 권한은 reader.ts가 한다
import type { Following } from '../commands/containers/common/detach'
import type { ComposeStack, ComposeUnnamed, ComposeUp, ComposeUpRequest } from '../commands/containers/common/compose'
import type { ChangeRequest, Changed } from '../commands/containers/common/change'
import type { Created, Looked, RunCreate, RunLook } from '../commands/containers/common/create'
import type { Container, ContainerUsage } from '../../shared/models/containers'
import type { DockerPlaces } from '../commands/containers/places'
import type { LogLimits, LogScriptRequest } from '../commands/containers/common/logs'
import type { PipeLimits } from '../commands/containers/common/session'
import type { Script } from '../commands/run'

/** 알아본 것 */
export interface Probe {
  /** 관리자 권한(uid 0)으로 돌았다 */
  root: boolean
  /** 실행할 것의 경로. 없으면 못 찾았다 */
  path?: string
  podman: boolean
  /** root라서 쓰지 않은 것이 있다(남이 바꿀 수 있는 자리) */
  untrusted: boolean
  host?: string
  client?: string
  server?: string
  /** slow는 서버에서 시간을 넘겨 끝낸 것. no-timeout은 timeout이 없어 통로를 열지 않은 것 */
  why?: 'denied' | 'down' | 'slow' | 'no-timeout' | 'other'
}

export interface Listed {
  /** 서버에 있는 수. 상한보다 많으면 containers는 일부다 */
  count: number
  containers: Container[]
  problem?: 'gone' | 'slow' | 'untrusted' | 'failed'
}

export interface Used {
  usage: ContainerUsage[]
  problem?: 'gone' | 'slow' | 'untrusted' | 'failed'
}

export interface Env {
  /** [이름, 값]. 값은 비밀값일 수 있다 */
  env: [string, string][]
  image: [string, string][]
  problem?: 'gone' | 'slow' | 'untrusted' | 'failed'
}

export interface ImageInfo {
  /** sha256:… */
  id: string
  /** 'nginx:1.27' 같은 것. 이름 없는 이미지는 비어 있다 */
  names: string[]
  size: number
  createdAt?: number
  ports: { container: number; proto: 'tcp' | 'udp' }[]
  /** 이미지가 볼륨이라고 적은 자리 */
  volumes: string[]
}

export interface Images {
  images: ImageInfo[]
  more?: true
  problem?: 'gone' | 'slow' | 'untrusted'
}

/** 지우기 전에 읽은 것. 환경변수는 이름만 */
export interface Revival {
  ports: { container: number; proto: 'tcp' | 'udp'; ip: string; host: string }[]
  env: string[]
  /** 앱이 채우지 않는 설정의 낱말 */
  missing: string[]
  command?: true
  /** 설정의 일부를 읽지 못했다 */
  unsure?: true
  /** host 네트워크 */
  host?: true
}

export interface ContainerTool {
  probe(places: DockerPlaces, host?: string): Script
  list(path: string, host: string, places: DockerPlaces): Script
  stats(path: string, host: string, places: DockerPlaces): Script
  /** root로 열어 두는 통로의 글. 첫 답은 probe의 것이고, 그 뒤는 낱말마다 list·stats의 것 */
  pipe(places: DockerPlaces, limits?: PipeLimits): Script
  /** root에 따라 글의 모양이 조금 다르다(stoppable) */
  logs(path: string, host: string, places: DockerPlaces, request: LogScriptRequest, limits?: LogLimits): (root: boolean) => Script
  env(path: string, host: string, places: DockerPlaces, id: string): Script
  change(path: string, host: string, places: DockerPlaces, request: ChangeRequest, limitSec?: number): Script
  composeInspect(path: string, host: string, places: DockerPlaces, project: string): Script
  composeFiles(path: string, host: string, places: DockerPlaces, stack: ComposeStack): Script
  composeHash(path: string, host: string, places: DockerPlaces, stack: ComposeStack): Script
  composeUp(path: string, host: string, places: DockerPlaces, request: ComposeUpRequest): ComposeUp
  pull(path: string, host: string, places: DockerPlaces, image: string, root: boolean): Following
  reattach(places: DockerPlaces, dir: string, root: boolean): Following
  composeName(path: string, host: string, places: DockerPlaces, stack: ComposeUnnamed): Script
  images(path: string, host: string, places: DockerPlaces): Script
  imageLabels(path: string, host: string, places: DockerPlaces, images: readonly string[]): Script
  readImageLabels(stdout: string): Map<string, boolean> | undefined
  revival(path: string, host: string, places: DockerPlaces, id: string): Script
  readRevival(stdout: string): Revival | undefined
  runLook(path: string, host: string, places: DockerPlaces, look: RunLook): Script
  readLook(stdout: string): Looked | undefined
  create(path: string, host: string, places: DockerPlaces, run: RunCreate, sudo: boolean, limitSec: number): Script
  readCreated(stdout: string): Created | undefined
  readImages(stdout: string): Images | undefined
  /** 답이 끝까지 오지 않았으면 undefined */
  readChange(stdout: string): Changed | undefined
  readEnv(stdout: string): Env | undefined
  /** 답이 끝까지 오지 않았으면 undefined */
  readProbe(stdout: string): Probe | undefined
  readList(stdout: string): Listed | undefined
  readStats(stdout: string): Used | undefined
}
