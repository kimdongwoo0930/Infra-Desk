// 창이 전체 화면인지. 화면이 듣기 시작하기 전에 바뀐 것도 놓치지 않게 마지막 값을 갖고 있는다. Electron을 가져오지 않는다

export function fullScreenFeed(initial: unknown) {
  let value = initial === true
  const listeners = new Set<(fullScreen: boolean) => void>()
  return {
    set(next: unknown): void {
      value = next === true
      for (const listener of listeners) listener(value)
    },
    on(cb: (fullScreen: boolean) => void): () => void {
      listeners.add(cb)
      cb(value)
      return () => void listeners.delete(cb)
    }
  }
}
