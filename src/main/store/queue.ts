/** 일을 받은 순서대로 하나씩 한다. 앞의 일이 실패해도 다음 일은 한다 */
export class Queue {
  private tail: Promise<unknown> = Promise.resolve()
  private waiting = 0

  run<T>(task: () => Promise<T> | T): Promise<T> {
    this.waiting++
    const result = this.tail.then(task)
    this.tail = result.then(
      () => this.waiting--,
      () => this.waiting--
    )
    return result
  }

  get busy(): boolean {
    return this.waiting > 0
  }

  /** 지금까지 넣은 일이 모두 끝나면 */
  async idle(): Promise<void> {
    while (this.busy) await this.tail
  }
}
