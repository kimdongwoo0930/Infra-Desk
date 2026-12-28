// 전송 목록과 차례. 서버마다 정한 수의 "줄"(SFTP 채널)이 파일을 옮긴다. 어느 방향인지는 모른다(download/, upload/).
// 전송 전용 연결을 쓴다. Electron을 가져오지 않는다
import type { DownloadLook, NameAnswer, Skipped, Transfer } from '../../../shared/models/transfer'
import type { Result } from '../../../shared/models/result'
import type { Server } from '../../../shared/models/server'
import { fail } from '../../../shared/rules/serverRules'
import { minuteMs } from '../../../shared/config/time'
import { wakeProbeMs } from '../../config/ssh'
import { sftpOpenTimeoutMs, sftpRequestTimeoutMs } from '../../config/serverFiles'
import { transferFilesPerServer, transferNotifyMs } from '../../config/transfer'
import type { DataService } from '../../store/dataService'
import { boundTo, sameBound, type Bound } from '../files/bound'
import { createFileLinks, type FileLinksOptions } from '../files/links'
import { FileError } from '../files/list'
import type { Session } from '../files/session'

export interface FileContext {
  server: Server
  session: Session
  /** 취소했거나 멈췄다 */
  signal: AbortSignal
  /** 이 파일에서 지금까지 옮긴 양 */
  progress(bytes: number): void
  /** 줄의 이름이 정해졌다(번호가 붙었을 수 있다) */
  named(name: string): void
}

/** 목록의 한 줄이 할 일. 방향마다 만든다 */
export interface Work {
  direction: Transfer['direction']
  name: string
  isFolder: boolean
  skipped?: Skipped
  /** 파일마다의 크기 */
  sizes: number[]
  /** 받는 쪽의 폴더를 만든다. 줄에서 한 번, 파일보다 먼저 */
  folders(session: Session, signal: AbortSignal, named: (name: string) => void): Promise<void>
  file(index: number, context: FileContext): Promise<void>
  reason(error: unknown): string
  /** 폴더에서 몇 개만 실패했을 때 */
  failedMany(count: number, reason: string): string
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
  cancel: AbortController
  /** 폴더를 만드는 일. 처음 차례가 온 줄이 한 번 */
  folders?: Promise<void>
  /** 다 끝난 줄은 다시 고르지 않는다 */
  closed: boolean
}

interface Look {
  ticket: number
  bound: Bound
  looked: Looked
}

const kindOf = (error: unknown): string | undefined => (typeof error === 'object' && error !== null ? (error as { kind?: string }).kind : undefined)

