// 어디에서 docker를 찾고, root로는 무엇을 믿는지. 읽는 것(containers/)은 기본값 없이 받는다:
// 시험이 빠뜨리면 이 컴퓨터의 docker가 불릴 수 있다
import { containerFindHomeDepth, containerFindSharedDepth } from '../../config/containers'
import { LINUX_COMPOSE_SKIP, LINUX_DOCKER_DIRS } from './linux/places'
import { MAC_COMPOSE_SKIP, MAC_DOCKER_DIRS } from './mac/places'

export interface DockerPlaces {
  /** PATH 다음에 보는 곳. 절대 경로나 '~/…' */
  dirs: readonly string[]
  /** PATH 대신 보는 곳. 시험만: 연습용 서버의 PATH에 있는 docker를 보지 않게 */
  path?: string
  /** root로 돌릴 수 있는 곳. PATH나 홈 아래의 것은 넣지 않는다 */
  system: readonly string[]
  /** docker가 compose 플러그인을 찾는 시스템의 자리(docker가 보는 차례). root는 여기의 믿을 수 있는 것만 */
  plugins?: readonly string[]
  /** compose를 돌릴 때 비운 환경에 남길 변수. 시험만: 가짜 docker가 보는 것 */
  keep?: readonly string[]
  /** 따라 읽는 쪽이 없을 때 compose의 출력 파일을 지우기까지(초). 시험만 */
  keepSec?: number
  /** root가 붙는 소켓 */
  rootSocket: string
  /** root로 돌릴 docker와 그 위의 폴더를 가져도 되는 uid. 시험만 0 말고 더 준다 */
  owners: readonly number[]
  /** 이 폴더부터 위는 살피지 않는다. 시험만: 임시 폴더는 누구나 쓰는 /tmp 아래일 수 있다 */
  above?: string
  /** uid를 묻는 명령. 시험만: 가짜 sudo 뒤에서 0이라고 답하는 것 */
  id?: string
  /** 서버에서 docker 명령 하나를 끝내는 초. 시험만 */
  limitSec?: number
  /** 통로의 글이 낱말을 기다릴 때 쓰는 timeout. 없으면 PATH의 것. 맥에는 없어서 시험이 가짜를 준다 */
  timeout?: string
}

const ROOT_SOCKET = '/var/run/docker.sock'
const PLUGIN_DIRS = ['/usr/local/lib/docker/cli-plugins', '/usr/local/libexec/docker/cli-plugins', '/usr/lib/docker/cli-plugins', '/usr/libexec/docker/cli-plugins']

export const dockerPlaces = (mac: boolean): DockerPlaces => {
  const dirs = mac ? MAC_DOCKER_DIRS : LINUX_DOCKER_DIRS
  return { dirs, system: dirs.filter((dir) => dir.startsWith('/')), plugins: PLUGIN_DIRS, rootSocket: ROOT_SOCKET, owners: [0] }
}

/** compose 파일을 찾는 곳. 기본값 없이 받는다: 시험이 빠뜨리면 이 컴퓨터의 홈과 /opt를 훑을 수 있다 */
export interface FindPlaces {
  /** path는 절대 경로. '~'는 로그인한 계정의 홈 */
  roots: readonly { path: string; depth: number }[]
  /** 홈 바로 아래에서 들어가지 않는 폴더 */
  skipHome: readonly string[]
}

export const findPlaces = (mac: boolean): FindPlaces => ({
  roots: [{ path: '~', depth: containerFindHomeDepth }, { path: '/opt', depth: containerFindSharedDepth }, { path: '/srv', depth: containerFindSharedDepth }],
  skipHome: mac ? MAC_COMPOSE_SKIP : LINUX_COMPOSE_SKIP
})
