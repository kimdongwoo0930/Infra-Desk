// [띄우기]: 열 때 서버에 확인하는 글과, create → network connect → start를 하는 글.
// 환경변수의 값은 글에 넣지 않는다: 표준 입력(3)으로 받아 --env-file /dev/stdin으로 읽힌다
import { mountArg, portArg, splitCommand, usedMounts, usedPorts } from '../../../../shared/rules/runSpec'
import { IMAGE_REF } from '../../../../shared/rules/imageRef'
import type { RunSpec } from '../../../../shared/models/containers'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { BEGIN, END, framed, setup, use } from './frame'

export interface RunLook {
  /** 비어 있으면 보지 않는다 */
  name: string
  image: string
  volumes: readonly string[]
  folders: readonly string[]
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

export function runLookScript(docker: string, host: string, places: DockerPlaces, { name, image, volumes, folders }: RunLook): Script {
  if ((name && !NAME.test(name)) || !IMAGE_REF.test(image) || volumes.some((one) => !NAME.test(one)) || folders.some((one) => !one.startsWith('/') || /[\x00-\x1f\x7f]/.test(one))) throw new TypeError('확인할 수 없는 값이에요')
  const has = (what: string, of: string): string => `limited "$d" -H "$h" ${what} --format x ${shQuoted(of)} >/dev/null 2>&1 </dev/null`
  return {
    label: '띄우기 전에 확인',
    script:
      [
        ...setup(places),
        ...framed(
          ...use(docker, host, places),
          // 없는 것과 볼 수 없는 것을 가른다: 있는 윗폴더까지 올라가 들어갈 수 있으면 없는 것
          'folder() {',
          '[ -e "$2" ] && { echo "dir $1 yes"; return; }',
          'up=$2; while [ -n "$up" ] && [ ! -e "$up" ]; do up=${up%/*}; done',
          '[ ! -x "${up:-/}" ] || echo "dir $1 no"',
          '}',
          'if [ -n "$d" ]; then',
          ...(name ? [`out=$(limited "$d" -H "$h" ps -aq --filter ${shQuoted(`name=^/${name.replaceAll('.', '\\.')}$`)} 2>/dev/null </dev/null) && { [ -n "$out" ] && echo 'name taken' || echo 'name free'; }`] : []),
          `if ${has('image inspect', image)}; then echo 'image yes'; else echo 'image no'; fi`,
          ...volumes.map((one, i) => `if ${has('volume inspect', one)}; then echo 'vol ${i} yes'; else echo 'vol ${i} no'; fi`),
          ...folders.map((one, i) => `folder ${i} ${shQuoted(one)}`),
          'else echo untrusted',
          'fi'
        )
      ].join('\n') + '\n',
    requester: 'user',
    risk: 'read'
  }
}

export interface RunCreate {
  /** env의 값은 쓰지 않는다 */
  spec: RunSpec
  image: string
  /** 방금 이 앱이 만들었다가 바로 꺼진 것. 지우고 만든다. startedAt은 만들 때 본 .State.StartedAt */
  replace?: { id: string; startedAt: string }
}

/** sudo면 값은 이미 3이다(rootInput). 아니면 표준 입력을 3으로 */
export function createScript(docker: string, host: string, places: DockerPlaces, { spec, image, replace }: RunCreate, sudo: boolean, limitSec: number): Script {
  const words = splitCommand(spec.command)
  if (!words || !NAME.test(spec.name) || !IMAGE_REF.test(image) || (replace !== undefined && !(/^[0-9a-f]{64}$/.test(replace.id) && /^[0-9TZ:.+-]{0,40}$/.test(replace.startedAt))) || spec.networks.some((one) => !NAME.test(one))) throw new TypeError('띄울 수 없는 값이에요')
  const [network, ...more] = spec.networks
  const args = [
    '--name',
    spec.name,
    '--pull',
    'never',
    '--restart',
    spec.restart,
    ...(network ? ['--network', network] : []),
    ...usedPorts(spec.ports).flatMap((one) => ['-p', portArg(one)]),
    ...usedMounts(spec.mounts).flatMap((one) => ['--mount', mountArg(one)]),
    '--env-file',
    '/dev/stdin',
    image,
    ...words
  ]
  const run = 'limited "$d" -H "$h"'
  const said = `printf '%s\\n' "$out" | head -n 4 | cut -c 1-300`
  return {
    label: `컨테이너 띄우기: ${spec.name}`,
    script:
      [
        ...(sudo ? [] : ['exec 3<&0']),
        ...setup({ ...places, limitSec }),
        'idr_rc=1',
        ...framed(
          ...use(docker, host, places),
          // 시작하기 전에 안 됐으면 방금 만든 그 번호만 지운다. -v는 붙이지 않는다: 빈 볼륨이 남는 것이 데이터를 잃는 것보다 낫다.
          // 시간을 넘긴 것은 됐는지 몰라 두고 간다
          'gone() {',
          'echo "failed $1 $2"',
          said,
          'case $2 in 124|143) return ;; esac',
          `${run} rm -f "$id" >/dev/null 2>&1 </dev/null || echo left`,
          '}',
          'make() {',
          // 켜져 있으면 지우지 않는다. 그사이 켜졌던 것(시작한 때가 다르다)에는 안에 쓴 것이 있을 수 있어 두고 간다.
          // 다시 시작하기를 되풀이하는 것은 시작한 때가 늘 바뀌어, 바로 꺼진 것으로 보고 세운 뒤 지운다. -f와 -v는 붙이지 않는다
          ...(replace
            ? [
                `was=$(${run} inspect --type container --format '{{.State.Status}} {{.State.StartedAt}}' ${replace.id} 2>/dev/null </dev/null)`,
                'case ${was%% *} in',
                `'') ;;`,
                `running|paused) echo 'failed replace 1'; return ;;`,
                `restarting) ${run} stop ${replace.id} >/dev/null 2>&1 </dev/null ;;`,
                `*) [ "\${was#* }" = ${shQuoted(replace.startedAt)} ] || { echo 'failed restarted 1'; return; } ;;`,
                'esac',
                `if [ -n "$was" ]; then out=$(${run} rm ${replace.id} 2>&1 </dev/null) || { echo "failed replace $?"; ${said}; return; }; fi`
              ]
            : []),
          `out=$(cat <&3 | ${run} create ${args.map(shQuoted).join(' ')} 2>&1); rc=$?`,
          `id=$(printf '%s\\n' "$out" | grep -E '^[0-9a-f]{64}$' | tail -n 1)`,
          `[ $rc = 0 ] && [ -n "$id" ] || { echo "failed create $rc"; ${said}; return; }`,
          'echo "id $id"',
          ...more.map((one) => `out=$(${run} network connect ${shQuoted(one)} "$id" 2>&1 </dev/null) || { gone network $?; return; }`),
          `out=$(${run} start "$id" 2>&1 </dev/null) || { gone start $?; return; }`,
          'echo started',
          // [지우고 다시 띄우기]가 그사이 켜졌던 것을 알아보게
          `echo "at $(${run} inspect --type container --format '{{.State.StartedAt}}' "$id" 2>/dev/null </dev/null)"`,
          'idr_rc=0',
          '}',
          'if [ -n "$d" ]; then make; else echo untrusted; fi'
        ),
        'exit $idr_rc'
      ].join('\n') + '\n',
    requester: 'user',
    risk: 'change'
  }
}

export interface Looked {
  nameTaken?: boolean
  imageMissing?: boolean
  /** 볼륨·폴더의 차례 → 있는지 */
  volumes: Map<number, boolean>
  folders: Map<number, boolean>
}

function body(stdout: string): string[] | undefined {
  const from = stdout.indexOf(`${BEGIN}\n`)
  const to = stdout.lastIndexOf(`\n${END}`)
  return from < 0 || to < from ? undefined : stdout.slice(from + BEGIN.length + 1, to).split('\n')
}

export function readLook(stdout: string): Looked | undefined {
  const lines = body(stdout)
  if (!lines || lines.includes('untrusted')) return undefined
  const found: Looked = { volumes: new Map(), folders: new Map() }
  for (const line of lines) {
    const [kind, a, b] = line.split(' ')
    if (kind === 'name') found.nameTaken = a === 'taken'
    else if (kind === 'image') found.imageMissing = a === 'no'
    else if (kind === 'vol') found.volumes.set(Number(a), b === 'yes')
    else if (kind === 'dir') found.folders.set(Number(a), b === 'yes')
  }
  return found
}

export type Created =
  | { untrusted: true }
  | { id: string; startedAt?: string }
  /** left: 만든 것을 지우지 못해 남았다 */
  | { failed: 'replace' | 'restarted' | 'create' | 'network' | 'start'; code: number; said: string[]; left?: true }

/** 끝까지 오지 않았으면 undefined: 끝났는지 모른다 */
export function readCreated(stdout: string): Created | undefined {
  const lines = body(stdout)
  if (!lines) return undefined
  if (lines.includes('untrusted')) return { untrusted: true }
  const at = lines.findIndex((line) => /^failed (replace|restarted|create|network|start) \d{1,3}$/.test(line))
  if (at >= 0) {
    const [, stage, code] = lines[at]!.split(' ')
    const rest = lines.slice(at + 1)
    return { failed: stage as 'create', code: Number(code), said: rest.filter((line) => line !== 'left' && line.trim() !== ''), ...(rest.includes('left') && { left: true as const }) }
  }
  const id = lines.map((line) => /^id ([0-9a-f]{64})$/.exec(line)?.[1]).find(Boolean)
  const startedAt = lines.map((line) => /^at ([0-9TZ:.+-]{1,40})$/.exec(line)?.[1]).find(Boolean)
  return id && lines.includes('started') ? { id, ...(startedAt && { startedAt }) } : undefined
}
