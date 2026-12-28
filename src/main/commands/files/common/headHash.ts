// 파일의 앞 length byte의 SHA-256. 이어 붙이기 전에 양쪽의 앞부분을 견준다. 읽기만 한다
import type { Script } from '../../run'
import { shQuoted } from '../../quote'
import { linuxSha256 } from '../linux/headHash'
import { macSha256 } from '../mac/headHash'

export interface HashMarks {
  start: string
  done: string
}

/** start를 찍고, 다 재면 'done 해시 -'를 찍는다. 둘 중 하나가 없으면 돌지 못한 것이다 */
export function headHashScript(path: string, length: number, { start, done }: HashMarks): Script {
  const lines = [
    `printf '%s\\n' ${shQuoted(start)}`,
    `f=${shQuoted(path)}`,
    '[ -f "$f" ] && [ -r "$f" ] || exit 10',
    `if command -v ${linuxSha256} >/dev/null 2>&1; then s=$(head -c ${length} < "$f" | ${linuxSha256}) || exit 11`,
    `elif command -v shasum >/dev/null 2>&1; then s=$(head -c ${length} < "$f" | ${macSha256}) || exit 11`,
    'else exit 12; fi',
    `printf '%s %s\\n' ${shQuoted(done)} "$s"`
  ]
  return { label: '앞부분 확인', script: `${lines.join('\n')}\n`, requester: 'app', risk: 'read' }
}
