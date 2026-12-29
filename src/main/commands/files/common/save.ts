// 올려 둔 임시 파일의 내용을 원래 파일에 옮겨 담는다. 맥과 리눅스가 같다.
// 원래 파일을 바꿔치기(mv)하지 않아서 inode, 소유자, 권한, 컨테이너의 파일 연결이 그대로다.
// 견주기와 옮겨 담기가 서버의 한 셸에서 이어진다. 따로 하면 그 사이에 원래 파일이 다른 것으로 바뀔 수 있다
import type { Script } from '../../run'
import { shQuoted } from '../../quote'
import { emptyOpened, sameAsOpened } from './opened'
import { onlyMine } from './private'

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

/** resolveScript: 시작 표시에 이것을 붙인 줄 뒤에 걸린 폴더를 '경로/'로 찍는다 */
export const REFUSED_MARK = '-refused'

/** resolveScript: 가는 길의 폴더가 없다 */
export const RESOLVE_GONE = 20

/** root로 쓸 때. uid는 로그인한 사용자 */
export interface AsRoot {
  uid?: number
}

/**
 * "남이 쓸 수 있다"를 정하는 하나뿐인 셸 함수. open_to_others 권한글자(ls -ldn) gid 경로: 0이면 남이 쓸 수 있다.
 * 모르면 남이 쓸 수 있는 쪽이다. 부르는 글의 변수와 겹치지 않게 이름은 _로 시작한다. set -f 안에서 부른다.
 * - others 쓰기는 늘 남이 쓸 수 있다
 * - 권한 글자를 못 읽었으면(10자보다 짧으면) 남이 쓸 수 있다
 * - 리눅스: 그룹 쓰기가 없으면 아니다(POSIX ACL의 쓰기는 mask로 그룹 자리에 보인다). 있으면 ACL(+)이 있거나 ls가 +를 찍는지
 *   모르면(busybox) 남이 쓸 수 있다. 로그인한 사용자 혼자 쓰는 그룹(우분투의 umask 0002)만 괜찮다. 혼자인지는 구성원 칸과
 *   계정·그룹의 전체 목록으로 본다(기본 그룹이 같은 계정은 구성원 칸에 없다). 그룹 0은 구성원 칸만 본다(RHEL의 operator 같은 계정)
 * - 맥: 그룹 쓰기는 0(wheel)·80(admin)만 괜찮다. ACL의 allow에 쓰는 권한이 있으면 남이 쓸 수 있고, 이때는 _by_acl=1이다.
 *   맥은 sticky보다 ACL의 delete_child를 먼저 볼 수 있어서 sticky여도 지나가지 않는다
 * - 그 밖: 그룹 쓰기는 0만. +가 있으면 남이 쓸 수 있다
 */
