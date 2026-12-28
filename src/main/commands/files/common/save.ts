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
  /** 쓰다가 실패했고 되돌리지도 못했다. 원래 파일은 일부만 남았고 임시 파일 둘이 남아 있다 */
  broken: 13,
  /** 서버에 cksum이 없거나 원래 파일을 읽지 못한다 */
  noCksum: 14,
  /** 원래 내용의 사본을 만들지 못해 손대지 않았다 */
  noBackup: 16,
  /** 쓰다가 실패해서 원래 내용으로 되돌렸다 */
  restored: 17,
  /** 그 폴더에 파일을 만들 수 없다 */
  noCreate: 18,
  /** 새 파일을 다 쓰지 못해 지웠다 */
  notWritten: 19,
  /** root로 쓰기에는 남이 바꿀 수 있는 폴더다 */
  unsafeFolder: 15
} as const

/** root로 쓸 때. uid는 로그인한 사용자 */
export interface AsRoot {
  uid?: number
}

/**
 * 연 파일에 대고 쓸 수 없는 곳(/proc이 없는 macOS, 새로 만들기)에서 root로 쓰기 전에 본다: 그 파일까지의 폴더가 모두
 * root나 로그인한 사용자의 것이고 남이 쓸 수 없다. 남이 링크로 바꿔 놓아 root가 다른 곳에 쓰는 것을 막는다.
 * sticky 폴더(/tmp)는 그 안의 다음 것이 root나 사용자의 것이면 남이 바꿀 수 없어서 지난다.
 * 그룹 0(wheel)과 80(맥의 admin)이 쓸 수 있는 것은 지난다. 그 그룹은 sudo를 쓸 수 있는 사람들이다
 */
const folderGuard = (target: string, uid = 0): string[] => [
  'set -f',
  `c=${shQuoted(target)}`,
  'while [ "$c" != / ]; do',
  'p=${c%/*}; [ -n "$p" ] || p=/',
  'set -- $(ls -ldn "$p"); m=$1; o=$3; g=$4',
  `[ -n "$m" ] && { [ "$o" = 0 ] || [ "$o" = ${uid} ]; } || exit ${SAVE_EXIT.unsafeFolder}`,
  'w=',
  'case $m in ????????w*) w=1;; esac',
  'case $m in ?????w*) [ "$g" = 0 ] || [ "$g" = 80 ] || w=1;; esac',
  'if [ -n "$w" ]; then',
  `case $m in ?????????[tT]*) ;; *) exit ${SAVE_EXIT.unsafeFolder};; esac`,
  `if [ -e "$c" ] || [ -L "$c" ]; then set -- $(ls -ldn "$c"); [ "$3" = 0 ] || [ "$3" = ${uid} ] || exit ${SAVE_EXIT.unsafeFolder}; fi`,
  'fi',
  'c=$p',
  'done',
  'set +f'
]

/**
 * 스크립트가 진짜로 돌았는지 보는 난수 둘. sftp-server만 도는 계정은 무엇을 보내도 아무것도 하지 않고 0으로 끝난다.
 * 시작할 때 start를, 제대로 끝나면 done과 원래 파일의 cksum을 찍는다
 */
export interface SaveMarks {
  start: string
  done: string
}

const command = (lines: string[]): Script => ({ label: '파일 저장', script: `${lines.join('\n')}\n`, requester: 'user', risk: 'change' })

/** file은 셸의 글자로 옮긴 자리 */
const written = (marks: SaveMarks, file: string): string => `printf '%s %s\\n' ${shQuoted(marks.done)} "$(cksum < ${file})"`
const same = (file: string, sum: string): string => `[ "$(cksum < ${file})" = ${shQuoted(sum)} ]`

export interface Overwrite {
  temp: string
  target: string
  /** 원래 내용을 비우기 전에 옮겨 두는 곳 */
  backup: string
  /** 마지막으로 본 내용과 새 내용의 cksum 값("CRC 크기") */
  expected: string
  next: string
}

