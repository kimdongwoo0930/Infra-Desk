// tmux 명령에서 OS와 상관없는 조각. 조각의 규칙은 ../../server/facts.ts와 같다:
// 로그인 셸이 fish나 csh여도 되게 /bin/sh -c '…' 한 줄로 보내고, 따옴표 안에는 ' \ ! 와 줄바꿈을 쓰지 않는다
export const BEGIN = '@@infradesk:begin'
export const END = '@@infradesk:end'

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
  `echo ${END}`
]
