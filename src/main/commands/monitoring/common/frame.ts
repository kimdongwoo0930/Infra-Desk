// 서버의 값을 읽는 명령에서 OS와 상관없는 조각. 규칙은 commands/server/facts.ts와 같다:
// /bin/sh -c '…' 한 줄이고, 따옴표 안에 ' \ ! 와 줄바꿈을 쓰지 않는다. 서버 값을 글에 끼워 넣지 않는다
export const BEGIN = '@@infradesk:begin'
export const END = '@@infradesk:end'

/** 빈 echo: .bashrc가 줄을 바꾸지 않고 찍는 글(창 제목의 printf) 뒤에 시작 표시가 붙지 않게. 표시는 한 줄 전체로 찾는다 */
export const START: readonly string[] = ['export LC_ALL=C PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"', 'echo', `echo ${BEGIN}`]

export const oneLine = (parts: readonly string[]): string => `/bin/sh -c '${[...START, ...parts, `echo ${END}`].join('; ')}'`