export function createQueue({ data, holdAwake, reveal, changed, connect, idleMs, openMs = sftpOpenTimeoutMs, requestMs = sftpRequestTimeoutMs, notifyMs = transferNotifyMs, filesPerServer = transferFilesPerServer }: QueueOptions) {
  const links = createFileLinks({ connect, openMs, requestMs, probeMs: wakeProbeMs, idleMs: idleMs ?? (() => data.settings.get().servers.idleCloseMin * minuteMs) })

  const lines = new Map<number, Line>()
  const looks = new Map<string, Look>()
  const looking = new Map<string, AbortController>()
  /** 서버마다 도는 줄의 수 */
  const lanes = new Map<string, number>()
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
    const busy = !closed && [...lines.values()].some(({ shown }) => shown.state === 'waiting' || shown.state === 'running')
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

  function stop(line: Line, message: string): void {
    if (!open(line)) return
    line.closed = true
    line.cancel.abort()
    line.shown.state = 'stopped'
    line.shown.message = message
    update()
  }
  function stopServer(serverId: string, message: string): void {
    for (const line of lines.values()) if (line.server.id === serverId) stop(line, message)
  }

  function finish(line: Line): void {
    if (!open(line) || line.active > 0 || line.next < line.work.sizes.length) return
    line.closed = true
    if (line.failed === 0) line.shown.state = 'done'
    else {
      line.shown.state = 'stopped'
      line.shown.message = line.shown.isFolder ? line.work.failedMany(line.failed, line.firstReason!) : line.firstReason
    }
    update()
  }

  /** 줄의 파일 하나를 옮긴다. 연결이 끊겼으면 false */
  async function move(line: Line, index: number, session: Session): Promise<boolean> {
    const size = line.work.sizes[index]!
    const before = line.shown.bytesDone
    let got = 0
    try {
      await line.work.file(index, {
        server: line.server,
        session,
        signal: line.cancel.signal,
        progress: (bytes) => {
          line.shown.bytesDone += bytes - got
          got = bytes
          notify()
        },
        named: (name) => (line.shown.name = name)
      })
      if (!line.cancel.signal.aborted) line.shown.filesDone++
    } catch (error) {
      line.shown.bytesDone = Math.max(before, line.shown.bytesDone - Math.min(got, size))
      if (line.cancel.signal.aborted) return true
      if (session.dead || kindOf(error) === 'disconnected') {
        // finally의 finish()보다 먼저 멈춰야 '끝'이 되지 않는다
        stopServer(line.server.id, DISCONNECTED)
        return false
      }
      line.failed++
      line.firstReason ??= line.work.reason(error)
    }
    return true
  }

  /** 줄의 다음 일 하나. 연결이 끊겼으면 false */
  async function step(line: Line, session: Session): Promise<boolean> {
    const index = line.next < line.work.sizes.length ? line.next++ : undefined
    line.active++
    line.shown.state = 'running'
    update()
    try {
      const now = data.servers.get(line.server.id)
      if (!now || !sameBound(line.bound, boundTo(now))) {
        stop(line, '서버 정보가 바뀌었어요')
        return true
      }
      try {
        await (line.folders ??= line.work.folders(session, line.cancel.signal, (name) => (line.shown.name = name)))
      } catch (error) {
        if (session.dead) {
          stopServer(line.server.id, DISCONNECTED)
          return false
        }
        stop(line, line.work.reason(error))
        return true
      }
      if (index === undefined || line.cancel.signal.aborted) return true
      return await move(line, index, session)
    } finally {
      line.active--
      finish(line)
    }
  }

  /** 서버의 줄을 정한 수까지 돌린다 */
  function pump(serverId: string): void {
    while (!closed && (lanes.get(serverId) ?? 0) < filesPerServer && nextLine(serverId)) {
      lanes.set(serverId, (lanes.get(serverId) ?? 0) + 1)
      void lane(serverId)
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
          for (let line = nextLine(serverId); line && !closed; line = nextLine(serverId)) {
            // 첫 await 전에 차례를 가져간다
            if (!(await step(line, session))) return
            if (session.dead) return stopServer(serverId, DISCONNECTED)
          }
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
    const direction = resolved.works[0]?.direction
    // 받는 곳이 같은 것: 받기는 모두 이 PC, 올리기는 그 서버
    const pending = [...lines.values()]
      .filter((line) => open(line) && line.shown.direction === direction && (direction === 'download' || line.server.id === serverId))
      .reduce((sum, line) => sum + Math.max(0, line.shown.bytes - line.shown.bytesDone), 0)
    const room = await found.looked.room(resolved.works, pending)
    // 그사이 같은 번호로 또 불렀으면 한 번만
    if (looks.get(serverId) !== found) return stale
    if (!room.ok) return room
    looks.delete(serverId)
    const ids = resolved.works.map((work) => {
      const id = ++lastId
      lines.set(id, {
        shown: { id, serverId, direction: work.direction, name: work.name, isFolder: work.isFolder, files: work.sizes.length, filesDone: 0, bytes: work.sizes.reduce((all, size) => all + size, 0), bytesDone: 0, state: 'waiting', ...(work.skipped && { skipped: work.skipped }) },
        server,
        bound: found.bound,
        work,
        next: 0,
        active: 0,
        failed: 0,
        cancel: new AbortController(),
        closed: false
      })
      return id
    })
    update()
    pump(serverId)
    return { ok: true, value: ids }
  }

  function cancel(id: number): void {
    const line = lines.get(id)
    if (!line || (line.shown.state !== 'stopped' && !open(line))) return
    line.closed = true
    line.cancel.abort()
    line.shown.state = 'cancelled'
    delete line.shown.message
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
      if (!line || open(line)) return
      lines.delete(id)
      update()
    },
    cancelAll(serverId: string): void {
      // 멈춘 줄의 까닭은 남긴다
      for (const line of [...lines.values()]) if (line.server.id === serverId && open(line)) cancel(line.shown.id)
    },
    clearDone(serverId: string): void {
      for (const [id, line] of lines) if (line.server.id === serverId && !open(line)) lines.delete(id)
      update()
    },
    revealPath(id: number): string | undefined {
      return lines.get(id)?.work.path
    },
    reveal,
    serversChanged(): void {
      links.serversChanged((id) => data.servers.get(id))
      for (const [id, line] of lines) {
        const now = data.servers.get(line.server.id)
        if (!now) {
          line.closed = true
          line.cancel.abort()
          lines.delete(id)
        } else if (!sameBound(line.bound, boundTo(now))) stop(line, '서버 정보가 바뀌었어요')
      }
      for (const id of [...looks.keys()]) if (!data.servers.get(id)) looks.delete(id)
      update()
    },
    probe: (): void => links.probe(),
    /** 도는 줄의 수. 끄기 전에 묻는다 */
    running: (): number => [...lines.values()].filter(open).length,
    use: links.use,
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
