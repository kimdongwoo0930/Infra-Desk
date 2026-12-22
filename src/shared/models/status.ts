export type ServerStatus =
  | { kind: 'checking' }
  | { kind: 'connected' }
  | { kind: 'unreachable'; since: number; reason: 'dns' | 'timeout' | 'refused'; nextCheckAt: number }
  /** reason 'host-key': 전에 신뢰한 호스트 키와 달라서 로그인하기 전에 막았다 */
  | { kind: 'auth-failed'; since: number; reason: 'auth' | 'host-key'; message: string }
  | { kind: 'tailscale-off'; since: number }
