// Tailscale이 켜지고 꺼진 것을 본다. 프로그램을 부르지 않고 네트워크 인터페이스만 본다
export function watchTailscale(up: () => boolean, changed: () => void, everyMs: number): () => void {
  let last = up()
  const timer = setInterval(() => {
    const now = up()
    if (now === last) return
    last = now
    changed()
  }, everyMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
