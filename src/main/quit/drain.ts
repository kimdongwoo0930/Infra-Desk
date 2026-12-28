// [전송 끝나면 끄기]의 기다림. 화면이 아니라 여기가 갖고 있어서 화면을 새로 읽거나 창을 닫아도 이어진다.
// Electron을 부르지 않아서 시험할 수 있다
import type { QuitWait } from '../../shared/bridge/quit'
import type { Transfer } from '../../shared/models/transfer'
import { holdsQuit, movingLine } from '../../shared/rules/quit'

/** 지금까지 다 잘되지 못한 수와 마지막 것 */
export interface Failed {
  count: number
  serverId: string
  message: string
}

export interface Work {
  lines: Transfer[]
  copies: number
  removes: number
  /** 살펴보는 중이거나 같은 이름의 답을 기다리는 것 */
  choosing?: number
  failed?: { copy: Failed; remove: Failed }
}

export interface Drain {
  /** 끌지 묻는다. 지금 돌던 것을 기억한다. 묻는 동안 실패한 것도 [전송 끝나면 끄기]가 알아야 한다 */
  mark: () => void
  start: () => void
  stop: () => void
  waiting: () => boolean
  /** 지금 상태. 못 끝낸 것은 읽어 간 뒤에 잊는다 */
  take: () => QuitWait
}

export function createDrain(read: () => Work, quit: () => void, pollMs: number, changed: () => void = () => {}): Drain {
  let timer: ReturnType<typeof setInterval> | undefined
  let waiting: QuitWait['waiting'] = null
  let failed: QuitWait['failed']
  /** 물은 때의 모습 */
  interface Asked {
    /** 목록에 있던 줄. 여기 없는 줄은 그 뒤에 시작한 것이다 */
    before: Set<number>
    /** 끄기를 붙들던 줄 */
    holding: number[]
    copy: number
    remove: number
  }
  let asked: Asked | undefined
  let from: Asked
  /** 끝나기를 기다리는 줄 */
  const watched = new Set<number>()

  const snapshot = (): Asked => {
    const { lines, failed } = read()
    return { before: new Set(lines.map((line) => line.id)), holding: lines.filter(holdsQuit).map((line) => line.id), copy: failed?.copy.count ?? 0, remove: failed?.remove.count ?? 0 }
  }

  const end = (): void => {
    clearInterval(timer)
    timer = undefined
    waiting = null
    changed()
  }

  const look = (): void => {
    const { lines, copies, removes, choosing = 0, failed: works } = read()
    let left = copies + removes + choosing
    let offline = false
    const broken: Transfer[] = []
    for (const line of lines) {
      // 전부터 멈춰 있던 줄도 다시 돌기 시작하면 기다린다
      if (!from.before.has(line.id) || movingLine(line)) watched.add(line.id)
      if (!watched.has(line.id)) continue
      if (holdsQuit(line)) {
        left++
        // 까닭이 적힌 멈춤은 연결 때문이 아니다
        offline ||= line.state === 'paused' && line.message === undefined
      } else if (line.state !== 'done' && line.state !== 'cancelled') broken.push(line)
    }
    const [first] = broken
    if (first) {
      failed = { kind: 'transfer', count: broken.length, serverId: first.serverId }
      return end()
    }
    for (const kind of ['copy', 'remove'] as const) {
      const work = works?.[kind]
      if (!work || work.count <= from[kind]) continue
      failed = { kind, count: work.count - from[kind], serverId: work.serverId, message: work.message }
      return end()
    }
    if (left === 0) {
      end()
      return quit()
    }
    if (waiting?.left === left && waiting.offline === offline) return
    waiting = { left, offline }
    changed()
  }

  return {
    mark: () => void (asked = snapshot()),
    start: () => {
      clearInterval(timer)
      failed = undefined
      watched.clear()
      from = asked ?? snapshot()
      asked = undefined
      for (const id of from.holding) watched.add(id)
      waiting = { left: 0, offline: false }
      timer = setInterval(look, pollMs)
      look()
    },
    stop: () => {
      if (timer !== undefined) end()
    },
    waiting: () => timer !== undefined,
    take: () => {
      const state: QuitWait = { waiting, ...(failed && { failed }) }
      failed = undefined
      return state
    }
  }
}
