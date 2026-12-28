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
const folderGuard = (uid = 0): string[] => [
  'set -f',
  'c=$to',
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

/**
 * 경로는 셸 변수에 한 번만 적는다. 되풀이해 적으면 긴 경로에서 로그인 셸에 주는 글이 인자 상한(리눅스 128KB)을 넘는다
 */
const names = (values: Record<string, string>): string[] => Object.entries(values).map(([name, value]) => `${name}=${shQuoted(value)}`)

/** file은 셸의 글자로 옮긴 자리 */
const written = (marks: SaveMarks, file: string): string => `printf '%s %s\\n' ${shQuoted(marks.done)} "$(cksum < ${file})"`
const same = (file: string, sum: string): string => `[ "$(cksum < ${file})" = ${shQuoted(sum)} ]`

/**
 * 앱이 SFTP로 먼저 만들어 둔 것(이미 있으면 실패, 0600)인지. 스크립트가 만들면 남이 같은 이름의 FIFO를 먼저 놓아
 * 내용을 받아 갈 수 있다(set -C는 보통 파일만 막는다)
 */
const ours = (file: string): string => `[ -f ${file} ] && [ ! -L ${file} ] && [ -O ${file} ]`

export interface Overwrite {
  temp: string
  target: string
  /** 원래 내용을 비우기 전에 옮겨 두는 곳. 앱이 먼저 만들어 둔다 */
  backup: string
  /** 마지막으로 본 내용과 새 내용의 cksum 값("CRC 크기") */
  expected: string
  next: string
}

/** 기록에는 내용의 cksum을 남기지 않는다. 짧은 비밀값이면 짐작해 맞춰 볼 수 있다 */
const masked = (script: Script, sums: string[]): Script => ({ ...script, logged: sums.reduce((text, sum) => text.replaceAll(shQuoted(sum), "'(가림)'"), script.script) })

/**
 * cat > 원래 는 먼저 파일을 비운다. 디스크가 꽉 차면 빈 파일이 남아서, 비우기 전에 원래 내용을 옮겨 두고
 * 쓴 것이 새 내용과 다르면 되돌린다. 제대로 끝나면(저장, 되돌림) 임시 파일 둘을 지운다
 */
export function overwriteScript({ temp, target, backup, expected, next }: Overwrite, marks: SaveMarks, root?: AsRoot): Script {
  const write = (file: string): string[] => [
    `now=$(cksum <&4) && [ -n "$now" ] || exit ${SAVE_EXIT.noCksum}`,
    `[ "$now" = ${shQuoted(expected)} ] || exit ${SAVE_EXIT.changed}`,
    `${ours('"$kept"')} || exit ${SAVE_EXIT.noBackup}`,
    `if ! cat < ${file} > "$kept" || ! ${same('"$kept"', expected)}; then rm -f "$kept"; exit ${SAVE_EXIT.noBackup}; fi`,
    `if cat <&3 > ${file} && ${same(file, next)}; then`,
    'rm -f "$from" "$kept"',
    written(marks, file),
    `elif cat < "$kept" > ${file} && ${same(file, expected)}; then`,
    'rm -f "$from" "$kept"',
    `exit ${SAVE_EXIT.restored}`,
    `else exit ${SAVE_EXIT.broken}`,
    'fi'
  ]
  const script = command([
    `printf '%s\\n' ${shQuoted(marks.start)}`,
    ...names({ from: temp, to: target, kept: backup }),
    `[ -r "$from" ] || exit ${SAVE_EXIT.noTemp}`,
    `exec 3< "$from" || exit ${SAVE_EXIT.noTemp}`,
    `[ -f "$to" ] && [ ! -L "$to" ] || exit ${SAVE_EXIT.target}`,
    `[ -r "$to" ] || exit ${SAVE_EXIT.noCksum}`,
    // 여기서부터는 이름이 아니라 연 파일을 본다. 남이 쓸 수 있는 폴더에서는 위의 검사 뒤에 링크로 바꿔 놓을 수 있다
    `exec 4< "$to" || exit ${SAVE_EXIT.target}`,
    'if [ -e /proc/self/fd/4 ]; then',
    // 연 것이 그 경로의 파일인지. 이름 끝의 줄바꿈이 $( )에서 잘리지 않게 x를 붙여 견준다
    `[ "$(readlink /proc/self/fd/4; echo x)" = "$to\nx" ] || exit ${SAVE_EXIT.target}`,
    ...write('/proc/self/fd/4'),
    // /proc이 없는 곳(macOS)
    'else',
    ...(root ? folderGuard(root.uid) : []),
    ...write('"$to"'),
    'fi'
  ])
  return masked(script, [expected, next])
}

export interface Create {
  temp: string
  /** 같은 폴더의 임시 자리. 앱이 먼저 만들어 둔다 */
  stage: string
  target: string
  mode: number
  next: string
}

/**
 * 없어진 파일을 다시 만든다. 원래 이름은 열지 않는다(남이 놓은 FIFO를 열 수 있다): 같은 폴더의 임시 자리에 다 쓰고
 * 이름을 붙인다. 링크(ln)는 이미 있으면 실패한다. 하드 링크가 없는 파일 시스템에서는 이름을 바꾼다
 */
export function createScript({ temp, stage, target, mode, next }: Create, marks: SaveMarks, root?: AsRoot): Script {
  const rights = (mode & 0o777).toString(8).padStart(3, '0')
  const script = command([
    `printf '%s\\n' ${shQuoted(marks.start)}`,
    ...names({ from: temp, stage, to: target }),
    `[ -r "$from" ] || exit ${SAVE_EXIT.noTemp}`,
    `${ours('"$stage"')} || exit ${SAVE_EXIT.noCreate}`,
    ...(root ? folderGuard(root.uid) : []),
    `[ ! -e "$to" ] && [ ! -L "$to" ] || exit ${SAVE_EXIT.target}`,
    `exec 3< "$from" || exit ${SAVE_EXIT.noTemp}`,
    `cat <&3 > "$stage" && chmod ${rights} "$stage" && ${same('"$stage"', next)} || exit ${SAVE_EXIT.notWritten}`,
    `if ! ln "$stage" "$to" 2>/dev/null; then`,
    `[ ! -e "$to" ] && [ ! -L "$to" ] || exit ${SAVE_EXIT.target}`,
    `mv "$stage" "$to" || exit ${SAVE_EXIT.noCreate}`,
    'fi',
    'rm -f "$stage" "$from"',
    written(marks, '"$to"')
  ])
  return masked(script, [next])
}
