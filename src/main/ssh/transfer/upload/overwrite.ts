// 올려 둔 임시 파일로 덮어쓰기. 서버의 명령을 한 연결에서 한 번에 하나만 돌리고, 도는 동안 다 올라온 것은
// 모았다가 다음에 한꺼번에 한다. 명령에 들어간 것은 취소해도 끝까지 한다
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Server } from '../../../../shared/models/server'
import { changedSince, type Stamp } from '../../../../shared/rules/changed'
import { REPLACE_EXIT, replaceScript, runningScript, UNTOUCHED_EXITS } from '../../../commands/files/common/replace'
import { runScript } from '../../../commands/run'
import type { Recorder } from '../../../log/record'
import type { DataService } from '../../../store/dataService'
import { boundTo, sameBound, type Bound } from '../../files/bound'
import type { Session } from '../../files/session'
import { S_IFREG } from '../download/scan'
import { Warned, type Queue } from '../queue'
import { stampOf, UploadError } from './file'

export interface Replacing {
  server: Server
  bound: Bound
  temp: string
  target: string
  /** 덮어쓰기로 답할 때의 target */
  expected?: Stamp
  size: number
  signal: AbortSignal
  finishing(on: boolean): void
  /** 줄마다 하나. 임시 폴더가 한 번 거절되면 그 줄의 남은 덮어쓰기는 그 폴더를 다시 쓰지 않는다 */
  own: OwnFolder
}

export interface OwnFolder {
  spoiled?: true
}

export interface ReplacerOptions {
  use: Queue['useOpen']
  data: DataService
  log: Recorder
  /** 지워야 하는 임시 파일을 적는다 */
  drop(item: Replacing): void
  /** 적어 둔 것을 지운다 */
  tidy(server: Server, session: Session): Promise<void>
  maxPairs: number
  maxPathBytes: number
  timeoutMs(bytes: number): number
  /** 앞의 덮어쓰기를 기다리는 간격과 시간 */
  wait: { pollMs: number; maxMs: number }
}

/** 결과를 못 받은 덮어쓰기. 서버에서 아직 돌 수 있다 */
interface Unsure {
  bound: Bound
  /** 그 글이 일하던 임시 폴더 */
  folder: string
  target: string
}

interface Waiting {
  item: Replacing
  done: () => void
  failed: (error: Error) => void
}

