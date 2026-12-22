// 주소와 포트에 따라 연결 확인 결과가 정해진다
//   포트가 22가 아니면 → 포트 실패
//   129.154.60.211 (oci-a2) → 인증 실패
//   *.invalid → 주소를 못 찾음
//   처음 보는 주소(100.x 제외) → 호스트 키에서 멈춤
//   192.0.2.66 → 전에 신뢰한 키와 다름
//   키 파일 ~/.ssh/vps_rsa → 없음
//   키 암호 wrong → 틀림
import { state } from './store'

export const CHANGED_KEY_HOST = '192.0.2.66'
export const MISSING_KEY = '~/.ssh/vps_rsa'
export const WRONG_PASSPHRASE = 'wrong'

export type Failure = 'dns' | 'port' | 'auth' | null

export function failureFor(host: string, port: number): Failure {
  if (host.endsWith('.invalid')) return 'dns'
  if (port !== 22) return 'port'
  if (host === '129.154.60.211') return 'auth'
  return null
}

export const needsTrust = (host: string): boolean =>
  !host.startsWith('100.') && !state.trustedHosts.has(host)
