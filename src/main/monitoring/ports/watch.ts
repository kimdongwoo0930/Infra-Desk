// 열린 포트를 언제 읽고, 이름을 언제 관리자 권한으로 찾을지. 개요를 보고 있는 서버만 열 때 한 번과 그 뒤 portsReadMs마다 읽고
// 기록하지 않는다. 빠른·느린 읽기와 따로 돌아서 디스크가 매달려도 포트는 나온다. Electron을 가져오지 않는다
import type { ServerSnapshot } from '../../../shared/models/overview'
import type { Result } from '../../../shared/models/result'
import type { Server } from '../../../shared/models/server'
import type { ServerInfo } from '../../../shared/models/status'
import { macPortsScript } from '../../commands/monitoring/mac/ports'
import { listScript } from '../../commands/monitoring/linux/ports'
import { portNamesScript } from '../../commands/monitoring/linux/portNames'
import { runScript, type CommandResult, type Script } from '../../commands/run'
import { isMacOs } from '../../commands/server/mac/facts'
import { portNamesTimeoutMs, portsMinGapMs, portsReadMs, portsTimeoutMs, readMaxBytes, slowRetryAfterTimeoutMs, sudoAskAgainMs, sudoNamesEveryMs, wakeReadDelayMs } from '../../config/monitoring'
import type { Recorder } from '../../log/record'
import type { Admin, Probe } from '../../ssh/admin/admin'
import { SudoError } from '../../ssh/admin/sudo'
import type { VerifiedConnection } from '../../ssh/connection/client'
import { boundTo, sameBound, type Bound } from '../../ssh/files/bound'
import type { Clock } from '../monitor'
import { rows } from './merge'
import { parseList, parseNames, type PortList } from './parseLinux'
import { parseMacPorts } from './parseMac'
import type { Listening, Program } from './socket'

/** 화면의 값에 얹는 것 */
export type PortsView = Pick<ServerSnapshot, 'ports' | 'portsAt' | 'portsFailed' | 'portsCapped' | 'portNames'>

export interface PortsWatchOptions {
  servers: () => string[]
  server: (id: string) => Server | undefined
  connection: (id: string) => VerifiedConnection | undefined
  info: (id: string) => ServerInfo | undefined
  admin: Pick<Admin, 'script' | 'probe' | 'known' | 'ready' | 'receive'>
  /** 일반 권한의 읽기를 적는 곳. failuresOnly로 감싼 것을 준다. 관리자 권한의 것은 admin이 늘 적는다 */
  log: Recorder
  changed: (id: string) => void
  clock?: Clock
  /** 시험만: 가짜 /proc와 passwd */
  at?: { proc: string; passwd: string }
}

interface Entry {
  bound: Bound
  connection?: VerifiedConnection
  stop: AbortController
  cancel?: () => void
  reading: boolean
  /** 읽기와 [이름 보기]가 겹치지 않게 차례를 선다 */
  queue: Promise<unknown>
  startedAt: number
  view: PortsView
  /** 마지막으로 읽은 목록(리눅스) */
  list?: PortList
  /** 소켓(inode·포트·uid)마다 찾은 것. program이 없으면 찾아도 없던 것. asRoot면 관리자 권한으로도 찾았다 */
  programs: Map<string, { program?: Program; asRoot: boolean }>
  sudo?: Probe['sudo']
  /** sudo를 쓸 수 있는지 물은 연결(서버의 기록에 한 줄이 남는다). 답을 못 받았으면 다음 연결에서 한 번 더 묻는다 */
  askedOn?: VerifiedConnection
  /** 다시 물어도 되는 때(mono) */
  askAfter: number
  /** 마지막으로 본 부팅. 다시 켜면 연결이 끊겨 list가 비므로 따로 둔다 */
  bootId?: string
  /** 저절로 root로 찾은 때(mono) */
  autoAt: number
  /** 시간을 넘긴 읽기를 다시 해도 되는 때(mono). /proc은 디스크처럼 매달리지 않아서 끝까지 쉬지는 않는다 */
  listAfter: number
  namesAfter: number
}

