// 저장 안 한 파일이 있으면 앱을 끄거나 창을 닫기 전에 화면에 묻게 한다.
// 화면이 답하지 않으면 OS의 창으로 묻는다. 화면이 죽었으면 고친 내용도 없으니 막지 않는다.
// Electron을 부르지 않아서 시험할 수 있다
import type { QuitAnswer, QuitReason } from '../../shared/bridge/quit'

export interface GuardedWindow {
  id: number
  /** 화면에 묻는다 */
  ask: (reason: QuitReason) => void
  /** OS의 창. true면 끈다 */
  askOs: (reason: QuitReason, names: string[]) => Promise<boolean>
  close: () => void
}

export interface UnsavedGuard {
  /** 화면이 알려 준 저장 안 한 파일 */
  report: (id: number, names: string[]) => void
  /** 화면이 죽었거나 새로 읽었거나 창이 없어졌다 */
  forget: (id: number) => void
  /** 그 창에 저장 안 한 파일이 있다 */
  holds: (id: number) => boolean
  /** true면 지금은 닫지 않는다 */
  blocksClose: (window: GuardedWindow) => boolean
  /** true면 지금은 끄지 않는다 */
  blocksQuit: (windows: GuardedWindow[], reason?: 'quit' | 'logout') => boolean
  answer: (id: number, answer: QuitAnswer) => void
}

/** busy: 저장 안 한 파일이 없어도 물어야 하는 일(복사, 전송)이 돌고 있다. later: 전송이 끝나면 끄기를 골랐다 */
export function createUnsavedGuard(quit: () => void, silentMs: number, busy: (reason: QuitReason) => boolean = () => false, later: () => void = () => {}): UnsavedGuard {
  const unsaved = new Map<number, string[]>()
  /** 버려도 된다고 한 창 */
  const approved = new Set<number>()
  const waiting = new Map<number, { window: GuardedWindow; reason: QuitReason; timer?: ReturnType<typeof setTimeout>; os?: boolean }>()

  const held = (id: number, reason: QuitReason): boolean => !approved.has(id) && ((unsaved.get(id)?.length ?? 0) > 0 || busy(reason))

  const proceed = (id: number): void => {
    const asked = waiting.get(id)
    if (!asked) return
    waiting.delete(id)
    clearTimeout(asked.timer)
    approved.add(id)
    if (asked.reason === 'close') asked.window.close()
    else quit()
  }

  const ask = (window: GuardedWindow, reason: QuitReason): void => {
    const before = waiting.get(window.id)
    // OS의 창이 이미 떠 있다
    if (before?.os) return
    clearTimeout(before?.timer)
    const asked: { window: GuardedWindow; reason: QuitReason; timer?: ReturnType<typeof setTimeout>; os?: boolean } = { window, reason }
    waiting.set(window.id, asked)
    asked.timer = setTimeout(() => {
      asked.os = true
      void window.askOs(reason, unsaved.get(window.id) ?? []).then(
        (discard) => {
          if (waiting.get(window.id) !== asked) return
          if (discard) return proceed(window.id)
          // 화면이 풀려서 뒤늦게 띄운 창의 답은 받는다
          asked.os = false
        },
        () => waiting.delete(window.id)
      )
    }, silentMs)
    window.ask(reason)
  }

  return {
    report: (id, names) => {
      unsaved.set(id, names)
      // 다시 고쳤으면 다시 묻는다
      if (names.length > 0) approved.delete(id)
    },
    forget: (id) => {
      unsaved.delete(id)
      approved.delete(id)
      clearTimeout(waiting.get(id)?.timer)
      // 끄려던 것이었는데 화면이 없어졌으면 마저 끈다
      const asked = waiting.get(id)
      waiting.delete(id)
      if (asked && asked.reason !== 'close') quit()
    },
    holds: (id) => (unsaved.get(id)?.length ?? 0) > 0,
    blocksClose: (window) => {
      if (!held(window.id, 'close')) return false
      ask(window, 'close')
      return true
    },
    blocksQuit: (windows, reason = 'quit') => {
      const holding = windows.filter((window) => held(window.id, reason))
      for (const window of holding) ask(window, reason)
      return holding.length > 0
    },
    answer: (id, answer) => {
      const asked = waiting.get(id)
      if (!asked) return
      // OS의 창이 뜬 뒤에 온 화면의 답은 받지 않는다
      if (asked.os) return
      if (answer === 'seen') return clearTimeout(asked.timer)
      if (answer === 'proceed') return proceed(id)
      clearTimeout(asked.timer)
      waiting.delete(id)
      // 버려도 된다고 적지 않는다. 끄기 직전에 다시 묻는다
      if (answer === 'later') later()
    }
  }
}