export const othersRule = (uid: number): string[] => [
  '_os=$(uname -s)',
  '_lsplus=; case $(ls --version 2>/dev/null) in *coreutils*) _lsplus=1;; esac',
  // 로그인한 사용자 혼자 쓰는 그룹인가. $1은 gid. 같은 gid는 한 번만 묻는다
  'ask_group() {',
  `_pw=$(getent passwd ${uid}) && _gr=$(getent group "$1") || return 1`,
  '_gid=$1',
  'IFS=:; set -- $_pw; _user=$1; _primary=$4; set -- $_gr; _gname=$1; _id=$3; _members=${4-}; unset IFS',
  '[ -n "$_user" ] && [ "$_id" = "$_gid" ] || return 1',
  'if [ "$_gid" = 0 ]; then',
  'IFS=,; for _x in $_members; do case $_x in root|"$_user") ;; *) unset IFS; return 1;; esac; done; unset IFS; return 0',
  'fi',
  '[ "$_primary" = "$_gid" ] && [ "$_gname" = "$_user" ] || return 1',
  `case $_members in ''|"$_user") ;; *) return 1;; esac`,
  // 목록을 못 받았거나 그 안에 내 줄이 없으면 다 받은 것이 아니다
  '_all=$(getent passwd) && [ -n "$_all" ] || return 1',
  `printf '%s\\n' "$_all" | awk -F: -v g="$_gid" -v u=${uid} '$3 == u { mine = 1 } $4 == g && $3 != u { other = 1 } END { exit !(mine && !other) }' || return 1`,
  '_all=$(getent group) && [ -n "$_all" ] || return 1',
  `printf '%s\\n' "$_all" | awk -F: -v g="$_gid" -v n="$_gname" -v u="$_user" '$3 == g { if (($1 "") == (n "")) mine = 1; else other = 1; if ($4 != "" && ($4 "") != (u "")) other = 1 } END { exit !(mine && !other) }'`,
  '}',
  'private_group() {',
  "case $1 in ''|*[!0-9]*) return 1;; esac",
  'eval "_pgc=\\${_pg_$1-}"',
  'case $_pgc in y) return 0;; n) return 1;; esac',
  '_key=$1',
  'if ask_group "$1"; then eval "_pg_$_key=y"; return 0; fi',
  'eval "_pg_$_key=n"; return 1',
  '}',
  // grep이 못 돌면 모르는 것이다
  'mac_acl_write() {',
  '_acl=$(ls -lde "$1") || return 0',
  `printf '%s\\n' "$_acl" | grep -Eq '^ *[0-9]+: .* allow ([a-z_]+,)*(write|append|add_file|add_subdirectory|delete|delete_child|writesecurity|chown)(,|$)'`,
  'case $? in 1) return 1;; esac',
  'return 0',
  '}',
  'open_to_others() {',
  '_by_acl=',
  'case $1 in ??????????*) ;; *) return 0;; esac',
  // 맥의 ACL은 권한 글자보다 먼저 본다. others 쓰기가 있는 sticky 폴더에 ACL도 있을 수 있다
  'if [ "$_os" = Darwin ] && mac_acl_write "$3"; then _by_acl=1; return 0; fi',
  'case $1 in ????????w*) return 0;; esac',
  'case $_os in',
  'Linux)',
  'case $1 in ?????w*) ;; *) return 1;; esac',
  'case $1 in *+) return 0;; esac',
  '[ -n "$_lsplus" ] || return 0',
  'if private_group "$2"; then return 1; fi',
  'return 0;;',
  'Darwin)',
  'case $1 in ?????w*) [ "$2" = 0 ] || [ "$2" = 80 ] || return 0;; esac',
  'return 1;;',
  '*)',
  'case $1 in *+) return 0;; esac',
  'case $1 in ?????w*) [ "$2" = 0 ] || return 0;; esac',
  'return 1;;',
  'esac',
  '}'
]

/**
 * 연 파일에 대고 쓸 수 없는 곳(/proc이 없는 macOS, 새로 만들기)에서 root로 쓰기 전에 본다: 그 파일까지의 폴더가 모두
 * root나 로그인한 사용자의 것이고 남이 쓸 수 없다(othersRule). 남이 링크로 바꿔 놓아 root가 다른 곳에 쓰는 것을 막는다.
 * sticky 폴더(/tmp)는 그 안의 다음 것이 root나 사용자의 것이면 남이 바꿀 수 없어서 지난다
 */
const folderWalk = (uid: number, mark?: string): string[] => {
  /** 걸린 폴더 $1을 찍고 끝낸다(mark가 있을 때). 끝에 /를 붙여 이름 끝의 줄바꿈이 남게 */
  const refuse = mark === undefined ? `exit ${SAVE_EXIT.unsafeFolder}` : `{ printf '%s\\n%s/\\n' ${shQuoted(mark)} "$p"; exit ${SAVE_EXIT.unsafeFolder}; }`
  return [
    'c=$to',
    'while [ "$c" != / ]; do',
    'p=${c%/*}; [ -n "$p" ] || p=/',
    'set -- $(ls -ldn "$p"); m=$1; o=$3; g=$4',
    `[ -n "$m" ] && { [ "$o" = 0 ] || [ "$o" = ${uid} ]; } || ${refuse}`,
    // 진짜 경로에는 링크가 없다. 있으면 본 뒤에 바꿔 놓은 것이다
    `case $m in l*) ${refuse};; esac`,
    'if open_to_others "$m" "$g" "$p"; then',
    // ACL로 연 곳은 sticky여도 안 된다
    `[ -z "$_by_acl" ] || ${refuse}`,
    `case $m in ?????????[tT]*) ;; *) ${refuse};; esac`,
    `if [ -e "$c" ] || [ -L "$c" ]; then set -- $(ls -ldn "$c"); [ "$3" = 0 ] || [ "$3" = ${uid} ] || ${refuse}; fi`,
    'fi',
    'c=$p',
    'done'
  ]
}
const folderGuard = (uid = 0): string[] => ['set -f', ...othersRule(uid), ...folderWalk(uid), 'set +f']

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
  /** 덮는 셸이 pid를 적는 곳. 앱이 먼저 만들어 둔다. 결과를 못 받았을 때 아직 도는지 본다(savingScript) */
  run?: string
  /** temp와 backup이 상대 이름일 때 그 폴더 */
  within?: string
}

