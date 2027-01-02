// 저장한 서버마다 조회 연결 하나를 쥔다. 서버의 상태는 여기서만 정한다.
// 켤 때 자동으로 연결하고, 끊기면 한 번 다시 연결하고, 사용자의 연결 확인이 도는 동안에는 비켜 선다.
// "응답 없음"만 간격을 두고 다시 한다. 잠자기와 네트워크 소식은 밖에서 받는다 (Electron을 가져오지 않는다)
import type { HostKey, Server } from '../../../shared/models/server'
import type { ServerInfo, ServerStatus } from '../../../shared/models/status'
import { isTailscaleName } from '../../../shared/rules/serverRules'
import { distrusted, sameLogin } from '../check/draft'
import { CHANGED_WHILE_CONNECTED, DROPPED, DROPPED_TWICE, OFFLINE, RECONNECTED } from '../check/reasons'
import type { CheckStepOptions } from '../check/steps'
import { agentIdentity, checkAgentSocket } from '../connection/agentSocket'
import type { VerifiedConnection } from '../connection/client'
import type { DataService } from '../../store/dataService'
import { createSignLine, userAsking, type SignLine } from '../connection/signLine'
import { createAgentGate, type Turn } from './agentGate'
import { autoConnect, type AutoConnect } from './autoConnect'
import { createAttempts } from './attempts'
import { createBoard, type BoardOptions } from './board'
import { hold, type Held } from './holder'
import { retryDelayMs } from './retry'
import type { Connected } from './userConnect'
import {
  autoConnectMax,
  graceRetryMs,
  networkPollMs,
  stableConnectionMs,
  wakeGraceMs,
  wakeProbeMs,
  addressChangeMinMs,
  dropQuickMs,
  lostGraceMs,
  wokeReturnMs,
  agentSignsMax,
  agentSignWindowMs
} from '../../config/ssh'
import { minuteMs } from '../../../shared/config/time'

export interface PoolOptions extends BoardOptions {
  data: DataService
  /** 자동 연결을 하고 통과한 연결을 쥔다. 아니면 상태만 둔다 */
  enabled: boolean
  stepOptions: Omit<CheckStepOptions, 'secrets' | 'key'>
  /** 지문을 저장해서 서버 목록이 바뀜 */
  dataChanged: () => void
  /** 깨어나거나 네트워크가 바뀌어 연결들을 살필 때. 터미널의 연결도 살핀다 */
  resumed?: () => void
  /** 서버 목록이 바뀌었을 때 */
  listChanged?: () => void
  /** 연결해 본 것이 하나 더 생겼다 */
  attempted?: (serverId: string) => void
  /**
   * 살아 있던 조회 연결이 뜻밖에 끊겼다. 우리가 닫은 것(사용자, 주소 수정), 잠자기, 이 컴퓨터가 오프라인이거나
   * 네트워크를 옮긴 것, Tailscale이 꺼진 것은 세지 않는다
   */
  dropped?: (serverId: string) => void
  /** 접속 정보가 바뀌어 앞의 연결과 상태를 버렸다 */
  loginChanged?: (serverId: string) => void
  /** 서버의 조회 연결이 연결됐다. 그 연결로 할 일이 있는 쪽 */
  connected?: (serverId: string, connection: VerifiedConnection) => void
  /** 이 컴퓨터에 네트워크가 있는지. 있다고 인터넷이 된다는 뜻은 아니다 */
  isOnline?: () => boolean
  /** 이 컴퓨터가 지금 붙어 있는 네트워크를 나타내는 글. 달라지면 네트워크가 바뀐 것이다 */
  networkKey?: () => string
  addressMinMs?: number
  maxConnecting?: number
  stableMs?: number
  lostMs?: number
  quickDropMs?: number
  wokeMs?: number
  probeMs?: number
  pollMs?: number
  /** agent의 서명 차례. 연결 확인과 같은 것을 준다 */
  signLine?: SignLine
  /** agent에 서명을 부탁하는 횟수를 세는 시간 */
  agentWindowMs?: number
}

export interface Passed {
  connection: VerifiedConnection
  info?: ServerInfo
  /** 로그인 단계의 주의 글 */
  notes?: string[]
  /** 이 로그인에서 agent가 서명함 */
  signed?: boolean
}

