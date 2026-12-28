// 화면(renderer)이 멈추거나 죽어도 앱은 살린다. 다시 열면 화면이 갖던 것(터미널)은 끝난다
import type { BrowserWindow, MessageBoxOptions, MessageBoxReturnValue } from 'electron'

type Ask = (window: BrowserWindow, options: MessageBoxOptions) => Promise<MessageBoxReturnValue>

export function watchRenderer(window: BrowserWindow, ask: Ask, unsaved: () => boolean = () => false): void {
  /** 떠 있는 물음. 화면이 스스로 풀리면 거둔다 */
  let asking: AbortController | null = null
  const contents = window.webContents

  /** dead: 화면이 이미 꺼졌다. 기다려도 돌아오지 않는다 */
  const offer = async (message: string, dead = false): Promise<void> => {
    asking?.abort()
    const mine = (asking = new AbortController())
    const { response } = await ask(window, {
      type: 'warning',
      message,
      // 이미 꺼진 화면의 고친 내용은 사라진 뒤라, 멈춘 것을 끝낼 때만 말한다
      detail: `${!dead && unsaved() ? '저장 안 한 내용은 사라져요. ' : ''}tmux 터미널은 서버에 남고, 일반 셸은 끝나요.`,
      buttons: ['화면 다시 열기', dead ? '창 닫기' : '기다리기'],
      defaultId: dead ? 0 : 1,
      cancelId: 1,
      signal: mine.signal
    })
    // 거둔 물음의 답은 버린다
    if (asking !== mine) return
    asking = null
    if (window.isDestroyed()) return
    if (response !== 0) return dead ? window.close() : undefined
    // 도는 화면은 다시 읽기를 받지 못해서 먼저 끝낸다
    if (contents.isCrashed()) return contents.reload()
    // 끝난 것을 알린 뒤에 읽는다. 바로 읽으면 죽는 중인 화면에 간다
    ending = true
    contents.forcefullyCrashRenderer()
  }

  /** 다시 열려고 우리가 끝낸 것은 묻지 않는다 */
  let ending = false
  window.on('unresponsive', () => void offer('화면이 응답하지 않아요'))
  window.on('responsive', () => {
    asking?.abort()
    asking = null
  })
  contents.on('render-process-gone', (_event, details) => {
    if (ending) {
      ending = false
      setImmediate(() => !window.isDestroyed() && contents.reload())
    } else if (details.reason !== 'clean-exit') void offer('화면이 갑자기 꺼졌어요', true)
  })
}
