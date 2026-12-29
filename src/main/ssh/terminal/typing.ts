// 새로 연 셸에 글을 한 번 넣는다. 셸이 줄 편집을 켰다고(붙여넣기 묶음을 받는다고) 알린 뒤에만 넣는다.
// 알리기 전에 넣으면 로그인 중의 물음(y/n, 메뉴)에 들어가고, 묶음을 모르는 셸은 파일 이름의 바이트를 글쇠로 읽어 Enter 없이 돈다.
// 전체 화면이 켜져 있으면 넣지 않는다. 서버의 tmux·screen은 저희가 알리고는, 안의 옛 셸에는 묶음 표시를 떼고 넘긴다

export interface TypingLimits {
  /** 알린 뒤 출력이 이만큼 조용하면 넣는다 */
  readyQuietMs: number
  /** 이때까지 알리지 않으면 넣지 않는다 */
  maxMs: number
}

/** bash(5.1부터), zsh, fish가 줄을 받기 시작할 때 켜고(h), 줄을 넘길 때 끈다(l) */
const ON = '\x1b[?2004h'
const OFF = '\x1b[?2004l'
/** 전체 화면(다른 화면 버퍼)을 켜고(h) 끄는(l) 것. 가장 긴 것이 ON과 같은 길이다 */
const FULL_SCREEN = /\x1b\[\?(?:1049|1047|47)([hl])/g

export function createTyping(type: () => void, giveUp: () => void, { readyQuietMs, maxMs }: TypingLimits) {
  let carried = ''
  let ready = false
  let fullScreen = false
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
  const safe = (): boolean => ready && !fullScreen
  const latest = setTimeout(() => finish(safe() ? type : giveUp), maxMs)
  return {
    saw(data: Uint8Array): void {
      if (done || blind) return
      // 조각의 경계에 걸쳐 올 수 있다
      const text = carried + Buffer.from(data).toString('latin1')
      const on = text.lastIndexOf(ON)
      const off = text.lastIndexOf(OFF)
      if (on >= 0 || off >= 0) ready = on > off
      for (const [, set] of text.matchAll(FULL_SCREEN)) fullScreen = set === 'h'
      carried = text.slice(1 - ON.length)
      clearTimeout(timer)
      if (safe()) timer = setTimeout(() => finish(type), readyQuietMs)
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
