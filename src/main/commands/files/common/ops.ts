// 파일 지우기, 세기, 복사의 글. 경로는 shQuoted로만 넣고 옵션으로 읽히지 않게 --를 붙인다.
// 글이 진짜로 돌았는지는 start와 done으로 본다(SFTP만 주는 계정은 아무것도 하지 않고 0으로 끝날 수 있다)
import type { Script } from '../../run'
import { shQuoted } from '../../quote'
import { LINUX_NO_MOUNT } from '../linux/mounts'
import { MAC_NO_MOUNT } from '../mac/mounts'
import { protectedLines } from './protected'
import { stoppable } from './stoppable'

export interface OpMarks {
  start: string
  done: string
}

export const OP_EXIT = {
  /** 그 폴더에 들어갈 수 없다 */
  noFolder: 20,
  /** 폴더가 아니게 됐거나 없어졌다 */
  changed: 21,
  /** 앱에서 지우지 않는 곳: 로그인 폴더와 그 위, / 바로 아래 */
  protected: 22,
  /** 안에 연결된 디스크가 있다 */
  mounted: 23,
  /** 다 지우지 못했다 */
  partial: 24,
  /** 복사할 것이 없다 */
  noSource: 30,
  /** 임시 이름이 이미 있다 */
  taken: 31,
  /** 복사하다 실패했거나 멈췄다. 임시 이름은 지웠다 */
  notCopied: 32,
  /** 덮어쓸 파일이 원본과 같은 파일이다 */
  sameFile: 33
} as const

const say = (mark: string): string => `printf '%s\\n' ${shQuoted(mark)}`
const assign = (values: Record<string, string>): string[] => Object.entries(values).map(([name, value]) => `${name}=${shQuoted(value)}`)

const script = (label: string, risk: Script['risk'], lines: string[]): Script => ({ label, script: `${lines.join('\n')}\n`, requester: 'user', risk })
/** 앱이 그만두면 서버에서도 멈추는 읽기 글. root는 관리자 통로에서 도는 것 */
const scanning = (label: string, lines: string[], root: boolean): Script => ({ ...script(label, 'read', stoppable(lines, root)), stoppable: true })

/** 로그인한 계정의 uid. 훑는 글과 따로 먼저 묻는다 */
export const uidScript = (marks: OpMarks): Script => script('계정 확인', 'read', [say(marks.start), `printf 'uid %s\\n' "$(id -u)"`, say(marks.done)])

/**
 * 지금 폴더를 비운다(아래의 폴더까지). root로 지울 때 쓴다: rm -rf는 종류(busybox)에 따라 폴더를 경로로 다시 열어서,
 * 지우는 동안 남이 안의 폴더를 링크로 바꾸면 따라간다. 여기서는 한 칸씩 cd -P로 들어가고, 들어간 곳이 들어가려던 곳인지
 * 본 뒤에 그 안의 이름만 지운다. 지금 폴더는 누가 바꿔치기해도 달라지지 않는다
 */
const WALK = [
  'walk() {',
  'find . ! -name . -prune ! -type d -exec rm -f -- {} +',
  'for e in ./* ./.[!.]* ./..?*; do',
  '[ -d "$e" ] && [ ! -L "$e" ] || continue',
  'enter "${e#./}"',
  'done',
  '}',
  'enter() {',
  'w=$(pwd -P; printf x); w=${w%??}; w=${w%/}/$1',
  '( cd -P -- "./$1" 2>/dev/null || exit 1; h=$(pwd -P; printf x); [ "${h%??}" = "$w" ] || exit 1; walk )',
  'rmdir -- "./$1" 2>/dev/null',
  '}'
]

/** 파일이나 폴더의 inode 번호. 같은 이름의 다른 것으로 바뀌었는지 본다 */
const inodeOf = (path: string): string => `$(ls -di -- ${path} 2>/dev/null | { read -r a b; printf %s "$a"; })`

/** paths를 차례대로 "ino 번호 inode" */
const inodeLines = ['i=0', 'for f do', `printf 'ino %s %s\\n' "$i" "${inodeOf('"$f"')}"`, 'i=$((i + 1))', 'done']

export const inodeScript = (paths: string[], marks: OpMarks): Script =>
  script('지울 것 다시 보기', 'read', [say(marks.start), `set -- ${paths.map(shQuoted).join(' ')}`, ...inodeLines, say(marks.done)])

/** $r이나 그 안에 연결된 디스크가 없는 것이 확실할 때만 0 */
const noMount = ['if [ -r /proc/self/mountinfo ]; then', LINUX_NO_MOUNT, 'else', MAC_NO_MOUNT, 'fi']