interface State {
  /** 연결했거나 연결해 본 때의 서버 */
  server: Server
  held?: Held
  /** held의 연결 */
  connection?: VerifiedConnection
  /** 쥔 연결의 로그인에서 나온 주의 글 */
  notes?: string[]
  /** 돌고 있는 자동 연결 */
  auto?: AutoConnect
  /** 그 자동 연결을 시작한 때의 네트워크 */
  autoKey?: string
  /** 조용히 다시 확인하는 중인 "지문 바뀜". 지문을 통과하지 못하면 이대로 둔다 */
  keep?: ServerStatus
  /** 사용자의 연결 확인이 도는 중 */
  checking: boolean
  /** 확인을 시작하기 전의 상태. 그만두면 되돌린다 */
  before?: ServerStatus
  /** 마지막으로 정해진 상태. "확인 중"은 남기지 않는다 */
  settled?: ServerStatus
  /** 끊기자마자 다시 연결한 연결이다. 곧 또 끊기면 거듭하지 않는다 */
  quickRetried: boolean
  /** 저절로 다시 해 본 횟수. 연결이 오래 유지된 뒤에만 0으로 */
  retries: number
  /** 다음에 다시 해 볼 예약 */
  timer?: NodeJS.Timeout
  /** 서버가 끊은 뒤 이때까지의 실패는 "응답 없음"으로 바꾸지 않는다 */
  graceUntil?: number
  /** 거듭 끊겨서 멈춘 적이 있고 아직 오래 붙어 있지 못했다. 처음 끊긴 때 */
  flapping?: number
  /** flapping인 서버가 다시 붙은 뒤 오래 붙어 있는지 재는 예약 */
  steady?: NodeJS.Timeout
  /** Tailscale이 켜진 것을 보고 마지막으로 다시 연결한 때 */
  reattachedAt?: number
  /** 터미널이 알려 줘서 마지막으로 다시 연결한 때 */
  lookedAt?: number
  /** 도는 자동 연결의 agent 차례 */
  turn?: Turn
  /** 다음 자동 연결은 사용자가 누른 것. agent 서명을 세지 않는다 */
  pressed?: boolean
  /** 같은 agent가 승인되지 않아 멈춤. 그 agent로 로그인이 되면 이어서 연결한다 */
  agentHeld?: boolean
}

/** 지문을 통과해야 나오는 상태 */
const pastHostKey = (status: ServerStatus | undefined): boolean =>
  status?.kind === 'connected' || status?.kind === 'auth-failed' || status?.kind === 'input-needed'

/**
 * 조용히 다시 확인한 "지문 바뀜"의 결과. 지문을 통과하지 못했으면 그대로 두되,
 * 막은 이유가 달라졌으면 언제부터인지만 두고 이유와 글을 바꾼다
 */
function kept(keep: ServerStatus, status: ServerStatus | undefined): ServerStatus | undefined {
  if (pastHostKey(status)) return status
  if (keep.kind === 'key-changed' && status?.kind === 'key-changed' && status.reason !== keep.reason) return { ...status, since: keep.since }
  return keep
}

/** 저절로 다시 연결해도 되는 상태. 아직 정해진 것이 없거나, 응답 없음이거나, 연결돼 있었거나, Tailscale이 꺼져 있었다 */
const retryable = (status: ServerStatus | undefined): boolean =>
  !status || status.kind === 'unreachable' || status.kind === 'connected' || status.kind === 'tailscale-off'