/** 기록에는 내용의 cksum을 남기지 않는다. 짧은 비밀값이면 짐작해 맞춰 볼 수 있다 */
const masked = (script: Script, sums: string[]): Script => ({ ...script, logged: sums.reduce((text, sum) => text.replaceAll(shQuoted(sum), "'(가림)'"), script.script) })

/**
 * cat > 원래 는 먼저 파일을 비운다. 디스크가 꽉 차면 빈 파일이 남아서, 비우기 전에 원래 내용을 옮겨 두고
 * 쓴 것이 새 내용과 다르면 되돌린다. 제대로 끝나면(저장, 되돌림) 임시 파일 둘을 지운다
 */
export function overwriteScript({ temp, target, backup, expected, next, run, within }: Overwrite, marks: SaveMarks, root?: AsRoot): Script {
  // pid를 적은 것은 원래 내용의 사본과 함께만 지운다. 그것만 없으면 savingScript가 사본을 빈 것으로 보고 지울 수 있다
  const tidy = run === undefined ? 'rm -f "$from" "$kept"' : 'rm -f "$from" "$kept" "$run"'
  const write = (file: string): string[] => [
    `now=$(cksum <&4) && [ -n "$now" ] || exit ${SAVE_EXIT.noCksum}`,
    `[ "$now" = ${shQuoted(expected)} ] || exit ${SAVE_EXIT.changed}`,
    `${ours('"$kept"')} || exit ${SAVE_EXIT.noBackup}`,
    `if ! cat < ${file} > "$kept" || ! ${same('"$kept"', expected)}; then rm -f "$kept"; exit ${SAVE_EXIT.noBackup}; fi`,
    `if cat <&3 > ${file} && ${same(file, next)}; then`,
    tidy,
    written(marks, file),
    `elif cat < "$kept" > ${file} && ${same(file, expected)}; then`,
    tidy,
    `exit ${SAVE_EXIT.restored}`,
    `else exit ${SAVE_EXIT.broken}`,
    'fi'
  ]
  /**
   * write와 같은 일을 맥에서 로그인한 사용자의 권한으로. 비우기 전에 쓸 것과 읽을 것을 모두 열어 4번과 같은지 본다:
   * 5 새 내용을 쓴다, 6 원래 내용을 옮긴다, 7 쓴 것을 견준다, 8 되돌려 쓴다, 9 되돌린 것을 견준다
   */
  const writeOpened = [
    ...emptyOpened,
    `f=$(${sameAsOpened.id} <&4) && [ -n "$f" ] && [ "$f" = "$(${sameAsOpened.id} "$to")" ] || exit ${SAVE_EXIT.target}`,
    'exec 5<> "$to" 6< "$to" 7< "$to" 8<> "$to" 9< "$to"',
    ...[5, 6, 7, 8, 9].map((n) => `[ "$f" = "$(${sameAsOpened.id} <&${n})" ] || exit ${SAVE_EXIT.target}`),
    `now=$(cksum <&4) && [ -n "$now" ] || exit ${SAVE_EXIT.noCksum}`,
    `[ "$now" = ${shQuoted(expected)} ] || exit ${SAVE_EXIT.changed}`,
    `can_empty && ${ours('"$kept"')} || exit ${SAVE_EXIT.noBackup}`,
    `if ! cat <&6 > "$kept" || ! ${same('"$kept"', expected)}; then rm -f "$kept"; exit ${SAVE_EXIT.noBackup}; fi`,
    `if empty 5 && cat <&3 >&5 && [ "$(cksum <&7)" = ${shQuoted(next)} ]; then`,
    tidy,
    `printf '%s %s\\n' ${shQuoted(marks.done)} ${shQuoted(next)}`,
    `elif empty 8 && cat < "$kept" >&8 && [ "$(cksum <&9)" = ${shQuoted(expected)} ]; then`,
    tidy,
    `exit ${SAVE_EXIT.restored}`,
    `else exit ${SAVE_EXIT.broken}`,
    'fi'
  ]
  const script = command([
    `printf '%s\\n' ${shQuoted(marks.start)}`,
    // 끊겨도 시작한 것은 끝까지 한다. 중간에 멈추면 원래 파일이 반쪽이다
    "trap '' HUP PIPE",
    ...names({ from: temp, to: target, kept: backup, ...(run !== undefined && { run }) }),
    // 남이 쓸 수 있는 곳에 둔 것은 나만 들어가는 폴더 안의 것을 상대 이름으로 쓴다. 폴더를 바꿔치기해도 들어간 곳은 그대로다
    ...(within === undefined ? [] : [`cd -P -- ${shQuoted(within)} || exit ${SAVE_EXIT.noTemp}`, ...onlyMine(`exit ${SAVE_EXIT.noTemp}`, root !== undefined)]),
    `[ -r "$from" ] && [ -f "$from" ] && [ ! -L "$from" ] || exit ${SAVE_EXIT.noTemp}`,
    `exec 3< "$from" || exit ${SAVE_EXIT.noTemp}`,
    // 원래 내용을 옮기기 전에 적는다. 3번으로 새 내용을 연 채라 pid를 다시 쓴 남의 것과 헷갈리지 않는다
    ...(run === undefined ? [] : [`${ours('"$run"')} && { printf '%s\\n' $$ > "$run"; } 2>/dev/null || exit ${SAVE_EXIT.noBackup}`]),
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
    ...(root ? [...folderGuard(root.uid), ...write('"$to"')] : ['case $(uname -s) in', 'Darwin|*BSD)', ...writeOpened, ';;', '*)', ...write('"$to"'), ';;', 'esac']),
    'fi'
  ])
  return masked(script, [expected, next])
}

