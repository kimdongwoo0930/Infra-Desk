// 저절로 하는 연결이 agent에 서명을 부탁하는 것을 조절한다. 1Password는 부탁마다 승인 창을 띄울 수 있다.
// 같은 agent에는 한 번에 하나, 서버마다 정한 시간에 몇 번까지. 승인되지 않으면 사용자가 누를 때까지 더 부탁하지 않는다.
// 사용자가 누른 연결은 여기를 거치지 않는다
import type { SignAsking, SignOutcome } from '../connection/agent'
import { agentIdentity } from '../connection/agentSocket'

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

interface Ticket {
  serverId: string
  socket: string
  /** 차례를 받았으면 true, 더 부탁하지 않기로 했으면 false */
  give(granted: boolean): void
}

export function createAgentGate({ max, windowMs }: { max: number; windowMs: number }) {
  /** 서버마다 서명을 부탁한 때 */
  const signs = new Map<string, number[]>()
  /** 차례를 쓰는 시도 */
  const busy = new Map<string, object>()
  const queues = new Map<string, Ticket[]>()
  /** 승인되지 않아 더 부탁하지 않는 agent */
  const blocked = new Set<string>()

  const recent = (serverId: string): number[] => {
    const kept = (signs.get(serverId) ?? []).filter((at) => Date.now() - at < windowMs)
    signs.set(serverId, kept)
    return kept
  }
  const exhausted = (serverId: string): boolean => recent(serverId).length >= max

  function next(socket: string): void {
    const queue = queues.get(socket)
    while (queue?.length && !busy.has(socket)) queue.shift()!.give(!blocked.has(socket))
  }

  function turn(serverId: string, hooks: TurnHooks): Turn {
    const self = {}
    let ticket: Ticket | undefined
    let socket: string | undefined
    let outcome: SignOutcome | undefined
    let granted = false
    let refused = false
    let ended = false
    let spent = false

    const grant = (): ((result: SignOutcome) => void) => {
      busy.set(socket!, self)
      granted = true
      outcome = undefined
      recent(serverId).push(Date.now())
      const asked = socket!
      return (result) => {
        outcome = result
        // 거절은 시도가 끝나기를 기다리지 않고 바로 막는다
        if (result === 'failed') blocked.add(asked)
      }
    }

    return {
      get waiting() {
        return ticket !== undefined
      },
      get spent() {
        return spent
      },
      ask(written) {
        const path = agentIdentity(written)
        socket = path
        if (ended) return Promise.resolve(false)
        if (blocked.has(path) || exhausted(serverId)) {
          refused ||= blocked.has(path)
          spent = !blocked.has(path)
          return Promise.resolve(false)
        }
        // 한 시도에서 키를 바꿔 또 부탁하는 것은 같은 차례다
        if (!busy.has(path) || busy.get(path) === self) return Promise.resolve(grant())
        hooks.parked()
        return new Promise((resolve) => {
          ticket = {
            serverId,
            socket: path,
            give(ok) {
              ticket = undefined
              hooks.resumed()
              if (!ok || exhausted(serverId)) {
                refused ||= blocked.has(path)
                spent = !blocked.has(path)
                return resolve(false)
              }
              resolve(grant())
            }
          }
          const queue = queues.get(path) ?? []
          queue.push(ticket)
          queues.set(path, queue)
        })
      },
      end(cancelled) {
        if (ended) return false
        ended = true
        if (ticket) {
          const queue = queues.get(ticket.socket)!
          queue.splice(queue.indexOf(ticket), 1)
          ticket = undefined
          hooks.resumed()
          // 기다리다 서버가 끊은 것도 그 agent가 통하면 이어서 연결한다
          refused ||= !cancelled
        }
        if (socket === undefined) return refused
        const unapproved = granted && !cancelled && outcome !== 'signed' && outcome !== 'unused'
        if (unapproved) blocked.add(socket)
        if (busy.get(socket) === self) {
          busy.delete(socket)
          next(socket)
        }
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
