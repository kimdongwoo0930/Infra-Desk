// 흐르는 로그를 화면으로. 창마다 하나. 화면이 받았다고 한 만큼만 더 보내고, 밀리면 오래된 줄부터 버린다.
// 로그의 글은 여기에 잠깐 있을 뿐 어떤 기록에도 남기지 않는다. Electron을 가져오지 않는다
import type { LogBatch, LogLine, LogOpened, LogRequest } from '../../shared/models/containers'
import { cleanLine, lineSplitter } from '../../shared/rules/logs'
import { logKeepLines } from '../../shared/config/containers'
import { BEGIN, END } from '../commands/containers/common/frame'
import { SKIPPED } from '../commands/containers/common/logs'
import { containerLogBatchLines, containerLogBurstBytes, containerLogFlushMs, containerLogLineMaxChars, containerLogReadBytes, containerLogUnackedMax, containerPipeDropForgetMs, containerRestAfterTimeoutMs, containerRestMaxMs } from '../config/containers'
import type { ContainersWatch } from './watch'

export interface LogStreamDeps {
  open: ContainersWatch['logs']
  /** 설정의 줄 수. 이어 받을 때는 화면이 갖는 만큼 */
  lines: () => number
  send: (owner: number, batch: LogBatch) => void
  /** docker가 안 된 것. 종료 코드만 적는다 */
  failed: (serverId: string, exit: number) => void
  /** 시험만 작은 값 */
  readBytes?: number
  burstBytes?: number
  flushMs?: number
  keep?: number
  /** 시험만. 단조 시계(ms) */
  now?: () => number
}

interface Stream {
  key: number
  over: boolean
  close?: (reason?: string) => void
  timer?: NodeJS.Timeout
  /** 읽기를 멈춰 둔 것 */
  paused?: NodeJS.Timeout
  pending: LogLine[]
  unacked: number
  ended?: 'stopped' | 'lost'
  exit?: number
}

