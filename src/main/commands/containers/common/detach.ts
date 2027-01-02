// 서버에 남아 끝까지 도는 일(compose, 이미지 받기)과, 그 출력을 따라 읽는 글. 연결이 끊겨도 반쯤 한 채 멈추지
// 않게 하려는 것이라, 컨테이너 셸의 지켜보기(남으면 안 되는 것)와 반대다.
// 출력은 mktemp가 만든 나만 읽는 폴더($1)에 두고, 끝나면 종료 코드를 남긴다. 따라 읽는 쪽이 끝까지 받았다고
// 답하면 지우고, 답이 없으면(끊김) $2초 동안 두었다가 지운다. 그 안에 다시 붙으면 이어서 읽는다.
// 폴더에는 들어가서 상대 이름으로만 쓴다. root로 도는 동안 그 이름이 남의 폴더로 바뀌어도 따라가지 않는다
import { randomBytes } from 'node:crypto'
import { containerDetachedKeepSec } from '../../../config/containers'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { setup } from './frame'

export type DetachedKind = 'compose' | 'pull'

/** 일이 돌던 폴더. 서버가 알려 준 것이라 이 모양만 받는다 */
export const DETACHED_DIR = /^\/tmp\/infradesk-(compose|pull)\.[A-Za-z0-9]{4,12}$/

/**
 * 들어간 곳이 그 폴더가 맞는지. 보고 들어가는 사이에 남이 같은 이름을 바로 가기로 바꿔 놓을 수 있다.
 * /tmp 자체가 바로 가기인 곳(맥)이 있어 /tmp의 진짜 자리와 견준다
 */
const inside = (dir: string): string => `[ "$(pwd -P)" = "$(cd /tmp && pwd -P)/\${${dir}##*/}" ]`

/** 일을 돌리는 글. 원래 있던 폴더에서 돈다 */
const DETACHED = `trap '' HUP INT TERM PIPE; d=$1; k=$2; shift 2; w=$PWD; cd "$d" && ${inside('d')} || exit 1; echo $$ >pid; (cd "$w" 2>/dev/null || cd /; exec "$@") >out 2>&1 </dev/null; echo $? >rc.tmp; mv rc.tmp rc; s=5; [ "$k" -ge 30 ] || s=1; i=0; while [ "$i" -lt "$k" ] && [ -f rc ]; do sleep $s; i=$((i+s)); done; [ -f rc ] || exit 0; rm -f out rc pid; cd /; rmdir "$d" 2>/dev/null`

const FOLLOW_CHUNK = 256 * 1024

export const newMark = (): string => `@@infradesk:${randomBytes(12).toString('hex')}`

export const say = (mark: string, word: string): string => `printf '%s %s\\n' ${shQuoted(mark)} ${word}`

/** 시작했다는 줄: 'run 폴더' */
const started = (mark: string): string => `printf '%s run %s\\n' ${shQuoted(mark)} "$dir"`

/** 답을 받을 표준 입력을 3으로. root는 rootInput이 이미 3으로 넘긴다 */
export const keepInput = (root: boolean): string[] => (root ? [] : ['exec 3<&0'])

/**
 * 출력 파일의 늘어난 것을 보내고, 끝났으면 종료 코드를 알린 뒤 받았다는 줄(ok)이 오면 지운다.
 * 지우는 것은 그 일이 끝난 것(종료 코드나 죽음)을 본 뒤에만: 도는 중에 지우면 같은 이름을 남이 다시 만들 수 있다.
 * $dir 안에 들어와 있고 $job이 일의 번호다
 */
