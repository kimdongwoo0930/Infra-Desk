// 관리자 권한(sudo)에 보내는 글. 맥과 리눅스가 같고 sftp-server의 자리만 다르다.
// sudo는 이름이나 절대 경로를 받는다(시험은 가짜의 절대 경로를 넘긴다). 비밀번호는 어떤 글에도 넣지 않는다
import type { Script } from '../../run'
import { shQuoted } from '../../quote'
import { LINUX_SFTP_SERVERS } from '../linux/sftpServer'
import { MAC_SFTP_SERVERS } from '../mac/sftpServer'

export const SFTP_SERVERS: readonly string[] = [...LINUX_SFTP_SERVERS, ...MAC_SFTP_SERVERS]

/** 무엇을 할 수 있는 계정인지 본다. 한 줄에 하나씩: uid N, os 이름, sudo none|nopass|password, server 번호 */
export function probeScript(sudo: string): Script {
  const program = shQuoted(sudo)
  return {
    label: '관리자 권한 확인',
    script: [
      `printf 'uid %s\\n' "$(id -u)"`,
      `printf 'os %s\\n' "$(uname -s)"`,
      `if ! command -v ${program} >/dev/null 2>&1; then echo 'sudo none'`,
      `elif ${program} -n true </dev/null >/dev/null 2>&1; then echo 'sudo nopass'`,
      `else echo 'sudo password'; fi`,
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
 * root의 /bin/sh가 시작 표시를 찍고 inner를 돈다. -S는 비밀번호를 표준 입력에서 읽게, -p는 물음을 우리 글로.
 * 로그인 셸의 표준 입력이 채널로 남아야 해서 run.ts의 openStdinScript로 보낸다
 */
const asRoot = (sudo: string, marks: Marks, inner: string): string =>
  `exec ${shQuoted(sudo)} -S -p ${shQuoted(marks.prompt)} -- /bin/sh -c ${shQuoted(`printf '%s' ${shQuoted(marks.started)}\n${inner}`)}\n`

/** sftp-server를 root로. path는 SFTP_SERVERS의 것만 */
export const adminSftpScript = (sudo: string, marks: Marks, path: string): Script => ({
  label: '관리자 권한으로 파일 열기',
  script: asRoot(sudo, marks, `exec ${shQuoted(path)}`),
  requester: 'user',
  risk: 'read'
})

/**
 * 글을 root로. 시작하자마자 표준 입력을 버린다: sudo가 묻지 않아(NOPASSWD, 캐시) 남은 입력이
 * 다음 명령으로 흘러 파일에 적히면 안 된다
 */
export const adminScript = (sudo: string, marks: Marks, { label, script, logged, risk }: Script): Script => ({
  label: `관리자 권한으로 ${label}`,
  script: asRoot(sudo, marks, `exec </dev/null\n${script}`),
  ...(logged && { logged: asRoot(sudo, marks, `exec </dev/null\n${logged}`) }),
  requester: 'user',
  risk
})
