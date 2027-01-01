// docker에 보내는 글의 머리말과 공통 조각. OS가 달라도 같다. 같은 글을 일반 권한과 root가 돌린다:
// 글 안에서 uid가 0인지 보고, 0이면 정한 자리의 믿을 수 있는 docker만 정한 소켓으로 부른다.
// 서버의 오류 글은 밖으로 내지 않는다. 값은 shQuoted로만 넣는다
import { containerServerTimeoutSec } from '../../../config/containers'
import { shQuoted } from '../../quote'
import type { DockerPlaces } from '../places'

export const BEGIN = '@@infradesk:begin'
export const END = '@@infradesk:end'

/**
 * root로 돌 때: 찾는 곳을 새로 정하고, sudo가 남겨 줄 수 있는 사용자의 docker 설정(DOCKER_*, ~/.docker)을 따르지 않는다.
 * 누구나 쓸 수 있는 곳이 아니어야 해서 설정 폴더는 /var/empty 아래의 없는 것
 */
const asRoot = ({ id }: DockerPlaces): string => [
  `if [ "$(${id === undefined ? 'id' : shQuoted(id)} -u)" = 0 ]; then root=1; PATH=/usr/bin:/bin:/usr/sbin:/sbin:/run/current-system/sw/bin; export PATH`,
  'unset DOCKER_HOST DOCKER_CONTEXT; DOCKER_CONFIG=/var/empty/infradesk-none; export DOCKER_CONFIG; fi'
].join('; ')

function head(places: DockerPlaces): string[] {
  return [
    'export LC_ALL=C; root=',
    'set -f',
    asRoot(places),
    '[ -n "$root" ] || PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"',
    'unset DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_API_VERSION',
    // 데몬이 매달리면 docker도 멈춘다. timeout이 없는 서버(맥)는 채널을 닫는 것으로만
    `limit=; command -v timeout >/dev/null 2>&1 && limit='timeout ${containerServerTimeoutSec}'`,
    'echo',
    `echo ${BEGIN}`
  ]
}

/** 명령이 실패한 바로 뒤에: timeout이 끝낸 것(coreutils 124, busybox 143)이면 slow, 아니면 $1 */
export const FAILED = 'failed() { case $? in 124|143) echo slow ;; *) echo "$1" ;; esac; }'

export const scriptOf = (places: DockerPlaces, lines: readonly string[]): string => [...head(places), ...lines, `echo ${END}`].join('\n') + '\n'

/**
 * trusted 경로: 그 파일과 거쳐 가는 폴더·바로 가기를 하나씩 따라가며, 정한 계정의 것이고 남이 쓸 수 없는지 본다.
 * 마지막이 실행할 수 있는 파일이어야 한다. '..'은 바로 가기를 풀고 난 자리에서 올라간다
 */
export function trusted({ owners, above }: DockerPlaces): string[] {
  const mine = owners.filter((uid) => Number.isSafeInteger(uid) && uid >= 0).join('|')
  return [
    'own() {',
    above === undefined ? '' : `case ${shQuoted(`${above}/`)} in "\${1%/}/"*) return 0 ;; esac`,
    'set -- $(ls -ldn "$1" 2>/dev/null)',
    '[ $# -ge 3 ] || return 1',
    `case $3 in ${mine}) ;; *) return 1 ;; esac`,
    // 여섯째 글자는 group, 아홉째는 남이 쓰기
    'case $1 in ?????w*|????????w*) return 1 ;; esac',
    '}',
    'trusted() {',
    'rest=${1#/}; cur=; hops=0',
    'own / || return 1',
    'while [ -n "$rest" ]; do',
    'part=${rest%%/*}; case $rest in */*) rest=${rest#*/} ;; *) rest= ;; esac',
    'case $part in ""|.) continue ;; ..) cur=${cur%/*}; continue ;; esac',
    'next=$cur/$part',
    'if [ -L "$next" ]; then',
    'hops=$((hops+1)); [ $hops -le 20 ] || return 1',
    'to=$(readlink "$next") || return 1',
    'case $to in /*) cur=; rest=${to#/}${rest:+/$rest} ;; *) rest=$to${rest:+/$rest} ;; esac',
    'continue',
    'fi',
    'own "$next" || return 1',
    'cur=$next',
    'done',
    '[ -f "$cur" ] && [ -x "$cur" ]',
    '}'
  ].filter(Boolean)
}

/**
 * 읽는 글의 머리: $d(docker)와 $h(소켓)를 정한다. root는 준 경로를 다시 믿을 수 있는지 보고 정한 소켓만 쓴다.
 * 믿을 수 없으면 아무것도 부르지 않는다
 */
export function use(docker: string, host: string, places: DockerPlaces): string[] {
  return [
    ...trusted(places),
    `d=${shQuoted(docker)}; h=${shQuoted(host)}`,
    `if [ -n "$root" ]; then h=${shQuoted(`unix://${places.rootSocket}`)}`,
    // 시험만 above를 준다. 정한 자리 밖의 경로는 믿을 수 있어도 부르지 않는다
    `case $d in ${places.system.map((dir) => `${shQuoted(dir)}/docker`).join('|') || "''"}) ;; *) d= ;; esac`,
    '[ -n "$d" ] && trusted "$d" || { echo untrusted; d=; }',
    'fi'
  ]
}
