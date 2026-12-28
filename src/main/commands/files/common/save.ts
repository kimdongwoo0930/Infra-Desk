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

/**
 * 스크립트가 진짜로 돌았는지 보는 난수 둘. sftp-server만 도는 계정은 무엇을 보내도 아무것도 하지 않고 0으로 끝난다.
 * 시작할 때 start를, 다 쓴 뒤에 done과 원래 파일의 cksum을 찍는다
 */
export interface SaveMarks {
  start: string
  done: string
}

const command = (lines: string[]): Script => ({ label: '파일 저장', script: `${lines.join('\n')}\n`, requester: 'user', risk: 'change' })

/** file은 셸의 글자로 옮긴 자리 */
const written = (marks: SaveMarks, file: string): string => `printf '%s %s\\n' ${shQuoted(marks.done)} "$(cksum < ${file})"`

/** expected는 마지막으로 본 내용의 cksum 값("CRC 크기") */
export function overwriteScript(temp: string, target: string, expected: string, marks: SaveMarks): Script {
  const from = shQuoted(temp)
  const to = shQuoted(target)
  const script = command([
    `printf '%s\\n' ${shQuoted(marks.start)}`,
    `[ -r ${from} ] || exit ${SAVE_EXIT.noTemp}`,
    `exec 3< ${from} || exit ${SAVE_EXIT.noTemp}`,
    `[ -f ${to} ] && [ ! -L ${to} ] || exit ${SAVE_EXIT.target}`,
    `[ -r ${to} ] || exit ${SAVE_EXIT.noCksum}`,
    // 여기서부터는 이름이 아니라 연 파일을 본다. 남이 쓸 수 있는 폴더에서는 위의 검사 뒤에 링크로 바꿔 놓을 수 있다
    `exec 4< ${to} || exit ${SAVE_EXIT.target}`,
    'if [ -e /proc/self/fd/4 ]; then',
    // 연 것이 그 경로의 파일인지. 이름 끝의 줄바꿈이 $( )에서 잘리지 않게 x를 붙여 견준다
    `[ "$(readlink /proc/self/fd/4; echo x)" = ${shQuoted(`${target}\nx`)} ] || exit ${SAVE_EXIT.target}`,
    `now=$(cksum <&4) && [ -n "$now" ] || exit ${SAVE_EXIT.noCksum}`,
    `[ "$now" = ${shQuoted(expected)} ] || exit ${SAVE_EXIT.changed}`,
    `cat <&3 > /proc/self/fd/4 || exit ${SAVE_EXIT.write}`,
    written(marks, '/proc/self/fd/4'),
    // /proc이 없는 곳(macOS)
    'else',
    `now=$(cksum <&4) && [ -n "$now" ] || exit ${SAVE_EXIT.noCksum}`,
    `[ "$now" = ${shQuoted(expected)} ] || exit ${SAVE_EXIT.changed}`,
    `cat <&3 > ${to} || exit ${SAVE_EXIT.write}`,
    written(marks, to),
    'fi'
  ])
  // 기록에는 본 내용의 cksum을 남기지 않는다. 짧은 비밀값이면 짐작해 맞춰 볼 수 있다
  return { ...script, logged: script.script.replaceAll(shQuoted(expected), "'(가림)'") }
}

/** 없어진 파일을 다시 만든다. 만드는 동안에도 남이 읽지 못하게 하고 있던 권한을 준다 */
export function createScript(temp: string, target: string, mode: number, marks: SaveMarks): Script {
  const to = shQuoted(target)
  const rights = (mode & 0o777).toString(8).padStart(3, '0')
  return command([
    `printf '%s\\n' ${shQuoted(marks.start)}`,
    `[ -r ${shQuoted(temp)} ] || exit ${SAVE_EXIT.noTemp}`,
    `[ ! -e ${to} ] && [ ! -L ${to} ] || exit ${SAVE_EXIT.target}`,
    'umask 077',
    'set -C',
    `cat < ${shQuoted(temp)} > ${to} && chmod ${rights} ${to} || exit ${SAVE_EXIT.write}`,
    written(marks, to)
  ])
}
