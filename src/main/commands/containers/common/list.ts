// 컨테이너 목록과 사용량. docker ps의 글은 해석하지 않고 번호만 얻어 inspect에서 필요한 칸만 받는다.
// 환경변수(.Config.Env), 명령과 인자(.Config.Cmd, .Args, .Path), 헬스체크의 출력(.State.Health.Log)은 받지 않는다
import { containerLabelMaxChars, containerNameMaxChars, containersMax } from '../../../config/containers'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { FAILED, scriptOf, use } from './frame'

/** 하나 더 받아 잘린 것을 안다 */
const text = (value: string, max: number): string => `{{with ${value}}}{{json (printf "%.${max + 1}s" .)}}{{else}}null{{end}}`
const name = (value: string): string => text(value, containerNameMaxChars)
const label = (key: string, max = containerNameMaxChars): string => text(`index .Config.Labels "com.docker.compose.${key}"`, max)

const FIELDS: readonly (readonly [string, string])[] = [
  ['id', '{{json .ID}}'],
  ['name', name('.Name')],
  ['image', name('.Config.Image')],
  ['state', name('.State.Status')],
  ['health', `{{if .State.Health}}${name('.State.Health.Status')}{{else}}null{{end}}`],
  ['exit', '{{json .State.ExitCode}}'],
  ['oom', '{{json .State.OOMKilled}}'],
  ['created', name('.Created')],
  ['started', name('.State.StartedAt')],
  ['finished', name('.State.FinishedAt')],
  ['restarts', '{{json .RestartCount}}'],
  ['policy', name('.HostConfig.RestartPolicy.Name')],
  ['mode', name('.HostConfig.NetworkMode')],
  // 이름만. 끝의 null은 마지막 쉼표 뒤를 채운다
  ['networks', '[{{range $key, $value := .NetworkSettings.Networks}}{{json (printf "%.201s" $key)}},{{end}}null]'],
  ['ports', '{{json .NetworkSettings.Ports}}'],
  ['project', label('project')],
  ['service', label('service')],
  ['dir', label('project.working_dir', containerLabelMaxChars)],
  ['files', label('project.config_files', containerLabelMaxChars)],
  ['depends', label('depends_on', containerLabelMaxChars)],
  ['oneoff', label('oneoff')],
  ['hash', label('config-hash')],
  ['version', label('version')]
]

// 이름은 docker의 Go 타입의 것이어야 한다(.Id가 아니라 .ID). 하나라도 타입에 없으면 docker가 JSON 전체를 map으로 다시 읽는데,
// 그때는 없는 칸(헬스체크가 없는 컨테이너의 .State.Health)이 오류가 되어 그 컨테이너가 빠진다
export const INSPECT_FORMAT = `c {${FIELDS.map(([key, value]) => `"${key}":${value}`).join(',')}}`

/** 목록: "ids 개수", 컨테이너마다 "c {JSON}", 끝에 "rc inspect의 종료 코드". ps가 실패하면 "gone" */
export function containerListScript(docker: string, host: string, places: DockerPlaces): Script {
  return {
    label: '컨테이너 목록 읽기',
    script: scriptOf(places, [
      ...use(docker, host, places),
      FAILED,
      'list() {',
      'all=$($limit "$d" -H "$h" ps -aq --no-trunc 2>/dev/null </dev/null) || { failed gone; return; }',
      'n=0; ids=',
      'for id in $all; do',
      // 16진수 64자만
      'case $id in *[!0-9a-f]*) continue ;; esac',
      '[ ${#id} = 64 ] || continue',
      'n=$((n+1))',
      `[ $n -le ${containersMax} ] && ids="$ids $id"`,
      'done',
      'echo "ids $n"',
      '[ $n -gt 0 ] || return',
      `$limit "$d" -H "$h" inspect --type container --format ${shQuoted(INSPECT_FORMAT)} $ids 2>/dev/null </dev/null`,
      // 그사이 사라진 것이 있으면 0이 아니지만 나머지는 나온다
      'rc=$?; case $rc in 124|143) echo slow ;; *) echo "rc $rc" ;; esac',
      '}',
      '[ -z "$d" ] || list'
    ]),
    requester: 'app',
    risk: 'read'
  }
}

/** 사용량: "cores 개수", 컨테이너마다 "s 번호 CPU% 메모리 / 상한" */
export function containerStatsScript(docker: string, host: string, places: DockerPlaces): Script {
  return {
    label: '컨테이너 사용량 읽기',
    script: scriptOf(places, [
      ...use(docker, host, places),
      FAILED,
      'stats() {',
      'echo "cores $(getconf _NPROCESSORS_ONLN 2>/dev/null)"',
      `$limit "$d" -H "$h" stats --no-stream --no-trunc --format 's {{.ID}} {{.CPUPerc}} {{.MemUsage}}' 2>/dev/null </dev/null || failed gone`,
      '}',
      '[ -z "$d" ] || stats'
    ]),
    requester: 'app',
    risk: 'read'
  }
}
