// 전송 목록과 차례. 서버마다 정한 수의 "줄"(SFTP 채널)이 파일을 옮긴다. 어느 방향인지는 모른다(download/, upload/).
// 전송 전용 연결을 쓴다. Electron을 가져오지 않는다
import type { DownloadLook, NameAnswer, Skipped, Transfer } from '../../../shared/models/transfer'
import type { Result } from '../../../shared/models/result'
import type { Server } from '../../../shared/models/server'
import { fail } from '../../../shared/rules/serverRules'
import { minuteMs } from '../../../shared/config/time'
import { wakeProbeMs } from '../../config/ssh'
import { sftpOpenTimeoutMs, sftpRequestTimeoutMs } from '../../config/serverFiles'
import { resumeBusyRetryMs, resumeRetryMs, resumeRetryResetBytes, resumeRetryResetMs, transferFailuresKept, transferFilesPerChannel, transferFilesPerServer, transferNotifyMs } from '../../config/transfer'
import type { DataService } from '../../store/dataService'
import type { VerifiedConnection } from '../connection/client'
import { boundTo, sameBound, type Bound } from '../files/bound'
import { createFileLinks, type FileLinksOptions } from '../files/links'
import { FileError } from '../files/list'
import type { Session } from '../files/session'
import { createSlots, type Share, type Slots } from './slots'
import { Ledger, type Accepted, type AskKind, type LedgerState, type Partial } from './resume/ledger'
import { createRetry } from './resume/retry'
import { AskError, Interrupted, PAUSE } from './resume/signals'

export interface FileContext {
  server: Server
  session: Session
  /** session의 연결. 같은 연결로 명령을 보낸다 */
  connection: VerifiedConnection
  /** 취소했거나 멈췄다. 이어 할 것이면 reason이 PAUSE */
  signal: AbortSignal
  /** 지난번에 옮기다 만 것 */
  partial: Partial | undefined
  /** 옮기는 동안 적어 둔다. 지우려면 undefined */
  keep(partial: Partial | undefined): void
  /** 물은 것에 답한 값 */
  accepted: Accepted | undefined
  /** 끊겼다 이어 하는 줄이다 */
  interrupted: boolean
  /** 지난번에 받는 쪽에 주려던 이름(번호가 붙은 것) */
  tried: string | undefined
  trying(name: string): void
  /** 앞부분을 견주는 중 */
  checking(on: boolean): void
  /** 이 파일 말고는 남은 것이 없다 */
  last(): boolean
  /** 이 파일에서 지금까지 옮긴 양 */
  progress(bytes: number): void
  /** 이 파일이 훑은 것보다 이만큼 크다. 이 파일이 실패하면 되돌린다 */
  grow(extra: number): void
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
  /** 이어 하기 전에. 할 수 없으면 까닭(남은 양이 들어갈 자리, 받는 폴더) */
  ready?(session: Session, remaining: number): Promise<string | undefined>
  /** 취소했거나 버리는 줄에 남은 임시 파일 */
  discard?(server: Server, partial: Partial): void
  /** 지금까지 만든 서버·이 PC의 폴더. plan과 함께 work를 다시 만든다 */
  folderPaths?(): (string | null)[]
  /** 디스크에 적어 두고 다시 만드는 데 쓰는 것 */
  readonly plan?: unknown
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
  /** 저절로 하는 로그인. 없으면 connect */
  quietConnect?: QueueOptions['connect']
  /** 조회 연결이 연결돼 있다. 아니면 스스로 다시 하지 않는다 */
  online?: (serverId: string) => boolean
  retryMs?: readonly number[]
  retryResetBytes?: number
  retryResetMs?: number
  busyRetryMs?: number
  /** 적어 둘 것이 바뀌었다. soon: 곧 적는다 */
  dirty?: (soon: boolean) => void
}

/** 디스크에 적는 줄. 계획(work.plan)은 따로 적는다 */
export interface SavedLine {
  id: number
  serverId: string
  address: string
  bound?: string
  fingerprint?: string
  name: string
  isFolder: boolean
  direction: Transfer['direction']
  folder?: string
  skipped?: Skipped
  files: number
  filesDone: number
  bytes: number
  bytesDone: number
  grown: [number, number][]
  ledger: LedgerState
}

