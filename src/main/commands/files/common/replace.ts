// 올려 둔 임시 파일들의 내용을 원래 파일에 옮겨 담는다(업로드의 덮어쓰기). 맥과 리눅스가 같다.
// 저장(save.ts)처럼 원래 파일을 바꿔치기하지 않는다. 원래 내용의 사본은 만들지 않는다: 새 내용이 임시 파일에 온전히 있다
import type { Script } from '../../run'
import { shQuoted } from '../../quote'
import type { SaveMarks } from './save'

export const REPLACE_EXIT = {
  /** 임시 파일을 읽지 못한다 */
  noTemp: 10,
  /** 원래 파일이 없어졌거나 링크나 폴더가 됐다 */
  target: 11,
  /** 쓸 수 없다(권한, 실행 중인 파일) */
  notWritable: 12,
  /** 비운 뒤에 실패했다. 원래 파일은 일부만 있고 임시 파일이 남아 있다 */
  broken: 13,
  /** 서버에 견줄 것(cmp, cksum)이 없다 */
  noCompare: 14
} as const

/** 비우기 전의 실패: 원래 파일은 그대로다 */
export const UNTOUCHED_EXITS: readonly number[] = [REPLACE_EXIT.noTemp, REPLACE_EXIT.target, REPLACE_EXIT.notWritable, REPLACE_EXIT.noCompare]

export interface Pair {
  temp: string
  /** 가는 길에 링크가 없는 경로 */
  target: string
}

/**
 * 시작 표시 뒤에 쌍마다 '끝표시 번호 값' 한 줄을 찍는다. 값이 0이면 옮겨 담고 임시 파일을 지운 것.
 * 경로는 한 번씩만 적는다(로그인 셸에 주는 글의 인자 상한)
 */
export function replaceScript(pairs: Pair[], marks: SaveMarks): Script {
  const lines = [
    `printf '%s\\n' ${shQuoted(marks.start)}`,
    // 끊겨도 시작한 것은 끝까지 한다. 중간에 멈추면 원래 파일이 반쪽이다
    "trap '' HUP PIPE",
    `done=${shQuoted(marks.done)}`,
    'same() {',
    'if command -v cmp >/dev/null 2>&1; then cmp -s "$1" "$2"',
    'else s=$(cksum < "$1") && [ -n "$s" ] && [ "$s" = "$(cksum < "$2")" ]; fi',
    '}',
    'put() {',
    `[ -f "$1" ] && [ ! -L "$1" ] && [ -r "$1" ] || return ${REPLACE_EXIT.noTemp}`,
    `command -v cmp >/dev/null 2>&1 || command -v cksum >/dev/null 2>&1 || return ${REPLACE_EXIT.noCompare}`,
    `[ -f "$2" ] && [ ! -L "$2" ] || return ${REPLACE_EXIT.target}`,
    // 옮겨 담은 것을 견줄 수 있어야 한다. 읽을 수 없는 파일은 아래의 exec가 sh를 끝내 버린다
    `[ -r "$2" ] || return ${REPLACE_EXIT.notWritable}`,
    // 비우지 않고 열어 본다
    `( : >> "$2" ) 2>/dev/null || return ${REPLACE_EXIT.notWritable}`,
    `exec 4<> "$2" || return ${REPLACE_EXIT.notWritable}`,
    'out=$2',
    // 여기서부터는 이름이 아니라 연 파일에 쓴다. 검사 뒤에 링크로 바꿔 놓아도 다른 파일에 쓰지 않는다
    'if [ -e /proc/self/fd/4 ]; then',
    `[ "$(readlink /proc/self/fd/4; echo x)" = "$2\nx" ] || return ${REPLACE_EXIT.target}`,
    'out=/proc/self/fd/4',
    'fi',
    `cat < "$1" > "$out" && same "$1" "$out" || return ${REPLACE_EXIT.broken}`,
    'touch -r "$1" "$out" 2>/dev/null',
    'rm -f "$1"',
    'return 0',
    '}',
    ...pairs.map(({ temp, target }, n) => `( put ${shQuoted(temp)} ${shQuoted(target)} ); printf '%s %s %s\\n' "$done" ${n} "$?"`)
  ]
  return { label: '업로드 덮어쓰기', script: `${lines.join('\n')}\n`, requester: 'user', risk: 'change' }
}
