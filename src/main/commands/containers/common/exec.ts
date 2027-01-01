// 컨테이너 안의 셸. pty가 있는 채널에 이 글을 띄우면 그 채널이 곧 컨테이너의 셸이다(exit하면 채널이 끝난다).
// 시작 표시 앞의 글(로그인 셸의 말, sudo의 물음)은 화면에 보내지 않는다. tmux를 쓰지 않는다.
// docker는 exec를 띄운 쪽이 끊겨도 컨테이너 안의 셸을 남긴다. 그래서 터미널이 끊긴 것(HUP)을 받으면 그 셸을 끝낸다
import { randomBytes } from 'node:crypto'
import { containerShellWatchSec } from '../../../config/containers'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import { asRoot, type Marks } from '../../files/common/admin'
import type { DockerPlaces } from '../places'
import { rootMayRun, setup, trusted, use } from './frame'

/** bash가 있으면 bash, 없으면 sh. 둘 다 없는 컨테이너면 docker가 한 말이 남는다 */
const INSIDE = 'command -v bash >/dev/null 2>&1 && exec bash; exec sh'
const TERM = 'xterm-256color'
export const UNTRUSTED_TEXT = 'docker를 남이 바꿀 수 있는 자리라 실행하지 않았어요'

const ID = /^[0-9a-f]{64}$/
const check = (id: string): void => {
  if (!ID.test(id)) throw new TypeError('셸을 열 수 없는 값이에요')
}

/** 컨테이너 안에서: 표시를 가진 프로세스(그 셸과 거기서 띄운 것)에 HUP. 터미널을 닫은 것과 같아 nohup한 것은 남는다 */
const ending = (mark: string): string => `for p in /proc/[0-9]*; do tr '\\0' '\\n' < "$p/environ" 2>/dev/null | grep -qx ${shQuoted(`IDR_SHELL=${mark}`)} && kill -HUP "\${p#/proc/}" 2>/dev/null; done`

/**
 * outer가 아직 터미널을 가진 채 살아 있는지 보는 함수(alive)와 처음 본 값. `kill -0`은 거두지 않은 좀비에도 되고
 * (1번 프로세스가 거두지 않는 서버에서 dash의 바깥 셸이 고아가 된다), HUP이 안 와도 알아야 해서 stat을 본다:
 * 상태가 Z가 아니고, 터미널 번호(끊기면 0)와 시작한 때(번호가 다시 쓰인 것)가 처음과 같아야 한다. /proc이 없으면(맥) kill -0
 */
export function aliveFunction(proc = '/proc'): string[] {
  return [
    // 이름(괄호) 뒤부터: $1 상태, $5 터미널, $20 시작한 때
    `seen() { l=; { read -r l < ${shQuoted(proc)}/"$o"/stat; } 2>/dev/null; set -- \${l##*) }; case $1 in Z|X|"") now=gone ;; *) t=$5; shift 19; now="$t $1" ;; esac; }`,
    `if [ -r ${shQuoted(proc)}/$$/stat ] || [ -d ${shQuoted(proc)}/self ]; then seen; born=$now; alive() { seen; [ "$now" != gone ] && [ "$now" = "$born" ]; }`,
    'else alive() { kill -0 "$o" 2>/dev/null; }; fi'
  ]
}

/**
 * sudo로 연 셸을 지켜보는 글. sudo-rs는 터미널이 끊긴 것(HUP)을 안으로 전하지 않아서 신호를 기다리지 않는다.
 * sudo를 띄운 바깥 셸(로그인 계정의 것, 끊기면 죽는다. 번호는 $1)이 없어졌으면 컨테이너 안의 셸을 끝내고,
 * 그래도 남은 docker(인자에 표시가 있다)를 끝낸다. 셸이 exit로 끝났으면 TERM을 받고 그만둔다
 */
function watching(call: string, id: string, mark: string): string {
  return [
    `trap 'kill "$s" 2>/dev/null; exit 0' TERM`,
    "trap '' HUP INT",
    'o=$1',
    ...aliveFunction(),
    `while alive; do sleep ${containerShellWatchSec} & s=$!; wait "$s"; done`,
    "trap '' TERM",
    `${call} ${id} sh -c ${shQuoted(ending(mark))}`,
    'sleep 1',
    `for p in /proc/[0-9]*; do tr '\\0' '\\n' < "$p/cmdline" 2>/dev/null | grep -qx ${shQuoted(`IDR_SHELL=${mark}`)} && kill "\${p#/proc/}" 2>/dev/null; done`
  ].join('; ')
}

