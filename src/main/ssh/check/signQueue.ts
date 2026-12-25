// 사용자가 시작한 확인의 서명 차례. 같은 agent에는 한 번에 하나만 부탁해서 승인 창이 겹치지 않게 한다.
// 횟수를 세지 않고, 거절해도 다음 서버는 부탁한다 (여러 대를 직접 고른 것이라서). 저절로 하는 연결은 pool/agentGate.ts
import type { SignAsking } from '../connection/agent'
import { agentIdentity } from '../connection/agentSocket'

export function createSignQueue(): SignAsking {
  /** agent마다 줄의 끝 */
  const tails = new Map<string, Promise<void>>()
  return async (path) => {
    const socket = agentIdentity(path)
    const before = tails.get(socket) ?? Promise.resolve()
    let done = (): void => {}
    const mine = new Promise<void>((resolve) => (done = resolve))
    tails.set(socket, before.then(() => mine))
    await before
    return () => done()
  }
}