/**
 * run에 pid를 적은 저장의 글이 끝났는지. 끝났으면 done을 찍는다. 끄지 않는다. root의 글은 root로만 묻는다.
 * 그 pid가 있고 3번으로 그 글의 임시 파일(이름이 난수)을 열고 있으면 아직 돈다. /proc가 없는 곳은 lsof로 보고,
 * 아무것도 못 보면 도는 것으로 본다. 아직 pid를 적기 전이면 사본 자리를 먼저 없애고 다시 읽는다: 글은 pid를 적은 뒤에
 * 사본 자리를 보므로, 뒤늦게 시작해도 원래 파일에 손대지 않고 끝난다
 */
export function savingScript({ run, temp, backup }: { run: string; temp: string; backup: string }, { done }: Pick<SaveMarks, 'done'>): Script {
  const name = temp.slice(temp.lastIndexOf('/') + 1)
  const lines = [
    `done=${shQuoted(done)}`,
    ...names({ run, kept: backup }),
    // 남이 놓은 FIFO를 열고 멈추지 않게
    'peek() {',
    'p=; if [ -f "$run" ] && [ ! -L "$run" ]; then { read -r p < "$run"; } 2>/dev/null; fi',
    "case $p in ''|*[!0-9]*) p=;; esac",
    '}',
    'peek',
    'if [ -z "$p" ]; then',
    '[ -s "$kept" ] || { rm -f "$kept" 2>/dev/null; [ ! -e "$kept" ] || exit 0; }',
    'peek',
    'fi',
    'if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then',
    // 그 pid가 있는데 연 것을 볼 수 없으면 아직 도는 것으로 본다. 그사이 끝나서 없는 것은 끝난 것이다
    'if [ -e /proc/self/fd/0 ]; then [ -r "/proc/$p/fd" ] || ! kill -0 "$p" 2>/dev/null || exit 0',
    'f=$(readlink "/proc/$p/fd/3" 2>/dev/null)',
    // 3번이 있는데 가리키는 곳만 못 읽는 것도 도는 것이다
    '[ -n "$f" ] || [ ! -L "/proc/$p/fd/3" ] || exit 0',
    'else l=$(command -v lsof) || l=/usr/sbin/lsof; f=$("$l" -a -p "$p" -d cwd,3 -Fn 2>/dev/null | sed -n \'s/^n//p\')',
    '[ -n "$f" ] || exit 0',
    'fi',
    `case $f in *${shQuoted(`/${name}`)}*) exit 0;; esac`,
    'fi',
    `printf '%s\\n' "$done"`
  ]
  return { label: '저장 확인', script: `${lines.join('\n')}\n`, requester: 'user', risk: 'read' }
}

/**
 * root로 새 파일을 만들기 전과 이름을 붙이기 전에 본다: 위의 폴더를 남이 바꿀 수 없다.
 * 내용은 스크립트가 쓰지 않는다. SFTP로 만든 핸들에 바로 올린다
 */
export function guardScript(target: string, marks: SaveMarks, root: AsRoot, label?: string): Script {
  const script = command([`printf '%s\\n' ${shQuoted(marks.start)}`, ...names({ to: target }), ...folderGuard(root.uid), `printf '%s\\n' ${shQuoted(marks.done)}`])
  return label === undefined ? script : { ...script, label }
}

