// 올려 둔 임시 파일로 덮어쓰기. 서버의 명령을 한 연결에서 한 번에 하나만 돌리고, 도는 동안 다 올라온 것은
// 모았다가 다음에 한꺼번에 한다. 명령에 들어간 것은 취소해도 끝까지 한다
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Server } from '../../../../shared/models/server'
import { changedSince, type Stamp } from '../../../../shared/rules/changed'
import type { Overwriting } from './temps'
import { REPLACE_EXIT, replaceScript, runningScript, UNTOUCHED_EXITS } from '../../../commands/files/common/replace'
import type { Recorder } from '../../../log/record'
import type { VerifiedConnection } from '../../connection/client'
import type { DataService } from '../../../store/dataService'
import { boundTo, sameBound, type Bound } from '../../files/bound'
import type { Session } from '../../files/session'
import { S_IFREG } from '../download/scan'
import { userHands, type Hands } from '../hands'
import type { Asker } from '../../files/earlier'
import { Warned, type Queue } from '../queue'
import { AskError, Interrupted, paused } from '../resume/signals'
import { stampOf, UploadError } from './file'

export interface Replacing {
  server: Server
  /** 올린 줄의 손 */
  hands: Hands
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
  /** 명령을 보내기 바로 앞. 여기부터는 결과를 모르면 덮던 것으로 기억한다 */
  sending?: () => void
  /** 끊겼다 이어 하는 줄 */
  resumed?: boolean
  /** 지난번에 이미 원래 파일을 비우기 시작했다. 안 되어도 임시 파일을 지우지 않는다 */
  began?: true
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
  /** root를 주면 root가 만든 것을, 아니면 session(사용자)으로 사용자가 만든 것을 치운다 */
  tidy(server: Server, session: Session, connection: VerifiedConnection, root?: Hands): Promise<void>
  maxPairs: number
  maxPathBytes: number
  timeoutMs(bytes: number): number
  /** 덮던 것을 적은 것이 디스크에 남을 때까지 */
  recorded(): Promise<void>
  /** 앞의 덮어쓰기를 기다리는 간격과 시간 */
  wait: { pollMs: number; maxMs: number }
  /** 편집기가 같은 파일을 저장하는 중이거나 끝을 모르는지 */
  editing?: Editing
}

export interface Editing {
  /** targets 가운데 저장의 글이 아직 도는 것 */
  writing(server: Server, asker: Asker, targets: Iterable<string>): Promise<Set<string>>
  /** 묻지 않고: 저장하는 중이거나 끝을 모른다 */
  holds(serverId: string, target: string): boolean
}

export const BUSY = '앞의 덮어쓰기가 서버에서 끝나기를 기다려요'

/** 결과를 못 받은 덮어쓰기. 서버에서 아직 돌 수 있다 */
export interface Unsure {
  /** 그 글이 일하던 임시 폴더 */
  folder: string
  target: string
  /** root의 글. root만 끝났는지 물을 수 있다 */
  admin?: true
}

interface Waiting {
  item: Replacing
  done: () => void
  failed: (error: Error) => void
}

