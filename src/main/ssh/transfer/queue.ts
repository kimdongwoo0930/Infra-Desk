// 전송 목록과 차례. 서버마다 정한 수의 "줄"(SFTP 채널)이 파일을 옮긴다. 어느 방향인지는 모른다(download/, upload/).
// 전송 전용 연결을 쓴다. Electron을 가져오지 않는다
import type { DownloadLook, NameAnswer, Skipped, Transfer } from '../../../shared/models/transfer'
import type { Result } from '../../../shared/models/result'
import type { Server } from '../../../shared/models/server'
import { fail } from '../../../shared/rules/serverRules'
import { minuteMs } from '../../../shared/config/time'
import { wakeProbeMs } from '../../config/ssh'
import { sftpOpenTimeoutMs, sftpRequestTimeoutMs } from '../../config/serverFiles'
import { transferFailuresKept, transferFilesPerChannel, transferFilesPerServer, transferNotifyMs } from '../../config/transfer'
import type { DataService } from '../../store/dataService'
import { boundTo, sameBound, type Bound } from '../files/bound'
import { createFileLinks, type FileLinksOptions } from '../files/links'
import { FileError } from '../files/list'
import type { Session } from '../files/session'
import { createSlots, type Share, type Slots } from './slots'

export interface FileContext {
  server: Server
  session: Session
  /** 취소했거나 멈췄다 */
  signal: AbortSignal
  /** 이 파일에서 지금까지 옮긴 양 */
  progress(bytes: number): void
  /** 줄의 크기가 훑은 것보다 늘었다. 이 파일이 실패하면 되돌린다 */
  grow(bytes: number): void
  /** 받는 쪽이 같은, 도는 줄들의 남은 양(이 줄도) */
  pending(): number
  /** 줄의 이름이 정해졌다(번호가 붙었을 수 있다) */
  named(name: string): void
  /** 조각의 자리 */
  slots: Share
  /** 멈출 수 없는 단계(덮어쓰기)에 들어갔다·나왔다 */
  finishing(on: boolean): void
}

/** 옮긴 뒤에 남은 일(덮어쓰기). 줄의 자리는 비우고 결과만 기다린다 */
export interface Later {
  later: Promise<void>
}

/** 취소했거나 멈춘 줄에도 꼭 알려야 하는 실패(서버에 남긴 파일이 있다) */
export class Warned extends Error {}

/** 목록의 한 줄이 할 일. 방향마다 만든다 */
export interface Work {
  direction: Transfer['direction']
  name: string
  isFolder: boolean
  skipped?: Skipped
  /** 업로드만. 화면이 고른 서버의 폴더 */
  folder?: string
  /** 파일마다의 크기 */
  sizes: number[]
  /** 조각 자리를 나누는 단위(채널, 서버의 연결)와 수, 조각의 크기 */
  slots: { per: 'channel' | 'server'; count: number; chunk: number }
  /** 받는 쪽의 폴더를 만든다. 줄에서 한 번, 파일보다 먼저 */
  folders(session: Session, signal: AbortSignal, named: (name: string) => void): Promise<void>
  file(index: number, context: FileContext): Promise<void | Later>
  /** 그 파일의 줄 아래 상대 경로 */
  where(index: number): string
  reason(error: unknown): string
  /** 폴더에서 몇 개만 실패했을 때 */
  failedMany(count: number, reason: string): string
  /** 줄의 일이 모두 끝났다(다 됐든 멈췄든 취소했든). connected: 끊겨서 멈춘 것이 아니다 */
  ended?(connected: boolean): void | Promise<void>
  /** 받은 것이 생긴 자리. 보이기에 쓴다 */
  path?: string
}

/** 훑어 본 것. 답을 받으면 줄이 된다 */
export interface Looked {
  value: Omit<DownloadLook, 'ticket'>
  checkName(key: number, name: string): Promise<string | null>
  resolve(answers: NameAnswer[]): { ok: true; works: Work[] } | { ok: false; code: 'need-answer' | 'invalid-name' | 'invalid-request' }
  /** 받는 쪽에 자리가 있는지. pending은 같은 곳으로 도는 것의 남은 양 */
  room(works: Work[], pending: number): Promise<Result<void>>
}

