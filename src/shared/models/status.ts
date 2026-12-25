export type ServerStatus =
  /** 아직 상태를 읽는 기능이 없다 */
  | { kind: 'unknown' }
  | { kind: 'checking' }
  /** 연결 확인이 비밀번호, 키 암호, 브라우저 로그인을 기다리는 중. 메모리에만 */
  | { kind: 'input-needed' }
  | { kind: 'connected' }
  /** 연결 확인을 통과함. 진짜 연결 상태를 읽기 전까지만 쓴다 */
  | { kind: 'verified' }
  /** 지문을 묻는 중이거나 묻다 그만둠. 아직 로그인하지 않았다 */
  | { kind: 'trust-needed' }
  /** 전에 신뢰한 지문(또는 known_hosts)과 달라서 막음 */
  | { kind: 'key-changed'; since: number }
  | { kind: 'unreachable'; since: number; reason: 'dns' | 'timeout' | 'refused'; nextCheckAt?: number }
  | { kind: 'auth-failed'; since: number; reason: 'auth'; message: string }
  | { kind: 'tailscale-off'; since: number }
