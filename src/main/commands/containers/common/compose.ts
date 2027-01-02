// compose 재배포의 글. 누를 때 라벨을 거르지 않고 다시 읽고(inspect), 파일을 확인하고(files), 일반 권한으로 해시를
// 구하고(hash), 확인한 뒤에 `up -d`를 돌린다(up). 라벨에서 온 값은 모두 shQuoted로만 넣는다.
// compose의 `config`는 비밀값이 든 전체를 찍을 수 있어서 `--hash`의 줄만 받고, 오류 글은 받지 않는다
import { randomBytes } from 'node:crypto'
import { containerComposeKeepSec, containerComposeVarsMax, containersMax } from '../../../config/containers'
import { OVERRIDE_NAMES } from '../../../../shared/rules/composeNames'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { FAILED, scriptOf, setup, trusted, use } from './frame'

const label = (key: string): string => `{{json (index .Config.Labels "com.docker.compose.${key}")}}`

const FIELDS: readonly (readonly [string, string])[] = [
  ['id', '{{json .ID}}'],
  ['image', '{{json .Config.Image}}'],
  ['imageId', '{{json .Image}}'],
  ['state', '{{json .State.Status}}'],
  ['project', label('project')],
  ['service', label('service')],
  ['oneoff', label('oneoff')],
  ['version', label('version')],
  ['hash', label('config-hash')],
  ['files', label('project.config_files')],
  ['dir', label('project.working_dir')],
  ['env', label('project.environment_file')]
]
const FORMAT = `c {${FIELDS.map(([key, value]) => `"${key}":${value}`).join(',')}}`
const IMAGE_LABELS = `l {"files":${label('project.config_files')},"dir":${label('project.working_dir')},"env":${label('project.environment_file')}}`

/** 명령에 넣어도 되는 project 이름 */
export const PROJECT = /^[a-z0-9][a-z0-9_-]*$/

export interface ComposeStack {
  project: string
  workingDir: string
  files: readonly string[]
  envFiles: readonly string[]
  /**
   * 컨테이너가 없는 것을 새로 띄운다. 라벨이 없어 이미지나 남의 파일이 적은 경로일 수 있어서,
   * 일반 권한이어도 파일·작업 폴더·.env·env 파일이 로그인한 계정이나 root의 것이어야 한다
   */
  owned?: true
  /** 바로 가기가 아닌 보통 파일만(파일 트리에서 고른 것, 찾은 것) */
  plain?: true
}

/** 아직 이름을 모르는 스택 */
export type ComposeUnnamed = Omit<ComposeStack, 'project'>

function checkProject(project: string): void {
  if (!PROJECT.test(project)) throw new TypeError('compose 이름이 아니에요')
}

function checkStack(stack: ComposeStack): void {
  checkProject(stack.project)
  checkPaths(stack)
}

function checkPaths({ workingDir, files, envFiles }: ComposeUnnamed): void {
  // 옵션이나 주소로 읽히지 않게
  if (!files.length || [workingDir, ...files, ...envFiles].some((path) => !path.startsWith('/') || /[\x00-\x1f\x7f]/.test(path))) throw new TypeError('compose 경로가 아니에요')
}

export function composeInspectScript(docker: string, host: string, places: DockerPlaces, project: string): Script {
  checkProject(project)
  const ask = (what: string, format: string, of: string): string => `limited "$d" -H "$h" ${what} --format ${shQuoted(format)} ${of} 2>/dev/null </dev/null`
  return {
    label: `compose 라벨 읽기: ${project}`,
    script: scriptOf(places, [
      ...use(docker, host, places),
      FAILED,
      'stack_of() {',
      `all=$(limited "$d" -H "$h" ps -aq --no-trunc --filter ${shQuoted(`label=com.docker.compose.project=${project}`)} 2>/dev/null </dev/null) || { failed gone; return; }`,
      'n=0',
      'for id in $all; do',
      'case $id in *[!0-9a-f]*) continue ;; esac',
      '[ ${#id} = 64 ] || continue',
      'n=$((n+1))',
      `[ $n -le ${containersMax} ] || { echo many; return; }`,
      `${ask('inspect --type container', FORMAT, '"$id"')} || { failed gone; return; }`,
      `ref=$(${ask('inspect --type container', '{{.Config.Image}}', '"$id"')})`,
      `img=$(${ask('inspect --type container', '{{.Image}}', '"$id"')})`,
      `echo "i $id $(${ask('image inspect', '{{.Id}}', '-- "$ref"')})"`,
      `${ask('image inspect', IMAGE_LABELS, '-- "$img"')} || echo 'l ?'`,
      'done',
      '}',
      '[ -z "$d" ] || stack_of'
    ]),
    requester: 'user',
    risk: 'read'
  }
}

