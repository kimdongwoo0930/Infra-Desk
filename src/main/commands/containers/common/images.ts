// 서버의 이미지 목록. 번호만 얻어 inspect에서 필요한 칸만 받는다: 이름, 크기, 만든 때, 여는 포트, 볼륨 자리.
// 환경변수와 명령은 받지 않는다: 비밀값일 수 있다
import { containerImagesMax } from '../../../config/containers'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { FAILED, scriptOf, use } from './frame'

const FORMAT = 'i {"id":{{json .Id}},"names":{{json .RepoTags}},"size":{{json .Size}},"created":{{json .Created}}{{with .Config}},"ports":{{json .ExposedPorts}},"volumes":{{json .Volumes}}{{end}}}'

export function imageListScript(docker: string, host: string, places: DockerPlaces): Script {
  return {
    label: '이미지 읽기',
    script: scriptOf(places, [
      ...use(docker, host, places),
      FAILED,
      'images_of() {',
      'all=$(limited "$d" -H "$h" image ls -q --no-trunc 2>/dev/null </dev/null) || { failed gone; return; }',
      'set --; n=0',
      // docker가 주는 차례(새것 먼저)를 둔다. 이름이 여럿이면 같은 번호가 여러 번 온다
      'for id in $all; do',
      'case ${id#sha256:} in ""|*[!0-9a-f]*) continue ;; esac',
      'case " $* " in *" $id "*) continue ;; esac',
      'n=$((n+1))',
      `[ $n -le ${containerImagesMax} ] || { echo more; break; }`,
      'set -- "$@" "$id"',
      'done',
      // 그사이 지운 것이 있으면 나머지만 온다
      `[ $# = 0 ] || limited "$d" -H "$h" image inspect --format ${shQuoted(FORMAT)} "$@" 2>/dev/null </dev/null`,
      '}',
      '[ -z "$d" ] || images_of'
    ]),
    requester: 'user',
    risk: 'read'
  }
}
