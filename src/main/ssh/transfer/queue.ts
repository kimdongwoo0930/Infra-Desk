// 전송 목록과 차례. 서버마다 정한 수의 "줄"(SFTP 채널)이 파일을 옮긴다. 어느 방향인지는 모른다(download/, upload/).
// 전송 전용 연결을 쓴다. Electron을 가져오지 않는다
import type { DownloadLook, NameAnswer, Transfer } from '../../../shared/models/transfer'
import type { Result } from '../../../shared/models/result'
import type { Server } from '../../../shared/models/server'
import { fail } from '../../../shared/rules/serverRules'
import { minuteMs } from '../../../shared/config/time'
import { wakeProbeMs } from '../../config/ssh'
import { sftpOpenTimeoutMs, sftpRequestTimeoutMs } from '../../config/serverFiles'
import { resumeBusyRetryMs, resumeRetryMs, resumeRetryResetBytes, resumeRetryResetMs, transferFailuresKept, transferFilesPerChannel, transferFilesPerServer, transferNotifyMs, transferRootTidyMaxMs } from '../../config/transfer'
import type { DataService } from '../../store/dataService'
import type { VerifiedConnection } from '../connection/client'
import { boundTo, sameBound, type Bound } from '../files/bound'
import { createFileLinks, type FileLinksOptions } from '../files/links'
import { FileError } from '../files/list'
import type { Session } from '../files/session'
import { createSlots, type Share, type Slots } from './slots'
import type { Recorder } from '../../log/record'
import type { Admin } from '../admin/admin'
import { SudoError } from '../admin/sudo'
import { shortOfChannels } from './channels'
import { rootHands, userHands, type Hands, type RootHands } from './hands'
import { Ledger, type AskKind } from './resume/ledger'
import { createRetry } from './resume/retry'
import { restoredLine, savedLine, UNKNOWN_REASON, type SavedLine } from './resume/saved'
import { Warned, type Prepare, type Looked, type Work } from './work'
import { AskError, Interrupted, NEED_PASSWORD, NeedPassword, PAUSE } from './resume/signals'

export * from './work'
export type { SavedLine }

export interface QueueOptions extends Pick<FileLinksOptions, 'connect'> {
  data: DataService
  log: Recorder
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
  tidy?: (server: Server, session: Session, connection: VerifiedConnection, root?: Hands) => Promise<void>
  /**
   * 버리거나 끝난 줄의 마지막 파일까지 끝났다. 취소할 때 도는 중이던 파일은 이때에야 지우지 못한 것을 적는다.
   * 그보다 먼저 다시 연결됐으면 치울 때가 따로 없다
   */
  drained?: (serverId: string) => void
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
  /** 관리자 권한. 없으면 관리자 줄이 없다 */
  admin?: Admin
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
  /** 마지막으로 시작하거나 다시 돌린 때(차례의 번호) */
  since: number
  /** 그 뒤로 이 줄의 파일을 옮긴 연결 */
  on?: VerifiedConnection
  /** 관리자 권한으로 옮긴다 */
  admin?: true
  /** 디스크에서 읽은 관리자 줄. 창을 거치기 전에는 돌지 않는다 */
  restored?: true
  /** 관리자 줄이 도는 동안 붙든 통로. 그 연결의 것 */
  root?: { connection: VerifiedConnection; hands: Promise<RootHands> }
  /** 권한이 없어 못 옮긴 것이 있고 관리자 권한을 쓸 수 있다 */
  elevatable?: true
  /** 다 끝난 줄은 다시 고르지 않는다 */
  closed: boolean
  /** ended를 불렀다. 그 마무리가 끝나면 풀린다 */
  ended?: Promise<void>
  /** ended를 부를 때까지 기다리는 것 */
  waiting?: () => void
  /** 관리자 줄: 통로를 놓기 전에 root의 것을 치우는 일 */
  swept?: Promise<void>
  /** 마무리한 뒤에 끝 상태를 알리는 일 */
  told?: Promise<void>
  /** 멈춘 것을 다시 돌려 달라고 했는데 앞의 파일이 아직 정리 중이다. 누가 시켰는지에 따라 로그인이 다르다 */
  again?: 'user' | 'auto'
}

interface Look {
  ticket: number
  bound: Bound
  looked: Looked
}

const kindOf = (error: unknown): string | undefined => (typeof error === 'object' && error !== null ? (error as { kind?: string }).kind : undefined)

