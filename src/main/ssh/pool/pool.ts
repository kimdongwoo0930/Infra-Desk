// 저장한 서버마다 조회 연결 하나를 쥔다. 서버의 상태는 여기서만 정한다.
// 켤 때 자동으로 연결하고, 끊기면 한 번 다시 연결하고, 사용자의 연결 확인이 도는 동안에는 비켜 선다
import type { HostKey, Server } from '../../../shared/models/server'
import type { ServerInfo, ServerStatus } from '../../../shared/models/status'
import { sameLogin } from '../check/draft'
import type { CheckStepOptions } from '../check/steps'
import type { VerifiedConnection } from '../connection/client'
import type { DataService } from '../../store/dataService'
import { autoConnect, type AutoConnect } from './autoConnect'
import { createBoard, type BoardOptions } from './board'
import { hold, type Held } from './holder'
import { autoConnectMax, stableConnectionMs } from '../../config/ssh'

export interface PoolOptions extends BoardOptions {
  data: DataService
  /** 자동 연결을 하고 통과한 연결을 쥔다. 아니면 상태만 둔다 */
  enabled: boolean
  stepOptions: Omit<CheckStepOptions, 'secrets' | 'key'>
  /** 지문을 저장해서 서버 목록이 바뀜 */
  dataChanged: () => void
  maxConnecting?: number
  stableMs?: number
}

export interface Passed {
  connection: VerifiedConnection
  info?: ServerInfo
}

interface State {
  /** 연결했거나 연결해 본 때의 서버 */
  server: Server
  held?: Held
  /** 돌고 있는 자동 연결 */
  auto?: AutoConnect
  /** 사용자의 연결 확인이 도는 중 */
  checking: boolean
  /** 확인을 시작하기 전의 상태. 그만두면 되돌린다 */
  before?: ServerStatus
  /** 마지막으로 정해진 상태. "확인 중"은 남기지 않는다 */
  settled?: ServerStatus
  /** 끊기자마자 다시 연결한 연결이다. 곧 또 끊기면 거듭하지 않는다 */
  quickRetried: boolean
}