export function createPool({ data, enabled, stepOptions, dataChanged, resumed, listChanged, connected, attempted, dropped, loginChanged, statusesChanged, infosChanged, maxConnecting = autoConnectMax, stableMs = stableConnectionMs, isOnline = () => true, probeMs = wakeProbeMs, pollMs = networkPollMs, lostMs = lostGraceMs, quickDropMs = dropQuickMs, wokeMs = wokeReturnMs, networkKey = () => '', addressMinMs = addressChangeMinMs, agentWindowMs = agentSignWindowMs, signLine = createSignLine() }: PoolOptions) {
  const board = createBoard({ statusesChanged, infosChanged })
  const attempts = createAttempts((id) => attempted?.(id))
  const states = new Map<string, State>()
  /** 차례를 기다리는 서버 */
  const waiting = new Set<string>()
  let connecting = 0
  let closed = false
  let asleep = false
  let online = true
  /** 마지막으로 살핀 때의 네트워크 */
  let seenKey = ''
  /** 마지막으로 다시 살핀(resume) 때 */
  let resumedAt = -Infinity
  /** 살핀 뒤 한 번이라도 네트워크가 달라졌다. 차례를 기다리는 사이에 돌아와도 살핀다 */
  let moved = false
  /** 네트워크가 곧바로 또 바뀌어 미뤄 둔 다시 살피기 */
  let deferred: NodeJS.Timeout | undefined
  /** 이때까지의 첫 "네트워크가 돌아옴"은 미루지 않는다. 깨어나며 Wi-Fi가 잠깐 끊기는 일이 흔하다 */
  let wokeUntil = 0
  /** 이때까지의 실패는 "응답 없음"으로 바꾸지 않는다 */
  let graceUntil = 0
  /** 깨어나거나 네트워크가 돌아온 뒤 이때까지는 "Tailscale 꺼짐"이라고 하지 않는다. Tailscale은 몇 초 늦게 붙는다 */
  let attachUntil = 0
  const tailscaleOn = stepOptions.tailscaleOn ?? (() => true)
  let poll: NodeJS.Timeout | undefined
  const gate = createAgentGate({ max: agentSignsMax, windowMs: agentWindowMs, line: signLine })
  const pressedAsking = userAsking(signLine)
  /** 횟수를 다 써서 멈춘 것. 화면이 승인을 받지 못한 것과 다르게 말한다 */
  const spent: ServerStatus = { kind: 'input-needed', need: 'agent', limit: { signs: agentSignsMax, minutes: Math.round(agentSignWindowMs / minuteMs) } }

  /** 서버가 쓰는 agent. gate가 막음을 두는 열쇠와 같다. agent를 쓰지 않거나 붙을 수 없으면 undefined */
  function socketOf({ auth }: Server): string | undefined {
    if (auth.kind !== 'agent') return undefined
    let path = stepOptions.agentSocket()
    if (auth.identityAgent) {
      const checked = checkAgentSocket(auth.identityAgent, stepOptions.home())
      path = checked.ok ? checked.path : undefined
    }
    return path === undefined ? undefined : agentIdentity(path)
  }

  /** 그 agent가 서명해서 로그인이 됐다. 승인되지 않아 멈췄던 서버를 이어서 연결한다 */
  function agentPassed(server: Server): void {
    const socket = socketOf(server)
    if (socket === undefined) return
    gate.passed(socket)
    for (const [id, state] of states) {
      const kind = state.settled?.kind
      if (!state.agentHeld || (kind !== 'input-needed' && kind !== 'auth-failed') || socketOf(state.server) !== socket) continue
      state.agentHeld = false
      connect(id)
    }
  }

  function stateOf(id: string): State | undefined {
    const known = states.get(id)
    if (known || closed) return known
    const server = data.servers.get(id)
    if (!server) return undefined
    const state: State = { server, checking: false, quickRetried: false, retries: 0 }
    states.set(id, state)
    syncPoll()
    return state
  }

  /** 쥔 연결의 "연결됨". 언제부터인지와 주의 글은 그 연결의 것이다 */
  const connectedBy = ({ held, notes, flapping }: State & { held: Held }): ServerStatus => ({
    kind: 'connected',
    since: held.since,
    ...(flapping !== undefined && { unsteady: true }),
    ...(notes && notes.length > 0 && { notes })
  })

  function show(id: string, state: State, given: ServerStatus | undefined): void {
    const status = given?.kind === 'connected' && state.held ? connectedBy(state as State & { held: Held }) : given
    if (status?.kind !== 'checking') state.settled = status
    board.set(id, status)
  }

  function hostKeyPassed(id: string, hostKey: HostKey, at: Server): void {
    void data.servers.setHostKey(id, hostKey, at).then((result) => {
      if (!result.ok || !result.value) return
      dataChanged()
      // 지문이 바뀌었으면 옛 지문의 서버에 맺은 연결(조회, 파일, 전송, 터미널)을 닫는다
      api.serversChanged()
    })
  }

  const clearRetry = (state: State): void => {
    clearTimeout(state.timer)
    state.timer = undefined
  }

  function later(state: State, ms: number, work: () => void): void {
    clearRetry(state)
    if (closed || asleep) return
    state.timer = setTimeout(() => {
      state.timer = undefined
      work()
    }, ms)
  }

  /** 네트워크가 꺼졌을 때의 상태. 예약하지 않고, 돌아오면 바로 다시 한다 */
  const offline = (): ServerStatus => ({ kind: 'unreachable', since: Date.now(), reason: 'offline', ...OFFLINE })

  /**
   * 정해진 결과를 보여준다. "응답 없음"이면 다음에 다시 할 때를 여기서 정한다.
   * 그 밖의 결과는 사용자가 누를 때까지 그대로 둔다
   */
  function settle(id: string, state: State, status: ServerStatus | undefined): void {
    clearRetry(state)
    if (status?.kind === 'tailscale-off' && enabled && Date.now() < attachUntil) {
      board.set(id, { kind: 'checking' })
      return later(state, graceRetryMs, () => connect(id))
    }
    if (status?.kind !== 'unreachable' || !enabled) return show(id, state, status)
    checkNetwork()
    if (!online) return show(id, state, offline())
    // 'dropped'는 로그인까지 한 뒤의 끊김이다. 유예로 거듭하면 몇 초마다 로그인하게 된다
    if (status.reason !== 'dropped' && Date.now() < Math.max(graceUntil, state.graceUntil ?? 0)) {
      // 막 깨어났거나 네트워크가 막 돌아왔거나 서버가 막 끊었다. 잠깐 뒤에 다시 하고, 그동안은 보이던 것을 둔다
      board.failedAt(id, status.since)
      // 네트워크가 돌아온 뒤에는 "네트워크가 없어요"를 남기지 않는다
      const { settled } = state
      board.set(id, settled?.kind === 'unreachable' && settled.reason !== 'offline' ? settled : { kind: 'checking' })
      return later(state, graceRetryMs, () => connect(id))
    }
    const delay = retryDelayMs(state.retries, data.settings.get().servers.retryMaxMin)
    show(id, state, { ...status, nextCheckAt: Date.now() + delay })
    later(state, delay, () => {
      state.retries++
      connect(id)
    })
  }

  /** 네트워크가 꺼졌거나 돌아온 것을 알아챈다 */
  function checkNetwork(): void {
    const now = isOnline()
    if (now === online) return
    online = now
    if (now) return resumeSoon()
    cancelDeferred()
    for (const [id, state] of states) {
      // 쥔 연결은 바로 닫지 않는다. 돌아왔을 때 살핀다
      if (state.checking || state.held) continue
      interrupt(id, state)
      if (retryable(state.settled)) show(id, state, offline())
    }
  }

  /** 꺼지지 않고 다른 네트워크로 옮긴 것(다른 Wi-Fi, Tailscale을 켬) */
  function checkAddress(): void {
    checkNetwork()
    if (!online) return
    // 너무 자주 바뀌면 다음 차례에 본다
    moved ||= networkKey() !== seenKey
    if (!deferred && moved && performance.now() - resumedAt >= addressMinMs) resume(false, false)
    reattach()
  }

  /**
   * Tailscale이 켜졌으면 "Tailscale 꺼짐"인 서버를 바로 다시 연결한다. 로그인을 보낸 적이 없어 30초를 기다리지 않고,
   * 깜빡이는 때를 위해 서버마다 그 간격에 한 번. 그 간격을 기다리는 동안은 곧 확인한다고 알린다. 막 켜져 길이 덜 열렸을 수 있어 잠깐은 실패를 거듭 본다
   */
  function reattach(): void {
    const on = tailscaleOn()
    for (const [id, state] of states) {
      const { settled } = state
      if (settled?.kind !== 'tailscale-off' || state.checking || state.auto || state.timer || waiting.has(id)) continue
      const soon = on && performance.now() - (state.reattachedAt ?? -Infinity) < addressMinMs
      if (soon !== Boolean(settled.returning) && (soon || !on)) show(id, state, { kind: 'tailscale-off', since: settled.since, ...(soon && { returning: true }) })
      if (!on || soon) continue
      state.reattachedAt = performance.now()
      state.graceUntil = Date.now() + lostMs
      connect(id)
    }
  }

  function cancelDeferred(): void {
    clearTimeout(deferred)
    deferred = undefined
  }

  /**
   * 네트워크가 돌아왔다. 깜빡이는 Wi-Fi에서 거듭 로그인하지 않게, 앞에서 살핀 지 얼마 안 됐으면
   * 그때까지 기다렸다 한 번 한다. 그동안 "네트워크가 없어요"라고 적힌 서버는 사실대로 바꾼다
   */
  function resumeSoon(): void {
    cancelDeferred()
    const wait = resumedAt + addressMinMs - performance.now()
    const now = Date.now() < wokeUntil
    wokeUntil = 0
    if (now || wait <= 0) return resume()
    deferred = setTimeout(() => {
      deferred = undefined
      checkNetwork()
      if (online) resume(true)
    }, wait)
    deferred.unref()
    for (const [id, state] of states) {
      const { settled } = state
      if (state.checking || state.held || settled?.kind !== 'unreachable' || settled.reason !== 'offline') continue
      show(id, state, { ...settled, ...RECONNECTED, nextCheckAt: Date.now() + wait, returning: true })
    }
  }

  /** 예약과 돌고 있는 자동 연결을 멈춘다. 다시 확인하던 것은 앞 상태를 보여준다 */
  function interrupt(id: string, state: State): void {
    clearRetry(state)
    stopAuto(id, state)
    if (board.get(id)?.kind === 'checking' && !retryable(state.settled)) board.set(id, state.settled)
  }

  /**
   * 잠에서 깨거나 네트워크가 바뀐 뒤. 쥔 연결은 살피고, 응답 없던 서버는 바로 다시 한다.
   * "지문 바뀜"은 화면을 둔 채 한 번 다시 확인한다. 저장한 지문과 같을 때만 로그인까지 간다
   */
  function resume(late = false, returned = true): void {
    cancelDeferred()
    resumedAt = performance.now()
    seenKey = networkKey()
    moved = false
    graceUntil = Date.now() + wakeGraceMs
    resumed?.()
    // 주소만 바뀐 것(Tailscale을 끈 것도)은 꺼짐을 바로 말한다
    if (returned) attachUntil = graceUntil
    for (const [id, state] of states) {
      if (state.checking) continue
      // 미뤄 둔 차례에는 돌아온 뒤 시작한 연결을 끊지 않는다. 로그인이 두 번 간다
      if (late && (waiting.has(id) || (state.auto && state.autoKey === networkKey()))) continue
      if (state.held) state.held.probe(probeMs)
      else if (retryable(state.settled)) {
        stopAuto(id, state)
        connect(id)
      } else if (state.settled?.kind === 'key-changed') {
        stopAuto(id, state)
        state.keep = state.settled
        connect(id)
      }
    }
  }

  /** 서버가 있고 깨어 있는 동안만 네트워크를 본다 */
  function syncPoll(): void {
    const wanted = enabled && !closed && !asleep && states.size > 0
    if (wanted && !poll) {
      poll = setInterval(checkAddress, pollMs)
      poll.unref()
    } else if (!wanted) {
      clearInterval(poll)
      poll = undefined
    }
  }

  function connect(id: string): void {
    const state = stateOf(id)
    if (!enabled || closed || asleep || !state || state.checking || state.auto || state.held) return
    clearRetry(state)
    checkNetwork()
    // 네트워크가 돌아온 것을 방금 알았으면 그 안에서 이미 시작했다
    if (state.auto || waiting.has(id)) return
    if (!online) {
      if (state.keep) return void (state.keep = undefined)
      return show(id, state, offline())
    }
    waiting.add(id)
    if (!state.keep) board.set(id, { kind: 'checking' })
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
    state.autoKey = networkKey()
    const { pressed } = state
    state.pressed = false
    // 정한 횟수를 다 썼으면 서버에 붙지도 않는다
    if (!pressed && server.auth.kind === 'agent' && gate.exhausted(id)) {
      // "지문 바뀜"을 다시 확인하던 것이면 그 경고를 둔다. 지문을 다시 확인하기 전에는 바꾸지 않는다
      const { keep } = state
      state.keep = undefined
      return settle(id, state, keep ?? spent)
    }
    connecting++
    // agent의 차례를 기다리는 동안은 다른 서버에 자리를 내준다
    const turn = pressed
      ? undefined
      : gate.turn(id, {
          parked: () => {
            connecting--
            queueMicrotask(pump)
          },
          resumed: () => void connecting++
        })
    state.turn = turn
    const attempt: AutoConnect = autoConnect({
      server,
      data,
      stepOptions,
      hostKeyPassed: (hostKey) => hostKeyPassed(id, hostKey, server),
      // 사용자가 누른 것은 세지 않지만 차례는 같이 선다
      asking: turn?.ask ?? pressedAsking,
      // 그만둔 시도의 연결은 받지 않는다
      handOver: (connection, info, notes, signed) => {
        const taken = state.auto === attempt && take(id, state, { connection, info, notes, signed })
        if (taken) attempts.record(id, { kind: 'connected', since: Date.now() })
        return taken
      }
    })
    state.auto = attempt
    void attempt.done
      .catch(() => undefined)
      .then((status) => {
        // 그만둔 시도는 결과가 없다. 승인되지 않은 것으로 치지 않는다. 기다리던 것이면 자리를 다시 가져온 뒤에 내놓는다
        if (turn?.end(status === undefined)) state.agentHeld = true
        connecting--
        // 통과했으면 take()가 비웠고, 그만뒀으면 그만둔 쪽이 비웠다
        if (state.auto === attempt) {
          const { keep } = state
          state.auto = state.keep = undefined
          const result = turn?.spent && status?.kind === 'input-needed' && status.need === 'agent' ? spent : status
          attempts.record(id, result)
          settle(id, state, keep ? kept(keep, result) : result)
        }
        pump()
      })
  }

  function stopAuto(id: string, state: State): void {
    waiting.delete(id)
    const { auto } = state
    state.auto = state.keep = state.turn = undefined
    state.pressed = false
    auto?.cancel()
  }

  /** 연결이 오래 유지됐으면 다음에 끊겼을 때 처음 간격부터 */
  function ended(state: State, held: Held): void {
    if (Date.now() - held.since < stableMs) return
    state.retries = 0
    state.quickRetried = false
  }

  function release(state: State): void {
    const { held } = state
    if (!held) return
    state.held = undefined
    clearTimeout(state.steady)
    ended(state, held)
    held.close()
  }

  /** 통과한 연결을 받는다. 앞의 것은 닫는다. 받지 않으면 false */
  function take(id: string, state: State, { connection, info, notes, signed }: Passed): boolean {
    if (!enabled || closed || states.get(id) !== state) return false
    release(state)
    clearRetry(state)
    state.auto = state.keep = undefined
    const held: Held = hold(connection, (keyChanged, lasted, silent) => lost(id, state, held, keyChanged, lasted, silent))
    state.held = held
    // 아래의 알림을 받는 쪽이 connection()을 바로 부른다. 앞의 끊긴 것을 주지 않게 먼저 바꾼다
    state.connection = connection
    state.notes = notes
    state.graceUntil = undefined
    clearTimeout(state.steady)
    if (state.flapping !== undefined) {
      state.steady = setTimeout(() => {
        state.flapping = undefined
        if (state.held === held && !state.checking) show(id, state, connectedBy(state as State & { held: Held }))
      }, stableMs)
      state.steady.unref()
    }
    board.setInfo(id, info)
    show(id, state, { kind: 'connected', since: held.since })
    connected?.(id, connection)
    state.agentHeld = false
    // agent를 쓰지 않고 된 로그인(none 등)은 승인받은 것이 아니다
    if (signed) agentPassed(state.server)
    return true
  }

  function lost(id: string, state: State, held: Held, keyChanged: boolean, lasted: number, silent: boolean): void {
    state.held = undefined
    clearTimeout(state.steady)
    ended(state, held)
    const at = Date.now()
    // 다른 키를 내밀어 끊긴 것은 다시 시도하지 않는다
    if (keyChanged) {
      const status: ServerStatus = { kind: 'key-changed', since: at, reason: 'changed-app', detail: CHANGED_WHILE_CONNECTED }
      if (state.checking) state.before = status
      else show(id, state, status)
      return
    }
    // 깨어나거나 네트워크가 바뀐 뒤 살펴서 안 것(graceUntil)은 그때의 일이다
    const tailscaleDown = (state.server.viaTailscale || isTailscaleName(state.server.host)) && !tailscaleOn()
    if (!asleep && at >= graceUntil && isOnline() && networkKey() === seenKey && !tailscaleDown) dropped?.(id)
    // 오래 붙어 있은 적이 없으면 "언제부터"는 처음 끊긴 때 그대로
    if (lasted >= stableMs) state.flapping = undefined
    board.lost(id, state.flapping ?? at)
    // 확인이 도는 중이면 그 결과를 따른다. 그만두면 그때 다시 연결한다. 잠든 동안의 것은 깨어나서 한다
    if (state.checking || asleep) return
    checkNetwork()
    if (!online) return show(id, state, offline())
    // Tailscale을 꺼서 끊긴 것은 서버가 끊은 것으로 치지 않는다
    if (isTailscaleName(state.server.host) && !tailscaleOn()) {
      state.graceUntil = undefined
      return settle(id, state, { kind: 'tailscale-off', since: at })
    }
    if (state.quickRetried) {
      state.graceUntil = undefined
      state.flapping ??= at
      const why = lasted < quickDropMs ? DROPPED : DROPPED_TWICE
      return settle(id, state, { kind: 'unreachable', since: state.flapping, reason: 'dropped', ...why })
    }
    state.quickRetried = true
    // 답이 없어서 끊긴 것은 이미 신호를 여러 번 기다렸다
    state.graceUntil = silent ? undefined : at + lostMs
    connect(id)
  }

  function remove(id: string, state: State): void {
    clearRetry(state)
    stopAuto(id, state)
    release(state)
    states.delete(id)
    gate.reset(id)
    board.forget(id)
    attempts.forget(id)
    syncPoll()
  }

  /** 접속 정보가 바뀌었다. 앞의 연결과 상태를 버린다 */
  function reset(id: string, state: State, now: Server): void {
    clearRetry(state)
    stopAuto(id, state)
    release(state)
    state.server = now
    state.quickRetried = false
    state.retries = 0
    state.graceUntil = state.flapping = undefined
    state.settled = state.lookedAt = undefined
    state.agentHeld = false
    gate.reset(id)
    board.forget(id)
    attempts.forget(id)
    loginChanged?.(id)
  }

  const api = {
    enabled,

    /** 저장한 서버 모두에 연결한다 */
    start(): void {
      online = isOnline()
      seenKey = networkKey()
      for (const server of data.servers.list()) connect(server.id)
    },

    /** [지금 다시 확인]. 묻지 않는 자동 연결 한 번. 이미 하는 중이거나 연결돼 있으면 그대로. 간격은 처음으로 돌리지 않는다 */
    recheck(id: string): void {
      const state = states.get(id)
      if (state) {
        // 누른 것은 세지 않고 처음부터 다시 센다. 차례를 기다리던 것은 바로 연결한다
        gate.reset(id)
        state.agentHeld = false
        if (state.turn?.waiting) stopAuto(id, state)
        state.pressed = true
      }
      // 조용히 도는 중이면 누른 것이 보이게 한다
      if (state?.keep) {
        state.keep = undefined
        board.set(id, { kind: 'checking' })
      }
      connect(id)
      // 이미 도는 중이면 누른 표시를 다음 것에 남기지 않는다
      if (state && !waiting.has(id)) state.pressed = false
    },

    /**
     * 터미널이 연결해 보고 알게 된 것(failed가 없으면 성공)이 보이는 상태와 다를 수 있다. 상태는 여기서 다시 확인해 정한다.
     * 거듭 로그인하지 않게: 쥔 연결은 살피기만 하고(지문 문제만 다시 연결, 로그인 전에 막힌다),
     * 다시 연결은 서버마다 addressMinMs에 한 번. 다시 해 본 횟수와 agent의 횟수는 그대로 센다
     */
    lookAgain(id: string, failed?: ServerStatus): void {
      const state = states.get(id)
      if (!state || !enabled || closed || asleep || state.checking || state.auto || waiting.has(id)) return
      // 방금 agent를 거절했거나 사용자가 해야 할 것이 있으면 또 묻지 않는다
      if (failed && (failed.kind === 'input-needed' || failed.kind === 'checking' || (failed.kind === 'auth-failed' && failed.agentRefused))) return
      const hostKey = failed?.kind === 'key-changed' || failed?.kind === 'trust-needed'
      if (state.held) {
        if (!failed) return
        if (!hostKey) return state.held.probe(probeMs)
        release(state)
        state.graceUntil = undefined
        return connect(id)
      }
      const { settled } = state
      if (failed && settled?.kind === failed.kind) return
      if (performance.now() - (state.lookedAt ?? -Infinity) < addressMinMs) return
      state.lookedAt = performance.now()
      // "지문 바뀜"은 화면을 둔 채 확인한다
      if (settled?.kind === 'key-changed') state.keep = settled
      connect(id)
    },

    /** 잠든다. 예약과 도는 연결을 멈춘다 */
    sleep(): void {
      asleep = true
      wokeUntil = 0
      cancelDeferred()
      for (const [id, state] of states) if (!state.checking) interrupt(id, state)
      syncPoll()
    },

    /** 깨어났다 */
    wake(): void {
      if (!asleep || closed) return
      asleep = false
      syncPoll()
      wokeUntil = Date.now() + wokeMs
      // 네트워크가 있으면 잠들기 전 상태와 상관없이 바로 살핀다. 살핀 때를 재는 시계는 잠든 동안 멈출 수 있다
      if (isOnline()) {
        online = true
        return resume()
      }
      checkNetwork()
    },

    /** 키 암호를 새로 알았다. 그 키의 암호를 기다리던 서버를 이어서 연결한다 */
    passphraseReady(keyId: string): void {
      for (const [id, state] of states) {
        const { auth } = state.server
        if (auth.kind === 'key' && auth.keyId === keyId && state.settled?.kind === 'input-needed' && state.settled.need === 'passphrase') connect(id)
      }
    },

    /** 지금 쥐고 있는 조회 연결 */
    connection(id: string): VerifiedConnection | undefined {
      const state = states.get(id)
      return state?.held ? state.connection : undefined
    },

    /** 예약해 둔 다시 연결의 수 */
    scheduled: (): number => [...states.values()].filter((s) => s.timer).length,
    statuses: board.statuses,
    attempts: attempts.get,
    infos: board.infos,
    hostKeyPassed,

    /**
     * 누르지 않았는데 다시 맺는 조회 밖의 연결(끊긴 전송). 저절로 하는 연결이라 agent의 차례와 횟수를 지난다.
     * 그 연결은 받는 쪽이 쥐고 닫는다
     */
    async quietConnect(server: Server, signal: AbortSignal): Promise<Connected> {
      if (server.auth.kind === 'agent' && gate.exhausted(server.id)) return { ok: false }
      const turn = gate.turn(server.id, { parked: () => {}, resumed: () => {} })
      let passed: { connection: VerifiedConnection; info?: ServerInfo } | undefined
      const attempt = autoConnect({
        server,
        data,
        stepOptions,
        asking: turn.ask,
        hostKeyPassed: (hostKey) => hostKeyPassed(server.id, hostKey, server),
        handOver: (connection, info) => {
          if (signal.aborted) return false
          passed = { connection, info }
          return true
        }
      })
      signal.addEventListener('abort', attempt.cancel, { once: true })
      const status = await attempt.done.catch(() => undefined)
      signal.removeEventListener('abort', attempt.cancel)
      turn.end(status === undefined && !passed)
      return passed ? { ok: true, ...passed } : { ok: false, status }
    },

    /** 사용자의 연결 확인이 시작됐다. 자동 연결은 그만둔다 */
    checkStarted(id: string): void {
      const state = stateOf(id)
      if (!state) return
      clearRetry(state)
      stopAuto(id, state)
      gate.reset(id)
      state.agentHeld = false
      state.graceUntil = undefined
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
      attempts.record(id, status)
      const next = status ?? state.before
      state.checking = false
      state.before = undefined
      if (next?.kind !== 'connected') release(state)
      else state.quickRetried = false
      settle(id, state, next)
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
      settle(id, state, next)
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
      if (status && status.kind !== 'connected') settle(id, state, status)
      else if (enabled) connect(id)
      else show(id, state, status)
    },

    /** 접속 정보를 편집해 저장했다. 비밀번호만 바꿨어도 옛 연결은 닫는다. 그 뒤는 새로 저장한 서버와 같다 */
    edited(id: string, status: ServerStatus | undefined, passed?: Passed): void {
      const state = states.get(id)
      const now = data.servers.get(id)
      if (state && now) reset(id, state, now)
      api.saved(id, status, passed)
    },

    /** 서버 목록이 바뀐 뒤에 부른다. 삭제했거나 접속 정보가 바뀐 서버의 연결은 닫는다 */
    serversChanged(): void {
      listChanged?.()
      const servers = new Map(data.servers.list().map((s) => [s.id, s]))
      for (const [id, state] of states) {
        const now = servers.get(id)
        if (!now) remove(id, state)
        else if (!sameLogin(state.server, now) || (state.connection && distrusted(state.connection, now))) {
          reset(id, state, now)
          connect(id)
        } else state.server = now
      }
    },

    /** 앱을 끌 때 */
    closeAll(): void {
      closed = true
      cancelDeferred()
      for (const [id, state] of states) {
        clearRetry(state)
        stopAuto(id, state)
        release(state)
      }
      states.clear()
      syncPoll()
    }
  }
  return api
}

export type Pool = ReturnType<typeof createPool>
