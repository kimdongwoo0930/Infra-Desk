// 컨테이너 안의 셸. pty가 있는 채널에 이 글을 띄우면 그 채널이 곧 컨테이너의 셸이다(exit하면 채널이 끝난다).
// 시작 표시 앞의 글(로그인 셸의 말, sudo의 물음)은 화면에 보내지 않는다. tmux를 쓰지 않아 탭을 닫으면 남는 셸이 없다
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

const exec = (docker: string, host: string, id: string): string => `exec ${docker} -H ${host} exec -it -e TERM=${TERM} ${id} sh -c ${shQuoted(INSIDE)}`

/** docker가 비었으면(믿을 수 없는 것) 까닭을 적고 끝낸다 */
const refuse = (marker: string): string => `if [ -z "$d" ]; then printf '%s' ${shQuoted(marker)}; echo ${shQuoted(UNTRUSTED_TEXT)}; exit 1; fi`

const meta = { label: '컨테이너 셸 열기', requester: 'user', risk: 'change' } as const

/** 일반 권한(root로 로그인한 것도) */
export function containerShellScript(docker: string, host: string, places: DockerPlaces, id: string, marker: string): Script {
  check(id)
  return { ...meta, script: [...setup(places), ...use(docker, host, places), refuse(marker), `printf '%s' ${shQuoted(marker)}`, exec('"$d"', '"$h"', id)].join('\n') + '\n' }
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
    exec(shQuoted(docker), shQuoted(`unix://${places.rootSocket}`), id)
  ].join('; ')
  return {
    ...meta,
    script: ['set -f', 'PATH="$PATH:/usr/bin:/bin"', ...trusted(places), `d=${shQuoted(docker)}`, ...rootMayRun(places), refuse(marks.started), asRoot(sudo, marks, root)].join('\n')
  }
}
