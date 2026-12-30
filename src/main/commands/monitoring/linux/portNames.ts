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
  '($NF in w) && $(NF-1)=="->" && p!="" {s=$NF; gsub(/[^0-9]/,"",s); if (p=="1") one[s]=1; else {print s, p; delete w[$NF]; if (--n==0) exit}}',
  'END {for (s in one) if (("socket:[" s "]") in w) print s, 1}'
].join('\n')

/** inodes는 0보다 큰 정수 */
export function portNamesScript(inodes: readonly number[], proc = '/proc'): Script {
  const at = shQuoted(proc)
  const want = inodes.filter((n) => Number.isSafeInteger(n) && n > 0).join(' ')
  return {
    label: '포트의 프로그램 이름 찾기',
    script: scriptOf([
      // -q: 열어 둔 파일의 이름에 든 줄바꿈이 다른 줄처럼 보이지 않게
      'q=; ls -dq / >/dev/null 2>&1 && q=-q',
      `ls -ln $q ${at}/[0-9]*/fd 2>/dev/null | awk -v want=${shQuoted(want)} ${shQuoted(FIND)} | while read -r inode pid; do`,
      `c=; { IFS= read -r c < ${at}/$pid/comm; } 2>/dev/null`,
      'printf "p %s %s %s\\n" "$inode" "$pid" "$c"',
      printCgroup(at),
      'done'
    ]),
    requester: 'app',
    risk: 'read'
  }
}
