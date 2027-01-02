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

/**
 * limited 명령…: 서버에서 정한 초가 지나면 끝낸다. 데몬이 매달리면 docker도 멈춘다.
 * timeout이 없는 서버(맥)는 perl로. docker(Go)는 SIGALRM을 흘려보내서 alarm만 걸고 exec해서는 끝나지 않는다
 */
export const limited = ({ limitSec = containerServerTimeoutSec }: Pick<DockerPlaces, 'limitSec'>): string => {
  const watch = '$t=shift; $p=fork; exit 1 unless defined $p; unless($p){exec @ARGV; exit 127} $SIG{ALRM}=sub{kill "KILL",$p}; alarm $t; waitpid $p,0; exit($?&127 ? 124 : $?>>8)'
  return `limited() { if command -v timeout >/dev/null 2>&1; then timeout ${limitSec} "$@"; elif command -v perl >/dev/null 2>&1; then perl -e ${shQuoted(watch)} ${limitSec} "$@"; else "$@"; fi; }`
}

/** 어느 글이나 처음에 하는 것 */
export function setup(places: DockerPlaces): string[] {
  return [
    'export LC_ALL=C; root=',
    'set -f',
    asRoot(places),
    '[ -n "$root" ] || PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"',
    'unset DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_API_VERSION',
    limited(places)
  ]
}

/** 명령이 실패한 바로 뒤에: 시간을 넘겨 끝낸 것(coreutils와 perl 124, busybox 143)이면 slow, 아니면 $1 */
export const FAILED = 'failed() { case $? in 124|143) echo slow ;; *) echo "$1" ;; esac; }'

/** 답 하나를 표시로 감싼다. 빈 echo는 앞의 글이 줄을 바꾸지 않았을 때를 위한 것 */
export const framed = (...lines: string[]): string[] => ['echo', `echo ${BEGIN}`, ...lines, `echo ${END}`]

export const scriptOf = (places: DockerPlaces, lines: readonly string[]): string => [...setup(places), ...framed(...lines)].join('\n') + '\n'

/**
 * trusted 경로: 그 파일과 거쳐 가는 폴더·바로 가기를 하나씩 따라가며, 정한 계정의 것이고 남이 쓸 수 없는지 본다.
 * 맥의 ACL은 보지 않는다: ACL을 줄 수 있는 것은 주인이나 root라 우리가 믿는 계정이 일부러 연 경우뿐이다.
 * 마지막이 실행할 수 있는 파일이어야 한다. '..'은 바로 가기를 풀고 난 자리에서 올라간다
 */
export function trusted({ owners, above }: DockerPlaces, { name = 'trusted', also = '', group = '', anyOwner = false, anyWrite = false, last = '[ -f "$cur" ] && [ -x "$cur" ]' } = {}): string[] {
  // also: 글에서 정한 계정(로그인한 계정)의 것도 되게. 셸의 말 그대로 넣는다
  const mine = [...owners.filter((uid) => Number.isSafeInteger(uid) && uid >= 0), ...(also ? [also] : [])].join('|')
  const own = `${name}_own`
  return [
    `${own}() {`,
    above === undefined ? '' : `case ${shQuoted(`${above}/`)} in "\${1%/}/"*) return 0 ;; esac`,
    'set -- $(ls -ldn "$1" 2>/dev/null)',
    '[ $# -ge 3 ] || return 1',
    anyOwner ? '' : `case $3 in ${mine}) ;; *) return 1 ;; esac`,
    // 여섯째 글자는 group, 아홉째는 남이 쓰기
    ...(anyWrite
      ? // 누구의 것인지만 본다(안 된 까닭을 가를 때)
        []
      : anyOwner
      ? // 남이 쓸 수 있는 것만 본다. sticky 폴더(/tmp)는 남의 파일을 바꿀 수 없다
        ['case $1 in d???????w[tT]*) ;; ????????w*) return 1 ;; esac']
      : group
        ? // 혼자인 그룹의 쓰기는 받는다. ACL(+)이 있으면 그 자리는 다른 사람일 수 있다
          ['case $1 in ????????w*) return 1 ;; esac', `case $1 in ?????w*+) return 1 ;; ?????w*) [ -n ${group} ] && [ "$4" = ${group} ] || return 1 ;; esac`]
        : ['case $1 in ?????w*|????????w*) return 1 ;; esac']),
    '}',
    `${name}() {`,
    // bad: 윗폴더에서 막혔으면 /에서 몇 번째인지(0은 /). 링크나 ..를 지났으면 받은 경로와 어긋나서 비운다
    'rest=${1#/}; cur=; hops=0; bad=; tn=0; todd=',
    `${own} / || { bad=0; return 1; }`,
    'while [ -n "$rest" ]; do',
    'part=${rest%%/*}; case $rest in */*) rest=${rest#*/} ;; *) rest= ;; esac',
    'case $part in ""|.) continue ;; ..) cur=${cur%/*}; todd=1; continue ;; esac',
    'tn=$((tn+1))',
    'next=$cur/$part',
    'if [ -L "$next" ]; then',
    'tn=$((tn-1)); todd=1; hops=$((hops+1)); [ $hops -le 20 ] || return 1',
    'to=$(readlink "$next") || return 1',
    'case $to in /*) cur=; rest=${to#/}${rest:+/$rest} ;; *) rest=$to${rest:+/$rest} ;; esac',
    'continue',
    'fi',
    `${own} "$next" || { [ -z "$todd" ] && [ -n "$rest" ] && bad=$tn; return 1; }`,
    'cur=$next',
    'done',
    last,
    '}'
  ].filter(Boolean)
}

/** $d를 root가 불러도 되는지. 아니면 untrusted라고 적고 비운다. 시험만 above를 줘서, 정한 자리 밖의 경로는 믿을 수 있어도 부르지 않는다 */
export const rootMayRun = ({ system }: DockerPlaces): string[] => [
  `case $d in ${system.map((dir) => `${shQuoted(dir)}/docker`).join('|') || "''"}) ;; *) d= ;; esac`,
  '[ -n "$d" ] && trusted "$d" || { echo untrusted; d=; }'
]

/**
 * 읽는 글의 머리: $d(docker)와 $h(소켓)를 정한다. root는 준 경로를 다시 믿을 수 있는지 보고 정한 소켓만 쓴다.
 * 믿을 수 없으면 아무것도 부르지 않는다
 */
export function use(docker: string, host: string, places: DockerPlaces): string[] {
  return [
    ...trusted(places),
    `d=${shQuoted(docker)}; h=${shQuoted(host)}`,
    'if [ -n "$root" ]; then',
    `h=${shQuoted(`unix://${places.rootSocket}`)}`,
    ...rootMayRun(places),
    'fi'
  ]
}