/** 그 이미지들의 compose 라벨. 컨테이너의 라벨이 이미지에서 온 것인지 가린다 */
export function composeImageLabelsScript(docker: string, host: string, places: DockerPlaces, images: readonly string[]): Script {
  if (!images.length || images.some((one) => !/^sha256:[0-9a-f]{64}$/.test(one))) throw new TypeError('이미지 번호가 아니에요')
  return {
    label: '이미지의 compose 라벨 읽기',
    script: scriptOf(places, [
      ...use(docker, host, places),
      'labels_of() {',
      `for img in ${images.join(' ')}; do`,
      'echo "i $img"',
      `limited "$d" -H "$h" image inspect --format ${shQuoted(IMAGE_LABELS)} "$img" 2>/dev/null </dev/null || echo 'l ?'`,
      'done',
      '}',
      '[ -z "$d" ] || labels_of'
    ]),
    requester: 'app',
    risk: 'read'
  }
}

/**
 * $gid: 로그인한 계정($me)만 있는 그 계정의 기본 그룹의 번호. Ubuntu의 일반 계정은 umask 002라 파일이 664다.
 * 그룹의 이름이 계정과 같고, 다른 구성원(기본 그룹으로 든 것까지)이 없을 때만. 알 수 없으면 빈 글(받지 않는다)
 */
const OWN_GROUP = [
  'own_group() {',
  'gid=',
  'pw=$(getent passwd "$me" 2>/dev/null) || pw=$(awk -F: -v u="$me" \'$3 == u\' /etc/passwd 2>/dev/null)',
  'pw=$(printf \'%s\\n\' "$pw" | head -n 1)',
  'un=${pw%%:*}; pg=$(printf \'%s\\n\' "$pw" | cut -d: -f4)',
  'case $pg in ""|*[!0-9]*) return ;; esac',
  'g=$(getent group "$pg" 2>/dev/null) || g=$(awk -F: -v g="$pg" \'$3 == g\' /etc/group 2>/dev/null)',
  '[ -n "$un" ] && [ "${g%%:*}" = "$un" ] || return 0',
  'members=$(printf \'%s\\n\' "$g" | cut -d: -f4)',
  '[ -z "$members" ] || [ "$members" = "$un" ] || return 0',
  'all=$(getent passwd 2>/dev/null) || all=$(cat /etc/passwd 2>/dev/null)',
  '[ -n "$all" ] || return 0',
  '[ -z "$(printf \'%s\\n\' "$all" | awk -F: -v g="$pg" -v u="$me" \'$4 == g && $3 != u\')" ] || return 0',
  'gid=$pg',
  '}',
  'own_group'
]

/** 파일 확인이 번호로 가리키는 자리의 차례: compose 파일, env 파일, 작업 폴더, 그 폴더의 .env */
export const composeTargets = ({ workingDir, files, envFiles }: ComposeStack): string[] => [...files, ...envFiles, workingDir, `${workingDir}/.env`]

/**
 * compose 파일·env 파일·작업 폴더를 지금의 권한으로 확인하는 함수. 안 되면 까닭 낱말을 적고 실패한다.
 * root로 돌 때는 파일과 그 윗폴더가 root나 로그인한 계정의 것이고 남이 쓸 수 없어야 하고, compose 플러그인도 시스템의 믿을 수 있는 것만
 */
