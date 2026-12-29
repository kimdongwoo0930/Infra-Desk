// 연결 하나에서 전송이 돌리는 글의 줄서기. 글마다 채널을 하나 쓰고 서버는 연결 하나에 주는 채널 수를 정해 둔다
// (sshd의 MaxSessions, 기본 10). SFTP 채널과 더해 넘지 않게 한꺼번에 도는 수를 정하고,
// 그래도 열어 주지 않으면 다른 글이 끝나기를 기다려 다시 한다
import { setTimeout as delay } from 'node:timers/promises'
import type { CommandResult } from '../../commands/run'
import { transferChannelRetryMs, transferScriptsMax } from '../../config/transfer'
import { Interrupted } from './resume/signals'

const NO_CHANNEL = '서버가 채널을 더 열어 주지 않아서 기다려요'

interface Gate {
  running: number
  max: number
  /** 글이 하나 끝나면 부른다 */
  waiting: Set<() => void>
  /** 채널을 거절당한 적이 있다 */
  tight?: true
}

const gates = new WeakMap<object, Gate>()

/** 채널이 모자랐던 연결. SFTP 채널을 더 열지 않는다 */
export const shortOfChannels = (connection: object): boolean => gates.get(connection)?.tight === true

const freed = (gate: Gate, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      gate.waiting.delete(done)
      signal.removeEventListener('abort', done)
      resolve()
    }
    gate.waiting.add(done)
    signal.addEventListener('abort', done, { once: true })
  })

/** 차례가 오면 send한다. 끝내 채널이 없으면 이어 할 것(Interrupted)으로 던진다. 글은 서버에 가지 않은 것이다 */
export async function inTurn(connection: object, signal: AbortSignal, send: () => Promise<CommandResult>): Promise<CommandResult> {
  let gate = gates.get(connection)
  if (!gate) gates.set(connection, (gate = { running: 0, max: transferScriptsMax, waiting: new Set() }))
  let alone = 0
  /** 이 글에 앞서 모자란 적이 있는 연결. 이 글이 다시 해 본 것은 거듭으로 세지 않는다 */
  const before = gate.tight === true
  for (;;) {
    while (gate.running >= gate.max && !signal.aborted) await freed(gate, signal)
    if (signal.aborted) return { ok: false, code: 'cancelled' }
    gate.running++
    let result: CommandResult
    try {
      result = await send()
    } finally {
      gate.running--
      for (const wake of [...gate.waiting]) wake()
    }
    if (result.ok || !result.noChannel) return result
    // 처음이면 곧 다시 해 볼 만하다(그때는 SFTP 채널을 덜 연다). 거듭이면 한참 뒤에
    gate.tight = true
    if (gate.running > 0) {
      gate.max = Math.min(gate.max, gate.running)
      continue
    }
    gate.max = 1
    const wait = transferChannelRetryMs[alone++]
    if (wait === undefined) throw new Interrupted(before || 'soon', NO_CHANNEL)
    await delay(wait, undefined, { signal }).catch(() => {})
  }
}
