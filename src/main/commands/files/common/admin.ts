// 관리자 권한(sudo)에 보내는 글. 맥과 리눅스가 같고 sftp-server의 자리만 다르다.
// sudo는 이름이나 절대 경로를 받는다(시험은 가짜의 절대 경로를 넘긴다). 비밀번호는 어떤 글에도 넣지 않는다
import type { Script } from '../../run'
import { shQuoted, shSplit } from '../../quote'
import { LINUX_SFTP_SERVERS } from '../linux/sftpServer'
import { MAC_SFTP_SERVERS } from '../mac/sftpServer'

export const SFTP_SERVERS: readonly string[] = [...LINUX_SFTP_SERVERS, ...MAC_SFTP_SERVERS]

/** root가 명령을 찾는 곳. 맥의 sudo는 사용자의 PATH를 물려줘서 정해 둔다(마지막은 NixOS) */
const ROOT_PATH = 'PATH=/usr/bin:/bin:/usr/sbin:/sbin:/run/current-system/sw/bin; export PATH'

/** sudo를 먼저 찾는 곳. 여기에 없을 때만 PATH에서 찾는다. 사용자의 PATH 앞에 둔 가짜에게 비밀번호를 주지 않는다 */
const SUDO_PLACES = ['/usr/bin/sudo', '/run/wrappers/bin/sudo', '/usr/local/bin/sudo']

/** 이름(sudo)이면 정한 곳부터 찾고, 그 밖(시험의 절대 경로)은 그대로 쓴다 */
const sudoOf = (sudo: string): { find: string[]; program: string } =>
  sudo === 'sudo'
    ? { find: ['s=sudo', `for f in ${SUDO_PLACES.join(' ')}; do`, '[ -x "$f" ] && { s=$f; break; }', 'done'], program: '"$s"' }
    : { find: [], program: shQuoted(sudo) }

/**
 * 무엇을 할 수 있는 계정인지 본다. 한 줄에 하나씩: uid N, os 이름, sudo none|nopass|password, server 번호.
 * 묻지도 않고 권한이 없다고 하면(sudo-rs) refused yes도. sudo는 password 그대로 둔다
 */
export function probeScript(sudo: string): Script {
  const { find, program } = sudoOf(sudo)
  return {
    label: '관리자 권한 확인',
    script: [
      `printf 'uid %s\\n' "$(id -u)"`,
      `printf 'os %s\\n' "$(uname -s)"`,
      ...find,
      `if ! command -v ${program} >/dev/null 2>&1; then echo 'sudo none'`,
      `elif e=$(LC_ALL=C; export LC_ALL; ${program} -k -n true </dev/null 2>&1 >/dev/null); then echo 'sudo nopass'`,
      `else echo 'sudo password'`,
      // 비밀번호를 묻겠다는 말이 같이 있으면 내려가지 않는다
      `case $e in *'a password is required'*|*'interactive authentication is required'*|*'a terminal is required'*) ;;`,
      `*'not in the sudoers'*|*'is not allowed to execute'*|*'is not allowed to run'*|*'may not run sudo'*|*"afraid I can't do that"*) echo 'refused yes' ;; esac`,
      'fi',
      'n=0',
      `for f in ${SFTP_SERVERS.map(shQuoted).join(' ')}; do`,
      `[ -x "$f" ] && { printf 'server %s\\n' "$n"; break; }`,
      'n=$((n + 1))',
      'done',
      'exit 0'
    ].join('\n') + '\n',
    requester: 'app',
    risk: 'read'
  }
}

/** 물음과 시작 표시. 부를 때마다 새 난수라 서버의 글과 겹치지 않는다 */
export interface Marks {
  prompt: string
  started: string
}

/**
 * sudo의 인자는 `ps`와 서버의 sudo 기록에 남는다. 그래서 root의 /bin/sh에게는 시작 표시를 찍는 짧은 글만 준다.
 * -k는 앞서 통과한 기억(캐시)을 쓰지 않게: 캐시는 연결마다 달라서, 쓰면 한 연결에서는 맞는지 모르고 다른 연결에서는 묻는다.
 * -S는 비밀번호를 표준 입력에서 읽게, -p는 물음을 우리 글로.
 * 로그인 셸의 표준 입력이 채널로 남아야 해서 run.ts의 openStdinScript로 보낸다
 */
