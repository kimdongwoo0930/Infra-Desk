// 컨테이너에 문제가 있는지. 화면과 개요가 같이 쓴다. 까닭은 종류로 내고 글은 화면이 정한다
import { accessImages } from '../config/containers'
import type { Container, ContainerChange } from '../models/containers'

export type ContainerProblem = 'dead' | 'oom' | 'restarting' | 'unhealthy' | 'exit-code'

export type ContainerVerdict =
  | { kind: 'problem'; why: ContainerProblem }
  | { kind: 'running' }
  /** 일부러 멈춘 것으로 보는 것 */
  | { kind: 'stopped' }
  | { kind: 'paused' }
  | { kind: 'unknown' }

/** 0은 잘 끝남, 137(SIGKILL)과 143(SIGTERM)은 사용자가 정지한 것 */
const QUIET_EXITS: readonly number[] = [0, 137, 143]

const problem = (why: ContainerProblem): ContainerVerdict => ({ kind: 'problem', why })

export function judgeContainer({ state, health, exitCode, oomKilled }: Pick<Container, 'state' | 'health' | 'exitCode' | 'oomKilled'>): ContainerVerdict {
  if (state === 'dead') return problem('dead')
  if (state === 'restarting') return problem('restarting')
  // 헬스는 끝난 컨테이너에도 남아서 도는 것만 본다
  if (state === 'running') return health === 'unhealthy' ? problem('unhealthy') : { kind: 'running' }
  if (state === 'paused') return health === 'unhealthy' ? problem('unhealthy') : { kind: 'paused' }
  if (state === 'exited') return oomKilled ? problem('oom') : QUIET_EXITS.includes(exitCode) ? { kind: 'stopped' } : problem('exit-code')
  if (state === 'created' || state === 'removing') return { kind: 'stopped' }
  return { kind: 'unknown' }
}

/** 그 상태에서 할 수 있는 것. 버튼과 메뉴가 같이 쓴다 */
export function changesOf({ state }: Pick<Container, 'state'>): ContainerChange[] {
  if (state === 'running' || state === 'paused') return ['restart', 'stop']
  if (state === 'restarting') return ['stop']
  if (state === 'exited' || state === 'created' || state === 'dead') return ['start']
  return []
}

/** 멈춘 것만 지운다. main도 같은 규칙으로 거절한다 */
export const removable = ({ state }: Pick<Container, 'state'>): boolean => state === 'exited' || state === 'created' || state === 'dead'

/** 같은 compose에서 이것을 필요로 하고 지금 돌고 있는 것 */
export function neededBy(container: Container, all: readonly Container[]): Container[] {
  const { compose } = container
  if (!compose) return []
  return all.filter(
    (other) => other.id !== container.id && other.state === 'running' && other.compose?.project === compose.project && other.compose.service !== compose.service && other.compose.dependsOn.some((on) => on.service === compose.service)
  )
}

/** 이 컨테이너로 서버에 접속하고 있을 수 있다 */
export const carriesAccess = ({ image }: Pick<Container, 'image'>): boolean => accessImages.some((word) => image.toLowerCase().includes(word))
