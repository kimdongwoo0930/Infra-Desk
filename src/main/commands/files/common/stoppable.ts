// 오래 걸릴 수 있는 읽기 글을 앱이 그만두면 서버에서도 멈추게 감싼다. 표준 입력이 닫히면(시간 넘김, 창 닫음, 끊김)
// 글이 띄운 것을 자식까지 끈다. 관리자 통로에서는 입력이 이미 3에 있다(admin.ts의 rootInput)

/** stop_tree pid: 그 프로세스와 그 아래 모두. 먼저 멈춰서 그사이 새 자식이 생기거나 부모를 잃지 않게 */
const STOP_TREE = [
  'kids() {',
  'if [ -r /proc/self/stat ]; then',
  // stat의 첫 줄은 이름에 줄바꿈을 넣어 누구의 자식인 척할 수 있다. status는 이름의 줄바꿈을 글자로 적는다
  'for s in /proc/[0-9]*/status; do',
  'while read -r k v; do',
  '[ "$k" = PPid: ] || continue',
  '[ "$v" = "$1" ] && { p=${s%/status}; echo "${p#/proc/}"; }',
  'break',
  'done 2>/dev/null < "$s"',
  'done',
  // /proc이 없는 곳(맥)
  'elif command -v pgrep >/dev/null 2>&1; then',
  'pgrep -P "$1"',
  'else',
  'ps -A -o pid= -o ppid= | while read -r p q; do [ "$q" = "$1" ] && echo "$p"; done',
  'fi',
  '}',
  'stop_tree() {',
  'kill -STOP "$1" 2>/dev/null || return 0',
  'for c in $(kids "$1"); do stop_tree "$c"; done',
  'kill -KILL "$1" 2>/dev/null',
  '}'
]

/** lines는 그대로 돌고 그 끝값으로 끝난다. exit도 그대로 쓸 수 있다 */
export const stoppable = (lines: string[], root: boolean): string[] => [
  ...STOP_TREE,
  ...(root ? [] : ['exec 3<&0']),
  '{',
  ...lines,
  '} </dev/null 3<&- &',
  'job=$!',
  '{ cat <&3; stop_tree "$job"; } >/dev/null 2>&1 &',
  'watch=$!',
  // 맥의 /bin/sh(bash 3.2)는 표준 입력으로 읽는 글에서 3을 닫으면 죽는다
  ...(root ? [] : ['exec 3<&-']),
  'wait "$job" 2>/dev/null; r=$?',
  'stop_tree "$watch" >/dev/null 2>&1',
  'exit "$r"'
]
