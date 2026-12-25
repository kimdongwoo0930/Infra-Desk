// "서버 정보 읽기"에서 OS와 상관없는 조각. 조각의 규칙은 ../facts.ts
export const BEGIN = '@@infradesk:begin'
export const END = '@@infradesk:end'

export const START: readonly string[] = [
  'export LC_ALL=C PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"',
  `echo ${BEGIN}`,
  'echo "kernel=$(uname -s)"',
  'echo "release=$(uname -r)"',
  'echo "arch=$(uname -m)"',
  'echo "hostname=$(uname -n)"'
]

export const FINISH: readonly string[] = [`echo ${END}`]
