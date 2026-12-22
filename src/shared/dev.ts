import type { ThemeName } from './bridge'

// 개발 실행에서만 쓰는 가짜 상태 전환. 빌드한 앱에는 들어가지 않는다
export const DEV_SCENARIOS = [
  { id: 'normal', label: '보통' },
  { id: 'empty', label: '서버 0대' },
  { id: 'loading', label: '불러오는 중' },
  { id: 'unreachable', label: '응답 없음' },
  { id: 'auth-failed', label: '인증 실패' },
  { id: 'tailscale-off', label: 'Tailscale 꺼짐' },
  { id: 'first-run', label: '첫 실행으로 되돌리기' }
] as const

export type DevScenario = (typeof DEV_SCENARIOS)[number]['id']

export const DEV_SCENARIO_CHANNEL = 'dev:scenario'
export const DEV_GALLERY_CHANNEL = 'dev:gallery'
export const DEV_GALLERY_LABEL = '부품 모아 보기'
export const DEV_THEME_CHANNEL = 'dev:theme'

export interface DevBridge {
  onScenario(cb: (scenario: DevScenario) => void): () => void
  onGallery(cb: () => void): () => void
  onTheme(cb: (theme: ThemeName) => void): () => void
}
