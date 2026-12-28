// 올려 둔 임시 파일의 내용을 원래 파일에 옮겨 담는다. 맥과 리눅스가 같다.
// 원래 파일을 바꿔치기(mv)하지 않아서 inode, 소유자, 권한, 컨테이너의 파일 연결이 그대로다.
// 견주기와 옮겨 담기가 서버의 한 셸에서 이어진다. 따로 하면 그 사이에 원래 파일이 다른 것으로 바뀔 수 있다
import type { Script } from '../../run'
import { shQuoted } from '../../quote'

export const SAVE_EXIT = {
  /** 임시 파일을 읽지 못한다 */
  noTemp: 10,
  /** 원래 파일이 없어졌거나 보통 파일이 아니게 됐다(새로 만들 때는 생겼다) */
  target: 11,
  /** 원래 파일의 내용이 본 것과 다르다 */
  changed: 12,
  /** 쓰다가 실패했다. 원래 파일이 반쪽일 수 있다 */
  write: 13,
  /** 서버에 cksum이 없다 */
  noCksum: 14
} as const

const command = (lines: string[]): Script => ({ label: '파일 저장', script: `${lines.join('\n')}\n`, requester: 'user', risk: 'change' })

/** expected는 마지막으로 본 내용의 cksum 값("CRC 크기") */
export function overwriteScript(temp: string, target: string, expected: string): Script {
  const from = shQuoted(temp)
  const to = shQuoted(target)
  return command([
    `[ -r ${from} ] || exit ${SAVE_EXIT.noTemp}`,
    `exec 3< ${from} || exit ${SAVE_EXIT.noTemp}`,
    `[ -f ${to} ] && [ ! -L ${to} ] || exit ${SAVE_EXIT.target}`,
    `now=$(cksum < ${to}) && [ -n "$now" ] || exit ${SAVE_EXIT.noCksum}`,
    `[ "$now" = ${shQuoted(expected)} ] || exit ${SAVE_EXIT.changed}`,
    `cat <&3 > ${to} || exit ${SAVE_EXIT.write}`
  ])
}

/** 없어진 파일을 다시 만든다. 만드는 동안에도 남이 읽지 못하게 하고 있던 권한을 준다 */
export function createScript(temp: string, target: string, mode: number): Script {
  const to = shQuoted(target)
  const rights = (mode & 0o777).toString(8).padStart(3, '0')
  return command([
    `[ -r ${shQuoted(temp)} ] || exit ${SAVE_EXIT.noTemp}`,
    `[ ! -e ${to} ] && [ ! -L ${to} ] || exit ${SAVE_EXIT.target}`,
    'umask 077',
    'set -C',
    `cat < ${shQuoted(temp)} > ${to} && chmod ${rights} ${to} || exit ${SAVE_EXIT.write}`
  ])
}
