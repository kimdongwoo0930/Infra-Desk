// 파일 지우기, 세기, 복사의 글. 경로는 shQuoted로만 넣고 옵션으로 읽히지 않게 --를 붙인다.
// 글이 진짜로 돌았는지는 start와 done으로 본다(SFTP만 주는 계정은 아무것도 하지 않고 0으로 끝날 수 있다)
import type { Script } from '../../run'
import { shQuoted } from '../../quote'
import { LINUX_NO_MOUNT } from '../linux/mounts'
import { MAC_NO_MOUNT } from '../mac/mounts'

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

/** 폴더 하나를 통째로. parent/name을 지운다. 지우기 전에 서버에서도 지우지 않는 곳인지 본다 */
export const removeScript = (parent: string, name: string, marks: OpMarks): Script =>
  script('폴더 삭제', 'danger', [
    say(marks.start),
    ...assign({ p: parent, n: name }),
    // 여기로 잘못된 이름이 오면 rm이 폴더 전체로 간다. 앞에서 무엇을 보냈든 글이 스스로 막는다
    `case $n in ''|.|..|*/*) exit ${OP_EXIT.protected};; esac`,
    `cd -P -- "$p" 2>/dev/null || exit ${OP_EXIT.noFolder}`,
    `[ -d "./$n" ] && [ ! -L "./$n" ] || exit ${OP_EXIT.changed}`,
    // 이름 끝의 줄바꿈이 $( )에서 잘리지 않게 x를 붙였다 뗀다
    'r=$(pwd -P; printf x); r=${r%??}',
    'r=${r%/}/$n',
    'h=$(cd -P -- "$HOME" 2>/dev/null && pwd -P)',
    `case "$h/" in ("$r/"*) exit ${OP_EXIT.protected};; esac`,
    `case $r in /*/*) ;; *) exit ${OP_EXIT.protected};; esac`,
    // 연결된 디스크가 없다고 확인될 때만 지운다
    'if [ -r /proc/self/mountinfo ]; then',
    `${LINUX_NO_MOUNT}\n[ $? = 0 ] || exit ${OP_EXIT.mounted}`,
    'else',
    `${MAC_NO_MOUNT}\n[ $? = 0 ] || exit ${OP_EXIT.mounted}`,
    'fi',
    'rm -rf -- "./$n"',
    `if [ -e "./$n" ] || [ -L "./$n" ]; then exit ${OP_EXIT.partial}; fi`,
    say(marks.done)
  ])

/** 폴더 안의 파일 수(max+1에서 멈춘다)와 용량(KiB) */
export const countScript = (path: string, max: number, marks: OpMarks): Script =>
  script('폴더 크기 세기', 'read', [
    say(marks.start),
    ...assign({ p: path }),
    `printf 'files %s\\n' "$(find "$p" ! -type d -print0 2>/dev/null | tr -dc '\\000' | head -c ${max + 1} | wc -c)"`,
    `printf 'kb %s\\n' "$(du -sk -- "$p" 2>/dev/null | awk '{ print $1; exit }')"`,
    say(marks.done)
  ])

/**
 * from을 새 폴더 temp(0700) 안의 item으로. 남이 쓸 수 있는 곳에 붙여도 들어간 폴더의 상대 이름으로만 써서 링크로
 * 바꿔치기한 곳에 쓰지 않는다. 링크는 링크로, 권한과 시각은 그대로. 표준 입력이 닫히면(취소, 끊김) cp를 멈추고 지운다.
 * openStdinScript로 보낸다
 */
export const copyScript = (from: string, temp: string, item: string, marks: OpMarks): Script =>
  script('복사', 'change', [
    // 끊긴 뒤에 글을 찍다가 죽으면 치우지 못한다
    "trap '' PIPE",
    say(marks.start),
    ...assign({ s: from, t: temp, i: item }),
    `[ -e "$s" ] || [ -L "$s" ] || exit ${OP_EXIT.noSource}`,
    `mkdir -m 700 -- "$t" || exit ${OP_EXIT.taken}`,
    `cd -P -- "$t" && [ -O . ] || exit ${OP_EXIT.taken}`,
    // 뒤에서 도는 것의 표준 입력은 /dev/null이 되어 채널을 3으로 옮겨 둔다
    'exec 3<&0',
    'cp -RPp -- "$s" "./$i" </dev/null 3<&- &',
    'cp=$!',
    '{ cat <&3; kill "$cp"; } >/dev/null 2>&1 &',
    'watch=$!',
    'exec 3<&-',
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
