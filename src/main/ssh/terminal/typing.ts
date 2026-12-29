// 새로 연 셸이 글을 받을 때가 되면 한 번 넣는다. 일찍 넣으면 tty가 먼저 되풀이해 찍고 셸이 또 찍어 두 번 보인다

export interface TypingLimits {
  /** 셸이 줄 편집을 켰다고 알린 뒤 */
  readyQuietMs: number
  /** 알리지 않는 셸은 무언가 찍고 이만큼 조용하면 */
  quietMs: number
  /** 아무리 늦어도 이때는 넣는다 */
  maxMs: number
}

/** bash(5.1부터), zsh, fish가 줄을 받기 시작할 때 보낸다(붙여넣기 묶음을 켜는 글). 때를 아는 데만 쓰고 그 묶음으로 넣지는 않는다 */
const READY = '\x1b[?2004h'
/** 화면을 다루는 글. 이것만 온 것은 셸이 아직 아무것도 안 찍은 것이다 */
const CONTROL = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-~])|[\x00-\x20\x7f]/g

export function createTyping(type: () => void, { readyQuietMs, quietMs, maxMs }: TypingLimits) {
  let carried = ''
  let ready = false
  let shown = false
  let timer: NodeJS.Timeout | undefined
  let done = false
  const stop = (): void => {
    done = true
    clearTimeout(timer)
    clearTimeout(latest)
  }
  const fire = (): void => {
    if (done) return
    stop()
    type()
  }
  const latest = setTimeout(fire, maxMs)
  return {
    saw(data: Uint8Array): void {
      if (done) return
      const text = Buffer.from(data).toString('latin1')
      // 조각의 경계에 걸쳐 올 수 있다
      ready ||= (carried + text).includes(READY)
      carried = text.slice(-READY.length)
      shown ||= text.replace(CONTROL, '') !== ''
      clearTimeout(timer)
      if (ready || shown) timer = setTimeout(fire, ready ? readyQuietMs : quietMs)
    },
    stop
  }
}
