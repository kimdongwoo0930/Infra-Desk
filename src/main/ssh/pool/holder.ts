// 연결 하나를 쥐고 살핀다. 신호를 보내고 답이 없으면 끊는 것은 connection/client.ts가 한다
import type { VerifiedConnection } from '../connection/client'

export interface Held {
  /** 우리가 닫는다. 끊겼다고 알리지 않는다 */
  close(): void
}

/** onLost는 우리가 닫지 않았는데 끊겼을 때 한 번. lasted는 쥐고 있던 시간(ms) */
export function hold(connection: VerifiedConnection, onLost: (keyChanged: boolean, lasted: number) => void): Held {
  const since = Date.now()
  let closed = false
  connection.onClose(() => {
    if (closed) return
    closed = true
    onLost(connection.keyChanged(), Date.now() - since)
  })
  return {
    close() {
      closed = true
      connection.close()
    }
  }
}
