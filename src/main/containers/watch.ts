// 컨테이너를 언제 읽을지. 보고 있는 서버만: 탭이 보이면 refreshSec마다 목록과 사용량을, 개요의 카드만 보이면
// 평소 간격으로 목록만. 창을 가리거나 화면을 잠그면 멈추고, 아무도 안 본 지 오래면 관리자 통로를 닫는다.
// 읽는 것은 reader.ts가 한다. Electron을 가져오지 않는다
import type { ChangeResult, ComposeStatus, Container, ContainerBusy, ContainerChange, ContainerList, ContainerReadProblem, ContainersView, ContainersWatchKind, ContainerUsages, RunResult } from '../../shared/models/containers'
import type { Result } from '../../shared/models/result'
import { removable } from '../../shared/rules/containers'
import type { Server } from '../../shared/models/server'
import type { ServerInfo } from '../../shared/models/status'
import { minuteMs, secondMs } from '../../shared/config/time'
import { isMacOs } from '../commands/server/mac/facts'
import { containerChangeTimeoutMs, containerPipeIdleMarginMs, containerPipeIdleSec, containersIdleCloseMs, containersMinGapMs, containersRecheckMs, containerStartRecheckMs, containerCrashForgetMs, containerCrashKeepMs, containerRunRecheckMs } from '../config/containers'
import { wakeReadDelayMs } from '../config/monitoring'
import type { Clock } from '../monitoring/monitor'
import type { Admin } from '../ssh/admin/admin'
import { sudoMessage } from '../ssh/admin/say'
import type { VerifiedConnection } from '../ssh/connection/client'
import { boundTo, sameBound, type Bound } from '../ssh/files/bound'
import type { LogScriptRequest } from '../commands/containers/common/logs'
import { CRASHED_LONG_AGO, RESTARTED } from './reader'
import type { ContainerReader, LogChannel, LogSink, ShellTarget } from './reader'
import { createRest, type Rest } from './rest'
import type { RunCreate } from '../commands/containers/common/create'
import type { RemovedRead } from '../store/removedContainers'

export interface ContainersWatchOptions {
  servers: () => string[]
  server: (id: string) => Server | undefined
  connection: (id: string) => VerifiedConnection | undefined
  info: (id: string) => ServerInfo | undefined
  admin: Pick<Admin, 'receive' | 'touch'>
  /** 연결 하나의 reader를 만든다. 기본값이 없다: 시험이 빠뜨리면 이 컴퓨터의 docker를 찾게 된다 */
  reader: (server: Server, connection: VerifiedConnection, mac: boolean, rest: Rest) => ContainerReader
  refreshSec: () => number
  normalMin: () => number
  changed: (id: string) => void
  /** 그 서버의 reader를 버렸다(끊김, 잠금, 서버의 바뀜) */
  dropped?: (id: string) => void
  /** 삭제한 것을 확인했다(docker가 됐다고 했거나, 끝을 못 봤는데 다음 목록에 없다) */
  removed?: (id: string, container: Container, read: RemovedRead) => void
  /** 목록을 읽었다. compose 스택을 기억하는 데 쓴다 */
  listed?: (id: string, containers: readonly Container[], reader: ContainerReader, server: string) => void
  clock?: Clock
}