/** 고른 것을 훑는다. 실패는 던지지 않고 돌려준다 */
export type Prepare = (server: Server, signal: AbortSignal) => Promise<Result<Looked>>

export interface QueueOptions extends Pick<FileLinksOptions, 'connect'> {
  data: DataService
  /** 잠들지 않게 붙든다. 돌려주는 것을 부르면 푼다 */
  holdAwake: () => () => void
  /** Finder·탐색기에서 보이기 */
  reveal: (path: string) => void
  changed: (all: Transfer[]) => void
  /** 아래는 시험에서 작은 값을 쓴다 */
  idleMs?: () => number
  openMs?: number
  requestMs?: number
  notifyMs?: number
  filesPerServer?: number
  filesPerChannel?: number
  /** 채널이 열렸을 때와 닫기 전. 남긴 임시 파일을 지운다 */
  tidy?: (server: Server, session: Session) => Promise<void>
}

export const DISCONNECTED = '연결이 끊겨서 멈췄어요'

export const gigabytes = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)}GB` : `${Math.max(1, Math.ceil(bytes / 1e6))}MB`)

interface Line {
  shown: Transfer
  server: Server
  bound: Bound
  work: Work
  /** 다음에 옮길 파일 */
  next: number
  /** 지금 옮기는 파일 수 */
  active: number
  failed: number
  firstReason?: string
  /** 멈출 수 없는 단계에 있는 파일 수 */
  finishing: number
  warned?: string
  warnings: number
  cancel: AbortController
  /** 폴더를 만드는 일. 처음 차례가 온 줄이 한 번 */
  folders?: Promise<void>
  /** 다 끝난 줄은 다시 고르지 않는다 */
  closed: boolean
  /** ended를 불렀다. 그 마무리가 끝나면 풀린다 */
  ended?: Promise<void>
  /** ended를 부를 때까지 기다리는 것 */
  waiting?: () => void
}

interface Look {
  ticket: number
  bound: Bound
  looked: Looked
}

const kindOf = (error: unknown): string | undefined => (typeof error === 'object' && error !== null ? (error as { kind?: string }).kind : undefined)

export function createQueue({ data, holdAwake, reveal, changed, connect, idleMs, openMs = sftpOpenTimeoutMs, requestMs = sftpRequestTimeoutMs, notifyMs = transferNotifyMs, filesPerServer = transferFilesPerServer, filesPerChannel = transferFilesPerChannel, tidy }: QueueOptions) {
  const links = createFileLinks({ connect, openMs, requestMs, probeMs: wakeProbeMs, idleMs: idleMs ?? (() => data.settings.get().servers.idleCloseMin * minuteMs) })

  const lines = new Map<number, Line>()
  const looks = new Map<string, Look>()
  const looking = new Map<string, AbortController>()
  /** 서버마다 도는 줄의 수 */
  const lanes = new Map<string, number>()
  /** 서버마다 쉬고 있는 줄을 깨우는 것 */
  const wakers = new Map<string, Set<() => void>>()
  /** 연결(서버)이 같이 쓰는 조각 자리 */
  const shared = new Map<string, Slots>()
  let lastId = 0
  let lastTicket = 0
  let closed = false

  // ---- 화면에 알리기와 잠들지 않게 ----
  let timer: NodeJS.Timeout | undefined
  let told = 0
  let release: (() => void) | undefined
  const list = (): Transfer[] => [...lines.values()].map((line) => ({ ...line.shown }))
  function tell(): void {
    timer = undefined
    told = performance.now()
    changed(list())
  }
  function notify(): void {
    if (closed || timer) return
    const wait = told + notifyMs - performance.now()
    timer = setTimeout(tell, Math.max(0, wait))
  }
  function update(): void {
    const busy = !closed && [...lines.values()].some((line) => line.shown.state === 'waiting' || line.shown.state === 'running' || line.finishing > 0)
    if (busy) release ??= holdAwake()
    else if (release) {
      release()
      release = undefined
    }
    notify()
  }

  // ---- 차례 ----
  const open = (line: Line): boolean => !line.closed && !line.cancel.signal.aborted
  const nextLine = (serverId: string): Line | undefined =>
    [...lines.values()].find((line) => line.server.id === serverId && open(line) && (line.next < line.work.sizes.length || (line.work.sizes.length === 0 && line.active === 0)))

  /** 받는 곳이 같은 것: 받기는 모두 이 PC, 올리기는 그 서버 */
  const remaining = (direction: Transfer['direction'] | undefined, serverId: string): number =>
    [...lines.values()]
      .filter((line) => open(line) && line.shown.direction === direction && (direction === 'download' || line.server.id === serverId))
      .reduce((sum, line) => sum + Math.max(0, line.shown.bytes - line.shown.bytesDone), 0)

  /** 더 할 일도 도는 것도 없는 줄은 한 번 마무리한다 */
  function wrapUp(line: Line): void {
    if (line.ended || line.active > 0 || open(line)) return
    line.ended = Promise.resolve(line.work.ended?.(line.shown.message !== DISCONNECTED)).catch(() => {})
    line.waiting?.()
  }

  function stop(line: Line, message: string): void {
    if (!open(line)) return
    line.closed = true
    line.cancel.abort()
    line.shown.state = 'stopped'
    line.shown.message = message
    wrapUp(line)
    update()
  }
  function stopServer(serverId: string, message: string): void {
    for (const line of lines.values()) if (line.server.id === serverId) stop(line, message)
  }

  /** 파일이 하나 끝날 때마다. 남은 것이 없으면 줄의 끝을 정한다 */
  function finish(line: Line): void {
    if (line.active > 0) return
    const { shown } = line
    if (line.warned) {
      line.closed = true
      shown.state = 'stopped'
      shown.message = line.warnings > 1 ? `${line.warned} (이런 파일 ${line.warnings}개)` : line.warned
      return update()
    }
    // 멈추거나 취소한 줄은 이미 정해졌다
    if (shown.state !== 'running') return
    if (line.cancel.signal.aborted) {
      // 덮어쓰는 중에 취소했다. 그것이 마지막이었으면 다 된 것이다
      shown.state = shown.filesDone === shown.files ? 'done' : 'cancelled'
      return update()
    }
    if (line.closed || line.next < line.work.sizes.length) return
    line.closed = true
    if (line.failed === 0) shown.state = 'done'
    else {
      shown.state = 'stopped'
      shown.message = shown.isFolder ? line.work.failedMany(line.failed, line.firstReason!) : line.firstReason
    }
    update()
  }

  /** 파일 하나의 실패. dead: 옮기던 채널이 망가졌다 */
  function failed(line: Line, index: number, dead: boolean, error: unknown): void {
    const note = (): void => {
      if (line.shown.isFolder && (line.shown.failures?.length ?? 0) < transferFailuresKept) line.shown.failures = [...(line.shown.failures ?? []), line.work.where(index)]
    }
    if (error instanceof Warned) {
      line.warned ??= error.message
      line.warnings++
      note()
    } else if (line.cancel.signal.aborted) return
    // finish()보다 먼저 멈춰야 '끝'이 되지 않는다
    else if (dead || kindOf(error) === 'disconnected') stopServer(line.server.id, DISCONNECTED)
    else {
      line.failed++
      line.firstReason ??= line.work.reason(error)
      note()
    }
  }

  function end(line: Line): void {
    line.active--
    finish(line)
    wrapUp(line)
  }

  /** 줄의 파일 하나를 옮긴다. 남은 일이 있으면 그것은 따로 끝난다 */
  async function move(line: Line, index: number, session: Session, share: Share): Promise<void> {
    let got = 0
    let grown = 0
    /** 못 옮겼으면 막대에서 뺀다 */
    const undo = (): void => {
      line.shown.bytesDone -= got
      line.shown.bytes -= grown
    }
    let held = false
    const finishing = (on: boolean): void => {
      if (on === held) return
      held = on
      line.finishing += on ? 1 : -1
      if (line.finishing > 0) line.shown.finishing = true
      else delete line.shown.finishing
      update()
    }
    try {
      const rest = await line.work.file(index, {
        server: line.server,
        session,
        signal: line.cancel.signal,
        slots: share,
        finishing,
        progress: (bytes) => {
          line.shown.bytesDone += bytes - got
          got = bytes
          notify()
        },
        grow: (bytes) => {
          grown += bytes
          line.shown.bytes += bytes
        },
        pending: () => remaining(line.shown.direction, line.server.id),
        named: (name) => (line.shown.name = name)
      })
      if (rest) {
        line.active++
        void rest.later
          .then(
            // 취소한 뒤에 끝났어도 덮어쓴 것은 덮어쓴 것이다
            () => void line.shown.filesDone++,
            (error: unknown) => {
              undo()
              // 그때는 옮기던 채널이 닫힌 뒤일 수 있다
              failed(line, index, false, error)
            }
          )
          .finally(() => {
            finishing(false)
            end(line)
          })
      } else if (!line.cancel.signal.aborted) line.shown.filesDone++
    } catch (error) {
      undo()
      failed(line, index, session.dead, error)
    }
  }

  /** 줄의 다음 일 하나. 첫 await 전에 차례와 조각 자리를 가져간다 */
  function step(line: Line, session: Session, slots: Slots): Promise<void> {
    const index = line.next < line.work.sizes.length ? line.next++ : undefined
    const share = slots.share(index === undefined ? 0 : Math.max(1, Math.ceil(line.work.sizes[index]! / line.work.slots.chunk)))
    line.active++
    line.shown.state = 'running'
    update()
    return (async () => {
      try {
        const now = data.servers.get(line.server.id)
        if (!now || !sameBound(line.bound, boundTo(now))) return stop(line, '서버 정보가 바뀌었어요')
        try {
          await (line.folders ??= line.work.folders(session, line.cancel.signal, (name) => (line.shown.name = name)))
        } catch (error) {
          if (session.dead) return stopServer(line.server.id, DISCONNECTED)
          return stop(line, line.work.reason(error))
        }
        if (index !== undefined && !line.cancel.signal.aborted) await move(line, index, session, share)
      } finally {
        share.done()
        end(line)
      }
    })()
  }

  /** 서버의 줄을 정한 수까지 돌린다 */
  function pump(serverId: string): void {
    while (!closed && (lanes.get(serverId) ?? 0) < filesPerServer && nextLine(serverId)) {
      lanes.set(serverId, (lanes.get(serverId) ?? 0) + 1)
      void lane(serverId)
    }
  }

  /** 채널 하나가 차례가 없을 때까지 옮긴다. 조각 자리가 남으면 파일을 겹쳐 돌린다 */
  async function drain(serverId: string, session: Session): Promise<void> {
    /** 이 채널만의 조각 자리 */
    const own = new Map<string, Slots>()
    const slotsFor = ({ work }: Line): Slots => {
      const [map, key] = work.slots.per === 'server' ? [shared, serverId] : [own, work.direction]
      let slots = map.get(key)
      if (!slots) map.set(key, (slots = createSlots(work.slots.count)))
      return slots
    }
    const running = new Set<Promise<void>>()
    const watched = new Map<Slots, () => void>()
    let poke = (): void => {}
    const wake = (): void => poke()
    const awake = wakers.get(serverId) ?? new Set()
    wakers.set(serverId, awake.add(wake))
    try {
      for (;;) {
        while (!closed && !session.dead && running.size < filesPerChannel) {
          const line = nextLine(serverId)
          if (!line) break
          const slots = slotsFor(line)
          if (!watched.has(slots)) watched.set(slots, slots.watch(wake))
          if (running.size && !slots.room) break
          const one: Promise<void> = step(line, session, slots).finally(() => {
            running.delete(one)
            wake()
          })
          running.add(one)
        }
        if (!running.size) return
        await new Promise<void>((resolve) => (poke = resolve))
      }
    } finally {
      awake.delete(wake)
      for (const unwatch of watched.values()) unwatch()
    }
  }

  async function lane(serverId: string): Promise<void> {
    let left = false
    /** 채널을 더 받지 못해 물러났다. 다시 돌리면 끝없이 돈다 */
    let refused = false
    const leave = (): void => {
      if (left) return
      left = true
      lanes.set(serverId, lanes.get(serverId)! - 1)
    }
    try {
      const server = data.servers.get(serverId)
      if (!server) return stopServer(serverId, '서버를 찾을 수 없어요')
      await links.use(server, async (primary) => {
        const own = await links.another(server).catch(() => undefined)
        // 서버가 채널을 더 주지 않으면 남는 줄 하나가 먼저 연 채널로 옮긴다
        if (!own && lanes.get(serverId)! > 1) {
          refused = true
          return leave()
        }
        const session = own ?? primary
        try {
          await tidy?.(server, session)
          await drain(serverId, session)
          if (session.dead) stopServer(serverId, DISCONNECTED)
          else await tidy?.(server, session)
        } finally {
          own?.drop()
        }
      })
    } catch (error) {
      // 이어 하기가 생기기 전까지는 저절로 다시 붙지 않는다
      stopServer(serverId, error instanceof FileError && error.kind === 'disconnected' ? DISCONNECTED : '서버에 연결하지 못했어요')
    } finally {
      leave()
      // 끝나는 사이에 더해진 것
      if (!refused) pump(serverId)
    }
  }

  // ---- 화면이 부르는 것 ----
  async function look(serverId: string, prepare: Prepare): Promise<Result<DownloadLook>> {
    const server = data.servers.get(serverId)
    if (!server) return fail('failed', '서버를 찾을 수 없어요')
    looking.get(serverId)?.abort()
    const stopper = new AbortController()
    looking.set(serverId, stopper)
    looks.delete(serverId)
    const cancelled = fail('cancelled', '그만뒀어요')
    try {
      const aborted = new Promise<never>((_, reject) => stopper.signal.addEventListener('abort', () => reject(new FileError('cancelled')), { once: true }))
      const prepared = await Promise.race([prepare(server, stopper.signal), aborted])
      if (stopper.signal.aborted) return cancelled
      if (!prepared.ok) return prepared
      const ticket = ++lastTicket
      looks.set(serverId, { ticket, bound: boundTo(server), looked: prepared.value })
      return { ok: true, value: { ticket, ...prepared.value.value } }
    } catch (error) {
      if (stopper.signal.aborted) return cancelled
      throw error
    } finally {
      if (looking.get(serverId) === stopper) looking.delete(serverId)
    }
  }

  async function start(serverId: string, ticket: number, answers: NameAnswer[]): Promise<Result<number[]>> {
    const found = looks.get(serverId)
    const server = data.servers.get(serverId)
    const stale = fail('stale', '다시 골라 주세요')
    if (!found || found.ticket !== ticket || !server || !sameBound(found.bound, boundTo(server))) return stale
    const resolved = found.looked.resolve(answers)
    if (!resolved.ok) return fail(resolved.code, resolved.code === 'invalid-name' ? '쓸 수 없는 이름이에요' : resolved.code === 'need-answer' ? '같은 이름을 어떻게 할지 골라 주세요' : '요청이 올바르지 않아요')
    const room = await found.looked.room(resolved.works, remaining(resolved.works[0]?.direction, serverId))
    // 그사이 같은 번호로 또 불렀으면 한 번만
    if (looks.get(serverId) !== found) return stale
    if (!room.ok) return room
    looks.delete(serverId)
    const ids = resolved.works.map((work) => {
      const id = ++lastId
      lines.set(id, {
        shown: { id, serverId, direction: work.direction, name: work.name, isFolder: work.isFolder, files: work.sizes.length, filesDone: 0, bytes: work.sizes.reduce((all, size) => all + size, 0), bytesDone: 0, state: 'waiting', ...(work.skipped && { skipped: work.skipped }), ...(work.folder !== undefined && { folder: work.folder }) },
        server,
        bound: found.bound,
        work,
        next: 0,
        active: 0,
        failed: 0,
        finishing: 0,
        warnings: 0,
        cancel: new AbortController(),
        closed: false
      })
      return id
    })
    update()
    for (const wake of wakers.get(serverId) ?? []) wake()
    pump(serverId)
    return { ok: true, value: ids }
  }

  function cancel(id: number): void {
    const line = lines.get(id)
    if (!line || (line.shown.state !== 'stopped' && !open(line))) return
    line.closed = true
    line.cancel.abort()
    // 덮어쓰는 중이면 끝난 뒤에 finish가 정한다
    if (!line.finishing) {
      line.shown.state = 'cancelled'
      delete line.shown.message
    }
    wrapUp(line)
    update()
  }

  return {
    look,
    lookCancel(serverId: string): void {
      looking.get(serverId)?.abort()
      looks.delete(serverId)
    },
    start,
    list,
    cancel,
    async checkName(serverId: string, ticket: number, key: number, name: string): Promise<string | null> {
      const found = looks.get(serverId)
      if (!found || found.ticket !== ticket) return '다시 골라 주세요'
      return found.looked.checkName(key, name)
    },
    remove(id: number): void {
      const line = lines.get(id)
      if (!line || open(line) || line.finishing) return
      lines.delete(id)
      update()
    },
    cancelAll(serverId: string): void {
      // 멈춘 줄의 까닭은 남긴다
      for (const line of [...lines.values()]) if (line.server.id === serverId && open(line)) cancel(line.shown.id)
    },
    clearDone(serverId: string): void {
      for (const [id, line] of lines) if (line.server.id === serverId && !open(line) && !line.finishing) lines.delete(id)
      update()
    },
    revealPath(id: number): string | undefined {
      return lines.get(id)?.work.path
    },
    reveal,
    /** 서버를 목록에서 지우기 앞서: 그 서버의 줄을 멈추고, 도는 것이 임시 파일을 치울 때까지 기다린다 */
    async stopServerLines(serverId: string): Promise<void> {
      looking.get(serverId)?.abort()
      looks.delete(serverId)
      const gone = [...lines.values()].filter((line) => line.server.id === serverId)
      await Promise.all(
        gone.map(async (line) => {
          if (open(line)) cancel(line.shown.id)
          if (!line.ended) await new Promise<void>((resolve) => (line.waiting = resolve))
          await line.ended
        })
      )
    },
    serversChanged(): void {
      links.serversChanged((id) => data.servers.get(id))
      for (const [id, line] of lines) {
        const now = data.servers.get(line.server.id)
        if (!now) {
          line.closed = true
          line.cancel.abort()
          wrapUp(line)
          lines.delete(id)
        } else if (!sameBound(line.bound, boundTo(now))) stop(line, '서버 정보가 바뀌었어요')
      }
      for (const id of [...looks.keys()]) if (!data.servers.get(id)) looks.delete(id)
      update()
    },
    probe: (): void => links.probe(),
    /** 도는 줄의 수. 끄기 전에 묻는다 */
    running: (): number => [...lines.values()].filter((line) => open(line) || line.finishing > 0).length,
    uploading: (): boolean => [...lines.values()].some((line) => line.shown.direction === 'upload' && (open(line) || line.finishing > 0)),
    use: links.use,
    useOpen: links.useOpen,
    closeAll(): void {
      closed = true
      clearTimeout(timer)
      for (const line of lines.values()) line.cancel.abort()
      for (const stopper of looking.values()) stopper.abort()
      links.closeAll()
      release?.()
      release = undefined
    },
    connections: (): number => links.count()
  }
}

export type Queue = ReturnType<typeof createQueue>
