// preload가 화면에 여는 것. Node나 브라우저 API를 쓰지 않는다
import type { MenuCommand } from './menu'

export type ThemeName = 'dark' | 'light'

export const IPC = {
  setNativeTheme: 'theme:set-native',
  copyText: 'clipboard:write-text',
  menuCommand: 'menu:command'
} as const

/** 클립보드로 보낼 수 있는 글자 수 */
export const COPY_MAX_LENGTH = 4096

export interface PreloadBridge {
  /** 창 버튼 같은 운영체제가 그리는 부분을 앱 테마에 맞춘다 */
  setNativeTheme(theme: ThemeName): void
  /** 주소처럼 짧은 글을 클립보드에 넣는다. 비밀값은 보내지 않는다 */
  copyText(text: string): void
  onMenuCommand(cb: (command: MenuCommand) => void): () => void
}
