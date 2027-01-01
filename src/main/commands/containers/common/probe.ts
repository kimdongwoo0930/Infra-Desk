// 이 서버의 docker가 어떤 것인지: 어디 있는지, podman인지, context가 어디를 보는지, 데몬이 답하는지.
// 한 줄에 하나씩 "키 값"으로 낸다. 서버의 오류 글은 글 안에서 낱말(why)로 바꾼다
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { FAILED, scriptOf, trusted } from './frame'

const dirWord = (dir: string): string => (dir.startsWith('~/') ? `"\${HOME:-/nonexistent}"/${shQuoted(dir.slice(2))}` : shQuoted(dir))

/** PATH 다음에 정한 자리에서 이름을 찾아 $found에. 상대 경로로 찾은 것은 버린다 */
const finder = ({ dirs, path }: DockerPlaces): string[] => [
  'find_it() {',
  `found=$(${path === undefined ? '' : `PATH=${shQuoted(path)}; `}command -v "$1" 2>/dev/null)`,
  'case $found in /*) return 0 ;; esac',
  `for dir in ${dirs.map(dirWord).join(' ') || "''"}; do`,
  '[ -f "$dir/$1" ] && [ -x "$dir/$1" ] && { found=$dir/$1; return 0; }',
  'done',
  'found=; return 1',
  '}'
]

/**
 * probe 함수. 답을 찍고, 되면 ok=1에 $d와 $h를 남긴다(통로의 글이 이어 쓴다).
 * host: 이 연결에서 앞서 본 소켓. 주면 context를 다시 묻지 않는다
 */
export function probeFunction(places: DockerPlaces, host?: string): string[] {
  const system = places.system.map(shQuoted).join(' ') || "''"
  return [
    ...finder(places),
    ...trusted(places),
    FAILED,
    'probe() {',
    '[ -n "$root" ] && echo root',
    'd=; ok=',
    'if [ -n "$root" ]; then',
    // root는 PATH도 홈도 보지 않는다
    `for dir in ${system}; do`,
    'if [ -e "$dir/docker" ]; then trusted "$dir/docker" && { d=$dir/docker; break; }; echo untrusted; fi',
    'done',
    'else find_it docker && d=$found; fi',
    // sh의 함수에는 return으로 그만둔다
    'if [ -z "$d" ]; then',
    '[ -z "$root" ] && find_it podman && echo podman',
    'return; fi',
    'printf "docker %s\\n" "$d"',
    // podman-docker의 docker는 podman을 부른다
    'case $(limited "$d" --version 2>/dev/null </dev/null) in *podman*|*Podman*) echo podman; return ;; esac',
    `if [ -n "$root" ]; then h=${shQuoted(`unix://${places.rootSocket}`)}`,
    ...(host === undefined
      ? [
          // docker가 고르는 차례: DOCKER_HOST, 아니면 context(DOCKER_CONTEXT, 설정)
          'elif [ -n "${DOCKER_HOST:-}" ]; then h=$DOCKER_HOST',
          `else h=$(limited "$d" context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null </dev/null) || { failed 'why other'; return; }`,
          'fi'
        ]
      : [`else h=${shQuoted(host)}; fi`]),
    'printf "host %s\\n" "$h"',
    'case $h in unix:///*) ;; *) return ;; esac',
    `if v=$(limited "$d" -H "$h" version --format 'version {{.Client.Version}} {{.Server.Version}}' 2>&1 </dev/null); then printf "%s\\n" "$v"; ok=1; return; fi`,
    'case $? in 124|143) echo slow; return ;; esac',
    'case $v in',
    '*"permission denied"*) echo "why denied" ;;',
    '*"daemon running"*|*"Cannot connect"*|*"failed to connect"*|*"connection refused"*|*"no such file"*|*"error during connect"*) echo "why down" ;;',
    '*) echo "why other" ;;',
    'esac',
    '}'
  ]
}

export function dockerProbeScript(places: DockerPlaces, host?: string): Script {
  return { label: 'Docker 확인', script: scriptOf(places, [...probeFunction(places, host), 'probe']), requester: 'app', risk: 'read' }
}
