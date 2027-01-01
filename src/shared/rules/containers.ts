// 컨테이너에 문제가 있는지. 화면과 개요가 같이 쓴다. 까닭은 종류로 내고 글은 화면이 정한다
import type { Container } from '../models/containers'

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
