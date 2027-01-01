// 창에서 받은 비밀번호를 확인하는 중인 것. 그 창이 새로 읽히거나 없어지면 그만둔다(볼 사람이 없다)
export function createAsks(cancel: (id: string) => void) {
  /** 서버마다 마지막으로 맡긴 창 */
  const asking = new Map<string, { owner: number }>()
  return {
    async track<T>(owner: number, id: string, job: () => T | Promise<T>): Promise<T> {
      const mine = { owner }
      asking.set(id, mine)
      try {
        return await job()
      } finally {
        if (asking.get(id) === mine) asking.delete(id)
      }
    },
    closeOwner(owner: number): void {
      for (const [id, one] of asking) {
        if (one.owner !== owner) continue
        asking.delete(id)
        cancel(id)
      }
    }
  }
}

export type Asks = ReturnType<typeof createAsks>