export function createQueue({ data, log, holdAwake, reveal, changed, connect, quietConnect = connect, online = () => false, retryMs = resumeRetryMs, retryResetBytes = resumeRetryResetBytes, retryResetMs = resumeRetryResetMs, busyRetryMs = resumeBusyRetryMs, dirty = () => {}, idleMs, openMs = sftpOpenTimeoutMs, requestMs = sftpRequestTimeoutMs, notifyMs = transferNotifyMs, filesPerServer = transferFilesPerServer, filesPerChannel = transferFilesPerChannel, tidy, drained, admin }: QueueOptions) {
  /** 다음에 맺는 연결이 저절로 하는 것인 서버 */
  const quiet = new Set<string>()
  const links = createFileLinks({
    connect: (server, signal) => (quiet.has(server.id) ? quietConnect : connect)(server, signal),
    openMs,
    requestMs,
    probeMs: wakeProbeMs,
    unreachable: 'disconnected',
    idleMs: idleMs ?? (() => data.settings.get().servers.idleCloseMin * minuteMs)
  })

  const lines = new Map<number, Line>()
  const looks = new Map<string, Look>()
  const looking = new Map<string, AbortController>()
  /** 권한에 막혀 관리자 권한으로 다시 볼 수 있는, 마지막으로 고른 것. 창에서 고른 경로는 화면에 없다 */
  const blocked = new Map<string, { asked: number; bound: Bound; prepare: Prepare }>()
  /** 올릴 것을 고르는 OS 창이 떠 있는 것 */
  const picking = new Set<{ serverId: string }>()
  /** 서버마다 도는 줄의 수 */
  const lanes = new Map<string, number>()
  /** 서버마다 쉬고 있는 줄을 깨우는 것 */
  const wakers = new Map<string, Set<() => void>>()
  /** 연결(서버)이 같이 쓰는 조각 자리 */
  const shared = new Map<string, Slots>()
  let lastId = 0
  /** 줄을 돌린 것과 채널(lane)이 생긴 것의 앞뒤 */
  let turn = 0
  /** 끊긴 연결마다 그때의 turn */
  const died = new WeakMap<VerifiedConnection, number>()
  const watchedConnections = new WeakSet<VerifiedConnection>()
  /**
   * 이 채널이 걸려 있던 때. 연결이 끊겼으면 끊긴 때라, 채널을 연 뒤에 더한 줄도 같이 멈춘다(남으면 누르지 않았는데
   * 로그인한다). 연결이 살아 있으면 채널을 연 때
   */
  const fromOf = (connection: VerifiedConnection | undefined, born: number): { since: number; connection?: VerifiedConnection } => ({
    since: (connection && died.get(connection)) ?? born,
    connection
  })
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
    if (!closed && [...lines.values()].some(busy)) release ??= holdAwake()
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
  /** 돌고 있거나 마무리하는 중 */
  const busy = (line: Line): boolean => line.shown.state === 'waiting' || line.shown.state === 'running' || line.finishing > 0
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

  /** 줄의 일이 끝난 뒤의 마무리(임시 폴더 치우기)는 한 번 */
  function tidyUp(line: Line): Promise<void> {
    if (!line.ended) {
      line.ended = Promise.resolve(line.work.ended?.(true)).catch(() => {})
      line.waiting?.()
    }
    return line.ended
  }
  /** 더 할 일도 도는 것도 없는 줄은 마무리한다 */
  function wrapUp(line: Line): void {
    if (line.active > 0 || open(line)) return
    // 마무리를 먼저 시작한다. releaseRoot는 그것이 끝난 다음에 root의 것을 치우고 놓는다
    if (line.shown.state !== 'paused') void tidyUp(line)
    // 도는 파일 없이 차례를 기다리던 줄도 관리자 통로를 놓는다
    releaseRoot(line)
  }
  /** 끝 상태는 마무리한 뒤에(관리자 줄은 root의 것도 치운 뒤에) 알린다. 화면이 '끝'을 보고 다시 읽을 때 임시 폴더가 없게 */
  function conclude(line: Line, decide: () => void): void {
    line.closed = true
    const tell = (): void => {
      decide()
      dirty(true)
      update()
    }
    const tidying = tidyUp(line)
    if (!line.work.ended) return tell()
    line.told = tidying.then(async () => {
      // 부른 쪽이 이어서 releaseRoot를 부른 다음에 읽는다
      await line.swept
      if (!closed && lines.get(line.shown.id) === line) tell()
    })
  }

  /** 남겨 둔 임시 파일을 버린다. 더는 이어 하지 않는 줄 */
  function discard(line: Line): void {
    // 옮기는 중인 것은 그 파일이 끝날 때 치운다(end)
    for (const partial of line.ledger.takeIdle()) {
      const left = line.work.discard?.(line.server, partial)
      if (!left) continue
      line.warned ??= left
      line.warnings++
    }
  }

  /** why: PAUSE면 가져갔던 파일을 차례에 돌려놓는다. 줄 전체를 다시 할 수 있는 멈춤 */
  function stop(line: Line, message: string, why?: typeof PAUSE): void {
    if (!unfinished(line)) return
    line.closed = true
    line.cancel.abort(why)
    line.shown.state = 'stopped'
    line.shown.message = message
    delete line.shown.auto
    delete line.shown.ask
    discard(line)
    if (line.warned) line.shown.message = `${message}. ${line.warned}`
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
    if (line.active === 0) releaseRoot(line)
    dirty(true)
    update()
  }
  function needPassword(line: Line): void {
    pause(line, false, NEED_PASSWORD)
    if (line.shown.state !== 'paused') return
    line.shown.needsPassword = true
    update()
  }
  /** 관리자 통로를 열지 못했다 */
  function refusedAdmin(line: Line, error: unknown): void {
    const kind = error instanceof SudoError ? error.kind : 'failed'
    if (kind === 'need-password' || kind === 'wrong') return needPassword(line)
    stop(line, kind === 'unusable' ? '이 서버의 sudo는 앱에서 쓸 수 없어요' : '관리자 권한으로 열지 못했어요')
  }
  function releaseRoot(line: Line): void {
    const held = line.root
    if (!held) return
    delete line.root
    /** 마무리하는 중이면 그것. 줄의 폴더를 '다 썼다'고 적는 것이 그 안이라, 앞서 치우면 root의 것이 남는다 */
    const ending = line.ended
    const swept = held.hands
      .then(async (hands) => {
        if (closed) return
        await ending
        // root가 만든 것은 root만 지운다. 통로를 놓기 전에 치운다. 답이 없어도 '끝'과 놓기는 막지 않는다
        if (!closed && !hands.session.dead && tidy) await atMost(tidy(line.server, hands.session, held.connection, hands), transferRootTidyMaxMs)
      })
      .catch(() => {})
    line.swept = swept
    // '끝'을 알리는 줄이면 알린 뒤에 놓는다
    void swept.then(() => line.told).finally(() => held.hands.then((hands) => hands.release(), () => {}))
  }
  /** 일이 끝나거나 시간이 다 되면 */
  function atMost(work: Promise<unknown>, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      const done = (): void => {
        clearTimeout(timer)
        resolve()
      }
      void work.then(done, done)
    })
  }
  /** 권한에 막힌 것이 있으면 관리자 권한을 쓸 수 있는 서버인지 본다 */
  async function couldElevate(line: Line, connection: VerifiedConnection, error: unknown): Promise<void> {
    if (!admin || line.admin || line.elevatable || !line.work.denied?.(error)) return
    const probe = await admin.probe(line.server, connection).catch(() => undefined)
    if (probe && probe.sudo !== 'none' && probe.sftpServer && probe.uid !== 0) line.elevatable = true
  }

  /**
   * from의 연결에 걸려 있던 줄만 멈춘다. 늦게 끝나는 채널이, 그 뒤에 다시 돌려 그 연결에서 돈 적 없는 줄을
   * 말없이 멈추지 않게
   */
  function pauseServer(serverId: string, from: { since: number; connection?: VerifiedConnection }, busy = false): void {
    let any = false
    for (const line of lines.values()) {
      if (line.server.id !== serverId || !open(line) || !(line.ledger.pending || line.active > 0 || line.work.sizes.length === 0)) continue
      if (line.since > from.since && (!from.connection || line.on !== from.connection)) continue
      any = true
      pause(line, true)
    }
    if (any) retry.lost(serverId, busy)
  }

  /** 멈춘 줄을 다시 돌린다 */
  /** 사용자가 창을 거치지 않고는 다시 돌리지 않는다 */
  const mustAsk = (line: Line): boolean =>
    Boolean(line.admin) && (!admin || Boolean(line.restored) || !admin.silent(line.server) || (line.shown.direction === 'upload' && !admin.isConfirmed(line.server.id, `dir:${line.shown.folder}`)))

  function restart(line: Line, by: 'user' | 'auto'): void {
    // 앞의 파일들이 아직 정리 중이다. 끝나면 돌린다. 사용자가 시킨 것은 저절로 한 것이 덮지 않는다
    if (line.active > 0) return void (line.again = line.again === 'user' ? 'user' : by)
    delete line.again
    const now = data.servers.get(line.server.id)
    if (!now || !sameBound(line.bound, boundTo(now))) return stop(line, '서버 정보가 바뀌었어요')
    line.server = now
    line.since = ++turn
    delete line.on
    line.cancel = new AbortController()
    line.closed = false
    line.ended = undefined
    line.folders = undefined
    line.unready = true
    line.shown.state = 'waiting'
    delete line.shown.auto
    delete line.shown.message
    delete line.shown.left
    delete line.shown.before
    delete line.shown.needsPassword
    delete line.shown.canAdmin
    delete line.shown.place
    line.ledger.unlock()
    // 옮기던 것은 다시 할 것이다
    update()
    for (const wake of wakers.get(line.server.id) ?? []) wake()
    pump(line.server.id)
    // 남은 것이 물을 것뿐이다
    finish(line)
  }

  function resumeAuto(serverId: string): void {
    for (const line of lines.values()) if (line.server.id === serverId && line.shown.state === 'paused' && line.shown.auto) restartAuto(line)
  }

  function restartAuto(line: Line): void {
    // 관리자 줄은 묻지 않고 할 수 있을 때만 저절로
    if (line.admin && !admin?.silent(line.server)) {
      delete line.shown.auto
      line.shown.message = NEED_PASSWORD
      line.shown.needsPassword = true
      update()
      return
    }
    // 저절로 이어 할 줄이 있을 때만. restart가 연결을 시작하기 전에
    quiet.add(line.server.id)
    restart(line, 'auto')
  }

  /** 앞의 파일이 다 정리됐다. 그사이 연결이 없어졌을 수 있어서, 저절로 한 것은 다시 본다 */
  function restartAgain(line: Line): void {
    const by = line.again
    delete line.again
    if (by === 'user') {
      quiet.delete(line.server.id)
      restart(line, by)
    } else if (online(line.server.id) && line.shown.auto) restartAuto(line)
  }

  /** 파일이 하나 끝날 때마다. 남은 것이 없으면 줄의 끝을 정한다 */
  function finish(line: Line): void {
    if (line.active > 0) return
    const { shown, ledger } = line
    // 멈춘 줄도 남은 것 없이 다 끝났으면(덮어쓰기) 끝이다
    if (shown.state === 'paused' && line.work.sizes.length > 0 && !ledger.pending && !ledger.asks.size && !ledger.locked.size) {
      shown.state = 'running'
      delete shown.auto
      delete shown.message
      delete line.again
      // 멈춤 신호는 지난 것이다
      line.cancel = new AbortController()
      line.closed = false
    }
    if (line.warned && !ledger.pending && shown.state !== 'paused') {
      const warned = line.warnings > 1 ? `${line.warned} (이런 파일 ${line.warnings}개)` : line.warned
      discard(line)
      return conclude(line, () => {
        shown.state = 'stopped'
        shown.message = warned
      })
    }
    // 멈추거나 취소한 줄은 이미 정해졌다
    if (shown.state !== 'running' && !(shown.state === 'waiting' && !ledger.pending && line.work.sizes.length > 0)) return
    if (line.cancel.signal.aborted) {
      // 덮어쓰는 중에 취소했다. 그것이 마지막이었으면 다 된 것이다
      // 덮어쓰기의 결과를 못 받았으면 남긴 새 파일을 알려야 한다. 그 안내는 버릴 때 나온다
      discard(line)
      return conclude(line, () => {
        if (!line.warned) return void (shown.state = shown.filesDone === shown.files ? 'done' : 'cancelled')
        shown.state = 'stopped'
        shown.message = line.warned
      })
    }
    if (line.closed || ledger.pending) return
    // 남은 것이 비밀번호가 있어야 하는 것뿐이다
    if (ledger.locked.size) return needPassword(line)
    const asking = askOf(line)
    if (asking) {
      shown.state = 'asking'
      shown.ask = asking
      dirty(true)
      return update()
    }
    conclude(line, () => {
      if (line.failed === 0) shown.state = 'done'
      else {
        shown.state = 'stopped'
        const reason = line.firstReason ?? UNKNOWN_REASON
        shown.message = shown.isFolder ? line.work.failedMany(line.failed, reason) : reason
        if (ledger.failed.size) shown.left = ledger.failed.size
        if (ledger.failed.size && line.elevatable) shown.canAdmin = true
      }
    })
  }

  /** 파일 하나가 못 끝났다. dead: 옮기던 채널이 망가졌다 */
  function failed(line: Line, index: number, signal: AbortSignal, dead: boolean, error: unknown, from: { since: number; connection: VerifiedConnection }): void {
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
      // 버릴 때(discard) 남긴 새 파일을 알 수 있게 도는 것에서 뺀다
      else line.ledger.back(index)
    } else if (error instanceof AskError) {
      line.ledger.ask(index, error.ask)
      count(line, index, line.ledger.partials.get(index)?.mark ?? 0)
    }
    // finish()보다 먼저 멈춰야 '끝'이 되지 않는다
    else if (dead || kindOf(error) === 'disconnected') {
      later()
      pauseServer(line.server.id, from)
    } else if (error instanceof NeedPassword) {
      // 나머지 파일은 계속한다. 이것만 남으면 finish가 멈춘다
      line.ledger.lock(index)
      count(line, index, line.ledger.partials.get(index)?.mark ?? 0)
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
    if (line.active === 0 && !unfinished(line)) {
      const before = line.warned
      discard(line)
      // 덮다 만 것을 확인하다가 취소·멈춘 줄은 새 파일이 있는 자리를 여기서 처음 안다
      if (line.warned && !before && !busy(line)) {
        line.shown.message = line.shown.state === 'stopped' && line.shown.message ? `${line.shown.message}. ${line.warned}` : line.warned
        line.shown.state = 'stopped'
        dirty(true)
        update()
      }
    }
    wrapUp(line)
    if (line.active === 0 && !(open(line) && line.ledger.pending)) releaseRoot(line)
    if (line.again && line.active === 0 && line.shown.state === 'paused') restartAgain(line)
    if (line.active === 0 && !unfinished(line)) drained?.(line.server.id)
  }

  /** 줄의 파일 하나를 옮긴다. 남은 일이 있으면 그것은 따로 끝난다 */
  async function move(line: Line, index: number, hands: Hands, share: Share, from: { since: number; connection: VerifiedConnection }): Promise<void> {
    const { ledger, server } = line
    const { signal } = line.cancel
    const { session } = hands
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
      if (line.work.marked) line.shown.marked = true
      line.counted.delete(index)
      line.grown.delete(index)
      ledger.done(index)
      dirty(false)
    }
    try {
      const rest = await line.work.file(index, {
        server,
        hands,
        session,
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
        again: ledger.again(index),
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
            async (error: unknown) => {
              await couldElevate(line, from.connection, error)
              failed(line, index, signal, false, error, from)
            }
          )
          .finally(() => {
            finishing(false)
            end(line)
          })
      } else if (!signal.aborted) succeeded()
      else failed(line, index, signal, false, undefined, from)
    } catch (error) {
      await couldElevate(line, from.connection, error)
      failed(line, index, signal, session.dead, error, from)
    }
  }

  /** 줄의 다음 일 하나. 첫 await 전에 차례와 조각 자리를 가져간다 */
  function step(line: Line, session: Session, connection: VerifiedConnection, slots: Slots, born: number): Promise<void> {
    // 끊긴 때는 뒤에 알게 되므로 부를 때마다 읽는다
    const from = {
      get since() {
        return fromOf(connection, born).since
      },
      connection
    }
    line.on = connection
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
        let hands: Hands
        if (!line.admin) hands = userHands(now, session, connection, log)
        else {
          if (!admin) return stop(line, '관리자 권한으로 열지 못했어요')
          if (line.root?.connection !== connection) {
            releaseRoot(line)
            line.root = { connection, hands: rootHands(admin, now, connection, session) }
          }
          const held = line.root
          try {
            hands = await held.hands
          } catch (error) {
            if (line.root === held) delete line.root
            if (signal.aborted) return
            if (session.dead) return pauseServer(line.server.id, from)
            return refusedAdmin(line, error)
          }
          if (signal.aborted) return
          if (hands.session.dead) return pauseServer(line.server.id, from)
        }
        try {
          await (line.folders ??= prepare(line, hands, signal))
        } catch (error) {
          if (signal.aborted) return
          if (session.dead) return pauseServer(line.server.id, from)
          if (error instanceof NotReady) return pause(line, false, error.message)
          if (error instanceof NeedPassword) return needPassword(line)
          // 폴더를 만들다 권한에 막혔다. 관리자로 바꾸면 처음부터(3의 규칙부터) 다시 한다
          await couldElevate(line, from.connection, error)
          if (signal.aborted) return
          const place = line.work.place?.(error)
          if (place !== undefined) line.shown.place = place
          if (!line.elevatable || line.admin || !line.work.denied?.(error)) return stop(line, line.work.reason(error))
          line.shown.canAdmin = true
          return stop(line, line.work.reason(error), PAUSE)
        }
        if (index !== undefined && !signal.aborted) await move(line, index, hands, share, from)
      } finally {
        // 옮기지 않고 그만둔 것은 다음에 다시 한다
        if (index !== undefined && signal.reason === PAUSE) line.ledger.back(index)
        share.done()
        end(line)
      }
    })()
  }

  /** 줄마다 한 번(다시 돌릴 때마다): 볼 것을 보고 폴더를 만든다 */
  async function prepare(line: Line, hands: Hands, signal: AbortSignal): Promise<void> {
    if (line.unready) {
      const why = await line.work.ready?.(hands, Math.max(0, line.shown.bytes - line.shown.bytesDone))
      if (why) throw new NotReady(why)
      line.unready = false
    }
    await line.work.folders(hands, signal, (name) => (line.shown.name = name))
    // 파일이 없는 줄은 폴더에만 붙는다
    if (line.work.marked) line.shown.marked = true
  }

  /** 서버의 줄을 정한 수까지 돌린다 */
  function pump(serverId: string): void {
    while (!closed && (lanes.get(serverId) ?? 0) < filesPerServer && nextLine(serverId)) {
      lanes.set(serverId, (lanes.get(serverId) ?? 0) + 1)
      void lane(serverId)
    }
  }

  /** 채널 하나가 차례가 없을 때까지 옮긴다. 조각 자리가 남으면 파일을 겹쳐 돌린다 */
  async function drain(serverId: string, session: Session, connection: VerifiedConnection, born: number): Promise<void> {
    /** 이 채널만의 조각 자리 */
    const own = new Map<string, Slots>()
    const slotsFor = ({ work, admin: asRoot }: Line): Slots => {
      // 관리자 통로는 서버의 줄들이 같이 쓴다
      const [map, key] = work.slots.per === 'server' ? [shared, serverId] : asRoot ? [shared, `${serverId}\0root`] : [own, work.direction]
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
          const one: Promise<void> = step(line, session, connection, slots, born).finally(() => {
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
    const born = turn
    let on: VerifiedConnection | undefined
    try {
      const server = data.servers.get(serverId)
      if (!server) return stopServer(serverId, '서버를 찾을 수 없어요')
      await links.use(server, async (primary, connection) => {
        on = connection
        if (!watchedConnections.has(connection)) {
          watchedConnections.add(connection)
          connection.onClose(() => {
            died.set(connection, turn)
            // 도는 일이 끝나기를 기다리지 않고 멈춘다. 하나가 매달리면 서버의 줄이 모두 '전송 중'으로 남는다
            if (!closed) pauseServer(serverId, fromOf(connection, born))
          })
        }
        quiet.delete(serverId)
        retry.attached(serverId)
        // 채널이 모자랐던 연결에서는 더 열지 않는다. 글을 돌릴 자리를 남긴다
        const own = shortOfChannels(connection) ? undefined : await links.another(server).catch(() => undefined)
        // 서버가 채널을 더 주지 않으면 남는 줄 하나가 먼저 연 채널로 옮긴다
        if (!own && lanes.get(serverId)! > 1) {
          refused = true
          return leave()
        }
        const session = own ?? primary
        try {
          await tidy?.(server, session, connection)
          await drain(serverId, session, connection, born)
          if (session.dead) pauseServer(serverId, fromOf(connection, born))
          else await tidy?.(server, session, connection)
        } finally {
          own?.drop()
        }
      })
    } catch (error) {
      const kind = error instanceof FileError ? error.kind : undefined
      // 서버가 SFTP를 주지 않는 것은 다시 해도 같다
      if (kind === 'no-sftp' || kind === 'noisy') stopServer(serverId, '서버에 연결하지 못했어요')
      // 연결을 맺기 전에 실패했다. 그때까지 돌려 둔 줄은 모두 이 연결을 기다렸다. 남기면 곧바로 또 로그인한다
      else pauseServer(serverId, on ? fromOf(on, born) : { since: turn })
    } finally {
      leave()
      // 끝나는 사이에 더해진 것
      if (!refused) pump(serverId)
    }
  }

  // ---- 화면이 부르는 것 ----
  async function look(serverId: string, prepare: Prepare, asAdmin = false): Promise<Result<DownloadLook>> {
    const server = data.servers.get(serverId)
    if (!server) return fail('failed', '서버를 찾을 수 없어요')
    looking.get(serverId)?.abort()
    const stopper = new AbortController()
    looking.set(serverId, stopper)
    looks.delete(serverId)
    blocked.delete(serverId)
    const cancelled = fail('cancelled', '그만뒀어요')
    // 사용자가 누른 것이다
    quiet.delete(serverId)
    try {
      const aborted = new Promise<never>((_, reject) => stopper.signal.addEventListener('abort', () => reject(new FileError('cancelled')), { once: true }))
      const prepared = await Promise.race([prepare(server, stopper.signal, asAdmin), aborted])
      if (stopper.signal.aborted) return cancelled
      const ticket = ++lastTicket
      // 창이 묻는 것의 번호. 그 창의 답이 그 사이에 막힌 다른 것을 올리지 않게
      const waits = prepared.ok ? prepared.value.value.needsAdmin : prepared.code === 'need-admin'
      if (waits) blocked.set(serverId, { asked: ticket, bound: boundTo(server), prepare })
      if (!prepared.ok) return waits ? { ...prepared, asked: ticket } : prepared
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
    blocked.delete(serverId)
    const ids = resolved.works.map((work) => {
      const id = ++lastId
      lines.set(id, {
        shown: { id, serverId, direction: work.direction, name: work.name, isFolder: work.isFolder, files: work.sizes.length, filesDone: 0, bytes: work.sizes.reduce((all, size) => all + size, 0), bytesDone: 0, state: 'waiting', ...(work.admin && { admin: true as const }), ...(work.skipped && { skipped: work.skipped }), ...(work.folder !== undefined && { folder: work.folder }) },
        server,
        bound: found.bound,
        work,
        ...(work.admin && { admin: true as const }),
        ledger: new Ledger(work.sizes.length),
        counted: new Map(),
        grown: new Map(),
        active: 0,
        failed: 0,
        finishing: 0,
        warnings: 0,
        cancel: new AbortController(),
        unready: false,
        since: ++turn,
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
    delete line.shown.before
    delete line.shown.needsPassword
    delete line.shown.canAdmin
    delete line.shown.place
    delete line.shown.checking
    delete line.again
    delete line.shown.message
    // 덮어쓰는 중이면(멈춘 줄도) 끝난 뒤에 finish가 정한다
    line.shown.state = line.finishing ? 'running' : 'cancelled'
    discard(line)
    // 서버에 남긴 새 파일이 있다. 취소한 줄에도 알린다
    if (line.warned && !line.finishing) {
      line.shown.state = 'stopped'
      line.shown.message = line.warned
    }
    wrapUp(line)
    dirty(true)
    update()
  }

  /** 화면에 물을 것. 폴더는 어느 파일인지 몇 개를 같이 보낸다 */
  function askOf({ ledger, work, shown }: Line): Transfer['ask'] {
    const asking = ledger.asking()
    if (!asking || !shown.isFolder) return asking
    return { ...asking, places: ledger.asked(asking.kind).slice(0, transferFailuresKept).map((index) => work.where(index)) }
  }

  /** 단추. 멈춘 줄을 이어 하거나, 실패한 파일을 다시 하거나, 물은 것에 답한다. count는 화면이 보고 답한 물음의 수 */
  /** asAdmin: 사용자가 창에서 관리자 권한으로 하겠다고 했다 */
  function resume(id: number, answer?: AskKind, count?: number, asAdmin = false): Result<true> {
    const done: Result<true> = { ok: true, value: true }
    const line = lines.get(id)
    if (!line) return done
    const { shown, ledger } = line
    if (!asAdmin && mustAsk(line)) {
      if (shown.state === 'paused') shown.needsPassword = true
      update()
      return fail('need-admin', '관리자 권한이 필요해요')
    }
    if (asAdmin) {
      if (!line.admin) {
        if (!shown.canAdmin) return done
        line.work.elevate?.()
        line.admin = true
        shown.admin = true
      }
      delete line.restored
      if (shown.direction === 'upload') admin?.confirm(line.server.id, `dir:${shown.folder}`)
    }
    quiet.delete(line.server.id)
    retry.reset(line.server.id)
    if (answer) {
      if (!open(line) && shown.state !== 'paused') return done
      // 그사이에 물을 것이 늘었다. 보지 않은 파일까지 덮지 않게 다시 보인다
      const now = ledger.asking()
      if (count !== undefined && now && (now.kind !== answer || now.count !== count)) {
        shown.ask = askOf(line)!
        update()
        return done
      }
      if (!ledger.answer(answer).length) return done
      dirty(true)
      // 다른 파일이 도는 중이면 그 줄이 이어서 한다
      if (shown.state === 'running' || shown.state === 'waiting') {
        const next = askOf(line)
        if (next) shown.ask = next
        else delete shown.ask
        for (const wake of wakers.get(line.server.id) ?? []) wake()
        update()
        return done
      }
      delete shown.ask
      restart(line, 'user')
      return done
    }
    if (shown.state === 'paused') restart(line, 'user')
    else if (shown.state === 'stopped' && (shown.left || shown.canAdmin)) {
      ledger.retryFailed()
      line.failed = 0
      line.firstReason = undefined
      delete shown.failures
      shown.state = 'paused'
      restart(line, 'user')
    }
    return done
  }

  return {
    look,
    lookCancel(serverId: string): void {
      looking.get(serverId)?.abort()
      looks.delete(serverId)
      blocked.delete(serverId)
    },
    /** 사용자가 창에서 그러라고 했다. 권한에 막힌 마지막 것을 관리자 권한으로 다시 본다 */
    async lookAsAdmin(serverId: string, asked?: number): Promise<Result<DownloadLook>> {
      const found = blocked.get(serverId)
      const server = data.servers.get(serverId)
      // 화면이 부르는 길(ipc)은 늘 번호를 낸다
      if (!found || !server || (asked !== undefined && asked !== found.asked) || !sameBound(found.bound, boundTo(server))) return fail('stale', '다시 골라 주세요')
      return look(serverId, found.prepare, true)
    },
    /** 화면이 없어졌다. 살펴보는 것과 답을 기다리는 것은 답할 사람이 없다 */
    lookCancelAll(): void {
      for (const stopper of looking.values()) stopper.abort()
      looks.clear()
      blocked.clear()
    },
    /** 고르는 창을 띄운다. 닫히면 돌려준 것을 부른다 */
    picking(serverId: string): () => void {
      const one = { serverId }
      picking.add(one)
      return () => void picking.delete(one)
    },
    /** 고르는 중이거나 살펴보는 중이거나 사용자의 답을 기다리는 서버의 수 */
    // blocked: 관리자 창이 떠 있다. 화면은 창을 닫으면 lookCancel을 부른다
    choosing: (): number => new Set([...[...picking].map((one) => one.serverId), ...looking.keys(), ...looks.keys(), ...blocked.keys()]).size,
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
    saved: (): { line: SavedLine; work: Work }[] =>
      [...lines.values()].filter((line) => unfinished(line) && line.work.plan !== undefined).map((line) => ({ work: line.work, line: savedLine(line) })),
    /** 저장해 둔 줄. 눌러야 이어 한다. 서버가 그 서버가 아니면 멈춘 것으로 */
    restore(saved: SavedLine, work: Work): void {
      const server = data.servers.get(saved.serverId)
      if (!server) return
      lastId = Math.max(lastId, saved.id)
      const line: Line = { ...restoredLine(saved, work), server, work, active: 0, finishing: 0, warnings: 0, cancel: new AbortController(), unready: true, since: 0, closed: false }
      line.cancel.abort(PAUSE)
      lines.set(saved.id, line)
      if (!sameBound(line.bound, boundTo(server))) stop(line, '서버 정보가 바뀌었어요')
      update()
    },
    async checkName(serverId: string, ticket: number, key: number, name: string): Promise<string | null> {
      const found = looks.get(serverId)
      if (!found || found.ticket !== ticket) return '다시 골라 주세요'
      return found.looked.checkName(key, name)
    },
    remove(id: number): void {
      const line = lines.get(id)
      if (!line || unfinished(line) || busy(line)) return
      lines.delete(id)
      update()
    },
    cancelAll(serverId: string): void {
      // 멈춘 줄의 까닭은 남긴다
      for (const line of [...lines.values()]) if (line.server.id === serverId && unfinished(line)) cancel(line.shown.id)
    },
    clearDone(serverId: string): void {
      for (const [id, line] of lines) if (line.server.id === serverId && !unfinished(line) && !busy(line)) lines.delete(id)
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
      blocked.delete(serverId)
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
      for (const id of [...blocked.keys()]) if (!data.servers.get(id)) blocked.delete(id)
      dirty(true)
      update()
    },
    probe: (): void => links.probe(),
    /** 도는 줄의 수 */
    running: (): number => [...lines.values()].filter((line) => open(line) && line.shown.state !== 'asking' || line.finishing > 0).length,
    use: links.use,
    useOpen: links.useOpen,
    /**
     * 남긴 것을 치우는 일. 열린 전송 연결이 없어도 조회 연결이 돼 있는 서버에는 맺는다.
     * 저절로 하는 연결이라 로그인 창은 뜨지 않는다
     */
    async useOnline<T>(server: Server, work: (session: Session, connection: VerifiedConnection) => Promise<T>): Promise<T> {
      if (links.isOpen(server) || !online(server.id)) return links.useOpen(server, work)
      quiet.add(server.id)
      return links.use(server, work)
    },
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
