// 개발 실행에서만 쓰는 가짜 상태 전환. 빌드한 앱에는 들어가지 않는다
export const DEV_SCENARIOS = [
  { id: 'normal', label: '보통' },
  { id: 'empty', label: '서버 0대' },
  { id: 'loading', label: '불러오는 중' },
  { id: 'unreachable', label: '응답 없음' },
  { id: 'auth-failed', label: '인증 실패' },
  { id: 'tailscale-off', label: 'Tailscale 꺼짐' },
  { id: 'host-key', label: '호스트 키 바뀜' },
  { id: 'key-revoked', label: '취소한 호스트 키' },
  { id: 'key-broken', label: '깨진 지문' },
  { id: 'key-while-trusting', label: '신뢰하는 사이에 바뀐 키' },
  { id: 'no-ssh-config', label: 'ssh config 없음' },
  { id: 'containers', label: '컨테이너 경우' },
  { id: 'first-run', label: '첫 실행으로 되돌리기' }
] as const

export type DevScenario = (typeof DEV_SCENARIOS)[number]['id']

export const DEV_SCENARIO_CHANNEL = 'dev:scenario'
export const DEV_GALLERY_CHANNEL = 'dev:gallery'
export const DEV_GALLERY_LABEL = '부품 모아 보기'

export interface DevBridge {
  onScenario(cb: (scenario: DevScenario) => void): () => void
  onGallery(cb: () => void): () => void
}
