// preload가 화면에 여는 것. Node나 브라우저 API를 쓰지 않는다
import type { MenuCommand } from './menu'

export type ThemeName = 'dark' | 'light'

export const IPC = {
  setTheme: 'theme:set',
  initialTheme: 'theme:initial',
  copyText: 'clipboard:write-text',
  menuCommand: 'menu:command'
} as const

/** 클립보드로 보낼 수 있는 글자 수 */
export const COPY_MAX_LENGTH = 4096

export interface PreloadBridge {
  /** 창을 열 때의 테마. 화면이 설정을 읽기 전에 쓴다 */
  initialTheme: ThemeName
  /** 창 버튼과 창 바탕을 앱 테마에 맞춘다. remember면 다음에 켤 때의 첫 테마로 기억한다 */
  setTheme(theme: ThemeName, remember: boolean): void
  /** 주소처럼 짧은 글을 클립보드에 넣는다. 비밀값은 보내지 않는다 */
  copyText(text: string): void
  onMenuCommand(cb: (command: MenuCommand) => void): () => void
}
