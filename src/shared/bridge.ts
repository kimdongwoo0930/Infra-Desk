// preload가 화면에 여는 것. Node나 브라우저 API를 쓰지 않는다
export type ThemeName = 'dark' | 'light'

export const IPC = {
  setNativeTheme: 'theme:set-native'
} as const

export interface PreloadBridge {
  /** 창 버튼 같은 운영체제가 그리는 부분을 앱 테마에 맞춘다 */
  setNativeTheme(theme: ThemeName): void
}