export function createPool({ data, enabled, stepOptions, dataChanged, statusesChanged, infosChanged, maxConnecting = autoConnectMax, stableMs = stableConnectionMs }: PoolOptions) {
  const board = createBoard({ statusesChanged, infosChanged })
  const states = new Map<string, State>()
  /** 차례를 기다리는 서버 */
  const waiting = new Set<string>()
  let connecting = 0
  let closed = false

  function stateOf(id: string): State | undefined {
    const known = states.get(id)
    if (known || closed) return known
    const server = data.servers.get(id)
    if (!server) return undefined
    const state: State = { server, checking: false, quickRetried: false }
    states.set(id, state)
    return state
  }

  function show(id: string, state: State, status: ServerStatus | undefined): void {
    if (status?.kind !== 'checking') state.settled = status
    board.set(id, status)
  }

  function hostKeyPassed(id: string, hostKey: HostKey): void {
    void data.servers.setHostKey(id, hostKey).then((result) => {
      if (result.ok && result.value) dataChanged()
    })
  }

  /** 3-2에서 간격을 두고 다시 연결할 때를 여기서 정한다 */
  function gaveUp(_id: string, _status: ServerStatus | undefined): void {}

  function connect(id: string): void {
    const state = stateOf(id)
    if (!enabled || closed || !state || state.checking || state.auto || state.held) return
    waiting.add(id)
    board.set(id, { kind: 'checking' })
    pump()
  }

  function pump(): void {
    for (const id of waiting) {
      if (connecting >= maxConnecting) return
      waiting.delete(id)
      start(id)
    }
  }

  function start(id: string): void {
    const state = states.get(id)
    const server = data.servers.get(id)
    if (!state || !server) return
    state.server = server
    connecting++
    const attempt: AutoConnect = autoConnect({
      server,
      data,
      stepOptions,
      hostKeyPassed: (hostKey) => hostKeyPassed(id, hostKey),
      // 그만둔 시도의 연결은 받지 않는다
      handOver: (connection, info) => state.auto === attempt && take(id, state, { connection, info })
    })
    state.auto = attempt
    void attempt.done
      .catch(() => undefined)
      .then((status) => {
        connecting--
        // 통과했으면 take()가 비웠고, 그만뒀으면 그만둔 쪽이 비웠다
        if (state.auto === attempt) {
          state.auto = undefined
          show(id, state, status)
          gaveUp(id, status)
        }
        pump()
      })
  }

  function stopAuto(id: string, state: State): void {
    waiting.delete(id)
    const { auto } = state
    state.auto = undefined
    auto?.cancel()
  }

  function release(state: State): void {
    const { held } = state
    state.held = undefined
    held?.close()
  }

  /** 통과한 연결을 받는다. 앞의 것은 닫는다. 받지 않으면 false */
  function take(id: string, state: State, { connection, info }: Passed): boolean {
    if (!enabled || closed || states.get(id) !== state) return false
    release(state)
    state.auto = undefined
    state.held = hold(connection, (keyChanged, lasted) => lost(id, state, keyChanged, lasted))
    board.setInfo(id, info)
    show(id, state, { kind: 'connected' })
    return true
  }

  function lost(id: string, state: State, keyChanged: boolean, lasted: number): void {
    state.held = undefined
    const at = Date.now()
    // 다른 키를 내밀어 끊긴 것은 다시 시도하지 않는다
    if (keyChanged) {
      const status: ServerStatus = { kind: 'key-changed', since: at }
      if (state.checking) state.before = status
      else show(id, state, status)
      return
    }
    board.lost(id, at)
    // 확인이 도는 중이면 그 결과를 따른다. 그만두면 그때 다시 연결한다
    if (state.checking) return
    if (lasted >= stableMs) state.quickRetried = false
    if (state.quickRetried) {
      const status: ServerStatus = { kind: 'unreachable', since: at, reason: 'refused' }
      show(id, state, status)
      return gaveUp(id, status)
    }
    state.quickRetried = true
    connect(id)
  }

  function remove(id: string, state: State): void {
    stopAuto(id, state)
    release(state)
    states.delete(id)
    board.forget(id)
  }

  return {
    enabled,

    /** 저장한 서버 모두에 연결한다 */
    start(): void {
      for (const server of data.servers.list()) connect(server.id)
    },

    statuses: board.statuses,
    infos: board.infos,
    hostKeyPassed,

    /** 사용자의 연결 확인이 시작됐다. 자동 연결은 그만둔다 */
    checkStarted(id: string): void {
      const state = stateOf(id)
      if (!state) return
      stopAuto(id, state)
      if (!state.checking) state.before = state.settled
      state.checking = true
      board.set(id, { kind: 'checking' })
    },

    checkProgress(id: string, status: ServerStatus | undefined): void {
      const state = states.get(id)
      if (state?.checking) show(id, state, status ?? state.before)
    },

    /** 끝난 확인의 결과를 이어받는다. 통과가 아니면 쥐고 있던 연결도 닫는다 */
    checkFinished(id: string, status: ServerStatus | undefined): void {
      const state = states.get(id)
      if (!state) return
      const next = status ?? state.before
      state.checking = false
      state.before = undefined
      if (next?.kind !== 'connected') release(state)
      else state.quickRetried = false
      show(id, state, next)
      // 통과했는데 쥔 것이 없으면(받기 전에 끊김) 다시 연결한다
      if (next?.kind === 'connected' && !state.held) connect(id)
    },

    /** 끝나기 전에 그만둔 확인. status가 없으면 앞 상태로 */
    checkCancelled(id: string, status?: ServerStatus): void {
      const state = states.get(id)
      if (!state?.checking) return
      const next = status ?? state.before
      state.checking = false
      state.before = undefined
      show(id, state, next)
      // 연결돼 있었는데 그사이 끊겼거나, 첫 자동 연결이 끝나기 전이었다
      if (!state.held && (!next || next.kind === 'connected')) connect(id)
    },

    /** 사용자의 확인에서 통과한 연결. 받지 않으면 false */
    adopt(id: string, passed: Passed): boolean {
      const state = states.get(id)
      return state ? take(id, state, passed) : false
    },

    /** 추가해서 막 저장한 서버. status는 저장 전 확인의 결과, passed는 그때의 연결 */
    saved(id: string, status: ServerStatus | undefined, passed?: Passed): void {
      const state = stateOf(id)
      if (!state) return void passed?.connection.close()
      if (passed && take(id, state, passed)) return
      passed?.connection.close()
      // 통과하지 않은 결과는 그대로 둔다. 확인하지 않았거나 연결이 남지 않았으면 지금 연결한다
      if (status && status.kind !== 'connected') show(id, state, status)
      else if (enabled) connect(id)
      else show(id, state, status)
    },

    /** 서버 목록이 바뀐 뒤에 부른다. 삭제했거나 접속 정보가 바뀐 서버의 연결은 닫는다 */
    serversChanged(): void {
      const servers = new Map(data.servers.list().map((s) => [s.id, s]))
      for (const [id, state] of states) {
        const now = servers.get(id)
        if (!now) remove(id, state)
        else if (!sameLogin(state.server, now)) {
          stopAuto(id, state)
          release(state)
          state.server = now
          state.quickRetried = false
          state.settled = undefined
          board.forget(id)
          connect(id)
        } else state.server = now
      }
    },

    /** 앱을 끌 때 */
    closeAll(): void {
      closed = true
      for (const [id, state] of states) {
        stopAuto(id, state)
        release(state)
      }
      states.clear()
    }
  }
}

export type Pool = ReturnType<typeof createPool>
