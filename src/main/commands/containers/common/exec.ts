// 컨테이너 안의 셸. pty가 있는 채널에 이 글을 띄우면 그 채널이 곧 컨테이너의 셸이다(exit하면 채널이 끝난다).
// 시작 표시 앞의 글(로그인 셸의 말, sudo의 물음)은 화면에 보내지 않는다. tmux를 쓰지 않는다.
// docker는 exec를 띄운 쪽이 끊겨도 컨테이너 안의 셸을 남긴다. 그래서 곁에 지켜보는 글을 띄워 끊기면 그 셸을 끝낸다
import { containerGoneExit, containerNoShellExit } from '../../../../shared/config/containers'
import { randomBytes } from 'node:crypto'
import { containerShellEndSec, containerShellWatchSec } from '../../../config/containers'
import { shQuoted, shSplit } from '../../quote'
import type { Script } from '../../run'
import { asRoot, type Marks } from '../../files/common/admin'
import type { DockerPlaces } from '../places'
import { limited, rootMayRun, setup, trusted, use } from './frame'

/**
 * docker가 쓰는 떼기 글쇠. 기본값(Ctrl+P, Ctrl+Q)은 HUP 없이 떨어져 셸이 남고 Ctrl+P(앞 명령)가 한 번에 안 먹는다.
 * 사람이 칠 일이 없는 차례로
 */
const DETACH_KEYS = 'ctrl-@,ctrl-^,ctrl-_,ctrl-@'
/** 끊긴 뒤 남은 셸을 끝내는 exec를 기다리는 초 */
const ENDING_LIMIT_SEC = containerShellEndSec

/** bash가 있으면 bash, 없으면 sh. 둘 다 없는 컨테이너면 docker가 한 말이 남는다 */
const INSIDE = 'command -v bash >/dev/null 2>&1 && exec bash; exec sh'
const TERM = 'xterm-256color'
export const UNTRUSTED_TEXT = 'docker를 남이 바꿀 수 있는 자리라 실행하지 않았어요'

const ID = /^[0-9a-f]{64}$/
const check = (id: string): void => {
  if (!ID.test(id)) throw new TypeError('셸을 열 수 없는 값이에요')
}

/** 컨테이너 안에서: 표시를 물려받은 프로세스 모두(그 셸, 거기서 띄운 것, 떼어 띄운 것까지)에 HUP. HUP을 무시하는 것만 남는다 */
const ending = (mark: string): string => `for p in /proc/[0-9]*; do tr '\\0' '\\n' < "$p/environ" 2>/dev/null | grep -qx ${shQuoted(`IDR_SHELL=${mark}`)} && kill -HUP "\${p#/proc/}" 2>/dev/null; done`

/**
 * outer가 아직 터미널을 가진 채 살아 있는지 보는 함수(alive)와 처음 본 값. `kill -0`은 거두지 않은 좀비에도 되고
 * (1번 프로세스가 거두지 않는 서버에서 dash의 바깥 셸이 고아가 된다), HUP이 안 와도 알아야 해서 상태와 터미널을 본다:
 * 좀비가 아니고, 터미널(끊기면 없어진다)이 처음과 같아야 한다. /proc에서는 시작한 때(번호가 다시 쓰인 것)도 견준다.
 * /proc이 없으면(맥) ps
 */
export function aliveFunction(proc = '/proc'): string[] {
  return [
    // stat의 이름(괄호) 뒤부터: $1 상태, $5 터미널, $20 시작한 때
    `if [ -r ${shQuoted(proc)}/$$/stat ] || [ -d ${shQuoted(proc)}/self ]; then seen() { l=; { read -r l < ${shQuoted(proc)}/"$o"/stat; } 2>/dev/null; set -- \${l##*) }; case $1 in Z|X|"") now=gone ;; *) t=$5; shift 19; now="$t $1" ;; esac; }`,
    // ps의 "??"(터미널 없음)가 파일 이름으로 풀리지 않게
    `else seen() { set -f; set -- $(ps -o stat= -o tty= -p "$o" 2>/dev/null); set +f; case $1 in Z*|"") now=gone ;; *) now=$2 ;; esac; }; fi`,
    'seen; born=$now',
    'alive() { seen; [ "$now" != gone ] && [ "$now" = "$born" ]; }'
  ]
}

/**
 * 셸을 지켜보는 글. docker는 exec를 띄운 쪽이 끊겨도 컨테이너 안의 셸을 남기고, 터미널이 끊긴 것(HUP)은 안에 닿지
 * 않을 수 있어(sudo-rs, docker가 입력의 끝을 먼저 보는 것) 신호를 기다리지 않는다. 남은 것을 끝내는 곳은 여기 하나다.
 * 터미널을 쥔 바깥 셸(sudo면 sudo를 띄운 것. 번호는 $1)이 없어졌거나 터미널을 잃었으면 컨테이너 안의 셸을 끝내고,
 * 그래도 남은 docker(인자에 표시가 있다)를 끝낸다. 셸이 exit로 끝났으면 TERM을 받고 그만둔다
 */