/**
 * 폴더 하나를 통째로. parent/name을 지운다. 지우기 전에 서버에서도 지우지 않는 곳인지 본다.
 * asRoot(관리자 권한이거나 root 로그인)면 지우지 않는 곳이 더 많고, rm -rf 대신 한 칸씩 들어가며 지운다.
 * 앱이 뭐라고 했든 글이 도는 계정이 root면(알 수 없어도) 같게 한다.
 * home은 로그인한 사용자의 로그인 폴더(sudo 아래의 $HOME은 믿지 않는다)
 */
export const removeScript = (parent: string, name: string, marks: OpMarks, root?: { home: string }, inode?: string): Script =>
  script('폴더 삭제', 'danger', [
    say(marks.start),
    ...assign({ p: parent, n: name, ...(root && { u: root.home }) }),
    ...(root ? ['safe=1'] : ['case $(id -u 2>/dev/null) in ([1-9]*) safe=;; (*) safe=1;; esac']),
    // 여기로 잘못된 이름이 오면 rm이 폴더 전체로 간다. 앞에서 무엇을 보냈든 글이 스스로 막는다
    `case $n in ''|.|..|*/*) exit ${OP_EXIT.protected};; esac`,
    `cd -P -- "$p" 2>/dev/null || exit ${OP_EXIT.noFolder}`,
    `[ -d "./$n" ] && [ ! -L "./$n" ] || exit ${OP_EXIT.changed}`,
    // 이름 끝의 줄바꿈이 $( )에서 잘리지 않게 x를 붙였다 뗀다
    'r=$(pwd -P; printf x); r=${r%??}',
    'r=${r%/}/$n',
    `h=$(cd -P -- ${root ? '"$u"' : '"$HOME"'} 2>/dev/null && pwd -P)`,
    `case "$h/" in ("$r/"*) exit ${OP_EXIT.protected};; esac`,
    `case $r in /*/*) ;; *) exit ${OP_EXIT.protected};; esac`,
    'if [ -n "$safe" ]; then',
    ...protectedLines(OP_EXIT.protected),
    'fi',
    // 연결된 디스크가 없다고 확인될 때만 지운다
    ...noMount,
    `[ $? = 0 ] || exit ${OP_EXIT.mounted}`,
    // 살펴본 그 폴더인지 지우기 바로 앞에서 한 번 더
    ...(inode ? [`[ "${inodeOf('"./$n"')}" = ${shQuoted(inode)} ] || exit ${OP_EXIT.changed}`] : []),
    ...WALK,
    'if [ -n "$safe" ]; then enter "$n"; else rm -rf -- "./$n"; fi',
    `if [ -e "./$n" ] || [ -L "./$n" ]; then exit ${OP_EXIT.partial}; fi`,
    say(marks.done)
  ])

/**
 * 로그인한 계정의 uid를 찍고, 일반 권한으로 다 지울 수 없으면 blocked를 찍는다: 지울 것이 든 폴더에 쓸 수 없거나,
 * 안의 폴더를 다 보고 쓸 수 없다
 */
export const accessScript = (paths: string[], marks: OpMarks, root = false): Script =>
  scanning('삭제 권한 보기', [
    say(marks.start),
    `set -- ${paths.map(shQuoted).join(' ')}`,
    ...inodeLines,
    'for f do',
    'd=${f%/*}; [ -n "$d" ] || d=/',
    '[ -w "$d" ] && [ -x "$d" ] || echo blocked',
    // sticky 폴더에서는 내 것이 아니면 못 지운다
    'if [ -k "$d" ] && [ ! -O "$d" ] && [ ! -O "$f" ]; then echo blocked; fi',
    'if [ -d "$f" ] && [ ! -L "$f" ]; then',
    // 하나를 찾으면 find를 끈다. 큰 폴더를 끝까지 훑지 않게
    `find "$f" -type d -exec sh -c 'for x do [ -r "$x" ] && [ -w "$x" ] && [ -x "$x" ] || { echo blocked; kill "$PPID"; exit; }; done' _ {} + 2>/dev/null | head -n 1`,
    'r=$(cd -P -- "$f" 2>/dev/null && pwd -P)',
    'if [ -n "$r" ]; then',
    ...noMount,
    '[ $? = 0 ] || echo mounted',
    'fi',
    'fi',
    'done',
    say(marks.done)
  ], root)