/**
 * cat > 원래 는 먼저 파일을 비운다. 디스크가 꽉 차면 빈 파일이 남아서, 비우기 전에 원래 내용을 옮겨 두고
 * 쓴 것이 새 내용과 다르면 되돌린다. 제대로 끝나면(저장, 되돌림) 임시 파일 둘을 지운다
 */
export function overwriteScript({ temp, target, backup, expected, next }: Overwrite, marks: SaveMarks, root?: AsRoot): Script {
  const from = shQuoted(temp)
  const to = shQuoted(target)
  const kept = shQuoted(backup)
  const write = (file: string): string[] => [
    `now=$(cksum <&4) && [ -n "$now" ] || exit ${SAVE_EXIT.noCksum}`,
    `[ "$now" = ${shQuoted(expected)} ] || exit ${SAVE_EXIT.changed}`,
    `if ! (umask 077; set -C; cat < ${file} > ${kept}) || ! ${same(kept, expected)}; then rm -f ${kept}; exit ${SAVE_EXIT.noBackup}; fi`,
    `if cat <&3 > ${file} && ${same(file, next)}; then`,
    `rm -f ${from} ${kept}`,
    written(marks, file),
    `elif cat < ${kept} > ${file} && ${same(file, expected)}; then`,
    `rm -f ${from} ${kept}`,
    `exit ${SAVE_EXIT.restored}`,
    `else exit ${SAVE_EXIT.broken}`,
    'fi'
  ]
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
    ...write('/proc/self/fd/4'),
    // /proc이 없는 곳(macOS)
    'else',
    ...(root ? folderGuard(target, root.uid) : []),
    ...write(to),
    'fi'
  ])
  // 기록에는 내용의 cksum을 남기지 않는다. 짧은 비밀값이면 짐작해 맞춰 볼 수 있다
  return { ...script, logged: script.script.replaceAll(shQuoted(expected), "'(가림)'").replaceAll(shQuoted(next), "'(가림)'") }
}

/** 없어진 파일을 다시 만든다. 만드는 동안에도 남이 읽지 못하게 하고 있던 권한을 준다 */
export function createScript(temp: string, target: string, mode: number, next: string, marks: SaveMarks, root?: AsRoot): Script {
  const from = shQuoted(temp)
  const to = shQuoted(target)
  const rights = (mode & 0o777).toString(8).padStart(3, '0')
  const script = command([
    `printf '%s\\n' ${shQuoted(marks.start)}`,
    `[ -r ${from} ] || exit ${SAVE_EXIT.noTemp}`,
    ...(root ? folderGuard(target, root.uid) : []),
    `[ ! -e ${to} ] && [ ! -L ${to} ] || exit ${SAVE_EXIT.target}`,
    'umask 077',
    'set -C',
    `[ -d ${shQuoted(target.slice(0, target.lastIndexOf('/')) || '/')} ] || exit ${SAVE_EXIT.notWritten}`,
    // 만들기와 쓰기를 연 파일 하나로 한다(set -C면 새로 만들 때만 열린다). 3은 만들고 나서 못 쓴 것,
    // 다른 값은 만들지 못한 것이다. 괄호 안이라 exec가 실패해도 바깥 셸은 끝나지 않는다
    `(exec 5> ${to}; cat <&3 >&5 || exit 3) 3< ${from}`,
    'r=$?',
    `[ "$r" = 0 ] || [ "$r" = 3 ] || exit ${SAVE_EXIT.noCreate}`,
    `if [ "$r" = 0 ] && chmod ${rights} ${to} && ${same(to, next)}; then`,
    `rm -f ${from}`,
    written(marks, to),
    `else rm -f ${to}; exit ${SAVE_EXIT.notWritten}`,
    'fi'
  ])
  return { ...script, logged: script.script.replaceAll(shQuoted(next), "'(가림)'") }
}
