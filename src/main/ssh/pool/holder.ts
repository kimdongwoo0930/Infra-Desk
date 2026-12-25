// 연결 하나를 쥐고 살핀다. 신호를 보내고 답이 없으면 끊는 것은 connection/client.ts가 한다
import type { VerifiedConnection } from '../connection/client'

export interface Held {
  /** 쥔 때 */
  since: number
  /** 지금 살아 있는지 바로 본다. 답이 없으면 끊긴 것으로 알린다 */
  probe(timeoutMs: number): void
  /** 우리가 닫는다. 끊겼다고 알리지 않는다 */
  close(): void
}

/** onLost는 우리가 닫지 않았는데 끊겼을 때 한 번. lasted는 쥐고 있던 시간(ms), silent는 답이 없어서 끊은 것 */
export function hold(connection: VerifiedConnection, onLost: (keyChanged: boolean, lasted: number, silent: boolean) => void): Held {
  const since = Date.now()
  let closed = false
  connection.onClose(() => {
    if (closed) return
    closed = true
    // 서버가 끊겠다고만 하고 소켓을 열어 둔 경우에 남지 않게
    connection.close()
    onLost(connection.keyChanged(), Date.now() - since, connection.wentSilent())
  })
  return {
    since,
    probe: (timeoutMs) => connection.probe(timeoutMs),
    close() {
      closed = true
      connection.close()
    }
  }
}
