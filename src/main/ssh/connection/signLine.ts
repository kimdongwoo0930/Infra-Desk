// agent에 서명을 부탁하는 차례. 같은 agent에는 사용자의 확인이든 저절로 하는 연결이든 한 번에 하나만 부탁해서
// 승인 창이 겹치지 않게 한다. 횟수와 막음은 저절로 하는 연결에만 있다 (pool/agentGate.ts)
import type { SignAsking } from './agent'
import { agentIdentity } from './agentSocket'

interface Waiter {
  urgent: boolean
  give(release: () => void): void
}

export interface SignLine {
  /**
   * 차례가 오면 give를 부른다. 비어 있으면 바로. socket은 agentIdentity의 값.
   * urgent(사용자가 시작한 것)는 기다리는 다른 것보다 먼저다. 돌려준 함수는 기다리기를 그만둔다
   */
  take(socket: string, urgent: boolean, give: (release: () => void) => void): () => void
}

export function createSignLine(): SignLine {
  /** 있으면 누가 쓰는 중. 값은 기다리는 줄 */
  const lines = new Map<string, Waiter[]>()

  function hand(socket: string, waiter: Waiter): void {
    let released = false
    waiter.give(() => {
      if (released) return
      released = true
      const next = lines.get(socket)!.shift()
      if (next) hand(socket, next)
      else lines.delete(socket)
    })
  }

  return {
    take(socket, urgent, give) {
      const waiter = { urgent, give }
      const queue = lines.get(socket)
      if (!queue) {
        lines.set(socket, [])
        hand(socket, waiter)
        return () => {}
      }
      const at = urgent ? queue.findIndex((other) => !other.urgent) : -1
      queue.splice(at < 0 ? queue.length : at, 0, waiter)
      return () => {
        const i = queue.indexOf(waiter)
        if (i >= 0) queue.splice(i, 1)
      }
    }
  }
}

/** 사용자가 시작한 것의 부탁. 세지 않고, 거절해도 다음 것은 부탁한다 */
export const userAsking =
  (line: SignLine): SignAsking =>
  (path) =>
    new Promise((resolve) => {
      line.take(agentIdentity(path), true, (release) => resolve(() => release()))
    })