interface Entry {
  bound: Bound
  connection?: VerifiedConnection
  reader?: ContainerReader
  /** 서버마다. 다시 붙어도 이어 쓴다 */
  rest: Rest
  view: ContainersView
  /** 앞의 연결에서 하던 일을 가리는 것. reset이 새로 만든다 */
  stop: AbortController
  cancel?: () => void
  /** 통로를 닫으려고 기다리는 것 */
  idle?: () => void
  /** 차례를 서 있거나 읽는 일의 수 */
  reading: number
  queue: Promise<unknown>
  startedAt: number
  endedAt: number
  /** 마지막 목록에 걸린 시간 */
  listMs: number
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

const fail = (message: string): Result<never> => ({ ok: false, code: 'failed', message })
const DISCONNECTED = '연결이 끊겼어요'

export function createContainersWatch({ servers, server: serverOf, connection, info, admin, reader: makeReader, refreshSec, normalMin, changed, dropped, removed, listed, clock = realClock }: ContainersWatchOptions) {
  const entries = new Map<string, Entry>()
  const wants = new Map<string, Set<{ kind: ContainersWatchKind; visible: () => boolean }>>()
  /** 비밀번호를 확인하는 중. 창을 닫으면 지운다 */
  const asking = new Map<string, symbol>()
  /** 서버 → 컨테이너 → 하는 중인 것. reader를 버려도 남는다 */
  const busy = new Map<string, Map<string, ContainerChange | 'remove'>>()
  /**
   * 띄웠는데 바로 꺼진 것. "서버\n번호"마다. [지우고 다시 띄우기]는 이것만 지운다.
   * server는 그때의 주소·계정·호스트 키, startedAt은 만들 때 본 것, at은 적은 때, up은 켜진 채 보인 첫 때
   */
  const crashed = new Map<string, { server: string; startedAt: string; at: number; up?: { since: number; startedAt: number | undefined } }>()

  /** 적은 지 오래되지 않았는지. 서버의 컨테이너는 이 PC가 자는 동안에도 돌아서 벽시계로 잰다. 시계를 뒤로 돌렸으면 모른다 */
  const recent = ({ at }: { at: number }): boolean => {
    const age = clock.now() - at
    return age >= 0 && age < containerCrashKeepMs
  }

  /** 켜진 채 오래 보인 것은 쓰는 중일 수 있어 뺀다 */
  function seenUp(id: string, containers: readonly Container[]): void {
    for (const c of containers) {
      const one = crashed.get(`${id}\n${c.id}`)
      if (!one) continue
      if (c.state !== 'running') delete one.up
      else if (!one.up || one.up.startedAt !== c.startedAt) one.up = { since: clock.mono(), startedAt: c.startedAt }
      else if (clock.mono() - one.up.since >= containerCrashForgetMs) crashed.delete(`${id}\n${c.id}`)
    }
  }

  /** 삭제를 보냈는데 끝을 못 본 것. "서버\n번호"마다. serverKey는 보낼 때의 주소·계정·호스트 키 */
  const unsure = new Map<string, { serverId: string; serverKey: string; container: Container; read: RemovedRead; since: number }>()
  /** 서버 → project → compose 재배포의 상태. 도는 동안 그 스택은 시작·정지하지 않는다 */
  const redeploys = new Map<string, Map<string, ComposeStatus>>()
  /** 재배포가 다시 만들거나 시작하는 서비스. 없으면 모두. "서버\nproject"마다 */
  const remaking = new Map<string, ReadonlySet<string>>()
  let asleep = false
  let locked = false
  let stopped = false
  const paused = (): boolean => asleep || locked

  /** 지금 그 서버의 주소·계정·호스트 키. 지워진 서버면 없다 */
  const keyOf = (id: string): string | undefined => {
    const server = serverOf(id)
    return server && JSON.stringify(boundTo(server))
  }

  /** 지금 무엇이 보이는지. 탭이 보이면 탭 */
  function seen(id: string): ContainersWatchKind | undefined {
    const visible = [...(wants.get(id) ?? [])].filter((want) => want.visible())
    return visible.some((want) => want.kind === 'tab') ? 'tab' : visible.length > 0 ? 'summary' : undefined
  }

  /** 하던 것을 그만두고 reader를 버린다. 읽어 둔 것은 남는다 */
  function drop(id: string, entry: Entry, to: VerifiedConnection | undefined, reason: string): void {
    if (entry.reader) dropped?.(id)
    entry.stop.abort()
    entry.stop = new AbortController()
    entry.cancel?.()
    entry.cancel = undefined
    entry.idle?.()
    entry.idle = undefined
    entry.reader?.close(reason)
    entry.reader = undefined
    entry.connection = to
    entry.reading = 0
    entry.queue = Promise.resolve()
    entry.startedAt = -Infinity
    entry.endedAt = -Infinity
    entry.listMs = 0
  }

  /** 지금의 서버와 연결에 맞는 것. 서버의 주소·사용자·호스트 키가 바뀌었으면 읽어 둔 것도 버린다 */
  function entryOf(id: string): Entry | undefined {
    const server = serverOf(id)
    let entry = entries.get(id)
    if (entry && (!server || !sameBound(entry.bound, boundTo(server)))) {
      drop(id, entry, undefined, '서버가 지워졌거나 바뀜')
      entries.delete(id)
      entry = undefined
      changed(id)
    }
    if (!server) return undefined
    if (!entry) {
      entry = { bound: boundTo(server), rest: createRest(clock.mono), view: {}, stop: new AbortController(), reading: 0, queue: Promise.resolve(), startedAt: -Infinity, endedAt: -Infinity, listMs: 0 }
      entries.set(id, entry)
    }
    if (paused()) return entry
    const now = connection(id)
    if (now !== entry.connection) {
      const had = entry.connection
      drop(id, entry, now, '연결이 바뀜')
      // 앞의 목록은 두고 마지막 값인 것을 알린다
      if (had && !now && entry.view.containers) {
        entry.view = { ...entry.view, problem: { state: 'failed', why: 'lost' } }
        changed(id)
      }
    }
    return entry
  }

  function turn<T>(entry: Entry, job: () => Promise<T>): Promise<T> {
    entry.reading++
    const { stop } = entry
    entry.cancel?.()
    entry.cancel = undefined
    const mine = entry.queue.then(job)
    entry.queue = mine.catch(() => {})
    return mine.finally(() => {
      if (entry.stop === stop) entry.reading--
    })
  }

  /** 아무도 안 보면 얼마 뒤 통로를 닫는다 */
  function minded(id: string, entry: Entry): void {
    if (seen(id)) {
      entry.idle?.()
      entry.idle = undefined
    } else if (!entry.idle && entry.reader) {
      entry.idle = clock.after(containersIdleCloseMs, () => {
        entry.idle = undefined
        if (!seen(id)) entry.reader?.release('보는 사람이 없음')
      })
    }
  }

  /** 다음 읽기를 잡는다. gap을 주면 앞의 읽기에서 그만큼만 지나면 읽는다(돌아왔을 때) */
  function plan(id: string, gap?: number): void {
    const entry = entries.get(id)
    if (!entry) return
    minded(id, entry)
    entry.cancel?.()
    entry.cancel = undefined
    const mode = seen(id)
    if (stopped || paused() || entry.reading > 0 || !entry.connection || !info(id) || !mode) return
    const { problem } = entry.view
    const due =
      gap !== undefined
        ? entry.startedAt + gap
        : problem && problem.state !== 'failed'
          ? entry.startedAt + containersRecheckMs
          : mode === 'tab'
            ? // 늦은 서버는 적어도 목록에 걸린 시간만큼 쉰다. 사용량의 2초는 docker가 재는 시간이라 세지 않는다
              Math.max(entry.startedAt + refreshSec() * secondMs, entry.endedAt + entry.listMs)
            : entry.startedAt + normalMin() * minuteMs
    const wait = Math.max(0, due - clock.mono())
    // 서버의 글이 스스로 끝날 만큼 쉬면 먼저 닫는다
    if (wait > containerPipeIdleSec * secondMs - containerPipeIdleMarginMs) entry.reader?.release('다음 읽기까지 오래 걸림')
    entry.cancel = clock.after(wait, () => {
      entry.cancel = undefined
      void cycle(id, entry)
    })
  }

  function readerOf(id: string, entry: Entry): ContainerReader {
    entry.reader ??= makeReader(serverOf(id)!, entry.connection!, isMacOs(info(id)!.os), entry.rest)
    return entry.reader
  }

  function applyList(entry: Entry, list: ContainerList): void {
    if (list.state !== 'ok') {
      // docker가 없어졌거나 다른 것을 보면 앞의 목록은 이 서버의 것이 아니다
      entry.view = list.state === 'none' || list.state === 'podman' || list.state === 'remote' ? { problem: list } : { ...entry.view, problem: list }
      return
    }
    // 상한에서 자른 목록에 없는 것은 지워졌다는 뜻이 아니다
    for (const [key, { serverId, serverKey, container, read, since }] of unsure) {
      if (entries.get(serverId) !== entry) continue
      // 그사이 다른 서버를 가리키게 됐으면 그 목록에 없는 것은 삭제의 끝이 아니다
      if (keyOf(serverId) !== serverKey) unsure.delete(key)
      else if (!list.containers.some((c) => c.id === container.id)) {
        if (list.total !== undefined) continue
        removed?.(serverId, container, read)
        unsure.delete(key)
      } else if (clock.mono() - since > containerChangeTimeoutMs) unsure.delete(key)
    }
    const alive = new Set(list.containers.filter((c) => c.state === 'running' || c.state === 'paused' || c.state === 'restarting').map((c) => c.id))
    const usage = Object.fromEntries(Object.entries(entry.view.usage ?? {}).filter(([id]) => alive.has(id)))
    const kept = Object.keys(usage).length > 0
    entry.view = {
      containers: list.containers,
      readAt: clock.now(),
      root: list.root,
      ...(list.total !== undefined && { total: list.total }),
      ...(kept && { usage, usageAt: entry.view.usageAt })
    }
  }

  function applyUsage(entry: Entry, used: ContainerUsages): void {
    if (used.state !== 'ok') {
      entry.view = { ...entry.view, problem: used }
      return
    }
    const alive = new Set((entry.view.containers ?? []).filter((c) => c.state === 'running' || c.state === 'paused' || c.state === 'restarting').map((c) => c.id))
    entry.view = { ...entry.view, usage: Object.fromEntries(used.usage.filter((u) => alive.has(u.id)).map((u) => [u.id, u])), usageAt: clock.now() }
  }

  /** 목록을 읽는다. 그사이 버렸으면 false */
  async function readList(id: string, entry: Entry): Promise<boolean> {
    const { stop } = entry
    const began = clock.mono()
    entry.startedAt = began
    const list = await readerOf(id, entry).list()
    if (entry.stop !== stop) return false
    entry.listMs = clock.mono() - began
    applyList(entry, list)
    if (list.state === 'ok') seenUp(id, list.containers)
    if (list.state === 'ok' && serverOf(id)) listed?.(id, list.containers, readerOf(id, entry), keyOf(id)!)
    changed(id)
    return true
  }

  /** 사용량은 탭이 보일 때만, 도는 것이 있을 때만 */
  async function readUsage(id: string, entry: Entry): Promise<void> {
    const { stop, view } = entry
    if (view.problem || seen(id) !== 'tab' || !view.containers?.some((c) => c.state === 'running' || c.state === 'paused' || c.state === 'restarting')) return
    const used = await readerOf(id, entry).usage()
    if (entry.stop !== stop) return
    applyUsage(entry, used)
    changed(id)
  }

  /** 목록 다음에 사용량 */
  function cycle(id: string, entry: Entry): Promise<void> {
    const { stop } = entry
    return turn(entry, async () => {
      if (entry.stop !== stop) return
      if (await readList(id, entry)) await readUsage(id, entry)
    })
      .catch(() => {})
      .finally(() => {
        if (entry.stop !== stop) return
        entry.endedAt = clock.mono()
        plan(id)
      })
  }

  const ready = (id: string): Entry | undefined => {
    const entry = entryOf(id)
    return entry?.connection && info(id) ? entry : undefined
  }

  function pause(): void {
    for (const [id, entry] of entries) drop(id, entry, undefined, '화면 잠금·잠자기·끄기')
  }

  function resume(delay: number): void {
    if (paused() || stopped) return
    for (const id of [...entries.keys()]) {
      const entry = entryOf(id)
      if (!entry) continue
      if (delay > 0) {
        entry.startedAt = clock.mono()
        plan(id, delay)
      } else plan(id)
    }
  }

  /** 화면 잠금이 풀렸다. 풀린 소식을 놓치면 main이 창에서 진짜 누름을 봤을 때 부른다(index.ts) */
  function used(): void {
    if (!locked) return
    locked = false
    resume(0)
  }

  /** 지금 읽어 둔 목록에 있는 컨테이너의 reader. 없으면 그 까닭 */
  function holding(id: string, containerId: string): { reader: ContainerReader; compose: boolean } | ContainerReadProblem {
    const entry = ready(id)
    if (!entry || paused()) return { state: 'failed', why: 'lost' }
    const found = entry.view.containers?.find((c) => c.id === containerId)
    return found ? { reader: readerOf(id, entry), compose: found.compose !== undefined } : { state: 'gone' }
  }

  const view = (id: string): ContainersView => {
    const now = entries.get(id)?.view ?? {}
    const doing = new Map<string, ContainerBusy>(busy.get(id))
    const stacks = redeploys.get(id)
    // 재배포하는 동안 다시 만들거나 시작하는 서비스가 하는 중. 그대로 두는 것은 평소 상태를 보인다
    for (const c of now.containers ?? []) if (c.compose && !c.compose.oneoff && stacks?.get(c.compose.project) === 'running' && remaking.get(`${id}\n${c.compose.project}`)?.has(c.compose.service) !== false) doing.set(c.id, 'redeploy')
    const replaceable = [...crashed].flatMap(([key, one]) => (key.startsWith(`${id}\n`) && one.server === keyOf(id) && recent(one) ? [key.slice(id.length + 1)] : []))
    if (replaceable.length) return { ...now, replaceable, ...(doing.size && { busy: Object.fromEntries(doing) }), ...(stacks?.size && { redeploys: Object.fromEntries(stacks) }) }
    return doing.size || stacks?.size ? { ...now, ...(doing.size && { busy: Object.fromEntries(doing) }), ...(stacks?.size && { redeploys: Object.fromEntries(stacks) }) } : now
  }

  /** 지금 다시 읽는다. 읽을 수 없는 때(잠금, 끊김)면 아무것도 하지 않고 false */
  async function reread(id: string): Promise<boolean> {
    const entry = ready(id)
    if (!entry || paused() || stopped) return false
    await cycle(id, entry)
    return !entry.view.problem
  }

  /** 하나를 하는 중으로 두고 docker에 시킨다. 끝나면 다시 읽는다. 컨테이너 하나에 한 번에 하나 */
  async function act(id: string, containerId: string, change: ContainerChange | 'remove'): Promise<ChangeResult> {
    const mine = busy.get(id) ?? new Map<string, ContainerChange | 'remove'>()
    if (mine.has(containerId)) return { state: 'busy' }
    const project = entries.get(id)?.view.containers?.find((c) => c.id === containerId)?.compose?.project
    if (project !== undefined && redeploys.get(id)?.get(project) === 'running') return { state: 'busy' }
    const at = holding(id, containerId)
    if ('state' in at) return { state: 'failed', message: at.state === 'gone' ? '그사이 없어진 컨테이너예요' : DISCONNECTED }
    const container = entries.get(id)!.view.containers!.find((c) => c.id === containerId)!
    if (change === 'remove' && !removable(container)) return { state: 'failed', message: '먼저 정지해 주세요' }
    const server = serverOf(id)
    if (server) admin.touch(server)
    busy.set(id, mine.set(containerId, change))
    changed(id)
    let result: ChangeResult
    const sentTo = keyOf(id)!
    try {
      // 지우면 읽을 수 없다. 못 읽어도 지우기는 그대로 하고 모르는 채로 둔다. compose로 만든 것은 파일로 다시 띄우니
      // 그 경로가 이미지의 라벨에서 온 것인지만 본다
      const read: RemovedRead = { server: sentTo }
      if (change === 'remove' && !at.compose) read.revival = await at.reader.revival(containerId).catch(() => undefined)
      else if (change === 'remove' && container.imageId) read.imageLabeled = (await at.reader.imageLabels([container.imageId]).catch(() => undefined))?.get(container.imageId)
      result = await at.reader.change({ change, id: containerId, name: container.name })
      if (change === 'remove') {
        // 도는 중에 목록에서 지운 서버의 것은 적지 않는다
        if (result.state === 'done' && serverOf(id)) removed?.(id, container, read)
        else if (result.state === 'unknown' && serverOf(id)) unsure.set(`${id}\n${containerId}`, { serverId: id, serverKey: sentTo, container, read, since: clock.mono() })
      }
      // 상태는 끝난 뒤에 읽은 것. 읽기 전에 '하는 중'을 풀면 앞의 상태가 잠깐 보인다
      if (result.state !== 'password') await reread(id)
    } catch {
      result = { state: 'unknown' }
    } finally {
      mine.delete(containerId)
      changed(id)
    }
    return result
  }

  /** 띄우는 중인 것: "서버\n이름" */
  const creating = new Set<string>()

  return {
    /** [띄우기]. 이름 하나에 한 번에 하나. 만들었으면 조금 뒤 다시 읽어 바로 꺼졌는지 본다 */
    async run(id: string, { replace, ...wanted }: Omit<RunCreate, 'replace'> & { replace?: string }, env: Buffer, line: string): Promise<RunResult> {
      const run: RunCreate = wanted
      const key = `${id}\n${run.spec.name}`
      if (creating.has(key)) return { state: 'busy' }
      const entry = ready(id)
      if (!entry || paused() || stopped) return { state: 'failed', message: DISCONNECTED }
      if (replace !== undefined) {
        const kept = crashed.get(`${id}\n${replace}`)
        if (!kept || kept.server !== keyOf(id)) return { state: 'failed', message: RESTARTED, restarted: true }
        if (!recent(kept)) return { state: 'failed', message: CRASHED_LONG_AGO, restarted: true }
        run.replace = { id: replace, startedAt: kept.startedAt }
      }
      const server = serverOf(id)
      if (server) admin.touch(server)
      creating.add(key)
      try {
        const sentTo = keyOf(id)!
        const { startedAt, ...result } = await readerOf(id, entry).create(run, env, line)
        // 지웠거나 켜졌던 것이라 두었다
        if (replace !== undefined && (result.state === 'done' || (result.state === 'failed' && result.restarted))) crashed.delete(`${id}\n${replace}`)
        if (result.state === 'password' || !(await reread(id)) || result.state !== 'done') return result
        await new Promise<void>((resolve) => void clock.after(containerRunRecheckMs, resolve))
        if (!(await reread(id))) return result
        const state = entries.get(id)?.view.containers?.find((c) => c.id === result.id)?.state
        if (state !== 'exited' && state !== 'dead' && state !== 'restarting') return result
        crashed.set(`${id}\n${result.id}`, { server: sentTo, startedAt: startedAt ?? '', at: clock.now() })
        changed(id)
        return { state: 'exited', id: result.id }
      } catch {
        return { state: 'unknown' }
      } finally {
        creating.delete(key)
      }
    },

    /**
     * 목록에 있는 컨테이너를 시작·정지·재시작한다. 시작·재시작은 조금 뒤 한 번 더 읽어 바로 꺼졌는지 본다
     */
    async change(id: string, containerId: string, change: ContainerChange): Promise<ChangeResult> {
      // 앱에서 켠 것은 더는 바로 꺼진 것이 아니다. 됐는지 몰라도 지우지 않는 쪽으로
      if (change !== 'stop') crashed.delete(`${id}\n${containerId}`)
      const result = await act(id, containerId, change)
      if (result.state !== 'done' || change === 'stop') return result
      await new Promise<void>((resolve) => void clock.after(containerStartRecheckMs, resolve))
      if (!(await reread(id))) return result
      const state = entries.get(id)?.view.containers?.find((c) => c.id === containerId)?.state
      return state === 'exited' || state === 'dead' || state === 'restarting' ? { state: 'exited' } : result
    },

    /** 목록에 있고 멈춘 컨테이너를 삭제한다 */
    remove: (id: string, containerId: string): Promise<ChangeResult> => act(id, containerId, 'remove'),

    /** 목록에 있는 컨테이너의 로그를 연다 */
    async logs(id: string, containerId: string, request: LogScriptRequest, sink: LogSink, wanted: () => boolean): Promise<LogChannel | ContainerReadProblem> {
      const at = holding(id, containerId)
      return 'state' in at ? at : at.reader.logs({ ...request, id: containerId }, sink, wanted)
    },

    /** 목록에 있고 도는 컨테이너의 셸을 열 준비 */
    async shell(id: string, containerId: string): Promise<ShellTarget | ContainerReadProblem | { state: 'stopped' }> {
      const at = holding(id, containerId)
      if ('state' in at) return at
      if (entries.get(id)!.view.containers!.find((c) => c.id === containerId)!.state !== 'running') return { state: 'stopped' }
      const server = serverOf(id)
      if (server) admin.touch(server)
      return at.reader.shell()
    },

    /** 목록에 있는 컨테이너의 환경변수. 값은 기록하지 않는다 */
    async env(id: string, containerId: string, wanted?: () => boolean, quiet?: boolean): Promise<{ state: 'ok'; env: [string, string][]; image: [string, string][]; compose: boolean } | ContainerReadProblem> {
      const at = holding(id, containerId)
      if ('state' in at) return at
      const server = serverOf(id)
      // 사용자가 탭을 연 것
      if (server) admin.touch(server)
      const got = await at.reader.env(containerId, wanted, quiet)
      return got.state === 'ok' ? { ...got, compose: at.compose } : got
    },

    /** 비밀값을 보여 주기 전의 확인에 쓰는 것. 이름은 읽어 둔 목록의 것 */
    proof(id: string, containerId: string): { name: string; kind: ContainerReader['proofKind']; prove: ContainerReader['prove'] } | ContainerReadProblem {
      const at = holding(id, containerId)
      if ('state' in at) return at
      const { reader } = at
      return { name: entries.get(id)!.view.containers!.find((c) => c.id === containerId)!.name, kind: () => reader.proofKind(), prove: (password, wanted) => reader.prove(password, wanted) }
    },

    view,

    reread,

    /** compose 재배포가 쓸 reader. 읽을 수 없는 때(잠금, 끊김)면 없다. 사용자가 한 일이라 비밀번호의 시간을 다시 센다 */
    compose(id: string, passive = false): ContainerReader | undefined {
      const entry = ready(id)
      if (!entry || paused() || stopped) return undefined
      const server = serverOf(id)
      if (server && !passive) admin.touch(server)
      return readerOf(id, entry)
    },

    /** 지금 그 서버의 주소·계정·호스트 키. 확인한 것이 그대로인지 견준다 */
    serverKey: keyOf,

    /** 그 스택의 컨테이너를 시작·정지하는 중이다 */
    busyIn(id: string, project: string): boolean {
      const doing = busy.get(id)
      return Boolean(doing && entries.get(id)?.view.containers?.some((c) => c.compose?.project === project && doing.has(c.id)))
    },

    /** compose 재배포의 상태. 없으면 지운다. services는 도는 동안 바뀌는 서비스(모르면 없다) */
    mark(id: string, project: string, status: ComposeStatus | undefined, services?: readonly string[]): void {
      if (services) remaking.set(`${id}\n${project}`, new Set(services))
      else remaking.delete(`${id}\n${project}`)
      const mine = redeploys.get(id) ?? new Map<string, ComposeStatus>()
      if (status) redeploys.set(id, mine.set(project, status))
      else mine.delete(project)
      changed(id)
    },

    /** 보기 시작. visible은 그 창이 지금 보이는지. 돌려준 함수를 부르면 그만 본다 */
    want(id: string, kind: ContainersWatchKind, visible: () => boolean): () => void {
      const mine = { kind, visible }
      const set = wants.get(id) ?? new Set()
      wants.set(id, set.add(mine))
      entryOf(id)
      // 탭을 열면 바로. 카드는 읽은 지 얼마 안 됐으면 다음 차례에
      plan(id, seen(id) === 'tab' ? containersMinGapMs : undefined)
      return () => {
        set.delete(mine)
        plan(id)
      }
    },

    /** 창을 가렸거나 다시 보인다 */
    poke: (id: string): void => plan(id, seen(id) === 'tab' ? containersMinGapMs : undefined),

    /** 서버 목록, 연결, 서버 정보, 설정이 바뀌었다 */
    sync(): void {
      if (stopped) return
      const known = new Set(servers())
      for (const id of new Set([...entries.keys(), ...wants.keys()])) {
        if (!known.has(id)) {
          const entry = entries.get(id)
          if (entry) drop(id, entry, undefined, '서버가 지워졌거나 바뀜')
          entries.delete(id)
          wants.delete(id)
          asking.delete(id)
          busy.delete(id)
          redeploys.delete(id)
          for (const [key, one] of unsure) if (one.serverId === id) unsure.delete(key)
        } else if (entryOf(id)) plan(id)
      }
    },

    /** [다시 확인]. 사용자가 한 일이라 기억한 비밀번호의 시간을 다시 센다 */
    async refresh(id: string): Promise<void> {
      const server = serverOf(id)
      const entry = ready(id)
      if (!server || !entry || paused()) return
      admin.touch(server)
      // 도는 것이 있으면 그 답이 곧 온다. 겹쳐 세우지 않는다
      if (entry.reading > 0) return
      entry.rest.retry()
      await cycle(id, entry)
    },

    /** 창에서 받은 비밀번호로 통로를 열고 바로 목록을 읽어 돌려준다. password는 여기서 지운다 */
    async unlock(id: string, password: Buffer): Promise<Result<ContainersView>> {
      const mine = Symbol()
      asking.set(id, mine)
      const server = serverOf(id)
      // 차례를 기다리는 동안 화면을 잠가도 무효가 되게 지금 맡긴다
      const got = server && admin.receive(server, password)
      const wanted = (): boolean => asking.get(id) === mine && (got?.valid() ?? false)
      /** 창을 닫은 것이 아니라 잠겨서 안 보낸 것이면 까닭을 말한다 */
      const cancelled = (): Result<never> => fail(got && !got.valid() && asking.get(id) === mine ? '화면이 잠겨서 비밀번호를 쓰지 않았어요. 다시 넣어 주세요' : '그만뒀어요')
      let entry: Entry | undefined
      try {
        entry = ready(id)
        if (!server || !entry || paused()) return fail(DISCONNECTED)
        const at = entry
        const { stop } = at
        const result = await turn(at, async (): Promise<Result<ContainersView>> => {
          if (at.stop !== stop) return wanted() ? fail(DISCONNECTED) : cancelled()
          if (!wanted()) return cancelled()
          try {
            const opened = await readerOf(id, at).unlock(password, wanted)
            if (!wanted()) {
              at.reader?.release()
              return cancelled()
            }
            if (opened.state !== 'ok') {
              if (opened.state === 'failed') return fail(sudoMessage(undefined))
              at.view = { ...at.view, problem: opened }
              changed(id)
              return fail('관리자 권한으로도 Docker를 읽지 못했어요')
            }
          } catch (error) {
            return wanted() ? fail(sudoMessage(error)) : cancelled()
          }
          admin.touch(server)
          if (!(await readList(id, at))) return fail(DISCONNECTED)
          return { ok: true, value: at.view }
        })
        // 사용량은 기다리게 하지 않는다
        if (result.ok && at.stop === stop) {
          void turn(at, () => readUsage(id, at))
            .catch(() => {})
            .finally(() => {
              if (at.stop !== stop) return
              at.endedAt = clock.mono()
              plan(id)
            })
        }
        return result
      } finally {
        got?.done()
        password.fill(0)
        if (asking.get(id) === mine) asking.delete(id)
        if (entry) plan(id)
      }
    },

    cancel: (id: string): void => void asking.delete(id),

    sleep(): void {
      asleep = true
      pause()
    },

    wake(): void {
      if (!asleep) return
      asleep = false
      resume(wakeReadDelayMs)
    },

    /** 화면 잠금. 열어 둔 관리자 통로를 닫고, 풀 때까지 읽지 않는다 */
    lockScreen(): void {
      locked = true
      pause()
    },

    unlockScreen: used,

    stop(): void {
      stopped = true
      pause()
      entries.clear()
      wants.clear()
    }
  }
}

export type ContainersWatch = ReturnType<typeof createContainersWatch>