export function createReplacer({ use, data, log, drop, tidy, maxPairs, maxPathBytes, timeoutMs, wait }: ReplacerOptions) {
  const queues = new Map<string, Waiting[]>()
  const running = new Set<string>()
  const closing = new AbortController()
  /** 앱이 켜 있는 동안만 기억한다 */
  const unsure = new Map<string, Unsure[]>()
  const folderOf = (temp: string): string => temp.slice(0, temp.lastIndexOf('/')) || '/'

  /** 앞에서부터 정한 수와 경로 길이까지 */
  function batchOf(queue: Waiting[]): Waiting[] {
    let bytes = 0
    let count = 0
    while (count < queue.length && count < maxPairs) {
      bytes += Buffer.byteLength(queue[count]!.item.temp) + Buffer.byteLength(queue[count]!.item.target)
      if (count > 0 && bytes > maxPathBytes) break
      count++
    }
    return queue.splice(0, count)
  }

  const refuse = (one: Waiting, error: Error): void => {
    drop(one.item)
    one.failed(error)
  }

  /**
   * going의 파일을 덮던 앞의 글이 아직 돌면 끝날 때까지 기다린다. 두 글이 같이 쓰면 내용이 섞인다.
   * 돌려주는 것은 끝내 끝나지 않은 파일
   */
  async function stillWriting(server: Server, connection: Parameters<Parameters<Queue['useOpen']>[1]>[1], going: Waiting[]): Promise<Set<string>> {
    const wanted = new Set(going.map(({ item }) => item.target))
    const until = performance.now() + wait.maxMs
    for (;;) {
      const earlier = (unsure.get(server.id) ?? []).filter((one) => wanted.has(one.target) && sameBound(one.bound, going[0]!.item.bound))
      for (const folder of new Set(earlier.map((one) => one.folder))) {
        const done = `infradesk-done-${randomBytes(12).toString('hex')}`
        const ran = await runScript({ connection, server: { id: server.id, name: server.name }, log }, runningScript(folder, { done }), { signal: closing.signal })
        if (ran.ok && ran.stdout.includes(done)) unsure.set(server.id, (unsure.get(server.id) ?? []).filter((one) => one.folder !== folder))
      }
      const left = new Set((unsure.get(server.id) ?? []).filter((one) => wanted.has(one.target)).map((one) => one.target))
      const stopped = closing.signal.aborted || going.every(({ item }) => item.signal.aborted)
      if (!left.size || stopped || performance.now() >= until) return left
      await delay(wait.pollMs, undefined, { signal: closing.signal }).catch(() => {})
    }
  }

  async function run(server: Server, batch: Waiting[]): Promise<void> {
    const open = new Set(batch)
    const settle = (one: Waiting, error?: Error): void => {
      open.delete(one)
      if (error) one.failed(error)
      else one.done()
    }
    try {
      await use(server, async (session, connection) => {
        const now = data.servers.get(server.id)
        const going: Waiting[] = []
        for (const one of batch) {
          const changed = !now || !sameBound(one.item.bound, boundTo(now))
          if (changed || one.item.signal.aborted || one.item.own.spoiled) {
            open.delete(one)
            refuse(one, new UploadError(changed ? 'server-changed' : one.item.signal.aborted ? 'cancelled' : 'folder'))
          } else going.push(one)
        }
        if (going.length && unsure.get(server.id)?.length) {
          const busy = await stillWriting(server, connection, going)
          going.splice(0, going.length, ...going.filter((one) => {
            if (!busy.has(one.item.target)) return true
            open.delete(one)
            refuse(one, new UploadError(one.item.signal.aborted ? 'cancelled' : 'busy'))
            return false
          }))
        }
        // 모아 두는 동안 바뀌었을 수 있다. 명령을 보내기 바로 앞에서 다시 본다
        const stamps = await Promise.all(going.map(({ item }) => session.lstat(item.target).then(stampOf, () => undefined)))
        const fresh = going.filter((one, n) => {
          const now = stamps[n]
          const changed = one.item.expected && now && now.type === S_IFREG && changedSince(one.item.expected, now)
          if (!changed && !one.item.signal.aborted) return true
          open.delete(one)
          refuse(one, new UploadError(changed ? 'changed' : 'cancelled'))
          return false
        })
        going.splice(0, going.length, ...fresh)
        if (going.length) {
          const marks = { start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` }
          for (const one of going) one.item.finishing(true)
          const script = replaceScript(going.map(({ item }) => ({ temp: item.temp, target: item.target })), marks)
          const bytes = going.reduce((sum, { item }) => sum + item.size, 0)
          const ran = await runScript({ connection, server: { id: server.id, name: server.name }, log }, script, { signal: closing.signal, timeoutMs: timeoutMs(bytes) })
          const out = ran.ok ? ran.stdout.split('\n') : []
          // 명령을 받지 않았거나 글이 시작하지 않고 끝났다(sftp만 되는 계정)
          const notRun = ran.ok ? ran.exit !== null && !out.includes(marks.start) : ran.code === 'refused'
          for (const [n, one] of going.entries()) {
            const line = out.find((text) => text.startsWith(`${marks.done} ${n} `))
            const exit = line === undefined ? undefined : Number(line.slice(`${marks.done} ${n} `.length))
            const { temp } = one.item
            if (exit === 0) settle(one)
            else if (notRun || (exit !== undefined && UNTOUCHED_EXITS.includes(exit))) {
              if (exit === REPLACE_EXIT.folder) one.item.own.spoiled = true
              drop(one.item)
              const kind = notRun || exit === REPLACE_EXIT.noCompare ? 'no-shell' : exit === REPLACE_EXIT.folder ? 'folder' : exit === REPLACE_EXIT.notWritable ? 'not-writable' : exit === REPLACE_EXIT.target ? 'changed' : 'failed'
              settle(one, new UploadError(session.dead ? 'disconnected' : kind))
            }
            // 여기부터는 임시 파일이 하나뿐인 온전한 새 내용일 수 있다. 지우지 않는다
            else if (exit === undefined) {
              const { bound, target } = one.item
              unsure.set(server.id, [...(unsure.get(server.id) ?? []), { bound, folder: folderOf(temp), target }])
              settle(one, new Warned(`덮어쓴 결과를 받지 못했어요. 파일을 확인해 주세요. 새 파일이 남아 있으면 서버의 ${temp}에 있어요`))
            }
            else settle(one, new Warned(`덮어쓰다가 멈췄어요. 새 파일은 서버의 ${temp}에 온전히 있어요`))
          }
        }
        await tidy(server, session)
      })
    } catch {
      // 열린 연결이 없다. 시작하지 않은 것이다
      for (const one of open) refuse(one, new UploadError('disconnected'))
    }
  }

  async function pump(server: Server): Promise<void> {
    if (running.has(server.id)) return
    running.add(server.id)
    const queue = queues.get(server.id)!
    // 같은 때에 다 올라온 것을 모은다
    await Promise.resolve()
    while (queue.length && !closing.signal.aborted) await run(server, batchOf(queue))
    running.delete(server.id)
  }

  return {
    add(item: Replacing): Promise<void> {
      return new Promise((done, failed) => {
        const queue = queues.get(item.server.id) ?? []
        queues.set(item.server.id, queue)
        const one: Waiting = { item, done, failed }
        if (item.signal.aborted) return refuse(one, new UploadError('cancelled'))
        item.signal.addEventListener(
          'abort',
          () => {
            const at = queue.indexOf(one)
            // 이미 들어간 것은 끝까지 한다
            if (at < 0) return
            queue.splice(at, 1)
            refuse(one, new UploadError('cancelled'))
          },
          { once: true }
        )
        queue.push(one)
        void pump(item.server)
      })
    },
    closeAll: (): void => closing.abort()
  }
}
