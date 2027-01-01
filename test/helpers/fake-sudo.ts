// 시험용 가짜 sudo. 진짜처럼 굴지만 권한은 올리지 않고 받은 명령을 그대로 돌린다. 이 컴퓨터의 sudo는 부르지 않는다.
// 늘 절대 경로(path)를 앱에 넘긴다(PATH를 바꿔 끼우는 것은 로그인 셸이 차례를 바꾸면 진짜가 불린다)
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './temp'
import { fakeCommand } from './fake-command'

export type SudoMode =
  /** 비밀번호를 묻는다. 3번까지 */
  | 'password'
  /** 묻지 않는다(NOPASSWD) */
  | 'nopasswd'
  /** 앞서 통과한 캐시가 있다. -k를 주지 않으면 묻지 않는다 */
  | 'cached'
  /** 물어보고 맞아도 권한이 없는 계정 */
  | 'not-sudoer'
  /** 한 번만 묻는 서버 */
  | 'one-try'
  /** 터미널이 없으면 묻지 않고 실패(requiretty) */
  | 'requiretty'
  /** 다른 것을 묻는다(2단계 인증) */
  | 'otp'
  /** 아무 말도 없다 */
  | 'silent'
  /** .bashrc 같은 것이 앞에 글을 찍는다 */
  | 'noisy'
  /** 묻는 도중에 죽는다 */
  | 'dies'
  /** 권한이 없는 계정에는 묻지 않고 거절한다(sudo-rs) */
  | 'refuses'
  /** 권한이 없다는 말과 비밀번호를 묻겠다는 말을 같이 한다 */
  | 'warns'
  /** 묻지 않고 다른 까닭으로 끝난다(sudoers 파일이 깨짐) */
  | 'broken'
  /** 묻지 않고, 터미널이 끊긴 것(HUP)을 안에 전하지 않는다(sudo-rs) */
  | 'deaf'

const SCRIPT = `dir=\${0%/*}
mode=$(cat "$dir/mode")
printf '%s\\n' "$*" >> "$dir/calls"
n=
k=
prompt='Password: '
while [ $# -gt 0 ]; do
  case $1 in
    -S) ;;
    -n) n=1 ;;
    -k) k=1 ;;
    -p) prompt=$2; shift ;;
    --) shift; break ;;
    -*) exit 2 ;;
    *) break ;;
  esac
  shift
done
case $mode in
  refuses) echo "sudo: I'm sorry practice. I'm afraid I can't do that" >&2; exit 1 ;;
  warns) echo 'Anyone who is not allowed to run sudo here is reported.' >&2; echo 'sudo: interactive authentication is required' >&2; exit 1 ;;
  broken) echo 'sudo: syntax error in /etc/sudoers' >&2; exit 1 ;;
  requiretty) echo 'sudo: sorry, you must have a tty to run sudo' >&2; exit 1 ;;
  nopasswd) exec "$@" ;;
  deaf) { [ -n "$n" ] || [ ! -t 0 ]; } && exec "$@"; trap '' HUP; sleep 8 | "$@"; exit ;;
  cached) [ -n "$k" ] || exec "$@" ;;
esac
if [ -n "$n" ]; then echo 'sudo: a password is required' >&2; exit 1; fi
case $mode in
  silent) while IFS= read -r line; do :; done; exit 1 ;;
  otp) printf 'Verification code: ' >&2; IFS= read -r line; exit 1 ;;
  dies) printf '%s' "$prompt" >&2; kill -9 $$ ;;
esac
tries=3
[ "$mode" = one-try ] && tries=1
while [ $tries -gt 0 ]; do
  printf '%s' "$prompt" >&2
  IFS= read -r given || exit 1
  printf '%s\\n' "$given" >> "$dir/received"
  if [ "$given" = "$(cat "$dir/password")" ]; then
    [ "$mode" = not-sudoer ] && { echo 'user is not in the sudoers file.' >&2; exit 1; }
    [ "$mode" = noisy ] && echo '.bashrc가 찍은 글'
    [ -f "$dir/hook" ] && . "$dir/hook"
    exec "$@"
  fi
  echo 'Sorry, try again.' >&2
  tries=$((tries - 1))
done
exit 1
`

export function fakeSudo(mode: SudoMode = 'password', password = 'sudo-pass', dir = tempDir()) {
  const path = join(dir, 'sudo')
  fakeCommand(path, SCRIPT)
  writeFileSync(join(dir, 'mode'), mode)
  writeFileSync(join(dir, 'password'), `${password}\n`)
  const lines = (name: string): string[] => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').split('\n').slice(0, -1) : [])
  return {
    path,
    password,
    set: (next: SudoMode) => writeFileSync(join(dir, 'mode'), next),
    /** 비밀번호가 맞은 뒤, 명령을 돌리기 전에 /bin/sh가 읽을 글. 지우려면 빈 글 */
    hook: (text: string) => writeFileSync(join(dir, 'hook'), text),
    dir,
    /** 불릴 때의 인자 */
    calls: () => lines('calls'),
    /** 표준 입력으로 받은 비밀번호들 */
    received: () => lines('received')
  }
}