function checks(places: DockerPlaces, stack: ComposeStack | ComposeUnnamed): string[] {
  const { workingDir, files, envFiles, owned, plain } = stack
  const project = 'project' in stack ? stack.project : undefined
  const dot = shQuoted(`${workingDir}/.env`)
  const dirAt = files.length + envFiles.length
  /** 새로 띄우는 것: 남의 것이면 owner, 내 것인데 남이 고칠 수 있으면 unsafe */
  const strict = (check: 'mine' | 'folder', path: string, at: string | number): string => `${check} ${path} || { b=$bad; if ${check}_any ${path}; then echo unsafe ${at} $b; else echo owner ${at} $bad; fi; return 1; }`
  const plugins = (places.plugins ?? []).map((dir) => shQuoted(`${dir}/docker-compose`)).join(' ')
  return [
    'me=${SUDO_UID:-$(id -u)}; case $me in ""|*[!0-9]*) me=0 ;; esac',
    ...OWN_GROUP,
    ...trusted(places, { name: 'mine', also: '"$me"', group: '"$gid"', last: '[ -f "$cur" ]' }),
    ...trusted(places, { name: 'folder', also: '"$me"', group: '"$gid"', last: '[ -d "$cur" ]' }),
    // docker 그룹은 root와 같은 힘이라, 일반 권한으로도 아무나 쓸 수 있는 것은 받지 않는다
    ...trusted(places, { name: 'closed', anyOwner: true, last: ':' }),
    ...(owned ? [...trusted(places, { name: 'mine_any', also: '"$me"', anyWrite: true, last: '[ -f "$cur" ]' }), ...trusted(places, { name: 'folder_any', also: '"$me"', anyWrite: true, last: '[ -d "$cur" ]' })] : []),
    'checked() {',
    ...(project === undefined ? [] : [`if ${alive(project)}; then echo busy; return 1; fi`]),
    'i=0',
    `for f in ${[...files, ...envFiles].map(shQuoted).join(' ')}; do`,
    '[ -f "$f" ] || { echo "notfile $i"; return 1; }',
    ...(plain ? ['[ ! -L "$f" ] || { echo "notfile $i"; return 1; }'] : []),
    owned ? strict('mine', '"$f"', '$i') : 'if [ -n "$root" ]; then mine "$f"; else closed "$f"; fi || { echo "unsafe $i${bad:+ $bad}"; return 1; }',
    'i=$((i+1))',
    'done',
    `[ -d ${shQuoted(workingDir)} ] || { echo notfile ${dirAt}; return 1; }`,
    ...(owned
      ? [
          strict('folder', shQuoted(workingDir), dirAt),
          // compose가 저절로 읽는 것
          `[ ! -e ${dot} ] || ${strict('mine', dot, dirAt + 1)}`,
          'plugin || return 1'
        ]
      : [
          `[ -n "$root" ] || closed ${shQuoted(workingDir)} || { echo unsafe ${dirAt} $bad; return 1; }`,
          `[ -n "$root" ] || [ ! -e ${dot} ] || closed ${dot} || { echo unsafe ${dirAt + 1} $bad; return 1; }`,
          'if [ -n "$root" ]; then',
          `folder ${shQuoted(workingDir)} || { echo unsafe ${dirAt} $bad; return 1; }`,
          // compose가 저절로 읽는 것
          `[ ! -e ${dot} ] || mine ${dot} || { echo unsafe ${dirAt + 1} $bad; return 1; }`,
          'plugin || return 1',
          'fi'
        ]),
    '}',
    // root는 플러그인을 부르기 전에 믿을 수 있는지 본다
    'plugin() {',
    '[ -n "$root" ] || return 0',
    'p=',
    plugins ? `for f in ${plugins}; do [ -e "$f" ] && { p=$f; break; }; done` : ':',
    '[ -n "$p" ] || { echo nocompose; return 1; }',
    'trusted "$p" || { echo unsafe; return 1; }',
    '}'
  ]
}

/** "$@"를 비운 환경의 compose 명령으로 둔다. 미리 보기와 실행이 같은 환경이어야 해시가 같다. home은 셸의 말 */
function composeWords(places: DockerPlaces, stack: ComposeStack | ComposeUnnamed): string[] {
  const { workingDir, files, envFiles } = stack
  // 이름을 묻을 때는 -p를 주지 않아야 compose가 파일과 폴더에서 정한다
  const named = 'project' in stack ? ` -p ${shQuoted(stack.project)}` : ''
  const keep = (places.keep ?? []).map((name) => `\${${name}:+"${name}=$${name}"}`).join(' ')
  const words = [
    'u=${SUDO_USER:-$(id -un)}',
    `set -- env -i "HOME=$home" "USER=$u" "LOGNAME=$u" PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C ${keep}`,
    '[ -z "$root" ] || set -- "$@" DOCKER_CONFIG=/var/empty/infradesk-none',
    `set -- "$@" "$d" -H "$h" compose --ansi never --progress plain${named} --project-directory ${shQuoted(workingDir)}${files.map((f) => ` -f ${shQuoted(f)}`).join('')}${envFiles.map((f) => ` --env-file ${shQuoted(f)}`).join('')}`
  ]
  return words
}

