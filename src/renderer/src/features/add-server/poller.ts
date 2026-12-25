// 보이는 동안에만 읽는다. 한 번에 하나만 돌리고, 도는 사이에 다시 읽으라고 하면 끝난 뒤 한 번 더 읽는다

export interface PollerOptions<T> {
  /** 실패하지 않는다 */
  read: () => Promise<T>
  got: (value: T) => void
  /** 없으면 처음과 알림이 올 때만 읽는다 */
  everyMs?: number
  /** 창이 보이는지 */
  visible: () => boolean
  /** 다시 읽을 때(바뀜, 다시 보임)를 알려주는 곳. 돌려주는 것은 그만 듣기 */
  subscribe: (again: () => void) => () => void
}

/** 돌려주는 것은 그만두기와 바로 읽기 */
export function createPoller<T>({ read, got, everyMs, visible, subscribe }: PollerOptions<T>): { stop: () => void; now: () => void } {
  let stopped = false
  let running = false
  let again = false
  let timer: ReturnType<typeof setTimeout> | undefined

  async function run(): Promise<void> {
    if (stopped || !visible()) return
    if (running) {
      again = true
      return
    }
    clearTimeout(timer)
    running = true
    const value = await read()
    running = false
    if (stopped) return
    got(value)
    if (again) {
      again = false
      return run()
    }
    if (everyMs !== undefined && visible()) timer = setTimeout(() => void run(), everyMs)
  }

  const off = subscribe(() => void run())
  void run()
  return {
    stop() {
      stopped = true
      clearTimeout(timer)
      off()
    },
    now: () => void run()
  }
}
