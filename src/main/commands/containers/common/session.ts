// 관리자 권한으로 열어 두는 통로의 글. root로 한 번 띄우고, 이 PC가 낱말(list, stats)을 보낼 때만 정해 둔 것을 읽는다.
// 그래서 서버의 sudo 기록에는 띄운 것 한 줄만 남는다. 낱말 말고는 아무 값도 받지 않고, 모르는 줄이 오면 끝난다.
// 컨테이너를 시작·정지하는 것처럼 바꾸는 명령은 이 통로에 더하지 않는다. 읽는 것만.
// 낱말은 표준 입력이 아니라 3에서 읽는다(commands/files/common/admin.ts의 rootInput이 열어 둔 채널)
import { containerPipeIdleSec } from '../../../config/containers'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { BEGIN, END, framed, rootMayRun, setup } from './frame'
import { LIST_FUNCTION, STATS_FUNCTION } from './list'
import { probeFunction } from './probe'

export const WORDS = ['list', 'stats'] as const
export type Word = (typeof WORDS)[number]

export interface PipeLimits {
  /** 낱말이 이만큼 없으면 스스로 끝난다(초) */
  idleSec?: number
}

/**
 * 낱말 한 줄을 읽는다. dash에는 read -t가 없어서 읽는 셸을 timeout으로 감싼다. 시간이 지나거나 입력이 닫히면 실패해서 반복이 끝난다.
 * 곁에서 kill로 끝내지 않는다: 번호가 다시 쓰였으면 root가 남의 프로세스를 끝낸다
 */
const READ_LINE = `IFS= read -r l && printf %s "$l"`

export function containerPipeScript(places: DockerPlaces, { idleSec = containerPipeIdleSec }: PipeLimits = {}): Script {
  return {
    label: '컨테이너 읽는 통로 열기',
    script:
      [
        ...setup(places),
        '[ -n "$root" ] || exit 3',
        `t=${shQuoted(places.timeout ?? 'timeout')}`,
        // 스스로 끝날 길이 없으면 열지 않는다
        `command -v "$t" >/dev/null 2>&1 || { ${framed('echo root', 'echo notimeout').join('; ')}; exit 0; }`,
        // 닫힌 채널에 쓰면 신호로 죽는 대신 echo가 실패해서 끝낸다
        "trap '' PIPE",
        ...probeFunction(places),
        ...LIST_FUNCTION,
        ...STATS_FUNCTION,
        // 첫 답은 알아본 것. 안 되면 여기서 끝난다
        ...framed('probe'),
        '[ -n "$ok" ] || exit 0',
        'found_d=$d',
        `while word=$("$t" ${Math.ceil(idleSec)} /bin/sh -c ${shQuoted(READ_LINE)} <&3); do`,
        `case $word in ${WORDS.join('|')}) ;; *) break ;; esac`,
        'd=$found_d',
        'echo',
        `echo ${BEGIN}`,
        // 매번 다시 본다. 통로를 연 뒤에 남이 바꿀 수 있게 된 것은 부르지 않는다
        ...rootMayRun(places),
        // docker가 낱말을 먹지 않게 3을 닫고 부른다
        '[ -z "$d" ] || "$word" 3<&-',
        `echo ${END} || break`,
        'done'
      ].join('\n') + '\n',
    requester: 'app',
    risk: 'read'
  }
}
