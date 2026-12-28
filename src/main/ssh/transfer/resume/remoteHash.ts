// 서버 파일의 앞부분의 해시를 서버가 재게 한다. 못 돌았거나 시간이 넘으면 undefined
import { randomBytes } from 'node:crypto'
import { headHashScript } from '../../../commands/files/common/headHash'
import { resumeHashBaseMs, resumeHashMinBytesPerSecond } from '../../../config/transfer'
import type { Hands } from '../hands'

export async function remoteHash({ hands, signal }: { hands: Hands; signal: AbortSignal }, path: string, length: number): Promise<string | undefined> {
  const marks = { start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` }
  const ran = await hands.run(headHashScript(path, length, marks), { signal, timeoutMs: resumeHashBaseMs + Math.ceil((length / resumeHashMinBytesPerSecond) * 1000) })
  if (!ran.ok) return undefined
  const lines = ran.stdout.split('\n')
  if (!lines.includes(marks.start)) return undefined
  const said = lines.find((line) => line.startsWith(`${marks.done} `))
  return said === undefined ? undefined : /^[0-9a-f]{64}(?= )/.exec(said.slice(marks.done.length + 1))?.[0]
}
