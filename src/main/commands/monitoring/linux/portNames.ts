// 소켓(inode)을 연 프로그램의 이름과 유닛. 같은 글을 일반 권한과 root가 돌린다.
// /proc/<pid>/fd의 socket:[inode]로 찾는다. 실행 인자(cmdline)는 읽지 않는다(비밀번호가 들어 있을 수 있다)
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import { scriptOf } from '../common/script'
import { printCgroup } from './cgroup'

/**
 * ls의 글에서 폴더 줄("/proc/12/fd:")로 pid를 알고, 찾는 소켓을 처음 연 것을 "inode pid"로 찍는다. 다 찾으면 그만둔다.
 * pid 1(systemd가 대신 열어 둔 소켓)은 다른 것이 없을 때만
 */
const FIND = [
  'BEGIN{n=split(want,a," "); for(i=1;i<=n;i++) w["socket:[" a[i] "]"]=1}',
  '/^\\/.*\\/fd:$/ {p=$0; sub(/\\/fd:$/,"",p); sub(/.*\\//,"",p); if (p !~ /^[0-9]+$/) p=""; next}',
  // 첫 " -> " 뒤 전체가 소켓일 때만. 끝의 두 칸만 보면 "x -> socket:[1]"이라는 이름의 파일이 남의 소켓 행세를 한다
  'p!="" {i=index($0," -> "); if (!i) next; t=substr($0,i+4); if (!(t in w)) next; s=t; gsub(/[^0-9]/,"",s); if (p=="1") one[s]=1; else {print s, p; delete w[t]; if (--n==0) exit}}',
  'END {for (s in one) if (("socket:[" s "]") in w) print s, 1}'
].join('\n')

/** inodes는 0보다 큰 정수 */
export function portNamesScript(inodes: readonly number[], proc = '/proc'): Script {
  const at = shQuoted(proc)
  const want = inodes.filter((n) => Number.isSafeInteger(n) && n > 0).join(' ')
  return {
    label: '포트의 프로그램 이름 찾기',
    script: scriptOf([
      // -q: 열어 둔 파일의 이름에 든 줄바꿈이 다른 줄처럼 보이지 않게. 없는 ls면 남의 이름을 붙일 수 있어서 찾지 않는다.
      // cgroup은 pid마다 한 번, 긴 줄은 잘라서(답의 크기)
      'had=; ls -dq / >/dev/null 2>&1 &&',
      `ls -lnq ${at}/[0-9]*/fd 2>/dev/null | awk -v want=${shQuoted(want)} ${shQuoted(FIND)} | while read -r inode pid; do`,
      `c=; { IFS= read -r c < ${at}/$pid/comm; } 2>/dev/null`,
      'printf "p %s %s %.64s\\n" "$inode" "$pid" "$c"',
      `case " $had " in *" $pid "*) ;; *) had="$had $pid"; ${printCgroup(at)};; esac`,
      'done'
    ]),
    requester: 'app',
    risk: 'read'
  }
}