export function createLogStreams({ open, lines, send, failed, readBytes = containerLogReadBytes, burstBytes = containerLogBurstBytes, flushMs = containerLogFlushMs, keep = logKeepLines, now = () => performance.now() }: LogStreamDeps) {
  const streams = new Map<number, Stream>()
  /** 한 줄도 못 받고 서버 쪽에서 끊긴 서버. 화면은 목록을 읽을 때마다 다시 열어서, 점점 길게 쉬지 않으면 sudo를 그때마다 띄운다 */
  const fruitless = new Map<string, { times: number; at: number; until: number }>()
  function cutEmpty(serverId: string): void {
    const at = now()
    const before = fruitless.get(serverId)
    const times = before && at - before.at <= containerPipeDropForgetMs ? before.times : 0
    // 한 번은 바로 다시 연다
    const until = times === 0 ? 0 : at + Math.min(containerRestMaxMs, containerRestAfterTimeoutMs * 2 ** (times - 1))
    fruitless.set(serverId, { times: times + 1, at, until })
  }

  function stop(owner: number, key?: number): void {
    const stream = streams.get(owner)
    if (!stream || (key !== undefined && stream.key !== key)) return
    streams.delete(owner)
    stream.over = true
    clearTimeout(stream.timer)
    clearTimeout(stream.paused)
    stream.pending = []
    stream.close?.('로그를 닫음')
  }

  function flush(owner: number, stream: Stream): void {
    stream.timer = undefined
    if (stream.over || stream.unacked >= containerLogUnackedMax || (!stream.pending.length && !stream.ended)) return
    const lines = stream.pending.splice(0, containerLogBatchLines)
    const done = stream.ended !== undefined && stream.pending.length === 0
    stream.unacked++
    send(owner, { key: stream.key, lines, ...(done && { ended: stream.ended, ...(stream.exit !== undefined && { exit: stream.exit }) }) })
    if (done) stop(owner, stream.key)
    else if (stream.pending.length) later(owner, stream)
  }

  const later = (owner: number, stream: Stream): void => {
    if (!stream.over) stream.timer ??= setTimeout(() => flush(owner, stream), flushMs)
  }

  /** 넘친 것은 앞에서 버리고, 버린 자리에 몇 줄인지 둔다 */
  function trim(stream: Stream): void {
    const over = stream.pending.length - keep
    if (over <= 0) return
    const gone = stream.pending.splice(0, over + 1)
    stream.pending.unshift({ text: '', skipped: gone.reduce((sum, line) => sum + (line.skipped ?? 1), 0) })
  }

  return {
    async open(owner: number, serverId: string, containerId: string, request: LogRequest, wanted: () => boolean): Promise<LogOpened> {
      stop(owner)
      if (now() < (fruitless.get(serverId)?.until ?? 0)) return { state: 'failed', why: 'resting' }
      /** 로그나 docker의 말이 한 줄이라도 왔다 */
      let fed = false
      const stream: Stream = { key: request.key, over: false, pending: [], unacked: 0 }
      streams.set(owner, stream)
      const decoder = new TextDecoder()
      const split = lineSplitter(containerLogLineMaxChars)
      let begun = false
      let channel: { pause(): void; resume(): void } | undefined
      let budget = burstBytes
      let counted = performance.now()

      const take = (line: string): void => {
        if (!begun) {
          if (line === BEGIN) begun = true
        } else if (line.startsWith(`${END} `)) {
          stream.exit = Number(line.slice(END.length + 1))
          stream.ended = 'stopped'
          if (stream.exit !== 0) failed(serverId, stream.exit)
        } else if (line.startsWith(`${SKIPPED} `)) {
          stream.pending.push({ text: '', skipped: Number(line.slice(SKIPPED.length + 1)) || 0 })
        } else if (line === 'untrusted') {
          stream.pending.push({ text: 'docker를 남이 바꿀 수 있는 자리라 실행하지 않았어요' })
        } else if (line !== '' && !stream.ended) {
          // 빈 줄은 우리가 끝 표시 앞에 넣은 것이다. 로그의 빈 줄에는 시각이 있다
          stream.pending.push(cleanLine(line, containerLogLineMaxChars))
          fed = true
          fruitless.delete(serverId)
        }
      }

      /** 읽는 속도를 넘으면 채널을 잠깐 멈춘다. 서버에 perl이 없을 때 선을 다 차지하지 않게 */
      const pace = (bytes: number): void => {
        const now = performance.now()
        budget = Math.min(burstBytes, budget + ((now - counted) / 1000) * readBytes) - bytes
        counted = now
        if (budget >= 0 || !channel || stream.paused) return
        channel.pause()
        stream.paused = setTimeout(
          () => {
            stream.paused = undefined
            channel?.resume()
          },
          Math.ceil((-budget / readBytes) * 1000)
        )
      }

      const got = await open(
        serverId,
        containerId,
        { id: containerId, follow: request.follow, ...(request.since === undefined ? { tail: lines() } : { tail: keep, since: request.since }) },
        {
          data: (chunk) => {
            if (stream.over) return
            for (const line of split.push(decoder.decode(chunk, { stream: true }))) take(line)
            trim(stream)
            pace(chunk.length)
            later(owner, stream)
          },
          waiting: (waitMs) => {
            if (!stream.over) send(owner, { key: stream.key, lines: [], waitMs })
          },
          closed: (cut) => {
            const last = split.rest()
            if (last !== undefined) take(last)
            if (cut && !stream.ended && !fed) cutEmpty(serverId)
            stream.ended ??= 'lost'
            later(owner, stream)
          }
        },
        () => !stream.over && wanted()
      )
      if (got.state !== 'ok') {
        if (streams.get(owner) === stream) stop(owner)
        return got
      }
      // 여는 사이에 닫았거나 다른 것을 열었다
      if (stream.over) {
        // 끝까지 받아 이미 닫은 것은 성공이다
        got.close('로그를 닫음')
        return stream.ended ? { state: 'ok' } : { state: 'failed', why: 'lost' }
      }
      channel = got.channel
      stream.close = got.close
      return { state: 'ok' }
    },

    ack(owner: number, key: number): void {
      const stream = streams.get(owner)
      if (!stream || stream.key !== key || stream.unacked === 0) return
      stream.unacked--
      later(owner, stream)
    },

    stop,

    /** 사용자가 [다시 확인]을 눌렀다 */
    retry(serverId: string): void {
      fruitless.delete(serverId)
    },

    stopAll(): void {
      for (const owner of [...streams.keys()]) stop(owner)
    }
  }
}

export type LogStreams = ReturnType<typeof createLogStreams>
