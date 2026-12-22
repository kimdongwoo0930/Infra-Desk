export type ServerStatus =
  /** 아직 상태를 읽는 기능이 없다 */
  | { kind: 'unknown' }
  | { kind: 'checking' }
  | { kind: 'connected' }
  | { kind: 'unreachable'; since: number; reason: 'dns' | 'timeout' | 'refused'; nextCheckAt: number }
  /** reason 'host-key': 전에 신뢰한 호스트 키와 달라서 로그인하기 전에 막았다 */
  | { kind: 'auth-failed'; since: number; reason: 'auth' | 'host-key'; message: string }
  | { kind: 'tailscale-off'; since: number }

/** 응답 없는 서버를 다시 확인하는 간격(분). 마지막 다음부터는 설정의 최댓값 */
export const RETRY_STEPS_MIN = [1, 2, 5, 10, 20, 40, 60]