export function createReplacer({ use, data, log, drop, tidy, maxPairs, maxPathBytes, timeoutMs, wait, recorded, editing }: ReplacerOptions) {
  const queues = new Map<string, Waiting[]>()
  const running = new Set<string>()
  const closing = new AbortController()
  const unsure = new Map<string, Unsure[]>()
  /** unsure 가운데 지금 보내서 답을 기다리는 것. 아직 pid를 적기 전일 수 있어 서버에 묻지 않는다 */
  const flying = new Set<Unsure>()
  const folderOf = (temp: string): string => temp.slice(0, temp.lastIndexOf('/')) || '/'

  /** 앞에서부터 정한 수와 경로 길이까지. 한 글은 사용자의 것만이거나 root의 것만이다 */
  function batchOf(queue: Waiting[]): Waiting[] {
    let bytes = 0
    let count = 0
    const rooted = Boolean(queue[0]?.item.hands.root)
    while (count < queue.length && count < maxPairs && Boolean(queue[count]!.item.hands.root) === rooted) {
      bytes += Buffer.byteLength(queue[count]!.item.temp) + Buffer.byteLength(queue[count]!.item.target)
      if (count > 0 && bytes > maxPathBytes) break
      count++
    }
    return queue.splice(0, count)
  }

  const forget = (serverId: string, one: Unsure): void => {
    unsure.set(serverId, (unsure.get(serverId) ?? []).filter((other) => other !== one))
  }

  /** keep: 이어 할 것이라 임시 파일을 둔다 */
  const refuse = (one: Waiting, error: Error, keep = false): void => {
    if (!keep && !paused(one.item.signal) && !one.item.began) drop(one.item)
    one.failed(error)
  }

  /** 같은 폴더를 지금 묻고 있으면 그 답을 같이 쓴다. 파일마다 묻지 않는다 */
  const asking = new Map<string, Promise<boolean>>()
  function ended(serverId: string, hands: Asker, folder: string): Promise<boolean> {
    const key = `${serverId}\0${folder}`
    let answer = asking.get(key)
    if (!answer) {
      const done = `infradesk-done-${randomBytes(12).toString('hex')}`
      const were = (unsure.get(serverId) ?? []).filter((one) => one.folder === folder)
      answer = hands
        .run(runningScript(folder, { done }), { signal: closing.signal })
        .then((ran) => {
          const over = ran.ok && ran.stdout.includes(done)
          // 묻는 사이에 새로 보낸 것은 이 답이 모른다. 물을 때 있던 것만 잊는다
          if (over) for (const one of were) forget(serverId, one)
          return over
        })
        .finally(() => asking.delete(key))
      asking.set(key, answer)
    }
    return answer
  }

  /** folders에서 덮던 글이 끝났는지 한 번 묻고, 끝난 것은 잊는다 */
  async function ask(server: Server, hands: Asker, folders: Iterable<string>): Promise<Set<string>> {
    const running = new Set<string>()
    for (const folder of new Set(folders)) {
      // root의 폴더는 사용자가 들어가지 못해 '없으니 끝났다'로 보인다. root로 물을 수 없으면 아직 도는 것으로 본다
      const rooted = unsure.get(server.id)?.some((one) => one.folder === folder && one.admin)
      if ((rooted && !hands.root) || !(await ended(server.id, hands, folder))) running.add(folder)
    }
    return running
  }

  /** folder의 글이 끝날 때까지 기다린다. 끝내 아니면 false */
  async function settled(server: Server, hands: Hands, folder: string, signal: AbortSignal): Promise<boolean> {
    const until = performance.now() + wait.maxMs
    for (;;) {
      if (!(await ask(server, hands, [folder])).size) return true
      if (closing.signal.aborted || signal.aborted || performance.now() >= until) return false
      await delay(wait.pollMs, undefined, { signal: AbortSignal.any([closing.signal, signal]) }).catch(() => {})
    }
  }

  /**
   * going의 파일을 덮던 앞의 글이 아직 돌면 끝날 때까지 기다린다. 두 글이 같이 쓰면 내용이 섞인다.
   * 돌려주는 것은 끝내 끝나지 않은 파일
   */
  async function stillWriting(server: Server, hands: Hands, going: Waiting[]): Promise<Set<string>> {
    const wanted = new Set(going.map(({ item }) => item.target))
    const until = performance.now() + wait.maxMs
    for (;;) {
      // 끊긴 뒤 서버 정보를 고쳤어도 살핀다. 다른 서버면 그 난수 폴더가 없어서 바로 풀린다
      const earlier = (unsure.get(server.id) ?? []).filter((one) => wanted.has(one.target))
      await ask(server, hands, earlier.map((one) => one.folder))
      const left = new Set((unsure.get(server.id) ?? []).filter((one) => wanted.has(one.target)).map((one) => one.target))
      // 편집기가 저장하는 중인 파일도 기다린다
      for (const target of (await editing?.writing(server, hands, wanted)) ?? []) left.add(target)
      const stopped = closing.signal.aborted || going.every(({ item }) => item.signal.aborted)
      if (!left.size || stopped || performance.now() >= until) return left
      await delay(wait.pollMs, undefined, { signal: closing.signal }).catch(() => {})
    }
  }

  async function run(server: Server, batch: Waiting[]): Promise<void> {
    const open = new Set(batch)
    /** 관리자 줄의 묶음은 그 줄이 붙든 root의 손으로 한다 */
    const rooted = batch[0]!.item.hands.root ? batch[0]!.item.hands : undefined
    const settle = (one: Waiting, error?: Error): void => {
      open.delete(one)
      if (error) one.failed(error)
      else one.done()
    }
    try {
      await use(server, async (mine, connection) => {
        const session = rooted?.session ?? mine
        const now = data.servers.get(server.id)
        const going: Waiting[] = []
        for (const one of batch) {
          const changed = !now || !sameBound(one.item.bound, boundTo(now))
          if (changed || one.item.signal.aborted || one.item.own.spoiled) {
            open.delete(one)
            refuse(one, new UploadError(changed ? 'server-changed' : one.item.signal.aborted ? 'cancelled' : 'folder'), paused(one.item.signal))
          } else going.push(one)
        }
        const hands = rooted ?? userHands(server, session, connection, log)
        if (going.length && (unsure.get(server.id)?.length || going.some(({ item }) => editing?.holds(server.id, item.target)))) {
          const busy = await stillWriting(server, hands, going)
          going.splice(0, going.length, ...going.filter((one) => {
            if (!busy.has(one.item.target)) return true
            open.delete(one)
            // 이어 하는 것은 실패로 하지 않고 다시 묻는다
            if (one.item.resumed && !one.item.signal.aborted) refuse(one, new Interrupted(true, BUSY), true)
            else refuse(one, new UploadError(one.item.signal.aborted ? 'cancelled' : 'busy'))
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
          if (changed && !one.item.signal.aborted) refuse(one, new AskError({ kind: 'target', seen: { size: now.size, modifiedAt: now.modifiedAt } }), true)
          else refuse(one, new UploadError('cancelled'))
          return false
        })
        going.splice(0, going.length, ...fresh)
        if (going.length) {
          const marks = { start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` }
          // 보내기 앞에 적는다. 도는 중에 꺼져도 다음에 알 수 있게
          const sent = going.map((one) => {
            one.item.finishing(true)
            one.item.sending?.()
            const entry: Unsure = { folder: folderOf(one.item.temp), target: one.item.target, ...(rooted && { admin: true as const }) }
            unsure.set(server.id, [...(unsure.get(server.id) ?? []), entry])
            flying.add(entry)
            return entry
          })
          // 적기 전에 강제로 꺼지면, 다시 켠 앱이 서버에서 도는 덮어쓰기를 모른다. 묶음마다 한 번
          await recorded()
          for (let n = going.length - 1; n >= 0; n--) {
            const one = going[n]!
            const cancelled = one.item.signal.aborted || closing.signal.aborted
            // 적는 사이에 편집기가 저장을 시작했으면 보내지 않는다
            if (!cancelled && !editing?.holds(server.id, one.item.target)) continue
            forget(server.id, sent[n]!)
            flying.delete(sent[n]!)
            going.splice(n, 1)
            sent.splice(n, 1)
            open.delete(one)
            if (!cancelled && one.item.resumed) refuse(one, new Interrupted(true, BUSY), true)
            else refuse(one, new UploadError(cancelled ? 'cancelled' : 'busy'), paused(one.item.signal))
          }
          if (!going.length) return
          const script = replaceScript(going.map(({ item }) => ({ temp: item.temp, target: item.target })), marks)
          const bytes = going.reduce((sum, { item }) => sum + item.size, 0)
          const ran = await hands.run(script, { signal: closing.signal, timeoutMs: timeoutMs(bytes) }).catch((error: unknown) => {
            // 채널이 없어 보내지 못했다. 서버에서 도는 것이 없다
            for (const one of sent) forget(server.id, one)
            throw error
          }).finally(() => {
            for (const one of sent) flying.delete(one)
          })
          const out = ran.ok ? ran.stdout.split('\n') : []
          // 명령을 받지 않았거나 글이 시작하지 않고 끝났다(sftp만 되는 계정)
          const notRun = ran.ok ? ran.exit !== null && !out.includes(marks.start) : ran.code === 'refused'
          for (const [n, one] of going.entries()) {
            const line = out.find((text) => text.startsWith(`${marks.done} ${n} `))
            const exit = line === undefined ? undefined : Number(line.slice(`${marks.done} ${n} `.length))
            const { temp } = one.item
            if (exit !== undefined || notRun) forget(server.id, sent[n]!)
            if (exit === 0) settle(one)
            // 끊긴 연결에 보낸 것이라 돌지 않았다. 올려 둔 것을 두고 이어 한다
            else if (notRun && session.dead) settle(one, new Interrupted())
            else if (one.item.began && (notRun || exit !== undefined)) settle(one, new Warned(`덮어쓰지 못했어요. 새 파일은 서버의 ${temp}에 온전히 있어요`))
            else if (notRun || (exit !== undefined && UNTOUCHED_EXITS.includes(exit))) {
              if (exit === REPLACE_EXIT.folder) one.item.own.spoiled = true
              drop(one.item)
              const kind = notRun || exit === REPLACE_EXIT.noCompare ? 'no-shell' : exit === REPLACE_EXIT.folder ? 'folder' : exit === REPLACE_EXIT.notWritable ? 'not-writable' : exit === REPLACE_EXIT.target ? 'changed' : 'failed'
              settle(one, new UploadError(session.dead ? 'disconnected' : kind))
            }
            // 여기부터는 임시 파일이 하나뿐인 온전한 새 내용일 수 있다. 지우지 않는다
            else if (exit === undefined) {
              // 취소한 줄은 이어 하지 않으니 어디에 남았는지 알린다
              if (one.item.signal.aborted && !paused(one.item.signal)) settle(one, new Warned(`덮어쓴 결과를 받지 못했어요. 파일을 확인해 주세요. 새 파일이 남아 있으면 서버의 ${temp}에 있어요`))
              else settle(one, new Interrupted())
            } else settle(one, new Warned(`덮어쓰다가 멈췄어요. 새 파일은 서버의 ${temp}에 온전히 있어요`))
          }
        }
        await tidy(server, mine, connection, rooted)
      })
    } catch (error) {
      // 열린 연결이나 채널이 없다. 시작하지 않은 것이다
      for (const one of open) refuse(one, error instanceof Interrupted ? error : new UploadError('disconnected'), true)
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
    settled,
    /** 편집기가 저장 앞에 묻는다: target을 덮는 중이거나 덮던 글이 아직 도는지 */
    async writing(server: Server, asker: Asker, target: string): Promise<boolean> {
      const earlier = (unsure.get(server.id) ?? []).filter((one) => one.target === target)
      if (earlier.some((one) => flying.has(one))) return true
      return (await ask(server, asker, earlier.map((one) => one.folder))).size > 0
    },
    /** 치우기가 본다: 임시 폴더의 글이 아직 도는지 */
    overwriting(server: Server, hands: Hands): Overwriting {
      return {
        unsure: (folder) => Boolean(unsure.get(server.id)?.some((one) => one.folder === folder)),
        // 채널이 없거나 끊겨 못 물으면 이번에는 치우지 않는다. 치우기가 전송을 멈추지 않는다
        ended: (folder) => ask(server, hands, [folder]).then((running) => !running.size, () => false)
      }
    },
    /** 결과를 모르는 덮어쓰기. 적어 두었다가 다시 넣는다 */
    unsure: (): [string, Unsure[]][] => [...unsure].filter(([, list]) => list.length),
    restore(saved: [string, Unsure[]][]): void {
      for (const [serverId, list] of saved) unsure.set(serverId, list)
    },
    closeAll: (): void => closing.abort()
  }
}
