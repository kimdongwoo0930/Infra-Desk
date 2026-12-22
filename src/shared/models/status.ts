export type ServerStatus =
  | { kind: 'checking' }
  | { kind: 'connected' }
  | { kind: 'unreachable'; since: number; reason: 'dns' | 'timeout' | 'refused'; nextCheckAt: number }
  | { kind: 'auth-failed'; since: number; message: string }
  | { kind: 'tailscale-off'; since: number }
