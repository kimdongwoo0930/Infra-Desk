// 새로 연 셸에 글을 한 번 넣는다. 셸이 줄 편집을 켰다고(붙여넣기 묶음을 받는다고) 알린 뒤에만 넣는다.
// 알리기 전에 넣으면 로그인 중의 물음(y/n, 메뉴)에 들어가고, 묶음을 모르는 셸은 파일 이름의 바이트를 글쇠로 읽어 Enter 없이 돈다

export interface TypingLimits {
  /** 알린 뒤 출력이 이만큼 조용하면 넣는다 */
  readyQuietMs: number
  /** 이때까지 알리지 않으면 넣지 않는다 */
  maxMs: number
}

/** bash(5.1부터), zsh, fish가 줄을 받기 시작할 때 켜고(h), 줄을 넘길 때 끈다(l) */
const ON = '\x1b[?2004h'
const OFF = '\x1b[?2004l'

export function createTyping(type: () => void, giveUp: () => void, { readyQuietMs, maxMs }: TypingLimits) {
  let carried = ''
  let ready = false
  let blind = false
  let timer: NodeJS.Timeout | undefined
  let done = false
  const stop = (): void => {
    done = true
    clearTimeout(timer)
    clearTimeout(latest)
  }
  const finish = (act: () => void): void => {
    if (done) return
    stop()
    act()
  }
  const latest = setTimeout(() => finish(ready ? type : giveUp), maxMs)
  return {
    saw(data: Uint8Array): void {
      if (done || blind) return
      // 조각의 경계에 걸쳐 올 수 있다
      const text = carried + Buffer.from(data).toString('latin1')
      const on = text.lastIndexOf(ON)
      const off = text.lastIndexOf(OFF)
      if (on >= 0 || off >= 0) ready = on > off
      carried = text.slice(1 - ON.length)
      clearTimeout(timer)
      if (ready) timer = setTimeout(() => finish(type), readyQuietMs)
    },
    /** 이 뒤의 출력은 셸이 낸 것인지 알 수 없다. 넣지 않는다 */
    distrust(): void {
      blind = true
      ready = false
      clearTimeout(timer)
    },
    stop
  }
}
