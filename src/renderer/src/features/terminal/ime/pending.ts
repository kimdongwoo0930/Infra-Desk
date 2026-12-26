// 입력칸에 들어왔지만 아직 셸로 보내지 않은 글자. 시작 자리 하나만 기억하고, 보낼 때 입력칸에서 읽는다.
// 여러 곳(타이머, 키, 포커스 이동)에서 불러도 먼저 온 쪽이 보내고 나머지는 할 일이 없어서
// 빠지거나 두 번 가지 않는다 (xterm.js #6089, #6250)
export function pendingText(read: () => string, send: (text: string) => void) {
  let start: number | undefined
  return {
    has: (): boolean => start !== undefined,
    /** 여기부터는 아직 안 보냈다. 입력칸이 비워진 뒤면 더 앞 자리가 온다 */
    mark(at: number): void {
      start = start === undefined ? at : Math.min(start, at)
    },
    flush(end: number = read().length): void {
      if (start === undefined) return
      // substring은 순서가 뒤집히면 바꿔 읽는다
      const text = read().substring(start, Math.max(start, end))
      start = undefined
      if (text) send(text)
    }
  }
}