export const DISCONNECTED = '연결이 끊겨서 멈췄어요'

/** 이어 하기 전에 볼 것에서 걸렸다. 눌러야 다시 본다 */
class NotReady extends Error {}

export const gigabytes = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)}GB` : `${Math.max(1, Math.ceil(bytes / 1e6))}MB`)

interface Line {
  shown: Transfer
  server: Server
  bound: Bound
  work: Work
  ledger: Ledger
  /** 이 줄이 처음 붙은 연결의 지문. 다른 지문의 서버에는 이어 하지 않는다 */
  fingerprint?: string
  /** 아직 끝나지 않은 파일마다 bytesDone에 센 양 */
  counted: Map<number, number>
  /** 훑은 것보다 큰 만큼 */
  grown: Map<number, number>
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
  /** 이어 하기 전에 볼 것(자리, 폴더)을 봐야 한다 */
  unready: boolean
  /** 다 끝난 줄은 다시 고르지 않는다 */
  closed: boolean
  /** ended를 불렀다. 그 마무리가 끝나면 풀린다 */
  ended?: Promise<void>
  /** ended를 부를 때까지 기다리는 것 */
  waiting?: () => void
  /** 멈춘 것을 다시 돌려 달라고 했는데 앞의 파일이 아직 정리 중이다 */
  again?: true
}

interface Look {
  ticket: number
  bound: Bound
  looked: Looked
}

const kindOf = (error: unknown): string | undefined => (typeof error === 'object' && error !== null ? (error as { kind?: string }).kind : undefined)

export function createQueue({ data, holdAwake, reveal, changed, connect, quietConnect = connect, online = () => false, retryMs = resumeRetryMs, retryResetBytes = resumeRetryResetBytes, retryResetMs = resumeRetryResetMs, busyRetryMs = resumeBusyRetryMs, dirty = () => {}, idleMs, openMs = sftpOpenTimeoutMs, requestMs = sftpRequestTimeoutMs, notifyMs = transferNotifyMs, filesPerServer = transferFilesPerServer, filesPerChannel = transferFilesPerChannel, tidy }: QueueOptions) {
  /** 다음에 맺는 연결이 저절로 하는 것인 서버 */
  const quiet = new Set<string>()
  const links = createFileLinks({
    connect: (server, signal) => (quiet.has(server.id) ? quietConnect : connect)(server, signal),
    openMs,
    requestMs,
    probeMs: wakeProbeMs,
    idleMs: idleMs ?? (() => data.settings.get().servers.idleCloseMin * minuteMs)
  })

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
  const retry = createRetry({ online, run: (serverId) => resumeAuto(serverId), delays: retryMs, resetBytes: retryResetBytes, resetMs: retryResetMs, busyMs: busyRetryMs })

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
    dirty(false)
    notify()
  }

  // ---- 차례 ----
  const open = (line: Line): boolean => !line.closed && !line.cancel.signal.aborted
  /** 아직 끝나지 않은 줄. 멈춰 둔 것과 묻는 것도 */
  const unfinished = (line: Line): boolean => open(line) || line.shown.state === 'paused'
  const nextLine = (serverId: string): Line | undefined =>
    [...lines.values()].find((line) => line.server.id === serverId && open(line) && (line.ledger.pending || (line.work.sizes.length === 0 && line.active === 0 && line.shown.state === 'waiting')))

  /** 받는 곳이 같은 것: 받기는 모두 이 PC, 올리기는 그 서버 */
  const remaining = (direction: Transfer['direction'] | undefined, serverId: string): number =>
    [...lines.values()]
      .filter((line) => open(line) && line.shown.direction === direction && (direction === 'download' || line.server.id === serverId))
      .reduce((sum, line) => sum + Math.max(0, line.shown.bytes - line.shown.bytesDone), 0)

  const count = (line: Line, index: number, bytes: number): void => {
    line.shown.bytesDone += bytes - (line.counted.get(index) ?? 0)
    if (bytes) line.counted.set(index, bytes)
    else line.counted.delete(index)
  }
  const grow = (line: Line, index: number, extra: number): void => {
    line.shown.bytes += extra - (line.grown.get(index) ?? 0)
    if (extra) line.grown.set(index, extra)
    else line.grown.delete(index)
  }
  /** 못 옮겼으면 막대에서 뺀다 */
  const uncount = (line: Line, index: number): void => {
    count(line, index, 0)
    grow(line, index, 0)
  }

  /** 더 할 일도 도는 것도 없는 줄은 한 번 마무리한다 */
  function wrapUp(line: Line): void {
    if (line.ended || line.active > 0 || open(line) || line.shown.state === 'paused') return
    line.ended = Promise.resolve(line.work.ended?.(true)).catch(() => {})
    line.waiting?.()
  }

  /** 남겨 둔 임시 파일을 버린다. 더는 이어 하지 않는 줄 */
  function discard(line: Line): void {
    // 옮기는 중인 것은 그 파일이 끝날 때 치운다(end)
    for (const partial of line.ledger.takeIdle()) line.work.discard?.(line.server, partial)
  }

  function stop(line: Line, message: string): void {
    if (!unfinished(line)) return
    line.closed = true
    line.cancel.abort()
    line.shown.state = 'stopped'
    line.shown.message = message
    delete line.shown.auto
    delete line.shown.ask
    discard(line)
    wrapUp(line)
    dirty(true)
    update()
  }
  function stopServer(serverId: string, message: string): void {
    for (const line of lines.values()) if (line.server.id === serverId) stop(line, message)
  }

  /** auto면 연결됐을 때 저절로 이어진다 */
  function pause(line: Line, auto: boolean, message?: string): void {
    if (!open(line)) return
    line.cancel.abort(PAUSE)
    line.ledger.interrupted = true
    line.shown.state = 'paused'
    if (auto) line.shown.auto = true
    else delete line.shown.auto
    if (message) line.shown.message = message
    else delete line.shown.message
    delete line.shown.ask
    delete line.shown.checking
    dirty(true)
    update()
  }
  function pauseServer(serverId: string, busy = false): void {
    let any = false
    for (const line of lines.values()) {
      if (line.server.id !== serverId || !open(line) || !(line.ledger.pending || line.active > 0 || line.work.sizes.length === 0)) continue
      any = true
      pause(line, true)
    }
    if (any) retry.lost(serverId, busy)
  }

  /** 멈춘 줄을 다시 돌린다 */
  function restart(line: Line): void {
    // 앞의 파일들이 아직 정리 중이다. 끝나면 돌린다
    if (line.active > 0) return void (line.again = true)
    delete line.again
    const now = data.servers.get(line.server.id)
    if (!now || !sameBound(line.bound, boundTo(now))) return stop(line, '서버 정보가 바뀌었어요')
    line.server = now
    line.cancel = new AbortController()
    line.closed = false
    line.ended = undefined
    line.folders = undefined
    line.unready = true
    line.shown.state = 'waiting'
    delete line.shown.auto
    delete line.shown.message
    delete line.shown.left
    // 옮기던 것은 다시 할 것이다
    update()
    for (const wake of wakers.get(line.server.id) ?? []) wake()
    pump(line.server.id)
    // 남은 것이 물을 것뿐이다
    finish(line)
  }

  function resumeAuto(serverId: string): void {
    quiet.add(serverId)
    for (const line of lines.values()) if (line.server.id === serverId && line.shown.state === 'paused' && line.shown.auto) restart(line)
  }

  /** 파일이 하나 끝날 때마다. 남은 것이 없으면 줄의 끝을 정한다 */
  function finish(line: Line): void {
    if (line.active > 0) return
    const { shown, ledger } = line
    if (line.warned && !ledger.pending && shown.state !== 'paused') {
      line.closed = true
      shown.state = 'stopped'
      shown.message = line.warnings > 1 ? `${line.warned} (이런 파일 ${line.warnings}개)` : line.warned
      discard(line)
      return update()
    }
    // 멈추거나 취소한 줄은 이미 정해졌다
    if (shown.state !== 'running' && !(shown.state === 'waiting' && !ledger.pending && line.work.sizes.length > 0)) return
    if (line.cancel.signal.aborted) {
      // 덮어쓰는 중에 취소했다. 그것이 마지막이었으면 다 된 것이다
      shown.state = shown.filesDone === shown.files ? 'done' : 'cancelled'
      return update()
    }
    if (line.closed || ledger.pending) return
    const asking = ledger.asking()
    if (asking) {
      shown.state = 'asking'
      shown.ask = asking
      dirty(true)
      return update()
    }
    line.closed = true
    if (line.failed === 0) shown.state = 'done'
    else {
      shown.state = 'stopped'
      shown.message = shown.isFolder ? line.work.failedMany(line.failed, line.firstReason!) : line.firstReason
      if (ledger.failed.size) shown.left = ledger.failed.size
    }
    dirty(true)
    update()
  }

  /** 파일 하나가 못 끝났다. dead: 옮기던 채널이 망가졌다 */
  function failed(line: Line, index: number, signal: AbortSignal, dead: boolean, error: unknown): void {
    const note = (): void => {
      if (line.shown.isFolder && (line.shown.failures?.length ?? 0) < transferFailuresKept) line.shown.failures = [...(line.shown.failures ?? []), line.work.where(index)]
    }
    /** 이어 할 것: 막대는 옮긴 데까지 둔다 */
    const later = (): void => {
      line.ledger.back(index)
      count(line, index, line.ledger.partials.get(index)?.mark ?? 0)
    }
    if (error instanceof Warned) {
      uncount(line, index)
      line.ledger.done(index)
      line.warned ??= error.message
      line.warnings++
      note()
    } else if (signal.aborted) {
      if (signal.reason === PAUSE) later()
    } else if (error instanceof AskError) {
      line.ledger.ask(index, error.ask)
      count(line, index, line.ledger.partials.get(index)?.mark ?? 0)
    }
    // finish()보다 먼저 멈춰야 '끝'이 되지 않는다
    else if (dead || kindOf(error) === 'disconnected') {
      later()
      pauseServer(line.server.id)
    } else if (error instanceof Interrupted) {
      later()
      pause(line, true, error.message)
      retry.lost(line.server.id, error.busy)
    } else {
      uncount(line, index)
      line.ledger.fail(index)
      line.failed++
      line.firstReason ??= line.work.reason(error)
      note()
    }
    dirty(false)
  }

  function end(line: Line): void {
    line.active--
    // 앱이 꺼진다. 임시 파일은 다음에 이어 하게 두고 줄의 끝을 정하지 않는다
    if (closed) return
    finish(line)
    if (line.active === 0 && !unfinished(line)) discard(line)
    wrapUp(line)
    if (line.again && line.active === 0 && line.shown.state === 'paused') restart(line)
  }

  /** 줄의 파일 하나를 옮긴다. 남은 일이 있으면 그것은 따로 끝난다 */
  async function move(line: Line, index: number, session: Session, connection: VerifiedConnection, share: Share): Promise<void> {
    const { ledger, server } = line
    const { signal } = line.cancel
    let held = false
    const finishing = (on: boolean): void => {
      if (on === held) return
      held = on
      line.finishing += on ? 1 : -1
      if (line.finishing > 0) line.shown.finishing = true
      else delete line.shown.finishing
      update()
    }
    const succeeded = (): void => {
      line.shown.filesDone++
      line.counted.delete(index)
      line.grown.delete(index)
      ledger.done(index)
      dirty(false)
    }
    try {
      const rest = await line.work.file(index, {
        server,
        session,
        connection,
        signal,
        slots: share,
        finishing,
        partial: ledger.partials.get(index),
        keep: (partial) => {
          if (partial) ledger.partials.set(index, partial)
          else ledger.partials.delete(index)
          dirty(false)
        },
        accepted: ledger.accepted.get(index),
        interrupted: ledger.interrupted,
        tried: ledger.tried.get(index),
        trying: (name) => {
          ledger.tried.set(index, name)
          dirty(false)
        },
        checking: (on) => {
          if (on) line.shown.checking = true
          else delete line.shown.checking
          notify()
        },
        last: () => ledger.closing,
        progress: (bytes) => {
          const before = line.counted.get(index) ?? 0
          count(line, index, bytes)
          if (bytes > before) retry.moved(server.id, bytes - before)
          dirty(false)
          notify()
        },
        grow: (extra) => grow(line, index, extra),
        pending: () => remaining(line.shown.direction, server.id),
        named: (name) => (line.shown.name = name)
      })
      if (rest) {
        line.active++
        void rest.later
          .then(
            // 취소한 뒤에 끝났어도 덮어쓴 것은 덮어쓴 것이다
            succeeded,
            // 그때는 옮기던 채널이 닫힌 뒤일 수 있다
            (error: unknown) => failed(line, index, signal, false, error)
          )
          .finally(() => {
            finishing(false)
            end(line)
          })
      } else if (!signal.aborted) succeeded()
      else failed(line, index, signal, false, undefined)
    } catch (error) {
      failed(line, index, signal, session.dead, error)
    }
  }

  /** 줄의 다음 일 하나. 첫 await 전에 차례와 조각 자리를 가져간다 */
  function step(line: Line, session: Session, connection: VerifiedConnection, slots: Slots): Promise<void> {
    const index = line.ledger.take()
    const size = index === undefined ? 0 : line.work.sizes[index]! - (line.ledger.partials.get(index)?.mark ?? 0)
    const share = slots.share(index === undefined ? 0 : Math.max(1, Math.ceil(size / line.work.slots.chunk)))
    const { signal } = line.cancel
    line.active++
    line.shown.state = 'running'
    update()
    return (async () => {
      try {
        const now = data.servers.get(line.server.id)
        if (!now || !sameBound(line.bound, boundTo(now))) return stop(line, '서버 정보가 바뀌었어요')
        try {
          await (line.folders ??= prepare(line, session, signal))
        } catch (error) {
          if (signal.aborted) return
          if (session.dead) return pauseServer(line.server.id)
          if (error instanceof NotReady) return pause(line, false, error.message)
          return stop(line, line.work.reason(error))
        }
        if (index !== undefined && !signal.aborted) await move(line, index, session, connection, share)
      } finally {
        // 옮기지 않고 그만둔 것은 다음에 다시 한다
        if (index !== undefined && signal.reason === PAUSE) line.ledger.back(index)
        share.done()
        end(line)
      }
    })()
  }

  /** 줄마다 한 번(다시 돌릴 때마다): 볼 것을 보고 폴더를 만든다 */
  async function prepare(line: Line, session: Session, signal: AbortSignal): Promise<void> {
    if (line.unready) {
      const why = await line.work.ready?.(session, Math.max(0, line.shown.bytes - line.shown.bytesDone))
      if (why) throw new NotReady(why)
      line.unready = false
    }
    await line.work.folders(session, signal, (name) => (line.shown.name = name))
  }

  /** 서버의 줄을 정한 수까지 돌린다 */
  function pump(serverId: string): void {
    while (!closed && (lanes.get(serverId) ?? 0) < filesPerServer && nextLine(serverId)) {
      lanes.set(serverId, (lanes.get(serverId) ?? 0) + 1)
      void lane(serverId)
    }
  }

  /** 채널 하나가 차례가 없을 때까지 옮긴다. 조각 자리가 남으면 파일을 겹쳐 돌린다 */
  async function drain(serverId: string, session: Session, connection: VerifiedConnection): Promise<void> {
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
          // 지문은 처음 붙은 것과 같아야 한다. 저장한 지문이 없던 서버는 주소만으로는 같은 곳인지 모른다
          const print = connection.fingerprint()
          if (line.fingerprint !== undefined && line.fingerprint !== print) {
            stop(line, '서버 정보가 바뀌었어요')
            continue
          }
          line.fingerprint = print
          const slots = slotsFor(line)
          if (!watched.has(slots)) watched.set(slots, slots.watch(wake))
          if (running.size && !slots.room) break
          const one: Promise<void> = step(line, session, connection, slots).finally(() => {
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
      await links.use(server, async (primary, connection) => {
        quiet.delete(serverId)
        retry.attached(serverId)
        const own = await links.another(server).catch(() => undefined)
        // 서버가 채널을 더 주지 않으면 남는 줄 하나가 먼저 연 채널로 옮긴다
        if (!own && lanes.get(serverId)! > 1) {
          refused = true
          return leave()
        }
        const session = own ?? primary
        try {
          await tidy?.(server, session)
          await drain(serverId, session, connection)
          if (session.dead) pauseServer(serverId)
          else await tidy?.(server, session)
        } finally {
          own?.drop()
        }
      })
    } catch (error) {
      const kind = error instanceof FileError ? error.kind : undefined
      // 서버가 SFTP를 주지 않는 것은 다시 해도 같다
      if (kind === 'no-sftp' || kind === 'noisy') stopServer(serverId, '서버에 연결하지 못했어요')
      else pauseServer(serverId)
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
        ledger: new Ledger(work.sizes.length),
        counted: new Map(),
        grown: new Map(),
        active: 0,
        failed: 0,
        finishing: 0,
        warnings: 0,
        cancel: new AbortController(),
        unready: false,
        closed: false
      })
      return id
    })
    // 사용자가 시작한 것이다
    quiet.delete(serverId)
    retry.reset(serverId)
    dirty(true)
    update()
    for (const wake of wakers.get(serverId) ?? []) wake()
    pump(serverId)
    return { ok: true, value: ids }
  }

  function cancel(id: number): void {
    const line = lines.get(id)
    if (!line || (line.shown.state !== 'stopped' && !unfinished(line))) return
    line.closed = true
    line.cancel.abort()
    delete line.shown.auto
    delete line.shown.ask
    delete line.shown.left
    delete line.shown.checking
    // 덮어쓰는 중이면 끝난 뒤에 finish가 정한다
    if (!line.finishing) {
      line.shown.state = 'cancelled'
      delete line.shown.message
    }
    discard(line)
    wrapUp(line)
    dirty(true)
    update()
  }

  /** 단추. 멈춘 줄을 이어 하거나, 실패한 파일을 다시 하거나, 물은 것에 답한다 */
  function resume(id: number, answer?: AskKind): void {
    const line = lines.get(id)
    if (!line) return
    const { shown, ledger } = line
    quiet.delete(line.server.id)
    retry.reset(line.server.id)
    if (answer) {
      if (!open(line) && shown.state !== 'paused') return
      if (!ledger.answer(answer).length) return
      dirty(true)
      // 다른 파일이 도는 중이면 그 줄이 이어서 한다
      if (shown.state === 'running' || shown.state === 'waiting') {
        const next = ledger.asking()
        if (next) shown.ask = next
        else delete shown.ask
        for (const wake of wakers.get(line.server.id) ?? []) wake()
        return update()
      }
      delete shown.ask
      return restart(line)
    }
    if (shown.state === 'paused') return restart(line)
    if (shown.state === 'stopped' && shown.left) {
      ledger.retryFailed()
      ledger.interrupted = true
      line.failed = 0
      line.firstReason = undefined
      delete shown.failures
      shown.state = 'paused'
      restart(line)
    }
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
    resume,
    resumeAll(serverId: string): void {
      for (const line of [...lines.values()]) if (line.server.id === serverId && line.shown.state === 'paused') resume(line.shown.id)
    },
    /** 조회 연결이 연결됐다. 끊겨서 멈춘 것을 이어 한다 */
    connected(serverId: string): void {
      retry.reset(serverId)
      resumeAuto(serverId)
    },
    /** 화면에 보일 것 말고 적어 둘 것 */
    saved(): { line: SavedLine; work: Work }[] {
      return [...lines.values()]
        .filter((line) => unfinished(line) && line.work.plan !== undefined)
        .map((line) => {
          const { shown, ledger } = line
          const state = ledger.save()
          let bytesDone = shown.bytesDone
          for (const index of state.redo) bytesDone += (ledger.partials.get(index)?.mark ?? 0) - (line.counted.get(index) ?? 0)
          return {
            work: line.work,
            line: {
              id: shown.id,
              serverId: line.server.id,
              address: line.bound.address,
              ...(line.bound.fingerprint !== undefined && { bound: line.bound.fingerprint }),
              ...(line.fingerprint !== undefined && { fingerprint: line.fingerprint }),
              name: shown.name,
              isFolder: shown.isFolder,
              direction: shown.direction,
              ...(shown.folder !== undefined && { folder: shown.folder }),
              ...(shown.skipped && { skipped: shown.skipped }),
              files: shown.files,
              filesDone: shown.filesDone,
              bytes: shown.bytes,
              bytesDone,
              grown: [...line.grown],
              ledger: state
            }
          }
        })
    },
    /** 저장해 둔 줄. 눌러야 이어 한다. 서버가 그 서버가 아니면 멈춘 것으로 */
    restore(saved: SavedLine, work: Work): void {
      const server = data.servers.get(saved.serverId)
      if (!server) return
      const ledger = Ledger.load(work.sizes.length, saved.ledger)
      const id = saved.id
      lastId = Math.max(lastId, id)
      const line: Line = {
        shown: { id, serverId: saved.serverId, direction: saved.direction, name: saved.name, isFolder: saved.isFolder, files: saved.files, filesDone: saved.filesDone, bytes: saved.bytes, bytesDone: saved.bytesDone, state: 'paused', ...(saved.skipped && { skipped: saved.skipped }), ...(saved.folder !== undefined && { folder: saved.folder }) },
        server,
        bound: { address: saved.address, fingerprint: saved.bound },
        fingerprint: saved.fingerprint,
        work,
        ledger,
        counted: new Map([...ledger.partials].map(([index, partial]) => [index, partial.mark])),
        grown: new Map(saved.grown),
        active: 0,
        failed: ledger.failed.size,
        finishing: 0,
        warnings: 0,
        cancel: new AbortController(),
        unready: true,
        closed: false
      }
      line.cancel.abort(PAUSE)
      lines.set(id, line)
      if (!sameBound(line.bound, boundTo(server))) stop(line, '서버 정보가 바뀌었어요')
      update()
    },
    /** 아직 끝나지 않은 것과, 끝난 것 가운데 잘 안 된 것이 있는지 */
    summary(): { busy: boolean; unfinished: boolean } {
      const all = [...lines.values()]
      return {
        busy: all.some((line) => line.shown.state === 'waiting' || line.shown.state === 'running' || line.finishing > 0),
        unfinished: all.some((line) => line.shown.state !== 'done' && line.shown.state !== 'cancelled')
      }
    },
    async checkName(serverId: string, ticket: number, key: number, name: string): Promise<string | null> {
      const found = looks.get(serverId)
      if (!found || found.ticket !== ticket) return '다시 골라 주세요'
      return found.looked.checkName(key, name)
    },
    remove(id: number): void {
      const line = lines.get(id)
      if (!line || unfinished(line) || line.finishing) return
      lines.delete(id)
      update()
    },
    cancelAll(serverId: string): void {
      // 멈춘 줄의 까닭은 남긴다
      for (const line of [...lines.values()]) if (line.server.id === serverId && unfinished(line)) cancel(line.shown.id)
    },
    clearDone(serverId: string): void {
      for (const [id, line] of lines) if (line.server.id === serverId && !unfinished(line) && !line.finishing) lines.delete(id)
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
      retry.reset(serverId)
      const gone = [...lines.values()].filter((line) => line.server.id === serverId)
      await Promise.all(
        gone.map(async (line) => {
          if (unfinished(line)) cancel(line.shown.id)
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
          discard(line)
          line.shown.state = 'cancelled'
          wrapUp(line)
          lines.delete(id)
          retry.reset(line.server.id)
        } else if (!sameBound(line.bound, boundTo(now))) stop(line, '서버 정보가 바뀌었어요')
      }
      for (const id of [...looks.keys()]) if (!data.servers.get(id)) looks.delete(id)
      dirty(true)
      update()
    },
    probe: (): void => links.probe(),
    /** 도는 줄의 수. 끄기 전에 묻는다 */
    running: (): number => [...lines.values()].filter((line) => open(line) && line.shown.state !== 'asking' || line.finishing > 0).length,
    uploading: (): boolean => [...lines.values()].some((line) => line.shown.direction === 'upload' && (open(line) && line.shown.state !== 'asking' || line.finishing > 0)),
    use: links.use,
    useOpen: links.useOpen,
    closeAll(): void {
      closed = true
      clearTimeout(timer)
      retry.closeAll()
      // 임시 파일은 두고 그만둔다. 저장해 둔 것은 다음에 이어 한다
      for (const line of lines.values()) line.cancel.abort(PAUSE)
      for (const stopper of looking.values()) stopper.abort()
      links.closeAll()
      release?.()
      release = undefined
    },
    connections: (): number => links.count()
  }
}

export type Queue = ReturnType<typeof createQueue>
