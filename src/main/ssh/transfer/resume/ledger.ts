// 줄 하나의 파일마다의 사정: 무엇이 끝났고, 다시 해야 하고, 물어야 하고, 실패했는지. 방향을 모른다
import type { Stamp } from '../../../../shared/rules/changed'

/** 도중인 파일. 끊기면 이것으로 이어 붙인다 */
export interface Partial {
  /** 받는 쪽의 임시 파일. ''면 임시 파일 없이 연 때의 값만 안다(적게 옮긴 것) */
  temp: string
  /** 앞에서부터 빈틈없이 옮긴 곳 */
  mark: number
  /** 연 때의 크기와 수정한 때(ms) */
  size: number
  modifiedAt: number
  /** 임시 파일의 주인. 처음 만들 때 적는다 */
  uid?: number
  /** 다운로드: 앞의 판이 적은 것(서버에서 주인만 읽던 파일). 이제는 mode를 적는다 */
  restricted?: true
  /** 업로드: 다 올린 뒤에 되돌릴 권한. 올리는 동안은 0600이다. 다운로드: 연 때의 서버 권한 */
  mode?: number
  /** 업로드: 덮어쓰기 명령을 보냈고 결과를 모른다 */
  replacing?: true
}

/** source: 보낼 파일이 바뀌었다. target: 덮어쓸 파일이 바뀌었다 */
export type AskKind = 'source' | 'target'
export interface Ask {
  kind: AskKind
  /** 물을 때 본 것. 답은 이것에 대한 것이다 */
  seen: Stamp
  /** 덮어쓰다 멈춘 파일. 답하지 않고 취소하면 반쪽으로 남는다 */
  began?: true
}
export interface Accepted {
  source?: Stamp
  target?: Stamp
}

export interface LedgerState {
  next: number
  redo: number[]
  failed: number[]
  partials: [number, Partial][]
  asks: [number, Ask][]
  accepted: [number, Accepted][]
  /** 받는 쪽에 계획과 다른 이름(번호)을 주려던 것 */
  tried: [number, string][]
  interrupted?: true
}

export class Ledger {
  readonly total: number
  private next = 0
  /** next 앞에서 다시 할 것 */
  private readonly redo = new Set<number>()
  /** 지금 옮기는 것 */
  private readonly busy = new Set<number>()
  readonly failed = new Set<number>()
  /** 비밀번호가 없어 글을 못 돌린 것. 다시 돌릴 때까지 잡지 않는다 */
  readonly locked = new Set<number>()
  readonly partials = new Map<number, Partial>()
  readonly asks = new Map<number, Ask>()
  readonly accepted = new Map<number, Accepted>()
  readonly tried = new Map<number, string>()
  /** 한 번 잡았다가 다시 잡은 것. 받는 쪽에 이미 만들었을 수 있는 것은 이것뿐이다(next 뒤의 것은 만든 적이 없다) */
  private readonly retaken = new Set<number>()
  /** 끊겼다 이어 하는 줄. 받는 쪽에 있는 것이 우리가 넣은 것일 수 있다 */
  interrupted = false

  constructor(total: number) {
    this.total = total
  }

  /** 차례를 기다리는 파일이 있다 */
  get pending(): boolean {
    return this.redo.size > 0 || this.next < this.total
  }
  /** 다 옮기지 못한 파일 수 */
  get unfinished(): number {
    return this.total - this.next + this.redo.size + this.busy.size + this.asks.size + this.failed.size + this.locked.size
  }

  take(): number | undefined {
    const [again] = this.redo
    const index = again ?? (this.next < this.total ? this.next++ : undefined)
    if (index === undefined) return undefined
    if (again !== undefined) this.retaken.add(index)
    this.redo.delete(index)
    this.busy.add(index)
    return index
  }

  again(index: number): boolean {
    return this.retaken.has(index)
  }

  done(index: number): void {
    this.retaken.delete(index)
    this.busy.delete(index)
    this.partials.delete(index)
    this.accepted.delete(index)
    this.tried.delete(index)
  }
  fail(index: number): void {
    this.done(index)
    this.failed.add(index)
  }
  ask(index: number, ask: Ask): void {
    this.busy.delete(index)
    this.asks.set(index, ask)
  }
  /** 끊겨서 마치지 못했다 */
  back(index: number): void {
    if (this.busy.delete(index)) this.redo.add(index)
  }

  lock(index: number): void {
    if (this.busy.delete(index)) this.locked.add(index)
  }
  unlock(): void {
    for (const index of this.locked) this.redo.add(index)
    this.locked.clear()
  }

  /** 옮기는 중이 아닌 도중의 것을 꺼낸다. 물은 것도 버린다 */
  takeIdle(): Partial[] {
    const idle: Partial[] = []
    for (const [index, partial] of this.partials) {
      if (this.busy.has(index)) continue
      idle.push(partial)
      this.partials.delete(index)
    }
    this.asks.clear()
    this.unlock()
    return idle
  }

  /** 실패한 것을 다시 */
  retryFailed(): void {
    for (const index of this.failed) this.redo.add(index)
    this.failed.clear()
  }

  /** 그 종류로 물은 것에 모두 답했다. 물을 때 본 것을 받아들인다. 답한 파일들을 돌려준다 */
  answer(kind: AskKind): number[] {
    const answered: number[] = []
    for (const [index, ask] of this.asks) {
      if (ask.kind !== kind) continue
      this.asks.delete(index)
      this.accepted.set(index, { ...this.accepted.get(index), [kind]: ask.seen })
      this.redo.add(index)
      answered.push(index)
    }
    return answered
  }

  /** 그 종류로 물은 파일들 */
  asked(kind: AskKind): number[] {
    return [...this.asks].filter(([, ask]) => ask.kind === kind).map(([index]) => index)
  }

  /** 먼저 물을 것의 종류와 그 수 */
  asking(): { kind: AskKind; count: number; began?: true } | undefined {
    const first = this.asks.values().next().value
    if (!first) return undefined
    const same = [...this.asks.values()].filter((ask) => ask.kind === first.kind)
    return { kind: first.kind, count: same.length, ...(same.some((ask) => ask.began) && { began: true as const }) }
  }

  save(): LedgerState {
    return {
      next: this.next,
      // 옮기던 것은 다시 할 것이다
      redo: [...this.busy, ...this.redo, ...this.locked],
      failed: [...this.failed],
      partials: [...this.partials],
      asks: [...this.asks],
      accepted: [...this.accepted],
      tried: [...this.tried],
      ...(this.interrupted && { interrupted: true as const })
    }
  }

  static load(total: number, state: LedgerState): Ledger {
    const ledger = new Ledger(total)
    ledger.next = state.next
    for (const index of state.redo) ledger.redo.add(index)
    for (const index of state.failed) ledger.failed.add(index)
    for (const [index, partial] of state.partials) ledger.partials.set(index, partial)
    for (const [index, ask] of state.asks) ledger.asks.set(index, ask)
    for (const [index, accepted] of state.accepted) ledger.accepted.set(index, accepted)
    for (const [index, name] of state.tried) ledger.tried.set(index, name)
    ledger.interrupted = true
    return ledger
  }
}
