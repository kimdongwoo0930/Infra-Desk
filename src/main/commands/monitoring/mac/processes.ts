// macOS의 도는 프로그램. ps가 CPU(코어 하나가 100%)와 메모리(KB)를 바로 준다. -c라서 이름만 오고 실행 인자는 없다
import type { Script } from '../../run'
import { scriptOf } from '../common/script'

export const macProcessesScript: Script = {
  label: '도는 프로그램 읽기',
  script: scriptOf(['echo "cores $(sysctl -n hw.ncpu)"', 'ps -Axco pid=,user=,pcpu=,rss=,comm=']),
  requester: 'app',
  risk: 'read'
}
