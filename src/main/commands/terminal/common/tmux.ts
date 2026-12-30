// tmux 명령에서 OS와 상관없는 조각. 조각의 규칙은 ../../server/facts.ts와 같다:
// 로그인 셸이 fish나 csh여도 되게 /bin/sh -c '…' 한 줄로 보내고, 따옴표 안에는 ' \ ! 와 줄바꿈을 쓰지 않는다
export const BEGIN = '@@infradesk:begin'
export const END = '@@infradesk:end'
export const PROCESSES = '@@infradesk:processes'

/** 앱 전용 소켓. 사용자의 tmux(기본 소켓)는 건드리지 않는다 */
export const TMUX = 'tmux -L infradesk'

/** 셸을 거치지 않은 명령의 PATH에는 brew와 MacPorts의 자리가 없다 */
export const PATHS = 'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/opt/local/bin"; export PATH'

export const sh = (parts: readonly string[]): string => {
  const script = parts.join('; ')
  if (/['\\!\n]/.test(script)) throw new Error('명령 조각에 쓸 수 없는 글자가 있어요')
  return `/bin/sh -c '${script}'`
}

export const PROBE: readonly string[] = [
  PATHS,
  `echo ${BEGIN}`,
  'echo "kernel=$(uname -s)"',
  'if command -v tmux >/dev/null 2>&1; then echo "tmux=$(tmux -V)"; fi',
  // 아래는 tmux가 없을 때 설치를 권할지 정하는 것
  'echo "uid=$(id -u)"',
  'if command -v sudo >/dev/null 2>&1; then echo has=sudo; fi',
  'for m in apt-get dnf yum apk brew; do if command -v $m >/dev/null 2>&1; then echo has=$m; fi; done',
  'grep -E "^(ID|ID_LIKE|VERSION_ID)=" /etc/os-release 2>/dev/null',
  `echo ${END}`
]

/**
 * 남은 세션 찾기: 서버의 지금 시각, 앱 소켓의 칸들, 프로세스의 부모.
 * 글 칸의 =64:는 길이만 줄이는 것이 아니라 줄바꿈 같은 제어 글자도 지운다 (3.0부터). 없으면 이름 하나가 답의 줄을 지어낸다.
 * rc는 list-panes의 결과. 프로세스 목록은 busybox처럼 -A가 없는 ps도 읽는다
 */
export const LEFTOVERS: readonly string[] = [
  PATHS,
  // .bashrc가 줄을 바꾸지 않고 찍는 글 뒤에 표시가 붙지 않게
  'echo',
  `echo ${BEGIN}`,
  'echo "now=$(date +%s)"',
  `${TMUX.replace('tmux', 'tmux -u')} list-panes -a -F "pane=#{=64:session_name}|#{session_attached}|#{window_activity}|#{pane_pid}|#{=64:@infradesk}|#{=64:pane_current_command}" 2>&1`,
  'echo "rc=$?"',
  `echo ${PROCESSES}`,
  'ps -A -o pid=,ppid=,comm= 2>/dev/null || ps -o pid,ppid,comm',
  `echo ${END}`
]
