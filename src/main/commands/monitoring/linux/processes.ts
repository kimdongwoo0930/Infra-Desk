// 도는 프로그램의 CPU 시간과 메모리. 실행 인자(cmdline)는 읽지 않는다(비밀번호나 토큰이 들어 있을 수 있다). 이름은 comm만
import { processesMax } from '../../../config/monitoring'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import { scriptOf } from '../common/script'
import { printCgroup } from './cgroup'

/**
 * /proc/<pid>/stat의 글을 이어 받아 "p pid CPU틱 시작 rss(쪽) 이름"으로. 이름에는 빈칸·괄호·줄바꿈이 있을 수 있어서
 * 마지막 ")"로 나누고, 그 뒤의 칸이 다 올 때까지 줄을 잇는다. 칸 1이 3번째 칸(상태)이라 utime(14)은 12
 */
const STAT = [
  '{ buf = buf == "" ? $0 : buf " " $0',
  'i = 0; s = buf; while ((j = index(s, ")")) > 0) { i += j; s = substr(s, j + 1) }',
  'if (i && split(s, f, " ") >= 22) { o = index(buf, "(")',
  'printf "p %d %.0f %s %d %s\\n", buf, f[12] + f[13], f[20], f[22], substr(buf, o + 1, i - o - 1)',
  `buf = ""; if (++n >= ${processesMax}) { print "more"; exit } }`,
  'else if (length(buf) > 2000) buf = "" }'
].join('\n')

export function processListScript(proc = '/proc'): Script {
  const at = shQuoted(proc)
  return {
    label: '도는 프로그램 읽기',
    script: scriptOf([
      `[ -r ${at}/stat ] && command -v awk >/dev/null 2>&1 || exit 3`,
      // 전체 CPU 시간. 두 번 읽은 차이로 나누면 서버 전체에서의 몫이 된다
      `read -r c rest < ${at}/stat && echo "cpu $rest"`,
      'echo "page $(getconf PAGESIZE 2>/dev/null)"',
      // 앞의 읽기보다 늦게 시작한 것을 가른다
      `read -r up rest < ${at}/uptime && echo "uptime $up"`,
      'echo "hz $(getconf CLK_TCK 2>/dev/null)"',
      // 내 것만 보이게 막은 서버(hidepid)
      `[ -r ${at}/1/stat ] || echo hidden`,
      `cat ${at}/[0-9]*/stat 2>/dev/null | awk ${shQuoted(STAT)}`
    ]),
    requester: 'app',
    risk: 'read'
  }
}

/** 고른 pid만 계정과 유닛을. pids는 0보다 큰 정수 */
export function processInfoScript(pids: readonly number[], proc = '/proc', passwd = '/etc/passwd'): Script {
  const at = shQuoted(proc)
  const want = pids.filter((n) => Number.isSafeInteger(n) && n > 0).join(' ')
  return {
    label: '프로그램의 계정과 서비스 읽기',
    script: scriptOf([
      // 맥의 bash 3.2는 $( ) 안의 case를 읽지 못해서 바로 잇는다
      `for pid in ${want}; do`,
      `u=; { while read -r k v rest; do case $k in Uid:) u=$v; break;; esac; done < ${at}/$pid/status; } 2>/dev/null`,
      '[ -n "$u" ] || continue',
      'echo "o $pid $u"',
      printCgroup(at),
      // 그대로 내보내고, 나온 uid의 이름만 뒤에
      `done | awk -F: 'FILENAME=="-"{print; split($0,a," "); if (a[1]=="o") u[a[3]]=1; next} ($3 in u){print "u", $3, $1}' - ${shQuoted(passwd)} 2>/dev/null`
    ]),
    requester: 'app',
    risk: 'read'
  }
}