/** stay: sudo를 띄운 셸이 남아 기다린다. root의 글은 그 셸의 번호를 $1로 받는다 */
export const asRoot = (sudo: string, marks: Marks, then: string, stay = false): string => {
  const { find, program } = sudoOf(sudo)
  const inner = `${ROOT_PATH}; printf '%s' ${shSplit(marks.started)}; ${then}`
  // 서버가 SHELLOPTS=xtrace를 주면 셸이 도는 글을 stderr에 찍는다. 물음이 그대로 찍히면 sudo가 묻지 않았는데 비밀번호를
  // 보내게 돼서, 물음은 둘로 나눠 적고 sudo를 부르기 전에 끈다
  const half = marks.prompt.length >> 1
  const prompt = `${shQuoted(marks.prompt.slice(0, half))}${shQuoted(marks.prompt.slice(half))}`
  const call = `${program} -k -S -p ${prompt} -- /bin/sh -c ${shQuoted(inner)}`
  return ['set +x', ...find, ...(stay ? [`${call} idr "$$"`, 'exit $?'] : [`exec ${call}`])].join('\n') + '\n'
}

/** sftp-server를 root로. path는 SFTP_SERVERS의 것만 */
export const adminSftpScript = (sudo: string, marks: Marks, path: string): Script => ({
  label: '관리자 권한으로 파일 열기',
  script: asRoot(sudo, marks, `exec ${shQuoted(path)}`),
  requester: 'user',
  risk: 'read'
})

/**
 * 시작 표시를 본 뒤 표준 입력으로 보낼 글. 한 덩어리로 다 읽힌 뒤에 돌아서 끊겨 반만 온 글은 돌지 않고,
 * 안의 명령이 남은 글을 표준 입력으로 먹지 않는다
 */
export const rootInput = (started: string, script: string, open = false): string =>
  // open: 글 뒤에도 입력을 열어 두고 3으로 넘긴다. 닫히는 것으로 그만두라는 것을 안다(복사)
  `${started}\n{ ${ROOT_PATH}\n${script}\n} ${open ? '3<&0 ' : ''}</dev/null\n${endOf(started)}\n`

/** 글의 끝 줄. 부를 때마다 새 난수에서 나와서 글 안의 이름과 겹치지 않는다 */
const endOf = (started: string): string => `${started}-end`

/**
 * root의 /bin/sh가 rootInput을 받는 짧은 글. 시작 줄까지는 버리고(묻지 않은 sudo에 비밀번호가 갔어도 명령으로 돌지 않는다),
 * 끝 줄까지 모은 뒤에 eval한다. 끝 줄이 안 오면 아무것도 돌지 않는다.
 * 셸이 표준 입력에서 글을 읽어 돌면 안 된다. 맥의 /bin/sh(bash 3.2)는 그때 그 입력의 버퍼를 3<&0과 나눠 가져서 3을 닫을 때 죽는다.
 * LC_ALL=C: 모은 글의 따옴표를 바이트로 읽는다(scriptLine과 같은 까닭). unset: 서버가 export해 둔 이름이면 모은 글이 자식의 환경에 실린다.
 * set +x +a: 서버가 켜 둔 xtrace는 모으는 글을 줄마다 다시 찍고, allexport는 모은 글을 환경에 싣는다
 */
const collect = (started: string): string =>
  [
    'set +x +a; LC_ALL=C; export LC_ALL; unset idr_on idr_ok idr_s idr_l; idr_on=; idr_ok=; idr_s=',
    'while IFS= read -r idr_l; do',
    `if [ -z "$idr_on" ]; then [ "$idr_l" = ${shQuoted(started)} ] && idr_on=1`,
    `elif [ "$idr_l" = ${shQuoted(endOf(started))} ]; then idr_ok=1; break`,
    'else idr_s="$idr_s$idr_l',
    '"; fi',
    'done',
    '[ -n "$idr_ok" ] || exit 2',
    'eval "$idr_s"'
  ].join('\n')

/** 글을 root로. sudo에게 주는 것은 /bin/sh뿐이고 글은 rootInput으로 보낸다. 기록에는 둘 다 남는다 */
export const adminScript = (sudo: string, marks: Marks, { label, script, logged, risk }: Script, requester: Script['requester'] = 'user'): Script => {
  const launcher = asRoot(sudo, marks, collect(marks.started))
  return {
    label: `관리자 권한으로 ${label}`,
    script: launcher,
    logged: launcher + rootInput(marks.started, logged ?? script),
    requester,
    risk
  }
}
