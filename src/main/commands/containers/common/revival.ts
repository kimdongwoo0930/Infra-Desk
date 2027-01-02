// 컨테이너를 지우기 전에 읽는 것: 다시 띄울 때 채울 것. 환경변수는 이름만, 명령은 이미지의 것과 다른지만 내보낸다.
// 값의 비교는 서버의 글 안에서 끝낸다(변수와 표준 입력으로만: ps에 보이는 인자에 넣지 않는다)
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { scriptOf, use } from './frame'

const BASE = 'p {"ports":{{json .HostConfig.PortBindings}},"network":{{json .HostConfig.NetworkMode}}}'

/** [낱말, 있다는 조건]. 조건의 이름은 docker의 Go 타입의 것이다(JSON의 이름과 다른 것이 있다: CPUShares, DNS) */
const FLAGS: readonly (readonly [string, string])[] = [
  ['privileged', '.HostConfig.Privileged'],
  ['cap-add', '.HostConfig.CapAdd'],
  ['cap-drop', '.HostConfig.CapDrop'],
  ['device', 'or .HostConfig.Devices .HostConfig.DeviceCgroupRules'],
  ['gpu', '.HostConfig.DeviceRequests'],
  ['pid', '.HostConfig.PidMode'],
  ['ipc', 'eq (print .HostConfig.IpcMode) "host"'],
  ['uts', '.HostConfig.UTSMode'],
  ['userns', '.HostConfig.UsernsMode'],
  ['memory', '.HostConfig.Memory'],
  ['cpu', 'or .HostConfig.NanoCPUs .HostConfig.CPUShares .HostConfig.CPUQuota .HostConfig.CpusetCpus'],
  ['add-host', '.HostConfig.ExtraHosts'],
  ['dns', '.HostConfig.DNS'],
  ['log', 'or (ne .HostConfig.LogConfig.Type "json-file") .HostConfig.LogConfig.Config'],
  ['security-opt', '.HostConfig.SecurityOpt'],
  ['sysctl', '.HostConfig.Sysctls'],
  ['shm-size', 'and .HostConfig.ShmSize (ne .HostConfig.ShmSize 67108864)'],
  ['tmpfs', '.HostConfig.Tmpfs'],
  ['ulimit', '.HostConfig.Ulimits'],
  ['read-only', '.HostConfig.ReadonlyRootfs'],
  ['group-add', '.HostConfig.GroupAdd'],
  ['init', '.HostConfig.Init'],
  ['runtime', 'and .HostConfig.Runtime (ne .HostConfig.Runtime "runc")'],
  ['link', '.HostConfig.Links'],
  ['volumes-from', '.HostConfig.VolumesFrom'],
  ['auto-remove', '.HostConfig.AutoRemove'],
  ['tty', 'or .Config.Tty .Config.OpenStdin']
]
const FLAG_FORMAT = `f ${FLAGS.map(([word, when]) => `{{if ${when}}}${word} {{end}}`).join('')}`

/** 이미지의 것과 견주는 칸 */
const SAME: readonly (readonly [string, string])[] = [
  ['command', '{{json .Config.Cmd}}'],
  ['entrypoint', '{{json .Config.Entrypoint}}'],
  ['user', '{{json .Config.User}}'],
  ['workdir', '{{json .Config.WorkingDir}}'],
  ['healthcheck', '{{json .Config.Healthcheck}}']
]

// 컨테이너를 한 번에 읽어 줄 앞의 표시로 나눈다. E 값 전체(밖으로 내보내지 않는다), k0.. 이미지와 견주는 칸
const SAME_FORMAT = SAME.map(([, format], i) => `k${i} ${format}`).join('{{println}}')
const containerFormat = (flags: boolean): string => [BASE, ...(flags ? [FLAG_FORMAT] : []), 'h {{.Config.Hostname}}', 'i {{.Image}}', SAME_FORMAT, '{{range .Config.Env}}E{{json .}}{{println}}{{end}}'].join('{{println}}')
const IMAGE_FORMAT = [SAME_FORMAT, '{{range .Config.Env}}E{{json .}}{{println}}{{end}}'].join('{{println}}')

// 첫 글의 줄(이미지의 것)에 없는 줄의 이름만
const NAMES = `awk '$0=="@"{rest=1;next} !rest{image[$0]=1;next} $0!="" && !($0 in image){sub(/^"/,""); sub(/"$/,""); i=index($0,"="); print "e " (i?substr($0,1,i-1):$0)}'`

export function revivalScript(docker: string, host: string, places: DockerPlaces, id: string): Script {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new TypeError('컨테이너 번호가 아니에요')
  const ask = (format: string): string => `limited "$d" -H "$h" inspect --type container --format ${shQuoted(format)} ${id} 2>/dev/null </dev/null`
  const image = (format: string): string => `limited "$d" -H "$h" image inspect --format ${shQuoted(format)} "$img" 2>/dev/null </dev/null`
  // 값이 든 글은 셸의 변수와 내장 printf로만 옮긴다(ps에 보이는 인자에 넣지 않는다)
  const part = (from: string, tag: string): string => `printf '%s\\n' "$${from}" | sed -n 's/^${tag}//p'`
  return {
    label: '지우기 전에 설정 읽기',
    script: scriptOf(places, [
      ...use(docker, host, places),
      'revival() {',
      // 설정의 틀이 안 되는 docker면 그것만 빼고
      `bad=; all=$(${ask(containerFormat(true))}) || { bad=1; all=$(${ask(containerFormat(false))}) || return; }`,
      `printf '%s\\n' "$all" | sed -n '/^p /p'`,
      `if [ -n "$bad" ]; then echo 'f ?'; else printf '%s\\n' "$all" | sed -n '/^f /p'; fi`,
      `hn=$(${part('all', 'h ')})`,
      `[ "$hn" = ${id.slice(0, 12)} ] || echo 'x hostname'`,
      `img=$(${part('all', 'i ')})`,
      'case ${img#sha256:} in ""|*[!0-9a-f]*) img= ;; esac',
      'ienv=',
      `if [ -n "$img" ] && theirs=$(${image(IMAGE_FORMAT)}); then`,
      `ienv=$(${part('theirs', 'E')})`,
      ...SAME.map(([word], i) => `[ "$(${part('all', `k${i} `)})" = "$(${part('theirs', `k${i} `)})" ] || echo 'x ${word}'`),
      `{ printf '%s\\n' "$ienv"; echo @; ${part('all', 'E')}; } | ${NAMES}`,
      'else',
      // 이미지를 읽지 못하면 모두를 이름만
      `{ echo @; ${part('all', 'E')}; } | ${NAMES}`,
      'fi',
      'all=; theirs=; ienv=',
      "echo 'ok'",
      '}',
      '[ -z "$d" ] || revival'
    ]),
    requester: 'user',
    risk: 'read'
  }
}
