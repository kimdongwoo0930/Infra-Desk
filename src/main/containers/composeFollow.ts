// 서버에 따로 띄운 일(compose, 이미지 받기)의 출력을 따라 읽는다. 글이 표시로 알려주는 것: 시작하지 않은 까닭 낱말,
// 'run 폴더'(시작), 그 뒤의 출력, 'done 종료코드'. 끝을 받으면 받았다고 답해 서버의 결과를 지우게 한다.
// 채널이 닫히면(끊김) 아무것도 없이, 그 밖에 끝을 못 보면 unseen으로 끝난다
import type { ClientChannel } from 'ssh2'
import { DETACHED_DIR } from '../commands/containers/common/detach'
import { containerFollowEndMs } from '../config/containers'

export type ComposeEnd =
  | { code: number }
  | { word: string }
  /** late: 정한 시간이 지나 그만 본다(서버의 일은 계속 간다). noend: 글은 끝났는데 종료 코드가 없다 */
  | { unseen: 'late' | 'noend' }

export interface ComposeFollow {
  done: Promise<ComposeEnd | undefined>
  /** 서버에서 일하는 폴더. 시작하기 전에는 없다 */
  dir(): string | undefined
}

export function followCompose(channel: ClientChannel, first: Buffer, mark: string, output: (chunk: Buffer) => void, timeoutMs: number): ComposeFollow {
  const head = Buffer.from(`${mark} `)
  const tail = Buffer.from(`\n${mark} done `)
  let held = Buffer.alloc(0)
  let running = false
  let finished = false
  let dir: string | undefined
  /** 끝 표시를 받았고 서버의 글이 닫히기를 기다린다 */
  let got: ComposeEnd | undefined
  let closing: NodeJS.Timeout | undefined
  let resolve!: (end: ComposeEnd | undefined) => void
  const done = new Promise<ComposeEnd | undefined>((made) => (resolve = made))
  const finish = (end: ComposeEnd | undefined): void => {
    if (finished) return
    finished = true
    clearTimeout(timer)
    clearTimeout(closing)
    resolve(end)
    channel.resume()
    channel.close()
  }
  const read = (data: Buffer): void => {
    if (finished || got) return
    held = Buffer.concat([held, data])
    if (!running) {
      const at = held.indexOf(head)
      const end = at < 0 ? -1 : held.indexOf('\n', at)
      if (end < 0) {
        // 표시 앞의 글(로그인 셸의 말)은 버린다
        if (held.length > 64 * 1024) finish({ unseen: 'noend' })
        return
      }
      const word = held.subarray(at + head.length, end).toString()
      if (word !== 'run' && !word.startsWith('run ')) return finish({ word })
      const where = word.slice(4)
      if (DETACHED_DIR.test(where)) dir = where
      running = true
      held = held.subarray(end + 1)
    }
    const at = held.indexOf(tail)
    if (at >= 0) {
      const end = held.indexOf('\n', at + tail.length)
      if (end < 0) return
      output(held.subarray(0, at))
      const code = /^\d{1,3}$/.exec(held.subarray(at + tail.length, end).toString())?.[0]
      held = Buffer.alloc(0)
      got = code === undefined ? { unseen: 'noend' } : { code: Number(code) }
      // 받았다. 서버의 글이 지우고 끝난 뒤에 알린다
      clearTimeout(timer)
      channel.end('ok\n')
      closing = setTimeout(() => finish(got), containerFollowEndMs)
      closing.unref?.()
      return
    }
    // 끝 표시가 나뉘어 올 수 있어 그만큼은 남긴다
    const keep = tail.length - 1
    if (held.length > keep) {
      output(held.subarray(0, held.length - keep))
      held = held.subarray(held.length - keep)
    }
  }
  const timer = setTimeout(() => finish({ unseen: 'late' }), timeoutMs)
  timer.unref?.()
  channel
    .on('data', read)
    .on('error', () => {})
    .on('close', () => {
      // 끊기기 전에 받은 것
      if (!finished && !got && running && held.length) output(held)
      finish(got)
    })
  channel.stderr.on('data', () => {}).on('error', () => {})
  if (first.length) read(first)
  return { done, dir: () => dir }
}
