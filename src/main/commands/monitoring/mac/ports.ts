// macOS에서 듣고 있는 TCP 소켓. sudo 없이도 netstat이 다른 계정의 pid까지 준다.
// netstat의 이름은 16자에서 잘리고 빈칸이 있어서 pid만 쓰고, 이름과 계정은 ps에서 가져온다
import type { Script } from '../../run'
import { scriptOf } from '../common/script'

export const macPortsScript: Script = {
  label: '열린 포트 읽기',
  script: scriptOf([
    'echo @@net',
    // 머리줄(칸의 차례)과 듣는 것만
    `netstat -anv -p tcp | awk 'NR<=2 || / LISTEN /'`,
    'echo @@ps',
    'ps -Axco pid=,uid=,user=,comm='
  ]),
  requester: 'app',
  risk: 'read'
}
