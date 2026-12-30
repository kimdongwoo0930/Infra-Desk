// 서버 하나의 값을 읽는다. 앞의 읽기를 기억해서 비율을 내고, 읽기가 겹치지 않게 한다.
// 언제 읽을지는 부르는 쪽이 정한다. 첫 읽기에는 비율이 없으니 1초쯤 뒤에 한 번 더 부르면 나온다
import type { DiskUsage, MetricsReading } from '../../shared/models/overview'
import { fastCommand, slowCommand } from '../commands/monitoring'
import { runCommand, type Command, type Target } from '../commands/run'
import type { VerifiedConnection } from '../ssh/connection/client'
import { fastReadTimeoutMs, maxGapSec, minGapSec, readMaxBytes, roundTripTimeoutMs, slowReadTimeoutMs } from '../config/monitoring'
import { parseLinuxDisks, parseMacDisks } from './parseDisks'
import { parseLinux } from './parseLinux'
import { parseMac } from './parseMac'
import { values } from './rates'
import type { Sample } from './sample'

/** sample은 기록의 평균을 내는 데만. 화면에는 보내지 않는다 */
export type FastRead = MetricsReading & { sample?: Sample }

export interface ReaderOptions {
  /** log에는 failuresOnly로 감싼 것을 준다 */
  target: Target & { connection: Pick<VerifiedConnection, 'channel' | 'roundTrip'> }
  mac: boolean
  maxGapSec?: number
}

export type Reader = ReturnType<typeof createReader>

export function createReader({ target, mac, maxGapSec: maxSec = maxGapSec }: ReaderOptions) {
  let before: Sample | undefined
  let fast: Promise<FastRead> | undefined
  let slow: Promise<DiskUsage[] | undefined> | undefined

  async function run(command: Command, signal: AbortSignal, timeoutMs: number): Promise<string | undefined> {
    const result = await runCommand(target, command, { signal, timeoutMs, maxBytes: readMaxBytes })
    return result.ok ? result.stdout : undefined
  }

  async function readFast(signal: AbortSignal): Promise<FastRead> {
    // 명령의 출력이 앞에 쌓이지 않았을 때 잰다
    const response = await target.connection.roundTrip(roundTripTimeoutMs)
    const sent = performance.now() / 1000
    const stdout = await run(fastCommand(mac), signal, fastReadTimeoutMs)
    const sample = stdout === undefined ? undefined : (mac ? parseMac : parseLinux)(stdout)
    const reading: FastRead = { readAt: Date.now(), ok: sample !== undefined, ...(response !== undefined && { responseMs: response }) }
    if (!sample) return reading
    // 서버의 시계를 못 읽었으면 이 컴퓨터의 단조 시계로
    sample.time ??= sent
    Object.assign(reading, values(sample, before, { minSec: minGapSec, maxSec }), { sample })
    // 너무 빨리 다시 읽은 것은 기준으로 삼지 않는다. 계속 빨리 부르면 비율이 영영 안 나온다
    const since = before && before.bootId === sample.bootId ? sample.time - before.time! : undefined
    if (since === undefined || since < 0 || since >= minGapSec) before = sample
    return reading
  }

  return {
    /** 읽는 중이면 그 읽기를 같이 기다린다 */
    fast: (signal: AbortSignal): Promise<FastRead> => (fast ??= readFast(signal).finally(() => (fast = undefined))),
    slow: (signal: AbortSignal): Promise<DiskUsage[] | undefined> =>
      (slow ??= run(slowCommand(mac), signal, slowReadTimeoutMs)
        .then((stdout) => (stdout === undefined ? undefined : (mac ? parseMacDisks : parseLinuxDisks)(stdout)))
        .finally(() => (slow = undefined)))
  }
}
