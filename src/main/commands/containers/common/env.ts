// 컨테이너 하나의 환경변수와 이미지의 것. 사용자가 환경변수 탭을 열 때만 읽는다.
// 값은 표준 출력으로만 오고 어떤 기록에도 남지 않는다
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { FAILED, scriptOf, use } from './frame'

export function containerEnvScript(docker: string, host: string, places: DockerPlaces, id: string): Script {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new TypeError('컨테이너 번호가 아니에요')
  const inspect = (what: string, format: string, of: string): string => `limited "$d" -H "$h" ${what} --format ${shQuoted(format)} ${of} 2>/dev/null </dev/null`
  return {
    label: '컨테이너 환경변수 읽기',
    script: scriptOf(places, [
      ...use(docker, host, places),
      FAILED,
      'env_of() {',
      `image=$(${inspect('inspect --type container', '{{.Image}}', id)}) || { failed gone; return; }`,
      // sha256:16진수만
      'case ${image#sha256:} in *[!0-9a-f]*) image= ;; esac',
      `${inspect('inspect --type container', 'e {{json .Config.Env}}', id)} || { failed gone; return; }`,
      // 이미지를 지웠으면 이것만 없다
      `[ -z "$image" ] || ${inspect('image inspect', 'i {{json .Config.Env}}', '"$image"')}`,
      '}',
      '[ -z "$d" ] || env_of'
    ]),
    requester: 'user',
    risk: 'read'
  }
}
