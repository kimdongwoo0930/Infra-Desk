export type ServerStatus =
  /** 아직 상태를 읽는 기능이 없다 */
  | { kind: 'unknown' }
  | { kind: 'checking' }
  | { kind: 'connected' }
  /** 연결 확인을 통과함. 진짜 연결 상태를 읽기 전까지만 쓴다 */
  | { kind: 'verified' }
  /** 지문을 묻는 중이거나 묻다 그만둠. 아직 로그인하지 않았다 */
  | { kind: 'trust-needed' }
  /** 전에 신뢰한 지문(또는 known_hosts)과 달라서 막음 */
  | { kind: 'key-changed'; since: number }
  | { kind: 'unreachable'; since: number; reason: 'dns' | 'timeout' | 'refused'; nextCheckAt?: number }
  /** reason 'host-key': 전에 신뢰한 호스트 키와 달라서 로그인하기 전에 막았다 */
  | { kind: 'auth-failed'; since: number; reason: 'auth' | 'host-key'; message: string }
  | { kind: 'tailscale-off'; since: number }

/** 응답 없는 서버를 다시 확인하는 간격(분). 마지막 다음부터는 설정의 최댓값 */
export const RETRY_STEPS_MIN = [1, 2, 5, 10, 20, 40, 60]