/** 붙여넣기가 실패했을 때 권한 때문인지: 붙일 폴더(덮어쓰면 그 파일도)에 쓸 수 있고 원본을 다 읽을 수 있어야 한다 */
export const readableScript = (source: string, folder: string, over: string | undefined, marks: OpMarks, root = false): Script =>
  scanning('복사 권한 보기', [
    say(marks.start),
    ...assign({ s: source, d: folder, ...(over !== undefined && { o: over }) }),
    '[ -w "$d" ] && [ -x "$d" ] || echo blocked',
    ...(over === undefined ? [] : ['[ -w "$o" ] || echo blocked']),
    // 남은 자리가 원본보다 작으면 꽉 찬 것
    `a=$(df -Pk -- "$d" 2>/dev/null | awk 'NR == 2 { print $4 }'); n=$(du -sk -- "$s" 2>/dev/null | awk '{ print $1; exit }')`,
    '[ -n "$a" ] && [ -n "$n" ] && [ "$a" -lt "$n" ] && echo full',
    `if [ ! -L "$s" ]; then find "$s" \\( -type f -o -type d \\) -exec sh -c 'for x do [ -r "$x" ] || echo blocked; [ ! -d "$x" ] || [ -x "$x" ] || echo blocked; done' _ {} + 2>/dev/null | head -n 1; fi`,
    say(marks.done)
  ], root)

/** 폴더 안의 파일 수(max+1에서 멈춘다)와 용량(KiB) */
export const countScript = (path: string, max: number, marks: OpMarks, root = false): Script =>
  scanning('폴더 크기 세기', [
    say(marks.start),
    ...assign({ p: path }),
    `printf 'files %s\\n' "$(find "$p" ! -type d -print0 2>/dev/null | tr -dc '\\000' | head -c ${max + 1} | wc -c)"`,
    `printf 'kb %s\\n' "$(du -sk -- "$p" 2>/dev/null | awk '{ print $1; exit }')"`,
    say(marks.done)
  ], root)

/**
 * from을 새 폴더 temp(0700) 안의 item으로. 남이 쓸 수 있는 곳에 붙여도 들어간 폴더의 상대 이름으로만 써서 링크로
 * 바꿔치기한 곳에 쓰지 않는다. 링크는 링크로, 권한과 시각은 그대로. 표준 입력이 닫히면(취소, 끊김) cp를 멈추고 지운다.
 * openStdinScript로 보낸다
 */
export const copyScript = (from: string, temp: string, item: string, marks: OpMarks, root = false): Script =>
  script('복사', 'change', [
    // 끊긴 뒤에 글을 찍다가 죽으면 치우지 못한다
    "trap '' PIPE",
    say(marks.start),
    ...assign({ s: from, t: temp, i: item }),
    `[ -e "$s" ] || [ -L "$s" ] || exit ${OP_EXIT.noSource}`,
    `mkdir -m 700 -- "$t" || exit ${OP_EXIT.taken}`,
    `cd -P -- "$t" && [ -O . ] || exit ${OP_EXIT.taken}`,
    // 뒤에서 도는 것의 표준 입력은 /dev/null이 되어 채널을 3으로 옮겨 둔다. root로는 이미 3에 있다
    ...(root ? [] : ['exec 3<&0']),
    'cp -RPp -- "$s" "./$i" </dev/null 3<&- &',
    'cp=$!',
    '{ cat <&3; kill "$cp"; } >/dev/null 2>&1 &',
    'watch=$!',
    // root의 글은 표준 입력에서 읽히는데, 맥의 /bin/sh(bash 3.2)는 거기서 3을 닫으면 죽는다
    ...(root ? [] : ['exec 3<&-']),
    'wait "$cp"; r=$?',
    'kill "$watch" 2>/dev/null',
    'if [ "$r" != 0 ]; then',
    'find "./$i" -type d -exec chmod u+w {} + 2>/dev/null',
    'rm -rf -- "./$i"',
    'cd / && rmdir -- "$t"',
    `exit ${OP_EXIT.notCopied}`,
    'fi',
    say(marks.done)
  ])

/** 우리가 만든 임시 이름(.infradesk- + 16진수 24자)만 지운다 */
export const discardScript = (path: string, marks: OpMarks): Script =>
  script('임시 파일 삭제', 'change', [
    say(marks.start),
    ...assign({ t: path }),
    'b=${t##*/}; x=${b#.infradesk-}',
    `[ "$x" != "$b" ] && [ \${#x} = 24 ] || exit ${OP_EXIT.protected}`,
    `case $x in *[!0-9a-f]*) exit ${OP_EXIT.protected};; esac`,
    'find "$t" -type d -exec chmod u+w {} + 2>/dev/null',
    'rm -rf -- "$t"',
    say(marks.done)
  ])

/** 덮어쓰기 전에: 원본과 다른 파일인지 보고, 새 내용(temp)과 지금 내용(target)의 cksum을 찍는다 */
export const sumsScript = (source: string, temp: string, target: string, marks: OpMarks): Script =>
  script('덮어쓰기 확인', 'read', [
    say(marks.start),
    ...assign({ s: source, t: temp, d: target }),
    `if [ "$s" -ef "$d" ]; then exit ${OP_EXIT.sameFile}; fi`,
    `printf 'new %s\\n' "$(cksum < "$t")"`,
    `printf 'old %s\\n' "$(cksum < "$d")"`,
    say(marks.done)
  ])
