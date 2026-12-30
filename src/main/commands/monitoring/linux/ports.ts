// 리눅스(busybox 포함)에서 TCP로 듣고 있는 소켓과 그 계정 이름. ss, lsof는 없는 서버가 있고 id, getent는 LDAP 서버에서 매달릴 수 있어 쓰지 않는다
import { portsMax } from '../../../config/monitoring'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import { scriptOf } from '../common/script'

/**
 * 커널은 듣는 소켓(0A)을 먼저 적어서 다른 상태가 나오면 그만 읽는다(연결이 수만 개인 서버).
 * 옛 커널(3.10)은 듣는 것 사이에 맺는 중인 것(03)을 섞어 적어서 그것은 건너뛴다
 */
const listening = `awk 'NR==1{next} $4=="03"{next} $4!="0A"{exit} {print "s", $2, $8, $10; if (++n>=${portsMax}) {print "more"; exit}}'`

export function listScript(proc = '/proc', passwd = '/etc/passwd'): Script {
  const at = shQuoted(proc)
  return {
    label: '열린 포트 읽기',
    script: scriptOf([
      `[ -r ${at}/net/tcp ] && command -v awk >/dev/null 2>&1 || exit 3`,
      `while read -r k v rest; do case $k in Uid:) echo "self $v"; break;; esac; done < ${at}/self/status`,
      `read -r b < ${at}/sys/kernel/random/boot_id && echo "boot $b"`,
      `t=$(for f in ${at}/net/tcp ${at}/net/tcp6; do [ -r "$f" ] && ${listening} "$f"; done)`,
      'printf "%s\\n" "$t"',
      // 나온 uid의 이름만
      `printf "%s\\n" "$t" | awk -F: 'FILENAME=="-"{split($0,a," "); if (a[1]=="s") u[a[3]]=1; next} ($3 in u){print "u", $3, $1}' - ${shQuoted(passwd)} 2>/dev/null`
    ]),
    requester: 'app',
    risk: 'read'
  }
}
