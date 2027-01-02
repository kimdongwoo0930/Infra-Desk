// 컨테이너 목록과 사용량. docker ps의 글은 해석하지 않고 번호만 얻어 inspect에서 필요한 칸만 받는다.
// 환경변수(.Config.Env, 상세에서 따로 읽는다: env.ts), 명령과 인자(.Config.Cmd, .Args, .Path), 헬스체크의 출력(.State.Health.Log)은 받지 않는다
import { containerExposedPortsMax, containerLabelMaxChars, containerMountPathMaxChars, containerMountsMax, containerNameMaxChars, containersMax } from '../../../config/containers'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { FAILED, scriptOf, use } from './frame'

/** 하나 더 받아 잘린 것을 안다 */
const text = (value: string, max: number): string => `{{with ${value}}}{{json (printf "%.${max + 1}s" .)}}{{else}}null{{end}}`
const name = (value: string): string => text(value, containerNameMaxChars)
const label = (key: string, max = containerNameMaxChars): string => text(`index .Config.Labels "com.docker.compose.${key}"`, max)

const path = (value: string): string => text(value, containerMountPathMaxChars)
// 아주 많으면 "many"만(포트와 같다). 끝의 null은 마지막 쉼표 뒤를 채운다
const MOUNTS = `{{if gt (len .Mounts) ${containerMountsMax}}}"many"{{else}}[{{range .Mounts}}{"t":${text('.Type', 16)},"s":${path('.Source')},"d":${path('.Destination')},"w":{{json .RW}},"n":${name('.Name')}},{{end}}null]{{end}}`

const FIELDS: readonly (readonly [string, string])[] = [
  ['id', '{{json .ID}}'],
  ['name', name('.Name')],
  ['image', name('.Config.Image')],
  ['imageId', name('.Image')],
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
  // 아주 많으면 "many"만. 그러지 않으면 컨테이너 몇 개로 답이 상한을 넘는다
  ['ports', `{{if gt (len .NetworkSettings.Ports) ${containerExposedPortsMax}}}"many"{{else}}{{json .NetworkSettings.Ports}}{{end}}`],
  ['mounts', MOUNTS],
  ['project', label('project')],
  ['service', label('service')],
  ['dir', label('project.working_dir', containerLabelMaxChars)],
  ['files', label('project.config_files', containerLabelMaxChars)],
  ['env', label('project.environment_file', containerLabelMaxChars)],
  ['depends', label('depends_on', containerLabelMaxChars)],
  ['oneoff', label('oneoff')],
  ['hash', label('config-hash')],
  ['version', label('version')]
]

// 이름은 docker의 Go 타입의 것이어야 한다(.Id가 아니라 .ID). 하나라도 타입에 없으면 docker가 JSON 전체를 map으로 다시 읽는데,
// 그때는 없는 칸(헬스체크가 없는 컨테이너의 .State.Health)이 오류가 되어 그 컨테이너가 빠진다
export const INSPECT_FORMAT = `c {${FIELDS.map(([key, value]) => `"${key}":${value}`).join(',')}}`

/** list 함수. $d와 $h를 읽는다. 일반 권한의 글과 통로의 글이 같이 쓴다. "ids 개수", 컨테이너마다 "c {JSON}", 끝에 "rc inspect의 종료 코드". ps가 실패하면 "gone" */
export const LIST_FUNCTION: readonly string[] = [
  'list() {',
  'all=$(limited "$d" -H "$h" ps -aq --no-trunc 2>/dev/null </dev/null) || { failed gone; return; }',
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
  `limited "$d" -H "$h" inspect --type container --format ${shQuoted(INSPECT_FORMAT)} $ids 2>/dev/null </dev/null`,
  // 그사이 사라진 것이 있으면 0이 아니지만 나머지는 나온다
  'rc=$?; case $rc in 124|143) echo slow ;; *) echo "rc $rc" ;; esac',
  '}'
]

/** stats 함수. "cores 개수", 컨테이너마다 "s 번호 CPU% 메모리 / 상한" */
export const STATS_FUNCTION: readonly string[] = [
  'stats() {',
  'echo "cores $(getconf _NPROCESSORS_ONLN 2>/dev/null)"',
  `limited "$d" -H "$h" stats --no-stream --no-trunc --format 's {{.ID}} {{.CPUPerc}} {{.MemUsage}}' 2>/dev/null </dev/null || failed gone`,
  '}'
]

export function containerListScript(docker: string, host: string, places: DockerPlaces): Script {
  return {
    label: '컨테이너 목록 읽기',
    script: scriptOf(places, [...use(docker, host, places), FAILED, ...LIST_FUNCTION, '[ -z "$d" ] || list']),
    requester: 'app',
    risk: 'read'
  }
}

export function containerStatsScript(docker: string, host: string, places: DockerPlaces): Script {
  return {
    label: '컨테이너 사용량 읽기',
    script: scriptOf(places, [...use(docker, host, places), FAILED, ...STATS_FUNCTION, '[ -z "$d" ] || stats']),
    requester: 'app',
    risk: 'read'
  }
}
