// 열어 둔 root의 글과 낱말을 주고받는다. 한 번에 하나만 묻고, 답마다 시간과 크기의 상한이 있다.
// 상한을 넘기면 채널을 닫는다(늦게 온 답을 다음 답으로 읽지 않게). 글은 입력이 닫힌 것을 보고 끝나고, 도는 docker는 서버의 시간 제한이 끝낸다
import type { ClientChannel } from 'ssh2'
import { END } from '../commands/containers/common/frame'
import type { Word } from '../commands/containers/common/session'
import { containerOutputMaxBytes } from '../config/containers'

export type Answer = { ok: true; text: string } | { ok: false; why: 'timeout' | 'lost' | 'too-big' }

const MARK = Buffer.from(`\n${END}\n`)

export function createWordPipe(channel: ClientChannel, rest: Buffer, maxBytes = containerOutputMaxBytes) {
  let held: Buffer = rest
  let dead: 'lost' | 'too-big' | undefined
  let wake: (() => void) | undefined
  let queue: Promise<unknown> = Promise.resolve()

  const end = (why: 'lost' | 'too-big'): void => {
    dead ??= why
    held = Buffer.alloc(0)
    wake?.()
  }
  const cut = (why: 'lost' | 'too-big'): void => {
    end(why)
    channel.close()
  }
  channel.on('data', (data: Buffer) => {
    if (dead) return
    held = Buffer.concat([held, data])
    if (held.length > maxBytes) return cut('too-big')
    wake?.()
  })
  channel.on('close', () => end('lost'))

  /** 끝 표시까지의 답 하나 */
  function read(timeoutMs: number): Promise<Answer> {
    return new Promise((resolve) => {
      const finish = (answer: Answer): void => {
        clearTimeout(timer)
        wake = undefined
        resolve(answer)
      }
      const look = (): void => {
        const at = held.indexOf(MARK)
        if (at >= 0) {
          const text = held.toString('utf8', 0, at + MARK.length)
          held = held.subarray(at + MARK.length)
          return finish({ ok: true, text })
        }
        if (dead) finish({ ok: false, why: dead })
      }
      const timer = setTimeout(() => {
        finish({ ok: false, why: 'timeout' })
        cut('lost')
      }, timeoutMs)
      wake = look
      look()
    })
  }

  function turn(job: () => Promise<Answer>): Promise<Answer> {
    const mine = queue.then(job)
    queue = mine.catch(() => {})
    return mine
  }

  return {
    /** 묻지 않고 오는 첫 답 */
    greeting: (timeoutMs: number): Promise<Answer> => turn(() => read(timeoutMs)),
    ask: (word: Word, timeoutMs: number): Promise<Answer> =>
      turn(() => {
        // 묻지 않았는데 온 것이 있으면 어느 물음의 답인지 모른다
        if (!dead && held.length) cut('lost')
        if (dead) return Promise.resolve({ ok: false as const, why: dead })
        channel.write(`${word}\n`)
        return read(timeoutMs)
      })
  }
}

export type WordPipe = ReturnType<typeof createWordPipe>
