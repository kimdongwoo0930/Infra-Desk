// 올려 둔 임시 파일들의 내용을 원래 파일에 옮겨 담는다(업로드의 덮어쓰기). 맥과 리눅스가 같다.
// 저장(save.ts)처럼 원래 파일을 바꿔치기하지 않는다. 원래 내용의 사본은 만들지 않는다: 새 내용이 임시 파일에 온전히 있다
import type { Script } from '../../run'
import { shQuoted } from '../../quote'
import { emptyOpened, sameAsOpened } from './opened'
import { onlyMine } from './private'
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
  noCompare: 14,
  /** 임시 폴더에 못 들어갔거나 우리가 만든 그대로가 아니다 */
  folder: 15
} as const

/** 비우기 전의 실패: 원래 파일은 그대로다 */
export const UNTOUCHED_EXITS: readonly number[] = [REPLACE_EXIT.noTemp, REPLACE_EXIT.target, REPLACE_EXIT.notWritable, REPLACE_EXIT.noCompare, REPLACE_EXIT.folder]

export interface Pair {
  temp: string
  /** 가는 길에 링크가 없는 경로 */
  target: string
}

/**
 * 임시 파일이 있는 폴더에 들어간다. 이름으로 다시 열면 폴더에 쓸 수 있는 남이 그 사이에 링크와 맞바꿀 수 있어서,
 * 들어간 뒤에는 상대 이름으로만 쓴다(폴더를 바꿔치기해도 들어간 곳은 그대로고, 그 안에는 나만 넣는다).
 * onlyMine은 주인만 봐서 모자라다: 내 것이지만 남이 쓸 수 있는 다른 폴더를 우리 이름으로 옮겨 놓을 수 있다.
 * 남의 쓰기 권한이 있으면 우리가 만든 것이 아니다. 고쳐 보지 않고(chmod하면 남의 폴더의 권한을 바꾼다) 바로 거절한다
 */
const ENTER = [
  'enter() {',
  `cd -P -- "$1" 2>/dev/null || return ${REPLACE_EXIT.folder}`,
  ...onlyMine(`return ${REPLACE_EXIT.folder}`, false),
  `case $(ls -ld .) in ?????w*|????????w*) return ${REPLACE_EXIT.folder};; esac`,
  '}'
]

/**
 * 시작 표시 뒤에 쌍마다 '끝표시 번호 값' 한 줄을 찍는다. 값이 0이면 옮겨 담고 임시 파일을 지운 것.
 * 경로는 한 번씩만 적는다(로그인 셸에 주는 글의 인자 상한)
 */
