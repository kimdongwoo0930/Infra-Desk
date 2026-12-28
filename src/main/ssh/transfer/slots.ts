// 한꺼번에 청해 둘 수 있는 조각의 자리. 파일들이 나눠 쓴다. 자리는 서버의 답이 온 뒤에 돌려준다:
// 그래야 보낸 것(올리기)이 정한 양을 넘지 않는다. 넘으면 연결이 끊긴다(config/ssh.ts의 unsentMaxBytes)

export interface Share {
  /** 자리 하나가 날 때까지 기다린다. 돌려받은 것을 부르면 돌려준다 */
  take(): Promise<() => void>
  /** 이 파일은 더 청하지 않는다 */
  done(): void
}

export function createSlots(size: number) {
  let free = size
  /** 파일들이 앞으로 더 청할 조각 수 */
  let wanted = 0
  const waiting: (() => void)[] = []
  const watchers = new Set<() => void>()
  const look = (): void => {
    if (wanted < size) for (const watcher of [...watchers]) watcher()
  }
  const release = (): void => {
    const next = waiting.shift()
    if (next) next()
    else free++
  }

  return {
    size,
    /** 도는 파일들이 다 쓰지 못할 자리가 있다. 다음 파일을 시작해도 된다 */
    get room(): boolean {
      return wanted < size
    },
    watch(watcher: () => void): () => void {
      watchers.add(watcher)
      return () => void watchers.delete(watcher)
    },
    share(chunks: number): Share {
      let left = chunks
      wanted += left
      const lower = (count: number): void => {
        if (count <= 0) return
        left -= count
        wanted -= count
        look()
      }
      return {
        async take() {
          if (free > 0) free--
          else await new Promise<void>((resolve) => waiting.push(resolve))
          lower(Math.min(1, left))
          let held = true
          return () => {
            if (!held) return
            held = false
            release()
          }
        },
        done: () => lower(left)
      }
    }
  }
}

export type Slots = ReturnType<typeof createSlots>