/**
 * root로 일하기 전에 path가 든 폴더의 진짜 자리를 찾는다. 링크를 하나씩 따라가며 그 링크와 그 위의 폴더를 남이 바꿀 수 없는지
 * 보고(링크의 권한 글자는 뜻이 없어서 주인만 본다), 찾은 진짜 경로도 folderGuard로 본다. 마지막 이름은 따라가지 않는다.
 * 일은 여기서 찾은 경로로 한다. 본 뒤에 링크가 다른 곳을 가리켜도 다른 폴더에 하지 않는다
 */
export function resolveScript(path: string, marks: SaveMarks, { uid = 0 }: AsRoot, label: string, siblings: string[] = [], closed = false): Script {
  const refused = `${marks.start}${REFUSED_MARK}`
  const refuse = (folder: string): string => `{ printf '%s\\n%s/\\n' ${shQuoted(refused)} ${folder}; exit ${SAVE_EXIT.unsafeFolder}; }`
  const script = command([
    `printf '%s\\n' ${shQuoted(marks.start)}`,
    ...names({ to: path }),
    'set -f',
    ...othersRule(uid),
    'guard() {',
    ...folderWalk(uid, refused),
    '}',
    'name=${to##*/}; rest=${to%/*}; real=; hops=0',
    'while [ -n "$rest" ]; do',
    'n=${rest%%/*}',
    'case $rest in */*) rest=${rest#*/};; *) rest=;; esac',
    "case $n in ''|.) continue;; ..) real=${real%/*}; continue;; esac",
    'next=$real/$n',
    'if [ -L "$next" ]; then',
    'hops=$((hops + 1))',
    `[ $hops -le 40 ] || exit ${SAVE_EXIT.unsafeFolder}`,
    'to=$next; guard',
    `set -- $(ls -ldn "$next"); [ "$3" = 0 ] || [ "$3" = ${uid} ] || ${refuse('"${real:-/}"')}`,
    't=$(readlink "$next"; echo x); t=${t%?x}; [ -n "$t" ] || exit ' + SAVE_EXIT.unsafeFolder,
    'case $t in /*) real=;; esac',
    'rest=$t${rest:+/$rest}',
    'continue',
    'fi',
    `[ -d "$next" ] || exit ${RESOLVE_GONE}`,
    'real=$next',
    'done',
    'to=$real/$name; guard',
    // path가 든 폴더 자체를 남이 쓸 수 있으면 sticky여도 안 한다
    ...(closed ? ['set -- $(ls -ldn "${real:-/}")', `if open_to_others "$1" "$4" "\${real:-/}"; then ${refuse('"${real:-/}"')}; fi`] : []),
    // 같은 폴더의 다른 이름들. 위의 폴더는 위에서 봤고, 남이 쓸 수 있는 sticky 폴더면 그 이름마다 주인을 본다
    ...(siblings.length
      ? [
          'set -- $(ls -ldn "${real:-/}")',
          'if open_to_others "$1" "$4" "${real:-/}"; then',
          `for n in ${siblings.map(shQuoted).join(' ')}; do`,
          'c=$real/$n',
          `if [ -e "$c" ] || [ -L "$c" ]; then set -- $(ls -ldn "$c"); [ "$3" = 0 ] || [ "$3" = ${uid} ] || ${refuse('"${real:-/}"')}; fi`,
          'done',
          'fi'
        ]
      : []),
    `printf '%s/\\n%s\\n' "$real" ${shQuoted(marks.done)}`
  ])
  return { ...script, label }
}

/**
 * root로 합칠 폴더들: 폴더이고 root나 사용자의 것이며 남이 쓸 수 없는지 한 번에 본다. 아닌 것은 'deny 번호'(first부터)
 */
export function closedScript(paths: string[], first: number, marks: SaveMarks, { uid = 0 }: AsRoot): Script {
  const script = command([
    `printf '%s\\n' ${shQuoted(marks.start)}`,
    'set -f',
    ...othersRule(uid),
    `n=${first}`,
    `for f in ${paths.map(shQuoted).join(' ')}; do`,
    'set -- $(ls -ldn "$f"); m=$1; o=$3; g=$4',
    `case $m in d*) { [ "$o" = 0 ] || [ "$o" = ${uid} ]; } && ! open_to_others "$m" "$g" "$f" || echo "deny $n";; *) echo "deny $n";; esac`,
    'n=$((n + 1))',
    'done',
    `printf '%s\\n' ${shQuoted(marks.done)}`
  ])
  return { ...script, label: '관리자 권한으로 합칠 폴더 확인' }
}