const realClock: Clock = {
  now: Date.now,
  mono: () => performance.now(),
  after: (ms, work) => {
    const timer = setTimeout(work, ms)
    timer.unref()
    return () => clearTimeout(timer)
  }
}

const keyOf = (socket: Listening): string => `${socket.inode}:${socket.port}:${socket.uid}`

export function createPortsWatch({ servers, server: serverOf, connection, info, admin, log, changed, clock = realClock, at: fake }: PortsWatchOptions) {
  const namesScript = (sockets: readonly Listening[]): Script => portNamesScript(sockets.map((socket) => socket.inode!), fake?.proc)
  const entries = new Map<string, Entry>()
  /** 서버마다 보고 있다는 것. 부르면 그 창이 지금 보이는지 */
  const wants = new Map<string, Set<() => boolean>>()
  /** [이름 보기]를 그만둔 것을 알기 위한 것 */
  const asking = new Map<string, symbol>()
  let asleep = false
  let stopped = false

  const seen = (id: string): boolean => [...(wants.get(id) ?? [])].some((visible) => visible())
  const retryAt = (): number => clock.mono() + slowRetryAfterTimeoutMs

  function reset(entry: Entry, to: VerifiedConnection | undefined): void {
    entry.stop.abort()
    entry.stop = new AbortController()
    entry.cancel?.()
    entry.cancel = undefined
    entry.connection = to
    entry.reading = false
    entry.queue = Promise.resolve()
    entry.startedAt = -Infinity
    entry.list = undefined
  }

  /** 지금의 서버와 연결에 맞는 것. 서버의 주소·사용자가 바뀌었으면 기억한 것을 모두 버린다 */
  function entryOf(id: string): Entry | undefined {
    const server = serverOf(id)
    let entry = entries.get(id)
    if (entry && (!server || !sameBound(entry.bound, boundTo(server)))) {
      reset(entry, undefined)
      entries.delete(id)
      entry = undefined
    }
    if (!server) return undefined
    if (!entry) {
      entry = { bound: boundTo(server), stop: new AbortController(), reading: false, queue: Promise.resolve(), startedAt: -Infinity, view: {}, programs: new Map(), autoAt: -Infinity, askAfter: -Infinity, listAfter: -Infinity, namesAfter: -Infinity }
      entries.set(id, entry)
    }
    const now = asleep ? undefined : connection(id)
    if (now !== entry.connection) reset(entry, now)
    return entry
  }

  function turn<T>(entry: Entry, job: () => Promise<T>): Promise<T> {
    const mine = entry.queue.then(job)
    entry.queue = mine.catch(() => {})
    return mine
  }

  /** 다음 읽기를 잡는다. gap은 앞의 읽기에서 지나야 하는 시간 */
  function plan(id: string, gap = portsReadMs): void {
    const entry = entries.get(id)
    if (!entry) return
    entry.cancel?.()
    entry.cancel = undefined
    if (stopped || asleep || entry.reading || !entry.connection || !info(id) || !seen(id)) return
    const due = Math.max(entry.startedAt + gap, entry.listAfter)
    entry.cancel = clock.after(Math.max(0, due - clock.mono()), () => {
      entry.cancel = undefined
      const { stop } = entry
      entry.reading = true
      entry.startedAt = clock.mono()
      void turn(entry, () => read(id, entry))
        .catch(() => {})
        .finally(() => {
          if (entry.stop !== stop) return
          entry.reading = false
          // 답이 늦는 서버는 적어도 걸린 시간만큼 쉰다
          entry.listAfter = Math.max(entry.listAfter, clock.mono() + (clock.mono() - entry.startedAt))
          plan(id)
        })
    })
  }

  /** 글 하나를 일반 권한으로. 'timeout'은 서버에 남은 것이 있을 수 있는 것 */
  async function run(id: string, entry: Entry, script: Script, timeoutMs: number): Promise<CommandResult | 'timeout'> {
    const server = { id, name: serverOf(id)?.name ?? '' }
    const result = await runScript({ connection: entry.connection!, server, log }, script, { signal: entry.stop.signal, timeoutMs, maxBytes: readMaxBytes })
    return !result.ok && result.code === 'timeout' ? 'timeout' : result
  }

  const stdoutOf = (result: CommandResult | 'timeout'): string | undefined => (result !== 'timeout' && result.ok && result.exit === 0 ? result.stdout : undefined)

  async function read(id: string, entry: Entry): Promise<void> {
    const { stop } = entry
    const gone = (): boolean => entry.stop !== stop || stop.signal.aborted
    const known = info(id)
    if (!known || gone()) return
    const mac = isMacOs(known.os)
    const result = await run(id, entry, mac ? macPortsScript : listScript(fake?.proc, fake?.passwd), portsTimeoutMs)
    if (gone()) return
    if (result === 'timeout') entry.listAfter = retryAt()
    const stdout = stdoutOf(result)
    if (mac) {
      const got = stdout === undefined ? undefined : parseMacPorts(stdout)
      if (!got) return failed(id, entry)
      const ports = rows(got.list.sockets, (socket) => (socket.pid === undefined ? undefined : got.programs.get(socket.pid)), got.list.users)
      entry.view = { ports, portsAt: clock.now(), ...(got.list.capped && { portsCapped: true }) }
      return changed(id)
    }
    const list = stdout === undefined ? undefined : parseList(stdout)
    if (!list) return failed(id, entry)
    // 다시 켠 서버는 같은 번호를 다른 것에 쓴다
    if (entry.bootId !== undefined && list.bootId !== entry.bootId) entry.programs.clear()
    entry.bootId = list.bootId
    entry.list = list
    const open = new Set(list.sockets.map(keyOf))
    for (const key of entry.programs.keys()) if (!open.has(key)) entry.programs.delete(key)

    // 이름 찾기는 비싸다. 처음 보는 소켓이 있을 때만
    const fresh = list.sockets.filter((socket) => socket.inode! > 0 && !entry.programs.has(keyOf(socket)))
    if (fresh.length > 0 && clock.mono() >= entry.namesAfter) {
      const names = await run(id, entry, namesScript(fresh), portNamesTimeoutMs)
      if (gone()) return
      if (names === 'timeout') entry.namesAfter = retryAt()
      // 너무 큰 답은 다시 해도 같다. 잠깐 쉰다
      if (names !== 'timeout' && !names.ok && names.code === 'too-big') entry.namesAfter = retryAt()
      const text = stdoutOf(names)
      const found = text === undefined ? undefined : parseNames(text)
      if (found) for (const socket of fresh) entry.programs.set(keyOf(socket), { program: found.get(socket.inode!), asRoot: false })
    }
    await elevate(id, entry)
    if (gone()) return
    publish(id, entry, clock.now())
  }

  function failed(id: string, entry: Entry): void {
    // 앞의 목록은 둔다
    entry.view = { ...entry.view, portsFailed: true, portNames: undefined }
    changed(id)
  }

  /** 이름을 모르고, 관리자 권한으로는 아직 찾아보지 않은 것 */
  const missing = (entry: Entry): Listening[] =>
    entry.list && entry.list.self !== 0
      ? entry.list.sockets.filter((socket) => {
          const found = entry.programs.get(keyOf(socket))
          return socket.inode! > 0 && !found?.program && !found?.asRoot
        })
      : []

  function publish(id: string, entry: Entry, at: number | undefined): void {
    const { list } = entry
    if (!list) return
    entry.view = {
      ports: rows(list.sockets, (socket) => entry.programs.get(keyOf(socket))?.program, list.users),
      portsAt: at,
      ...(list.capped && { portsCapped: true }),
      ...(entry.sudo === 'password' && missing(entry).length > 0 && { portNames: 'ask' as const })
    }
    changed(id)
  }

  /** 이름이 남았으면 sudo를 쓸 수 있는지 알아보고, 묻지 않는 서버는 앱이 알아서 찾는다 */
  async function elevate(id: string, entry: Entry): Promise<void> {
    const server = serverOf(id)
    const { connection: at, stop } = entry
    if (!server || !at || missing(entry).length === 0) return
    let probe = entry.sudo === undefined ? admin.known(server) : undefined
    if (entry.sudo === undefined && !probe && entry.askedOn !== at && clock.mono() >= entry.askAfter) {
      entry.askedOn = at
      entry.askAfter = clock.mono() + sudoAskAgainMs
      probe = await admin.probe(server, at).catch(() => undefined)
    }
    if (probe) entry.sudo = probe.uid === 0 ? 'none' : probe.sudo
    if (entry.stop !== stop || entry.sudo !== 'nopass') return
    if (clock.mono() - entry.autoAt < sudoNamesEveryMs || clock.mono() < entry.namesAfter) return
    entry.autoAt = clock.mono()
    try {
      await asRoot(server, entry, { passive: true, remembered: false })
    } catch (error) {
      // 이제는 비밀번호를 묻는다
      if (error instanceof SudoError && error.kind === 'need-password') entry.sudo = 'password'
    }
  }

  /** 남은 것을 root로 찾는다. 읽지 못하면 그 까닭의 글, 시작하지 못하면 SudoError */
  async function asRoot(server: Server, entry: Entry, how: Parameters<Admin['script']>[4]): Promise<string | undefined> {
    const { connection: at, stop } = entry
    const left = missing(entry)
    const result = await admin.script(server, at!, namesScript(left), { signal: stop.signal, timeoutMs: portNamesTimeoutMs }, { ...how, maxBytes: readMaxBytes })
    if (entry.stop !== stop) return SLOW
    if (!result.ok && result.code === 'too-big') {
      entry.namesAfter = retryAt()
      return TOO_BIG
    }
    // 끝을 모르고 끝난 것은 시간을 넘긴 것
    if (result.ok && result.exit === null) entry.namesAfter = retryAt()
    // 도는 동안 그만뒀으면 읽은 이름도 버린다
    if (how?.wanted && !how.wanted()) return SLOW
    const found = result.ok && result.exit === 0 ? parseNames(result.stdout) : undefined
    if (!found) return SLOW
    for (const socket of left) entry.programs.set(keyOf(socket), { program: found.get(socket.inode!), asRoot: true })
    return undefined
  }

  const fail = (message: string): Result<never> => ({ ok: false, code: 'failed', message })
  const SLOW = '서버가 제때 답하지 않아서 확인하지 못했어요. 다시 해 주세요'
  const TOO_BIG = '서버의 답이 너무 커서 이름을 읽지 못했어요'
  const messageOf = (error: unknown): string =>
    !(error instanceof SudoError)
      ? SLOW
      : error.kind === 'wrong' || error.kind === 'need-password'
        ? '비밀번호가 틀렸거나 sudo를 쓸 수 없는 계정이에요'
        : error.kind === 'unusable'
          ? '이 서버의 sudo는 앱에서 쓸 수 없어요'
          : SLOW

  /** [이름 보기]와 비밀번호 창이 함께 쓴다 */
  function byUser<T>(id: string, work: (server: Server, entry: Entry, at: VerifiedConnection) => Promise<Result<T>>): Promise<Result<T>> {
    const entry = entryOf(id)
    const server = serverOf(id)
    if (!entry?.connection || !server) return Promise.resolve(fail('연결이 끊겼어요'))
    const at = entry.connection
    return turn(entry, () => (entry.connection === at ? work(server, entry, at) : Promise.resolve(fail('연결이 끊겼어요'))))
  }

  return {
    view: (id: string): PortsView | undefined => entries.get(id)?.view,

    /** 개요를 열었다. visible은 그 창이 지금 보이는지. 돌려준 함수를 부르면 그만 본다 */
    want(id: string, visible: () => boolean): () => void {
      const mine = () => visible()
      const set = wants.get(id) ?? new Set()
      wants.set(id, set.add(mine))
      entryOf(id)
      plan(id, portsMinGapMs)
      return () => {
        set.delete(mine)
        plan(id)
      }
    },

    /** 창을 가렸거나 다시 보인다 */
    poke: (id: string): void => plan(id, portsMinGapMs),

    /** 서버 목록, 연결, 서버 정보가 바뀌었다 */
    sync(): void {
      if (stopped) return
      const known = new Set(servers())
      for (const id of new Set([...entries.keys(), ...wants.keys()])) {
        if (!known.has(id)) {
          const entry = entries.get(id)
          if (entry) reset(entry, undefined)
          entries.delete(id)
          wants.delete(id)
        } else if (entryOf(id)) plan(id)
      }
    },

    sleep(): void {
      asleep = true
      for (const entry of entries.values()) reset(entry, undefined)
    },

    wake(): void {
      if (!asleep || stopped) return
      asleep = false
      for (const id of [...entries.keys()]) {
        const entry = entryOf(id)
        if (!entry) continue
        entry.startedAt = clock.mono() + wakeReadDelayMs - portsReadMs
        plan(id)
      }
    },

    stop(): void {
      stopped = true
      for (const entry of entries.values()) reset(entry, undefined)
      entries.clear()
    },

    /** [이름 보기]. 묻지 않고 할 수 있으면 하고('done'), 아니면 창을 띄우라고 한다('password') */
    names: (id: string): Promise<Result<'done' | 'password'>> =>
      byUser(id, async (server, entry, at): Promise<Result<'done' | 'password'>> => {
        if (missing(entry).length === 0) return { ok: true, value: 'done' }
        if (entry.sudo !== 'nopass' && !admin.ready(server, at)) return { ok: true, value: 'password' }
        try {
          const failure = await asRoot(server, entry, {})
          if (failure) return fail(failure)
        } catch (error) {
          // 기억한 것이 더는 맞지 않는다
          if (error instanceof SudoError && (error.kind === 'wrong' || error.kind === 'need-password')) return { ok: true, value: 'password' }
          return fail(messageOf(error))
        }
        publish(id, entry, entry.view.portsAt)
        return { ok: true, value: 'done' }
      }),

    /** 창에서 받은 비밀번호로. password는 여기서 지운다 */
    async unlock(id: string, password: Buffer): Promise<Result<true>> {
      const mine = Symbol()
      asking.set(id, mine)
      const server = serverOf(id)
      // 차례를 기다리는 동안 화면을 잠가도 무효가 되게 지금 맡긴다
      const got = server && admin.receive(server, password)
      const wanted = (): boolean => asking.get(id) === mine && (got?.valid() ?? false)
      try {
        /** 창을 닫은 것이 아니라 잠겨서 안 보낸 것이면 까닭을 말한다 */
        const stopped = (): Result<never> => fail(got && !got.valid() && asking.get(id) === mine ? '화면이 잠겨서 이름을 보지 않았어요. 다시 넣어 주세요' : '그만뒀어요')
        return await byUser(id, async (server, entry): Promise<Result<true>> => {
          if (!wanted()) return stopped()
          try {
            const failure = await asRoot(server, entry, { password, wanted })
            if (!wanted()) return stopped()
            if (failure) return fail(failure)
          } catch (error) {
            return wanted() ? fail(messageOf(error)) : stopped()
          }
          publish(id, entry, entry.view.portsAt)
          return { ok: true, value: true }
        })
      } finally {
        got?.done()
        password.fill(0)
      }
    },

    cancel: (id: string): void => void asking.delete(id)
  }
}

export type PortsWatch = ReturnType<typeof createPortsWatch>
