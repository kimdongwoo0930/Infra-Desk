/** 로캘이 하나도 없는 서버는 셸에 친 한글이 깨진다. 하나라도 있으면 건드리지 않는다 */
export const LOCALE = 'if [ -z "$LC_ALL$LC_CTYPE$LANG" ] && locale -a 2>/dev/null | grep -qix -e C.UTF-8 -e C.utf8; then LC_CTYPE=C.UTF-8; export LC_CTYPE; fi'

/** 위에서부터 처음 찾은 것. 서버가 준 글은 명령에 넣지 않고 이 표에서 고르기만 한다. root가 아니면 줄마다 sudo를 붙인다 */
export const INSTALL = [
  { has: 'apt-get', manager: 'apt', lines: ['apt-get update', 'apt-get install -y tmux'] },
  { has: 'dnf', manager: 'dnf', lines: ['dnf install -y tmux'] },
  { has: 'yum', manager: 'yum', lines: ['yum install -y tmux'] },
  { has: 'apk', manager: 'apk', lines: ['apk add -U tmux'] }
] as const

/** 저장소의 tmux가 3.0보다 낮은 배포판의 마지막 큰 판 */
export const OLD_DISTROS = { ubuntu: 18, debian: 10, rhel: 8 } as const
