// 조회 연결은 살아 있는데 전송 연결만 끊겼을 때 스스로 다시 해 보는 차례. 서버마다 센다.
// 연결됐다는 알림이 오지 않는 경우라서다. 조회 연결이 없으면 하지 않는다: 잘못된 로그인이 쌓여 서버가 막지 않게
export interface RetryOptions {
  /** 조회 연결이 연결돼 있다 */
  online(serverId: string): boolean
  run(serverId: string): void
  delays: readonly number[]
  /** 이만큼 옮겼거나 붙어 있었으면 처음부터 센다 */
  resetBytes: number
  resetMs: number
  /** 앞의 덮어쓰기를 기다리는 간격 */
  busyMs: number
}

interface Count {
  used: number
  since?: number
  moved: number
  timer?: NodeJS.Timeout
}

export function createRetry({ online, run, delays, resetBytes, resetMs, busyMs }: RetryOptions) {
  const counts = new Map<string, Count>()
  const of = (serverId: string): Count => {
    let count = counts.get(serverId)
    if (!count) counts.set(serverId, (count = { used: 0, moved: 0 }))
    return count
  }
  const clear = (count: Count): void => {
    clearTimeout(count.timer)
    count.timer = undefined
  }

  return {
    /** 전송 연결이 붙었다 */
    attached(serverId: string): void {
      const count = of(serverId)
      count.since ??= performance.now()
    },
    moved(serverId: string, bytes: number): void {
      of(serverId).moved += bytes
    },
    /** 끊겼다. busy: 연결은 되는데 서버가 아직 앞의 일을 한다(횟수를 쓰지 않는다). 'soon'은 곧 해 볼 만한 것 */
    lost(serverId: string, busy: boolean | 'soon' = false): void {
      const count = of(serverId)
      if (count.moved >= resetBytes || (count.since !== undefined && performance.now() - count.since >= resetMs)) count.used = 0
      count.since = undefined
      count.moved = 0
      if (count.timer || !online(serverId)) return
      const delay = busy === 'soon' ? delays[0] : busy ? busyMs : delays[count.used]
      if (delay === undefined) return
      count.timer = setTimeout(() => {
        count.timer = undefined
        if (!online(serverId)) return
        if (!busy) count.used++
        run(serverId)
      }, delay)
      count.timer.unref()
    },
    /** 연결됐다는 알림이 왔거나 사용자가 눌렀다 */
    reset(serverId: string): void {
      const count = counts.get(serverId)
      if (count) clear(count)
      counts.delete(serverId)
    },
    closeAll(): void {
      for (const count of counts.values()) clear(count)
      counts.clear()
    }
  }
}