export function replaceScript(pairs: Pair[], marks: SaveMarks): Script {
  /** 폴더 → 그 안의 임시 파일들. 번호는 pairs의 것 */
  const folders = new Map<string, string[]>()
  for (const [n, { temp, target }] of pairs.entries()) {
    const slash = temp.lastIndexOf('/')
    const dir = temp.slice(0, slash) || '/'
    const puts = folders.get(dir) ?? []
    folders.set(dir, puts)
    puts.push(`( put ${shQuoted(`./${temp.slice(slash + 1)}`)} ${shQuoted(target)} ); printf '%s %s %s\\n' "$done" ${n} "$?"`)
  }
  const lines = [
    `printf '%s\\n' ${shQuoted(marks.start)}`,
    // 끊겨도 시작한 것은 끝까지 한다. 중간에 멈추면 원래 파일이 반쪽이다
    "trap '' HUP PIPE",
    `done=${shQuoted(marks.done)}`,
    'same() {',
    'if command -v cmp >/dev/null 2>&1; then cmp -s "$1" "$2"',
    'else s=$(cksum < "$1") && [ -n "$s" ] && [ "$s" = "$(cksum < "$2")" ]; fi',
    '}',
    ...ENTER,
    'os=$(uname -s)',
    ...emptyOpened,
    // /proc이 없는 맥(BSD). 4번이 그 이름의 파일인지 보고, 비우기와 쓰기와 견주기를 모두 연 것에 한다
    'opened() {',
    `f=$(${sameAsOpened.id} <&4) && [ -n "$f" ] && [ "$f" = "$(${sameAsOpened.id} "$2")" ] || return ${REPLACE_EXIT.target}`,
    `exec 5< "$2" || return ${REPLACE_EXIT.notWritable}`,
    `[ "$f" = "$(${sameAsOpened.id} <&5)" ] || return ${REPLACE_EXIT.target}`,
    `can_empty || return ${REPLACE_EXIT.notWritable}`,
    `echo 2>/dev/null > "$1.began" || return ${REPLACE_EXIT.noTemp}`,
    `empty 4 && cat < "$1" >&4 && cmp -s "$1" - <&5 || return ${REPLACE_EXIT.broken}`,
    'touch -h -r "$1" "$2" 2>/dev/null',
    'rm -f "$1" "$1.began"',
    '}',
    'put() {',
    // 폴더에 못 들어갔거나 내 것이 아니다
    '[ "$here" = 0 ] || return "$here"',
    `[ -f "$1" ] && [ ! -L "$1" ] && [ -r "$1" ] || return ${REPLACE_EXIT.noTemp}`,
    `command -v cmp >/dev/null 2>&1 || command -v cksum >/dev/null 2>&1 || return ${REPLACE_EXIT.noCompare}`,
    `[ -f "$2" ] && [ ! -L "$2" ] || return ${REPLACE_EXIT.target}`,
    // 옮겨 담은 것을 견줄 수 있어야 한다. 읽을 수 없는 파일은 아래의 exec가 sh를 끝내 버린다
    `[ -r "$2" ] || return ${REPLACE_EXIT.notWritable}`,
    // 비우지 않고 열어 본다
    `( : >> "$2" ) 2>/dev/null || return ${REPLACE_EXIT.notWritable}`,
    `exec 4<> "$2" || return ${REPLACE_EXIT.notWritable}`,
    'if [ ! -e /proc/self/fd/4 ]; then case $os in Darwin|*BSD) opened "$1" "$2"; return;; esac; fi',
    'out=$2',
    // 여기서부터는 이름이 아니라 연 파일에 쓴다. 검사 뒤에 링크로 바꿔 놓아도 다른 파일에 쓰지 않는다
    'if [ -e /proc/self/fd/4 ]; then',
    `[ "$(readlink /proc/self/fd/4; echo x)" = "$2\nx" ] || return ${REPLACE_EXIT.target}`,
    'out=/proc/self/fd/4',
    'fi',
    // 비우기 시작했다는 표시. 이것이 없으면 원래 파일에 손대지 않은 것이다
    `echo 2>/dev/null > "$1.began" || return ${REPLACE_EXIT.noTemp}`,
    `cat < "$1" > "$out" && same "$1" "$out" || return ${REPLACE_EXIT.broken}`,
    'touch -r "$1" "$out" 2>/dev/null',
    'rm -f "$1" "$1.began"',
    'return 0',
    '}',
    // run: 이 폴더의 것을 덮을 셸의 pid. 결과를 못 받은 앱이 아직 도는지 본다(runningScript). 뒤의 폴더도 지켜지게
    // 덮기 시작하기 전에 모든 폴더에 적는다. 이 셸의 지금 폴더로 보므로 하위 셸에서 들어가지 않는다
    ...[...folders.keys()].flatMap((dir, n) => [`d${n}=${shQuoted(dir)}`, `enter "$d${n}" 2>/dev/null && echo $$ 2>/dev/null > ./run`]),
    ...[...folders.values()].flatMap((puts, n) => [
      `enter "$d${n}"; here=$?; entered=$here`,
      `[ "$here" != 0 ] || [ -s ./run ] || here=${REPLACE_EXIT.noTemp}`,
      ...puts,
      // 적다 만 빈 것도 지운다. 남으면 폴더를 치우지 못한다
      '[ "$entered" != 0 ] || rm -f ./run'
    ])
  ]
  return { label: '업로드 덮어쓰기', script: `${lines.join('\n')}\n`, requester: 'user', risk: 'change' }
}

/**
 * folder에 pid를 적은 덮어쓰기가 끝났는지. 끝났으면 done을 찍는다. 끄지 않는다.
 * 그 pid가 있고 지금 폴더가 우리 임시 폴더 이름의 모양이면 아직 돈다(한 글이 폴더 여럿을 돈다). 경로 전체를 견주지
 * 않는 것은 lsof가 LC_ALL=C에서 한글을 \\xed처럼 찍기 때문이다. /proc가 있는 곳은 같은 사용자의 살아 있는 셸이면
 * 지금 폴더가 읽히므로, 읽히지 않으면 끝난 것이다(거두지 않은 좀비에도 kill -0은 된다). /proc가 없는 곳만 지금 폴더를
 * 못 보면 pid만 본다
 */
export function runningScript(folder: string, { done }: Pick<SaveMarks, 'done'>): Script {
  const lines = [
    `done=${shQuoted(done)}`,
    `cd -P -- ${shQuoted(folder)} 2>/dev/null || { printf '%s\\n' "$done"; exit 0; }`,
    // 남이 놓은 FIFO를 열고 멈추지 않게
    'p=; if [ -f ./run ] && [ ! -L ./run ]; then { read -r p < ./run; } 2>/dev/null; fi',
    "case $p in ''|*[!0-9]*) p=;; esac",
    'if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then',
    'if [ -e /proc/self/cwd ]; then c=$(readlink "/proc/$p/cwd" 2>/dev/null)',
    'else l=$(command -v lsof) || l=/usr/sbin/lsof; c=$("$l" -a -p "$p" -d cwd -Fn 2>/dev/null | sed -n \'s/^n//p\')',
    '[ -n "$c" ] || exit 0',
    'fi',
    `case \${c##*/} in .infradesk-${'?'.repeat(24)}) exit 0;; esac`,
    'fi',
    `printf '%s\\n' "$done"`
  ]
  return { label: '덮어쓰기 확인', script: `${lines.join('\n')}\n`, requester: 'user', risk: 'read' }
}