const HASH_LINES = `grep -E '^[A-Za-z0-9._-]+ [0-9a-f]{64}$' | sort`
const HASHES = `hashes() { limited "$@" config --hash '*' 2>/dev/null </dev/null | ${HASH_LINES}; }`

// 값이 없는 변수는 compose가 빈 값으로 채우고 경고만 한다. 오류 글에서 변수의 이름만 꺼낸다(파이프면 따옴표 앞에 \가 붙는다)
const UNSET = `grep -oE 'The \\\\?"[A-Za-z_][A-Za-z0-9_]{0,63}\\\\?" variable is not set' | sed 's/^[^"]*"//; s/[\\\\"].*//' | sort -u | head -n ${containerComposeVarsMax + 1}`

/**
 * 도는 프로세스의 명령 줄 하나씩. /proc이 있으면 그것: busybox의 ps는 -A를 모르거나 폭에서 잘라 낸다.
 * 없으면(맥) ps
 */
const COMMANDS = `if [ -d /proc/self ]; then ( set +f; for f in /proc/[0-9]*/cmdline; do tr '\\0' ' ' < "$f"; echo; done ); else ps -A -ww -o args=; fi`

/** 우리 project의 compose가 서버에서 아직 도는지. 끝난 뒤 지우기를 기다리는 셸(infradesk-compose.)은 아니다 */
const alive = (project: string): string =>
  `{ ${COMMANDS}; } 2>/dev/null | grep -F -e ${shQuoted(`compose --ansi never --progress plain -p ${project} `)} | grep -F -e ' up -d' | grep -v -F -e infradesk-compose. >/dev/null`

const VERSION = 'v=$(env -i PATH=/usr/bin:/bin ${root:+DOCKER_CONFIG=/var/empty/infradesk-none} HOME="$HOME" "$d" compose version --short 2>/dev/null </dev/null)'

/** 이름을 모르는 파일의 project 이름을 compose에게 묻는다. `config`의 글에는 비밀값이 있어서 맨 위의 name 한 줄에서 이름만 내보낸다 */
export function composeNameScript(docker: string, host: string, places: DockerPlaces, stack: ComposeUnnamed): Script {
  checkPaths(stack)
  return {
    label: `compose 이름 읽기: ${stack.files[0]}`,
    script: scriptOf(places, [
      ...use(docker, host, places),
      ...checks(places, stack),
      'home=$HOME',
      'named() {',
      ...composeWords(places, stack),
      'if out=$(limited "$@" config 2>/dev/null </dev/null); then',
      `n=$(printf '%s\\n' "$out" | awk '/^name:/ { print $2; exit }'); out=`,
      'n=${n#\\"}; n=${n%\\"}',
      'case $n in ""|[!a-z0-9]*|*[!a-z0-9_-]*) echo noname ;; *) echo "name $n" ;; esac',
      'else',
      // 안 된 까닭을 오류 글 없이 가른다: 이름을 주면 되는 것은 이름만 없는 것
      'case $? in 124|143) echo slow ;; *) if limited "$@" -p infradesk-probe config -q >/dev/null 2>&1 </dev/null; then echo noname; else echo badfile; fi ;; esac',
      'fi',
      '}',
      'if [ -n "$d" ] && plugin; then',
      VERSION,
      'case ${v#v} in [2-9].*|[1-9][0-9].*) checked && named ;; *) echo nocompose ;; esac',
      'fi'
    ]),
    requester: 'user',
    risk: 'read'
  }
}

/** 파일 트리에서 고른 기본 파일 옆의 override. docker가 고르는 것 하나 */
export function composeOverrideScript(places: DockerPlaces, dir: string): Script {
  checkPaths({ workingDir: dir, files: [dir], envFiles: [] })
  return {
    label: 'compose override 파일 찾기',
    script: scriptOf(places, [`for n in ${OVERRIDE_NAMES.join(' ')}; do f=${shQuoted(dir)}/$n; if [ -f "$f" ] && [ ! -L "$f" ]; then echo "override $n"; break; fi; done`]),
    requester: 'user',
    risk: 'read'
  }
}

