// 개발 모드에서만 쓴다. 개발 서버는 우리를 켠 electron-vite 안에서 돈다. 그것이 끝나면 앱도 끝내야
// 다른 프로그램이 같은 포트를 차지해 우리 창에 남의 화면이 뜨지 않는다. Electron을 가져오지 않는다

/** 다시 읽는 것(1초 간격)보다 먼저 알아야 한다 */
const EVERY_MS = 200

/** 신호를 보내지 않고 살아 있는지만 본다 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * 부모 프로세스가 사라지면 onGone을 한 번 부른다. 응답 시간을 보지 않아서 서버가 느린 것으로는 부르지 않는다.
 * macOS는 부모가 사라지면 ppid가 바뀌고, Windows는 ppid가 그대로라 살아 있는지도 본다
 */
export function watchParent(onGone: () => void, everyMs = EVERY_MS): () => void {
  const parent = process.ppid
  const timer = setInterval(() => {
    if (process.ppid === parent && alive(parent)) return
    clearInterval(timer)
    onGone()
  }, everyMs)
  return () => clearInterval(timer)
}
