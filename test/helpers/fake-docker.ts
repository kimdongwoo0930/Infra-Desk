// 시험용 가짜 docker, podman, id. 이 컴퓨터의 docker는 부르지 않는다: 앱이 찾는 곳을 여기의 임시 폴더로만 준다.
// 답은 폴더의 파일에서 읽는다. 불릴 때의 인자와 환경은 calls에 남는다
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DockerPlaces } from '../../src/main/commands/containers/places'
import { fakeCommand } from './fake-command'
import { tempDir } from './temp'

const DOCKER = `box=__BOX__
printf '%s|%s|%s\\n' "\${IDR_FAKE_ROOT:-user}" "\${DOCKER_CONFIG:-}" "$*" >> "$box/calls"
has() { [ -f "$box/$1" ]; }
case $1 in
  --version) if has flag; then cat "$box/flag"; else echo 'Docker version 29.0.0, build abc'; fi; exit ;;
  context) if has context; then cat "$box/context"; exit; else echo 'SECRET-ERROR context' >&2; exit 1; fi ;;
  -H) shift 2 ;;
  *) exit 2 ;;
esac
case $1 in
  version)
    if has denied && [ -z "\${IDR_FAKE_ROOT:-}" ]; then echo 'SECRET-ERROR permission denied while trying to connect to the docker API' >&2; exit 1; fi
    if has error; then cat "$box/error" >&2; exit 1; fi
    echo 'version 29.1.0 29.0.4' ;;
  ps)
    # 매달린 docker. 끝낼 수 있게 프로세스 하나로
    has stuck && { echo $$ > "$box/stuck-pid"; exec sleep 30; }
    # 낱말을 받는 3이 열려 있으면 여기서 낱말을 먹는다
    has peek && head -c 1 <&3 > /dev/null 2>&1 && echo 'fd3|' >> "$box/calls"
    has hang && sleep 3; has gone && exit 1; if has ids; then cat "$box/ids"; fi ;;
  inspect)
    case "$*" in
      *'{{.Image}}'*) if has image-id; then cat "$box/image-id"; exit; else exit 1; fi ;;
      *'e {{json .Config.Env}}'*) if has env; then cat "$box/env"; exit; else exit 1; fi ;;
    esac
    if has inspect; then cat "$box/inspect"; fi; if has inspect-rc; then exit 1; fi ;;
  start|stop|restart)
    # 얼마나 걸리는지, 무엇이라고 하는지, 끝난 뒤의 목록은 시험이 정한다
    echo $$ >> "$box/change-pid"
    if has change-sleep; then exec_sleep=$(cat "$box/change-sleep"); sleep "$exec_sleep"; fi
    if has change-err; then cat "$box/change-err" >&2; exit 1; fi
    if has "after-$1"; then cat "$box/after-$1" > "$box/inspect"; fi
    echo "$2" ;;
  exec)
    # 컨테이너 셸인 척: 줄을 받아 되돌려주고 exit이면 3으로 끝난다
    # -it가 아니면 끊긴 뒤에 남은 셸을 끝내는 것
    [ "$2" = -it ] || exit 0
    echo $$ >> "$box/exec-pid"
    # 터미널이 끊겨도 모르는 docker: HUP을 무시하고 입력을 읽지 않는다
    has deaf && { trap '' HUP; echo 'box deaf'; exec sleep 8; }
    if [ -t 0 ]; then echo "box tty $4"; else echo 'box no-tty'; fi
    while IFS= read -r line; do case $line in exit) exit 3 ;; esac; echo "got $line"; done ;;
  stats) if has stats; then cat "$box/stats"; fi ;;
  image) if has image-env; then cat "$box/image-env"; else echo 'SECRET-ERROR no such image' >&2; exit 1; fi ;;
  logs)
    # 남았는지 볼 수 있게 끝까지 이 pid 하나로
    echo $$ >> "$box/logs-pid"
    has flood && exec /usr/bin/perl "$box/flood"
    if has logs; then cat "$box/logs"; fi
    if has logs-err; then cat "$box/logs-err" >&2; fi
    case " $* " in *' --follow '*) has logs-follow && exec sleep 30 ;; esac
    if has logs-rc; then exit 1; fi ;;
esac
`

export function fakeDocker() {
  const top = realpathSync(tempDir())
  const at = (name: string): string => join(top, name)
  const box = at('box')
  for (const dir of ['box', 'path', 'system', 'home-less']) mkdirSync(at(dir), { mode: 0o755 })
  const put = (name: string, content = ''): void => writeFileSync(join(box, name), content)
  // uid 0인 척: root 표시 파일이 있거나(root로 로그인) 가짜 sudo가 IDR_FAKE_ROOT를 준 뒤
  const id = fakeCommand(at('id'), `[ -f '${join(box, 'root')}' ] || [ -n "\${IDR_FAKE_ROOT:-}" ] && { echo 0; exit; }\nexec /usr/bin/id "$@"\n`)
  // 맥에는 timeout이 없다. 시간이 지나면 끝내고 124
  const timeout: string = fakeCommand(at('timeout'), `exec /usr/bin/perl -e '$t=shift; $p=fork; unless($p){exec @ARGV; exit 127} $SIG{ALRM}=sub{kill "TERM",$p; exit 124}; alarm $t; waitpid $p,0; exit($?&127 ? 124 : $?>>8)' "$@"\n`)
  const places: DockerPlaces = {
    path: at('path'),
    dirs: [at('system')],
    system: [at('system')],
    rootSocket: at('root.sock'),
    owners: [0, process.getuid!()],
    above: top,
    id,
    timeout
  }
  context('unix:///var/run/docker.sock')
  function context(host: string): void {
    put('context', `${host}\n`)
  }
  return {
    top,
    at,
    places,
    context,
    put,
    remove: (name: string): void => rmSync(join(box, name), { force: true }),
    /** dir은 top 아래. 'path'는 PATH, 'system'은 정한 자리 */
    install(dir: 'path' | 'system' | (string & {}) = 'system', name = 'docker'): string {
      mkdirSync(at(dir), { recursive: true })
      return fakeCommand(at(`${dir}/${name}`), DOCKER.replace('__BOX__', `'${box}'`))
    },
    /** logs가 불린 pid들 */
    logPids: (): number[] => (existsSync(join(box, 'logs-pid')) ? readFileSync(join(box, 'logs-pid'), 'utf8').split('\n').filter(Boolean).map(Number) : []),
    /** 바꾸는 명령의 "낱말 번호" */
    changes: (): string[] => (existsSync(join(box, 'calls')) ? readFileSync(join(box, 'calls'), 'utf8').split('\n').flatMap((call) => /\|-H \S+ ((?:start|stop|restart) \S+)$/.exec(call)?.[1] ?? []) : []),
    stuck: (): number | undefined => (existsSync(join(box, 'stuck-pid')) ? Number(readFileSync(join(box, 'stuck-pid'), 'utf8')) : undefined),
    calls: (): string[] => (existsSync(join(box, 'calls')) ? readFileSync(join(box, 'calls'), 'utf8').split('\n').slice(0, -1) : [])
  }
}