/** 파일 검사와 compose v2가 있는지. 실행할 권한으로 */
export function composeFilesScript(docker: string, host: string, places: DockerPlaces, stack: ComposeStack): Script {
  checkStack(stack)
  return {
    label: `compose 파일 확인: ${stack.project}`,
    script: scriptOf(places, [
      ...use(docker, host, places),
      ...checks(places, stack),
      'if [ -n "$d" ] && plugin; then',
      // compose v2가 없으면 파일을 볼 것도 없다. 플러그인이 없으면 실패한다. v1(docker-compose)은 쓰지 않는다
      VERSION,
      'case ${v#v} in [2-9].*|[1-9][0-9].*) checked && echo ok ;; *) echo nocompose ;; esac',
      'fi'
    ]),
    requester: 'user',
    risk: 'read'
  }
}

/** 파일의 서비스마다 해시. 읽기만 하는 일이라 늘 일반 권한으로 보낸다(root로 로그인했으면 파일 검사를 지난 뒤) */
export function composeHashScript(docker: string, host: string, places: DockerPlaces, stack: ComposeStack): Script {
  checkStack(stack)
  return {
    label: `compose 해시 읽기: ${stack.project}`,
    script: scriptOf(places, [
      ...use(docker, host, places),
      ...checks(places, stack),
      'home=$HOME',
      'printf \'home %s\\n\' "$home"',
      `if [ -n "$d" ] && { ${stack.owned ? 'checked' : '[ -z "$root" ] || checked'}; }; then`,
      'read_all=1',
      `for f in ${[...stack.files, ...stack.envFiles].map(shQuoted).join(' ')}; do [ -r "$f" ] || read_all=; done`,
      'if [ -z "$read_all" ]; then echo unreadable; else',
      ...composeWords(places, stack),
      HASHES,
      // 두 글을 한 번에 받아 정한 모양의 줄과 이름만 내보낸다
      `all=$(limited "$@" config --hash '*' 2>&1 </dev/null)`,
      `out=$(printf '%s\\n' "$all" | ${HASH_LINES})`,
      `vars=$(printf '%s\\n' "$all" | ${UNSET})`,
      'all=',
      'if [ -n "$out" ]; then echo hashes; printf \'%s\\n\' "$out"; for v in $vars; do echo "unset $v"; done; else echo failed; fi',
      'fi',
      'fi'
    ]),
    requester: 'user',
    risk: 'read'
  }
}

export interface ComposeUpRequest {
  stack: ComposeStack
  /** 로그인한 계정의 HOME(해시를 구할 때의 것) */
  home: string
  /** 확인 창에 보인 해시("서비스 해시" 줄, 차례대로). 미리 볼 수 없었으면 없다 */
  expected?: string
}

export interface ComposeUp {
  script: Script
  /** 답의 표시. 출력이 흉내 낼 수 없게 난수 */
  mark: string
}

/**
 * 서버에 남아 끝까지 도는 일. 연결이 끊겨도 반쯤 다시 만든 채 멈추지 않게 하려는 것이라, 컨테이너 셸의 지켜보기(남으면 안 되는 것)와
 * 반대다. 출력은 mktemp가 만든 나만 읽는 폴더($1)에 두고, 끝나면 종료 코드를 남긴 뒤 $2초 뒤에 지운다(따라 읽는 쪽이 먼저 지운다).
 * 폴더에는 들어가서 상대 이름으로만 쓴다. root로 도는 동안 그 이름이 남의 폴더로 바뀌어도 따라가지 않는다.
 * compose는 원래 있던 폴더에서 돈다
 */
const DETACHED = `trap '' HUP INT TERM PIPE; d=$1; k=$2; shift 2; w=$PWD; cd "$d" || exit 1; (cd "$w" 2>/dev/null || cd /; exec "$@") >out 2>&1 </dev/null; echo $? >rc.tmp; mv rc.tmp rc; sleep "$k"; rm -f out rc; cd /; rmdir "$d" 2>/dev/null`

const FOLLOW_CHUNK = 256 * 1024

/**
 * 출력 파일의 늘어난 것을 보내고, 끝났으면 종료 코드를 알리고 지운다. 지우는 것은 그 일이 끝난 것(종료 코드나 죽음)을
 * 본 뒤에만: 도는 중에 지우면 같은 이름을 남이 다시 만들 수 있다
 */
