// 저절로 하는 연결이 agent에 서명을 부탁하는 것을 조절한다. 1Password는 부탁마다 승인 창을 띄울 수 있다.
// 같은 agent에는 한 번에 하나(차례는 사용자의 것과 같이 쓴다), 서버마다 정한 시간에 몇 번까지.
// 승인되지 않으면 사용자가 누를 때까지 더 부탁하지 않는다. 사용자가 누른 연결은 세지 않는다
import type { SignAsking, SignOutcome } from '../connection/agent'
import { agentIdentity } from '../connection/agentSocket'
import type { SignLine } from '../connection/signLine'

export interface Turn {
  /** 서명을 부탁해도 되면 끝났을 때 부를 함수를, 아니면 false */
  ask: SignAsking
  /** 차례를 기다리는 중 */
  readonly waiting: boolean
  /** 정한 횟수를 다 써서 부탁하지 않았다 */
  readonly spent: boolean
  /** 연결 시도가 끝났다. cancelled면 승인되지 않은 것으로 치지 않는다. 이번 시도가 agent 때문에 멈췄으면 true */
  end(cancelled: boolean): boolean
}

export interface TurnHooks {
  /** 차례를 기다리기 시작하고 끝남 */
  parked(): void
  resumed(): void
}

export function createAgentGate({ max, windowMs, line }: { max: number; windowMs: number; line: SignLine }) {
  /** 서버마다 서명을 부탁한 때 */
  const signs = new Map<string, number[]>()
  /** 승인되지 않아 더 부탁하지 않는 agent */
  const blocked = new Set<string>()

  const recent = (serverId: string): number[] => {
    const kept = (signs.get(serverId) ?? []).filter((at) => Date.now() - at < windowMs)
    signs.set(serverId, kept)
    return kept
  }
  const exhausted = (serverId: string): boolean => recent(serverId).length >= max

  function turn(serverId: string, hooks: TurnHooks): Turn {
    /** 기다리기를 그만두는 함수 */
    let leave: (() => void) | undefined
    /** 잡은 차례들. 키를 바꿔 또 부탁하는 것은 같은 차례다 */
    const held = new Map<string, () => void>()
    let socket: string | undefined
    let outcome: SignOutcome | undefined
    let granted = false
    let refused = false
    let ended = false
    let spent = false
    /** 내준 서명의 끝을 아직 듣지 못했다 */
    let signing = false

    const grant = (): ((result: SignOutcome) => void) => {
      granted = true
      outcome = undefined
      signing = true
      recent(serverId).push(Date.now())
      const asked = socket!
      return (result) => {
        signing = false
        outcome = result
        // 거절은 시도가 끝나기를 기다리지 않고 바로 막는다
        if (result === 'failed') blocked.add(asked)
      }
    }

    /** 부탁하면 안 되면 까닭을 적고 true */
    const stopped = (path: string): boolean => {
      if (!blocked.has(path) && !exhausted(serverId)) return false
      refused ||= blocked.has(path)
      spent = !blocked.has(path)
      return true
    }

    return {
      get waiting() {
        return leave !== undefined
      },
      get spent() {
        return spent
      },
      ask(written) {
        const path = agentIdentity(written)
        socket = path
        // 앞의 부탁이 기다리거나 서명하는 중이면 거절한다. 또 줄을 서면 앞의 자리를 놓치고, 승인 창이 겹친다
        if (ended || leave || signing || stopped(path)) return Promise.resolve(false)
        if (held.has(path)) return Promise.resolve(grant())
        return new Promise((resolve) => {
          /** 비어 있으면 take 안에서 바로 받는다 */
          let given = false
          let parked = false
          const cancel = line.take(path, false, (release) => {
            given = true
            leave = undefined
            if (parked) hooks.resumed()
            // 끝난 시도에 온 차례는 바로 돌려준다. 들고 있으면 아무도 풀지 않는다
            if (ended || stopped(path)) {
              release()
              return resolve(false)
            }
            held.set(path, release)
            resolve(grant())
          })
          if (!given) {
            parked = true
            leave = cancel
            hooks.parked()
          }
        })
      },
      end(cancelled) {
        if (ended) return false
        ended = true
        if (leave) {
          leave()
          leave = undefined
          hooks.resumed()
          // 기다리다 서버가 끊은 것도 그 agent가 통하면 이어서 연결한다
          refused ||= !cancelled
        }
        if (socket === undefined) return refused
        const unapproved = granted && !cancelled && outcome !== 'signed' && outcome !== 'unused'
        // 다음 차례가 이것을 보도록 차례를 내놓기 전에 막는다
        if (unapproved) blocked.add(socket)
        for (const release of held.values()) release()
        held.clear()
        return refused || unapproved
      }
    }
  }

  return {
    turn,
    exhausted,
    /** 사용자가 눌렀거나 접속 정보가 바뀜. 처음부터 다시 센다 */
    reset: (serverId: string): void => void signs.delete(serverId),
    /** 이 agent로 로그인이 됐다. 다시 부탁해도 된다 */
    passed: (socket: string): void => void blocked.delete(socket)
  }
}