/**
 * 컨테이너의 셸을 띄우고 기다린다. 끊겨서 끝났으면 남은 셸을 끝낸다. sudo가 이 프로세스 묶음을 마저 죽여도 돌게
 * setsid가 있으면 따로 띄운다
 */
function session(docker: string, host: string, id: string, watched = false): string[] {
  const mark = randomBytes(16).toString('hex')
  const call = `${docker} -H ${host} exec`
  // sudo가 프로세스 묶음을 죽여도 남게 setsid가 있으면 따로 띄운다
  const watch = watched ? ['idr_s=', 'command -v setsid >/dev/null 2>&1 && idr_s=setsid', `$idr_s /bin/sh -c ${shQuoted(watching(call, id, mark))} idr "$1" </dev/null >/dev/null 2>&1 & idr_w=$!`] : []
  return [
    'idr_hup=',
    "trap 'idr_hup=1' HUP TERM",
    ...watch,
    `${call} -it -e TERM=${TERM} -e IDR_SHELL=${mark} ${id} sh -c ${shQuoted(INSIDE)}`,
    'idr_rc=$?',
    'idr_s=',
    'command -v setsid >/dev/null 2>&1 && idr_s=setsid',
    `if [ -n "$idr_hup" ]; then ( trap '' HUP TERM INT; exec $idr_s ${call} ${id} sh -c ${shQuoted(ending(mark))} ) </dev/null >/dev/null 2>&1 & fi`,
    // 바깥 셸이 살아 있으면 보통의 끝이다. 끊긴 것이면 지켜보는 쪽이 마저 한다
    // 좀비가 된 바깥 셸은 살아 있는 것이 아니다
    ...(watched ? [`l=; { read -r l < "/proc/$1/stat"; } 2>/dev/null; case \${l##*) } in Z*) ;; *) [ -z "$idr_hup" ] && kill -0 "$1" 2>/dev/null && kill "$idr_w" 2>/dev/null ;; esac`] : []),
    'exit $idr_rc'
  ]
}

/** docker가 비었으면(믿을 수 없는 것) 까닭을 적고 끝낸다 */
const refuse = (marker: string): string => `if [ -z "$d" ]; then printf '%s' ${shQuoted(marker)}; echo ${shQuoted(UNTRUSTED_TEXT)}; exit 1; fi`

const meta = { label: '컨테이너 셸 열기', requester: 'user', risk: 'change' } as const

/** 일반 권한(root로 로그인한 것도) */
export function containerShellScript(docker: string, host: string, places: DockerPlaces, id: string, marker: string): Script {
  check(id)
  return { ...meta, script: [...setup(places), ...use(docker, host, places), refuse(marker), `printf '%s' ${shQuoted(marker)}`, ...session('"$d"', '"$h"', id)].join('\n') + '\n' }
}

/**
 * sudo로. 믿을 수 있는 docker인지는 sudo 앞의 셸이 본다(root만 바꿀 수 있는 자리인지는 누가 봐도 같다).
 * sudo의 인자는 서버의 sudo 기록에 남으므로 root에게는 docker 명령 한 줄만 준다.
 * DOCKER_*는 지우고 소켓은 정한 것
 */
export function containerShellAsRoot(sudo: string, docker: string, places: DockerPlaces, id: string, marks: Marks): Script {
  check(id)
  const root = [
    'unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_API_VERSION',
    'DOCKER_CONFIG=/var/empty/infradesk-none',
    'export DOCKER_CONFIG',
    ...session(shQuoted(docker), shQuoted(`unix://${places.rootSocket}`), id, true)
  ].join('; ')
  return {
    ...meta,
    script: ['set -f', 'PATH="$PATH:/usr/bin:/bin"', ...trusted(places), `d=${shQuoted(docker)}`, ...rootMayRun(places), refuse(marks.started), asRoot(sudo, marks, root, true)].join('\n')
  }
}