/** $1은 지켜볼 셸, $2는 docker, $3은 소켓. 새 셸이라 앞 글의 변수는 없다 */
function watching(id: string, mark: string): string {
  const call = '"$2" -H "$3" exec'
  return [
    limited({ limitSec: ENDING_LIMIT_SEC } as DockerPlaces),
    `trap 'kill "$s" 2>/dev/null; exit 0' TERM`,
    "trap '' HUP INT",
    'o=$1',
    ...aliveFunction(),
    `while alive; do sleep ${containerShellWatchSec} & s=$!; wait "$s"; done`,
    "trap '' TERM",
    `limited ${call} ${id} sh -c ${shQuoted(ending(mark))}`,
    'sleep 1',
    `for p in /proc/[0-9]*; do tr '\\0' '\\n' < "$p/cmdline" 2>/dev/null | grep -qx ${shQuoted(`IDR_SHELL=${mark}`)} && kill "\${p#/proc/}" 2>/dev/null; done`
  ].join('; ')
}

/**
 * 컨테이너의 셸을 띄우고 기다린다. outer는 터미널을 쥔 셸의 번호(셸의 말). 그 셸은 HUP을 잡지 않아 끊기면 그대로 죽고,
 * 지켜보는 쪽이 남은 것을 끝낸다. 셸이 exit로 끝나 터미널에 아직 쓸 수 있으면 지켜보는 것을 거둔다
 */
function session(docker: string, host: string, id: string, outer: string): string[] {
  const mark = randomBytes(16).toString('hex')
  const call = `${docker} -H ${host} exec`
  return [
    // 앱 밖에서 지운 것이면 docker의 말이 화면에 남기 전에 끝낸다. 다른 까닭으로 못 물었으면 그대로 간다
    `case $(${docker} -H ${host} inspect --type container --format x ${id} 2>&1) in *'o such container'*|*'o such object'*) exit ${containerGoneExit} ;; esac`,
    // 지켜볼 셸을 거두기 전에도 본다(아래)
    `o=${outer}`,
    ...aliveFunction(),
    'idr_s=',
    // sudo가 프로세스 묶음을 죽여도 남게 setsid가 있으면 따로 띄운다
    'command -v setsid >/dev/null 2>&1 && idr_s=setsid',
    // 갈라진 셸이 제 trap을 걸기 전의 HUP에 죽지 않게 띄우는 동안 무시한다(무시는 물려받는다)
    "trap '' HUP",
    `$idr_s /bin/sh -c ${shQuoted(watching(id, mark))} idr ${outer} ${docker} ${host} </dev/null >/dev/null 2>&1 & idr_w=$!`,
    'trap - HUP',
    `${call} -it ${shQuoted(`--detach-keys=${DETACH_KEYS}`)} -e TERM=${TERM} -e IDR_SHELL=${mark} ${id} sh -c ${shQuoted(INSIDE)}`,
    'idr_rc=$?',
    // 셸을 못 찾은 것인지는 한 번 더 물어 가린다: 셸에서 친 명령이 없을 때도 127이다. 우리 번호로 끝난 셸은 1로
    `case $idr_rc in ${containerGoneExit}|${containerNoShellExit}) idr_rc=1 ;; 126|127) ${call} ${id} sh -c : </dev/null >/dev/null 2>&1; case $? in 126|127) idr_rc=${containerNoShellExit} ;; esac ;; esac`,
    // 끊겼으면 쓰지 못한다. NUL은 화면에 아무것도 남기지 않는다. sudo가 사이에 pty를 두면 끊긴 뒤에도 써져서,
    // 터미널을 쥔 셸이 그대로인지도 본다
    "printf '\\000' 2>/dev/null && alive && kill \"$idr_w\" 2>/dev/null",
    'exit $idr_rc'
  ]
}

/** docker가 비었으면(믿을 수 없는 것) 까닭을 적고 끝낸다 */
const refuse = (marker: string): string => `if [ -z "$d" ]; then printf '%s' ${shSplit(marker)}; echo ${shQuoted(UNTRUSTED_TEXT)}; exit 1; fi`

const meta = { label: '컨테이너 셸 열기', requester: 'user', risk: 'change' } as const

/** 일반 권한(root로 로그인한 것도) */
export function containerShellScript(docker: string, host: string, places: DockerPlaces, id: string, marker: string): Script {
  check(id)
  return { ...meta, script: [...setup(places), ...use(docker, host, places), refuse(marker), `printf '%s' ${shSplit(marker)}`, ...session('"$d"', '"$h"', id, '"$$"')].join('\n') + '\n' }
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
    ...session(shQuoted(docker), shQuoted(`unix://${places.rootSocket}`), id, '"$1"')
  ].join('; ')
  return {
    ...meta,
    script: ['set -f', 'PATH="/usr/bin:/bin:$PATH"', ...trusted(places), `d=${shQuoted(docker)}`, ...rootMayRun(places), refuse(marks.started), asRoot(sudo, marks, root, true)].join('\n')
  }
}
