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
  # compose 플러그인이 있는지 묻는 것은 -H 없이 온다
  compose) if has compose-version; then cat "$box/compose-version"; else echo 2.29.1; fi; exit ;;
  -H) shift 2 ;;
  *) exit 2 ;;
esac
case $1 in
  compose)
    # 설정 폴더와 비밀값 같은 것이 섞일 수 있는 환경을 적어 둔다
    env | sort > "$box/compose-env"
    case " $* " in
      *' config --hash '*)
        # 진짜처럼 오류 글에는 파일의 값이 섞일 수 있다
        echo 'SECRET-ERROR interpolating DB_PASSWORD=hunter2' >&2
        if has warn; then cat "$box/warn" >&2; fi
        if has hashes; then cat "$box/hashes"; else exit 1; fi ;;
      # 이름을 준 채 되는지(이름만 없는 것인지)
      *' config -q ') if has config-probe; then exit 0; else exit 1; fi ;;
      *' config ')
        # 진짜의 config는 파일의 비밀값까지 찍는다
        echo 'SECRET-ERROR DB_PASSWORD=hunter2' >&2
        if has config; then cat "$box/config"; else exit 1; fi ;;
      *' up --help ') if ! has no-pull; then echo '      --pull string   Pull image before running'; fi ;;
      *' up -d '*)
        # 이 up을 돌리는 글. 시험이 자기가 만든 임시 폴더만 세는 데 쓴다
        ps -ww -o args= -p "$PPID" >> "$box/up-parent"
        echo "up $*" >> "$box/ups"
        echo ' Container app-web-1  Recreate'
        if has up-many; then /usr/bin/perl -e 'print "line $_\n" for 1..3000'; fi
        if has up-sleep; then sleep "$(cat "$box/up-sleep")"; fi
        echo ' Container app-web-1  Started' >&2
        echo done >> "$box/up-done"
        if has up-rc; then exit "$(cat "$box/up-rc")"; fi ;;
    esac ;;
  pull)
    # 받기. 불린 이름과 환경을 남긴다
    echo "$2" >> "$box/pulls"; env | sort > "$box/pull-env"
    echo 'abc123: Pulling fs layer'
    if has pull-sleep; then sleep "$(cat "$box/pull-sleep")"; fi
    echo done >> "$box/pull-done"
    if has pull-err; then cat "$box/pull-err" >&2; exit 1; fi
    echo "Status: Downloaded newer image for $2" ;;
  version)
    if has denied && [ -z "\${IDR_FAKE_ROOT:-}" ]; then echo 'SECRET-ERROR permission denied while trying to connect to the docker API' >&2; exit 1; fi
    if has error; then cat "$box/error" >&2; exit 1; fi
    echo 'version 29.1.0 29.0.4' ;;
  create)
    # 받은 인자는 한 줄에 하나, --env-file로 읽는 것은 따로 남긴다
    shift; printf '%s\\n' "$@" > "$box/create-args"; cat /dev/stdin > "$box/create-env"
    echo x >> "$box/creates"
    if has create-sleep; then sleep "$(cat "$box/create-sleep")"; fi
    if has create-err; then cat "$box/create-err" >&2; exit 1; fi
    cat "$box/new-id" ;;
  network)
    if has network-err; then cat "$box/network-err" >&2; exit 1; fi ;;
  volume)
    eval "last=\\\${$#}"; grep -qx "$last" "$box/volumes" 2>/dev/null || exit 1 ;;
  ps)
    case "$*" in *'--filter name='*) if has named; then cat "$box/named"; fi; exit ;; esac
    # 매달린 docker. 끝낼 수 있게 프로세스 하나로
    has stuck && { echo $$ > "$box/stuck-pid"; exec sleep 30; }
    # 낱말을 받는 3이 열려 있으면 여기서 낱말을 먹는다
    has peek && head -c 1 <&3 > /dev/null 2>&1 && echo 'fd3|' >> "$box/calls"
    has hang && sleep 3; has gone && exit 1; if has ids; then cat "$box/ids"; fi ;;
  inspect)
    eval "last=\\\${$#}"
    case "$*" in
      *'--format {{index .Config.Labels "com.docker.compose.project.config_files"}} '*) has inspect-fails && exit 1; cat "$box/files-$last" 2>/dev/null; exit 0 ;;
      # 지우기 전에 읽는 것
      # 컨테이너를 한 번에 읽는 틀. 견주는 칸은 k0.., 환경변수는 E
      *'--format p {"ports"'*)
        has rev-cenv || exit 1
        cat "$box/rev-base" "$box/rev-flags" 2>/dev/null
        echo "h $(cat "$box/rev-hostname" 2>/dev/null)"; echo "i $(cat "$box/image-id" 2>/dev/null)"
        echo "k0 $(cat "$box/rev-cmd" 2>/dev/null)"; for k in 1 2 3 4; do echo "k$k \"\""; done
        sed 's/^/E/' "$box/rev-cenv"; exit ;;
      *'--format x '*) has no-socket && { echo 'Cannot connect to the Docker daemon at unix:///x: connect: no such file or directory' >&2; exit 1; }; has no-such && { echo "Error: No such container: $last" >&2; exit 1; }; exit ;;
      *'--format {{.State.Status}} {{.State.StartedAt}} '*) if has state; then echo "$(cat "$box/state") $(cat "$box/started" 2>/dev/null || echo 2027-01-01T00:00:00Z)"; else exit 1; fi; exit ;;
      *'--format {{.State.StartedAt}} '*) cat "$box/started" 2>/dev/null || echo 2027-01-01T00:00:00Z; exit ;;
      *'--format {{.State.Status}} '*) if has state; then cat "$box/state"; echo; else exit 1; fi; exit ;;
      *'"imageId":{{json .Image}}'*) cat "$box/compose-$last" 2>/dev/null; exit ;;
      *' {{.Config.Image}} '*) echo app-image; exit ;;
      *'{{.Image}}'*) if has image-id; then cat "$box/image-id"; exit; else exit 1; fi ;;
      *'e {{json .Config.Env}}'*) if has env; then cat "$box/env"; exit; else exit 1; fi ;;
    esac
    if has inspect; then cat "$box/inspect"; fi; if has inspect-rc; then exit 1; fi ;;
  start|stop|restart|rm)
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
  image)
    case "$*" in
      'image inspect --format x '*) has no-image && exit 1; exit 0 ;;
      'image inspect --format k0 '*)
        has rev-ienv || exit 1
        echo "k0 $(cat "$box/rev-icmd" 2>/dev/null)"; for k in 1 2 3 4; do echo "k$k \"\""; done
        sed 's/^/E/' "$box/rev-ienv"; exit ;;
      'image ls -q --no-trunc') if has image-ids; then cat "$box/image-ids"; fi; exit ;;
      *'i {"id"'*) if has images; then cat "$box/images"; fi; exit ;;
      *'{{.Id}}'*) if has current-image; then cat "$box/current-image"; else echo sha256:old; fi; exit ;;
      *'l {"files"'*) if has image-labels; then cat "$box/image-labels"; else echo 'l {"files":"","dir":""}'; fi; exit ;;
    esac
    if has image-env; then cat "$box/image-env"; else echo 'SECRET-ERROR no such image' >&2; exit 1; fi ;;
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
    timeout,
    plugins: [at('plugins')],
    keep: ['IDR_FAKE_ROOT'],
    keepSec: 2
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
    changes: (): string[] => (existsSync(join(box, 'calls')) ? readFileSync(join(box, 'calls'), 'utf8').split('\n').flatMap((call) => /\|-H \S+ ((?:start|stop|restart|rm)(?: -\S+)* \S+)$/.exec(call)?.[1] ?? []) : []),
    stuck: (): number | undefined => (existsSync(join(box, 'stuck-pid')) ? Number(readFileSync(join(box, 'stuck-pid'), 'utf8')) : undefined),
    calls: (): string[] => (existsSync(join(box, 'calls')) ? readFileSync(join(box, 'calls'), 'utf8').split('\n').slice(0, -1) : [])
  }
}
