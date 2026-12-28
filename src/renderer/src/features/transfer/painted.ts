// 화면에 정말 그려진 값. 놓기처럼 "보이던 것"으로 정해야 하는 곳에서 쓴다

/** 두 번째 프레임이면 한 번은 그려졌다. 값이 프레임마다 바뀌어도 차례대로 따라오도록 앞의 것을 취소하지 않는다 */
export function paintedValue<T>(frame: (run: () => void) => void) {
  let painted: T | null = null
  let cleared = 0
  return {
    show(value: T | null): void {
      const at = cleared
      frame(() =>
        frame(() => {
          if (at === cleared) painted = value
        })
      )
    },
    get: (): T | null => painted,
    clear(): void {
      cleared++
      painted = null
    }
  }
}
