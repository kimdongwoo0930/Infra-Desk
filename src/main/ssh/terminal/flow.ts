// 셸 채널의 흐름. 내려오는 글은 잠깐 모아 보내고, 화면이 그린 만큼만 더 읽는다. 올라가는 글은 나눠서 하나씩 보낸다.
// 바이트는 그대로 넘긴다. 글자가 조각 사이에서 잘려도 화면(xterm)이 이어 읽는다
import type { ClientChannel } from 'ssh2'
import {
  terminalBatchMaxBytes,
  terminalBatchMs,
  terminalHeldMaxBytes,
  terminalInputChunkBytes,
  terminalInputQueueMaxBytes,
  terminalUnackedHighBytes,
  terminalUnackedLowBytes
} from '../../config/terminal'

export interface OutputLimits {
  batchMs?: number
  batchMaxBytes?: number
  highBytes?: number
  lowBytes?: number
  heldMaxBytes?: number
  /** false면 채널의 글을 직접 받지 않고 add로 받는다 (tmux는 글을 풀어서 넣는다) */
  feed?: boolean
  /** false면 밀려도 읽기를 멈추지 않는다 */
  pausable?: boolean
}

export function createOutput(
  channel: ClientChannel,
  send: (data: Uint8Array) => void,
  /** 서버가 멈추라는 것을 무시하고 계속 보낸다 */
  overflow: () => void,
  { batchMs = terminalBatchMs, batchMaxBytes = terminalBatchMaxBytes, highBytes = terminalUnackedHighBytes, lowBytes = terminalUnackedLowBytes, heldMaxBytes = terminalHeldMaxBytes, feed = true, pausable = true }: OutputLimits = {}
) {
  let chunks: Buffer[] = []
  let size = 0
  let unacked = 0
  let timer: NodeJS.Timeout | undefined
  /** 멈춘 동안 쌓이는 것을 보는 것 */
  let watching: NodeJS.Timeout | undefined
  let stopped = false

  const paused = (): boolean => watching !== undefined

  function pause(): void {
    channel.pause()
    channel.stderr.pause()
    watching = setInterval(() => {
      if (channel.readableLength + channel.stderr.readableLength > heldMaxBytes) overflow()
    }, 100)
    watching.unref()
  }

  function resume(): void {
    clearInterval(watching)
    watching = undefined
    channel.resume()
    channel.stderr.resume()
  }

  function flush(): void {
    clearTimeout(timer)
    timer = undefined
    if (size === 0) return
    // 복사한다. Buffer는 큰 바탕의 일부일 수 있어 그대로 보내면 바탕이 통째로 건너간다
    const data = new Uint8Array(Buffer.concat(chunks, size))
    chunks = []
    size = 0
    unacked += data.length
    send(data)
    if (pausable && !stopped && !paused() && unacked >= highBytes) pause()
  }

  function add(data: Buffer): void {
    if (stopped) return
    // 화면은 한 번에 그린 양을 정한 것까지만 알릴 수 있다. 큰 덩어리(다시 채우는 기록)는 나눠 보낸다
    for (let at = 0; at < data.length; at += batchMaxBytes) {
      const piece = data.subarray(at, at + batchMaxBytes)
      chunks.push(piece)
      size += piece.length
      if (size >= batchMaxBytes) flush()
      else timer ??= setTimeout(flush, batchMs)
    }
  }

  if (feed) {
    channel.on('data', add)
    channel.stderr.on('data', add)
  }

  return {
    add,
    /** 화면이 다 그린 byte 수 */
    ack(bytes: number): void {
      unacked = Math.max(0, unacked - bytes)
      if (!stopped && paused() && unacked <= lowBytes) resume()
    },
    /** 받아 둔 것까지 보내고 끝낸다 */
    end(): void {
      if (stopped) return
      // 멈춘 동안 받아 둔 것. read()가 'data'를 내서 add가 받는다
      for (const stream of [channel, channel.stderr]) while (stream.read() !== null);
      flush()
      this.stop()
    },
    stop(): void {
      stopped = true
      clearTimeout(timer)
      clearInterval(watching)
      watching = undefined
      chunks = []
      size = 0
      // 남은 것을 흘려버려야 채널이 닫힌다
      channel.resume()
      channel.stderr.resume()
    },
    paused,
    /** 보냈고 아직 그렸다고 듣지 못한 byte */
    unacked: (): number => unacked
  }
}

export function createInput(channel: ClientChannel, { chunkBytes = terminalInputChunkBytes, maxBytes = terminalInputQueueMaxBytes } = {}) {
  const queue: Buffer[] = []
  let queued = 0
  let writing = false

  function pump(): void {
    const next = writing ? undefined : queue.shift()
    if (!next) return
    writing = true
    // 서버가 받을 자리를 내줄 때 불린다
    channel.write(next, () => {
      writing = false
      queued -= next.length
      pump()
    })
  }

  return {
    /** 너무 많이 밀려 있으면 받지 않고 false */
    write(text: string): boolean {
      const data = Buffer.from(text, 'utf8')
      if (queued + data.length > maxBytes) return false
      for (let at = 0; at < data.length; at += chunkBytes) queue.push(data.subarray(at, at + chunkBytes))
      queued += data.length
      pump()
      return true
    },
    queued: (): number => queued
  }
}
