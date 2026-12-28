// 화면에 물을 수 없을 때(답이 없거나 창이 없다) OS의 창으로 묻는다. Electron을 부르지 않아서 시험할 수 있다
import type { QuitReason } from '../../shared/bridge/quit'
import { holdsQuit, TRANSFER_TITLE, transferBody, workSentences } from '../../shared/rules/quit'
import type { Os } from '../../shared/config/os'
import type { Work } from './drain'

export interface OsQuestion {
  type: 'warning'
  message: string
  detail: string
  /** 첫 번째가 취소 */
  buttons: string[]
  defaultId: number
  cancelId: number
}

/** 창을 띄우고 고른 단추의 번호를 돌려준다 */
export type ShowQuestion = (question: OsQuestion) => Promise<number>

const question = (message: string, detail: string, ...buttons: string[]): OsQuestion => ({ type: 'warning', message, detail, buttons: ['취소', ...buttons], defaultId: 0, cancelId: 0 })

/** 맥은 창을 닫아도 앱이 남아서 하던 일이 이어진다. 로그아웃은 전송 때문에 막지 않는다 */
export function busyFor(reason: QuitReason, os: Os, { lines, copies, removes }: Work): boolean {
  if (reason === 'close' && os === 'mac') return false
  return copies + removes > 0 || (reason !== 'logout' && lines.some(holdsQuit))
}

/** 화면이 답하지 않을 때. true면 끈다. 저장 안 한 파일을 먼저 묻고, 그다음에 하던 일을 묻는다 */
export async function askSilent(show: ShowQuestion, reason: QuitReason, names: string[], read: () => Work, os: Os): Promise<boolean> {
  const closing = reason === 'close' && os === 'mac'
  const leave = reason === 'close' ? '닫기' : '끄기'
  if (names.length) {
    const list = `${names.slice(0, 10).join('\n')}\n\n화면이 답하지 않아서 저장할 수 없어요.`
    if ((await show(question('저장 안 한 파일이 있어요', list, `저장 안 하고 ${leave}`))) !== 1) return false
  }
  const work = read()
  if (!busyFor(reason, os, work)) return true
  const sentences = workSentences(closing || (reason === 'close' && os !== 'mac'), work.copies > 0, work.removes > 0)
  if (reason !== 'logout' && work.lines.some(holdsQuit)) {
    return (await show(question(TRANSFER_TITLE, [transferBody(work.lines), ...sentences].join('. '), '멈추고 끄기'))) === 1
  }
  return (await show(question(work.removes > 0 ? '삭제하는 중이에요' : '복사하는 중이에요', sentences.join('. '), leave))) === 1
}

/** 창이 없는데(맥) 끄려고 한다. 창을 새로 띄우지 않고 묻는다. waiting: 전송이 끝나면 끄려고 기다리는 중 */
export async function askWindowless(show: ShowQuestion, { lines, copies, removes }: Work, waiting = false): Promise<'cancel' | 'stop' | 'wait'> {
  const sentences = workSentences(false, copies > 0, removes > 0)
  const holds = lines.some(holdsQuit)
  if (!holds && !waiting) {
    const picked = await show(question(removes > 0 ? '삭제하는 중이에요' : '복사하는 중이에요', sentences.join('. '), '끄기'))
    return picked === 1 ? 'stop' : 'cancel'
  }
  const body = holds ? transferBody(lines) : '전송이 끝나면 끄려고 기다리는 중이에요'
  const picked = await show(question(TRANSFER_TITLE, [body, ...sentences].join('. '), '멈추고 끄기', '전송 끝나면 끄기'))
  return picked === 1 ? 'stop' : picked === 2 ? 'wait' : 'cancel'
}

/** 끄려고 할 때. 창이 있으면 화면에 묻고, 창 없이 남는 것은 맥뿐이다(다른 OS는 마지막 창이 닫혀서 끄는 것이라 이미 물었다) */
export function blocksAppQuit<W>(windows: W[], os: Os, unsaved: (windows: W[]) => boolean, windowless: () => boolean): boolean {
  return windows.length ? unsaved(windows) : os === 'mac' && windowless()
}

export interface Windowless {
  /** 창이 없는 맥에서 끄려고 한다. true면 지금은 끄지 않고 묻는다 */
  blocks: () => boolean
  /** 정리를 시작했다(will-quit). 그 뒤에 다시 끄는 것은 묻지 않는다 */
  leaving: () => void
}

/** drain: 끝나면 끄려고 기다리는 것 */
export function createWindowless(show: ShowQuestion, read: () => Work, drain: { waiting: () => boolean; mark: () => void; start: () => void }, quit: () => void): Windowless {
  let asking = false
  let decided = false
  return {
    leaving: () => void (decided = true),
    blocks: () => {
      // 정리하는 동안에도 줄은 돌던 모양으로 남아 있다. 여기서 또 물으면 끝나지 않는다
      if (decided || (!drain.waiting() && !busyFor('quit', 'mac', read()))) return false
      if (asking) return true
      asking = true
      drain.mark()
      void askWindowless(show, read(), drain.waiting()).then((picked) => {
        asking = false
        if (picked === 'wait') return drain.start()
        if (picked !== 'stop') return
        decided = true
        quit()
      })
      return true
    }
  }
}