const follow = (mark: string): string[] => [
  'n=0; done_=; rc=',
  'while :; do',
  // 종료 코드는 본 그때 읽어 둔다. 보낼 것이 밀리면 그사이 지워질 수 있다
  '[ -n "$done_" ] || { [ -f rc ] && { done_=1; rc=$(cat rc 2>/dev/null); }; }',
  'size=$(wc -c 2>/dev/null <out) || size=$n',
  'size=$((size+0))',
  // 한 번에 조금씩 보내고 사이에 끝났는지 본다. 못 보냈는데 파일이 남아 있으면 끊긴 것이라 두고 간다
  `if [ "$size" -gt "$n" ]; then len=$((size-n)); more=; [ "$len" -le ${FOLLOW_CHUNK} ] || { len=${FOLLOW_CHUNK}; more=1; }; tail -c +$((n+1)) out | head -c "$len" || { [ -n "$done_" ] && [ ! -f out ] || exit 1; break; }; n=$((n+len)); [ -z "$more" ] || continue; fi`,
  '[ -z "$done_" ] || break',
  // 종료 코드를 남기지 못하고 죽었으면 기다리지 않는다
  '[ -n "$done_" ] || kill -0 "$job" 2>/dev/null || [ -f rc ] || break',
  'sleep 1',
  'done',
  `printf '\\n%s done %s\\n' ${shQuoted(mark)} "$rc" || exit 1`,
  'ack=; read -r ack <&3 2>/dev/null',
  '[ "$ack" != ok ] || { rm -f out rc pid; cd /; rmdir "$dir" 2>/dev/null; }'
]

/**
 * "$@"(비운 환경의 docker 명령)에 more를 붙여 따로 띄우고 따라 읽는다. 셸의 함수 안에 넣는다.
 * 시작하면 'run 폴더'를 알린다. before는 폴더를 만든 뒤 띄우기 직전의 확인
 */
export function startDetached(places: DockerPlaces, kind: DetachedKind, mark: string, more: string, before: readonly string[] = []): string[] {
  return [
    `dir=$(mktemp -d /tmp/infradesk-${kind}.XXXXXX) || { ${say(mark, 'notemp')}; return; }`,
    ...before,
    's=; n=; if command -v setsid >/dev/null 2>&1; then s=setsid; else n=nohup; fi',
    `$s $n /bin/sh -c ${shQuoted(DETACHED)} idr "$dir" ${places.keepSec ?? containerDetachedKeepSec} "$@"${more} </dev/null >/dev/null 2>&1 3<&- & job=$!`,
    started(mark),
    `cd "$dir" && ${inside('dir')} || exit 1`,
    ...follow(mark)
  ]
}

export interface Following {
  script: Script
  mark: string
}

/**
 * 끊긴 일에 다시 붙는다. 그 일을 돌린 계정(root면 root)으로 보낸다. 폴더가 바로 가기가 아니고, 주인이 지금 계정이고,
 * 나만 들어갈 수 있는지 들어간 자리에서 본 뒤 상대 이름으로만 읽는다. 없어졌으면 gone
 */
export function reattachScript(places: DockerPlaces, dir: string, root: boolean): Following {
  if (!DETACHED_DIR.test(dir)) throw new TypeError('일하던 폴더가 아니에요')
  const mark = newMark()
  return {
    mark,
    script: {
      label: '하던 일의 결과 이어 보기',
      script:
        [
          ...setup(places),
          ...keepInput(root),
          `dir=${shQuoted(dir)}`,
          'again() {',
          `[ -d "$dir" ] && [ ! -L "$dir" ] && cd "$dir" 2>/dev/null && ${inside('dir')} || { ${say(mark, 'gone')}; return; }`,
          'set -- $(ls -ldn .)',
          `case $1 in drwx------|drwx------[.@]) ;; *) ${say(mark, 'gone')}; return ;; esac`,
          `[ "$3" = "$(id -u)" ] && { [ -f out ] && [ ! -L out ]; } && [ ! -L rc ] && [ ! -L pid ] || { ${say(mark, 'gone')}; return; }`,
          'job=$(cat pid 2>/dev/null); case $job in ""|*[!0-9]*) job=0 ;; esac',
          // 0은 kill에게 모두라는 뜻이라 죽은 번호로
          '[ "$job" != 0 ] || job=999999999',
          started(mark),
          ...follow(mark),
          '}',
          'again'
        ].join('\n') + '\n',
      requester: 'user',
      risk: 'read'
    }
  }
}
