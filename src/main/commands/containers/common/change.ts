// 컨테이너를 시작·정지·재시작하는 글. 낱말은 아래 표의 셋뿐이고, 번호는 16진수 64자만 받는다.
// 읽는 통로(session.ts)에는 더하지 않는다: 누를 때마다 글 하나를 보낸다
import { containerChangeTimeoutMs } from '../../../config/containers'
import type { ContainerChange } from '../../../../shared/models/containers'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { BEGIN, END, framed, setup, use } from './frame'

export const CHANGES: Record<ContainerChange, { word: string; label: string }> = {
  start: { word: 'start', label: '시작' },
  stop: { word: 'stop', label: '정지' },
  restart: { word: 'restart', label: '재시작' }
}

export interface ChangeRequest {
  change: ContainerChange
  id: string
  /** 기록의 이름표에만. 글에는 넣지 않는다 */
  name: string
}

/** limitSec는 서버에서 docker를 끝내는 시간. 이 PC가 기다리기를 그만둔 뒤에 서버에 남지 않게 */
export function containerChangeScript(docker: string, host: string, places: DockerPlaces, { change, id, name }: ChangeRequest, limitSec = Math.ceil(containerChangeTimeoutMs / 1000)): Script {
  if (!Object.hasOwn(CHANGES, change)) throw new TypeError('모르는 일이에요')
  if (!/^[0-9a-f]{64}$/.test(id)) throw new TypeError('컨테이너 번호가 아니에요')
  const { word, label } = CHANGES[change]
  return {
    label: `컨테이너 ${label}: ${name}`,
    script:
      [
        ...setup({ ...places, limitSec }),
        'idr_rc=1',
        ...framed(
          ...use(docker, host, places),
          'if [ -n "$d" ]; then',
          `out=$(limited "$d" -H "$h" ${word} ${id} 2>&1 </dev/null); idr_rc=$?`,
          'echo "rc $idr_rc"',
          // docker가 한 말은 안 됐을 때만, 앞의 몇 줄
          `[ $idr_rc = 0 ] || printf '%s\\n' "$out" | head -n 4 | cut -c 1-300`,
          'fi'
        ),
        // 명령 기록에 docker의 종료 코드가 남게
        'exit $idr_rc'
      ].join('\n') + '\n',
    requester: 'user',
    risk: 'change'
  }
}

export interface Changed {
  /** root가 믿을 수 없는 docker라 부르지 않았다 */
  untrusted?: true
  code: number
  /** docker가 한 말(안 됐을 때) */
  said: string[]
}

/** 답이 끝까지 오지 않았으면 undefined: 끝났는지 모른다 */
export function readChange(stdout: string): Changed | undefined {
  const from = stdout.indexOf(`${BEGIN}\n`)
  const to = stdout.lastIndexOf(`\n${END}`)
  if (from < 0 || to < from) return undefined
  const lines = stdout.slice(from + BEGIN.length + 1, to).split('\n')
  if (lines.includes('untrusted')) return { untrusted: true, code: 1, said: [] }
  const at = lines.findIndex((line) => /^rc \d{1,3}$/.test(line))
  if (at < 0) return undefined
  return { code: Number(lines[at]!.slice(3)), said: lines.slice(at + 1).filter((line) => line.trim() !== '') }
}
