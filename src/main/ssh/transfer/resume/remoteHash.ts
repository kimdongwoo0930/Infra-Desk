// 서버 파일의 앞부분의 해시를 서버가 재게 한다. 못 돌았거나 시간이 넘으면 undefined
import { randomBytes } from 'node:crypto'
import { headHashScript } from '../../../commands/files/common/headHash'
import { runScript } from '../../../commands/run'
import { resumeHashBaseMs, resumeHashMinBytesPerSecond } from '../../../config/transfer'
import type { Recorder } from '../../../log/record'
import type { VerifiedConnection } from '../../connection/client'
import type { Server } from '../../../../shared/models/server'

export interface RemoteHashAt {
  connection: VerifiedConnection
  server: Server
  log: Recorder
  signal: AbortSignal
}

export async function remoteHash({ connection, server, log, signal }: RemoteHashAt, path: string, length: number): Promise<string | undefined> {
  const marks = { start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` }
  const ran = await runScript({ connection, server: { id: server.id, name: server.name }, log }, headHashScript(path, length, marks), {
    signal,
    timeoutMs: resumeHashBaseMs + Math.ceil((length / resumeHashMinBytesPerSecond) * 1000)
  })
  if (!ran.ok) return undefined
  const lines = ran.stdout.split('\n')
  if (!lines.includes(marks.start)) return undefined
  const said = lines.find((line) => line.startsWith(`${marks.done} `))
  return said === undefined ? undefined : /^[0-9a-f]{64}(?= )/.exec(said.slice(marks.done.length + 1))?.[0]
}