const follow = (mark: string): string[] => [
  'cd "$dir" || exit 1',
  'n=0; done_=; rc=',
  'while :; do',
  // 종료 코드는 본 그때 읽어 둔다. 보낼 것이 밀리면 그사이 지워질 수 있다
  '[ -n "$done_" ] || { [ -f rc ] && { done_=1; rc=$(cat rc 2>/dev/null); }; }',
  'size=$(wc -c 2>/dev/null <out) || size=$n',
  'size=$((size+0))',
  // 한 번에 조금씩 보내고 사이에 끝났는지 본다
  `if [ "$size" -gt "$n" ]; then len=$((size-n)); more=; [ "$len" -le ${FOLLOW_CHUNK} ] || { len=${FOLLOW_CHUNK}; more=1; }; tail -c +$((n+1)) out | head -c "$len" || { [ -n "$done_" ] || exit 1; break; }; n=$((n+len)); [ -z "$more" ] || continue; fi`,
  '[ -z "$done_" ] || break',
  // 종료 코드를 남기지 못하고 죽었으면 기다리지 않는다
  '[ -n "$done_" ] || kill -0 "$job" 2>/dev/null || [ -f rc ] || break',
  'sleep 1',
  'done',
  'rm -f out rc; cd /; rmdir "$dir" 2>/dev/null',
  `printf '\\n%s done %s\\n' ${shQuoted(mark)} "$rc"`
]

/** 그 project의 컨테이너가 이미 있으면 모두 같은 기본 파일로 만든 것이어야 한다 */
function others({ project, files }: ComposeStack): string[] {
  const first = shQuoted(files[0]!)
  const ps = `limited "$d" -H "$h" ps -aq --no-trunc --filter ${shQuoted(`label=com.docker.compose.project=${project}`)} 2>/dev/null </dev/null`
  return [
    'others() {',
    `all=$(${ps}) || { echo lookup; return 1; }`,
    'for id in $all; do',
    'case $id in *[!0-9a-f]*) continue ;; esac',
    `f=$(limited "$d" -H "$h" inspect --type container --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$id" 2>/dev/null </dev/null) || { again=$(${ps}) || { echo lookup; return 1; }; case $again in *"$id"*) echo lookup; return 1 ;; esac; continue; }`,
    `case $f in ${first}|${first},*) ;; *) echo taken; return 1 ;; esac`,
    'done',
    '}'
  ]
}

export function composeUpScript(docker: string, host: string, places: DockerPlaces, { stack, home, expected }: ComposeUpRequest): ComposeUp {
  checkStack(stack)
  if (!home.startsWith('/') || /[\x00-\x1f\x7f]/.test(home)) throw new TypeError('홈 폴더가 아니에요')
  const mark = `@@infradesk:${randomBytes(12).toString('hex')}`
  const say = (word: string): string => `printf '%s %s\\n' ${shQuoted(mark)} ${word}`
  return {
    mark,
    script: {
      label: `compose ${stack.owned ? '띄우기' : '재배포'}: ${stack.project}`,
      script:
        [
          ...setup(places),
          ...use(docker, host, places),
          ...checks(places, stack),
          HASHES,
          ...(stack.owned ? others(stack) : []),
          `home=${shQuoted(home)}`,
          'up() {',
          `[ -n "$d" ] || { ${say('untrusted')}; return; }`,
          // checked가 적는 까닭 낱말을 표시 뒤에
          `why=$(checked) || { ${say('"$why"')}; return; }`,
          ...(stack.owned ? [] : [`[ -n "$(limited "$d" -H "$h" ps -aq --filter ${shQuoted(`label=com.docker.compose.project=${stack.project}`)} 2>/dev/null </dev/null)" ] || { ${say('emptied')}; return; }`]),
          ...composeWords(places, stack),
          ...(expected === undefined ? [] : [`[ "$(hashes "$@")" = ${shQuoted(expected)} ] || { ${say('changed')}; return; }`]),
          `dir=$(mktemp -d /tmp/infradesk-compose.XXXXXX) || { ${say('notemp')}; return; }`,
          // 확인한 뒤에 같은 이름의 다른 스택이 생겼으면 그 컨테이너를 바꾸게 된다
          ...(stack.owned ? [`why=$(others) || { rmdir "$dir"; ${say('"$why"')}; return; }`] : []),
          's=; n=; if command -v setsid >/dev/null 2>&1; then s=setsid; else n=nohup; fi',
          `$s $n /bin/sh -c ${shQuoted(DETACHED)} idr "$dir" ${places.keepSec ?? containerComposeKeepSec} "$@" up -d </dev/null >/dev/null 2>&1 & job=$!`,
          say('run'),
          ...follow(mark),
          '}',
          'up'
        ].join('\n') + '\n',
      requester: 'user',
      risk: 'danger'
    }
  }
}

