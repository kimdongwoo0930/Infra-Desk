// 이 컴퓨터의 진짜 sshd를 띄우는 시험이 같이 쓰는 것
import { spawnSync } from 'node:child_process'

export const SSHD = '/usr/sbin/sshd'

/** 9.8부터 있는 설정. 시험이 거듭 틀리게 로그인해도 막지 않게 끈다. 모르는 판(우분투 24.04의 9.6)에 적으면 sshd가 뜨지 않는다 */
export const NO_PENALTIES: readonly string[] = /Bad configuration option/i.test(spawnSync(SSHD, ['-T', '-f', '/dev/null', '-o', 'PerSourcePenalties=no'], { encoding: 'utf8' }).stderr ?? '')
  ? []
  : ['PerSourcePenalties no']
