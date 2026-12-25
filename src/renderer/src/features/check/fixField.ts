// 실패한 단계에서 [입력 고치기]가 갈 칸. React를 가져오지 않는다 (시험에서 바로 부른다)
import type { CheckStep, DraftAuth } from '../../../../shared/models'

export type FixField = 'name' | 'host' | 'port' | 'user' | 'method' | 'password' | 'key'

/** main이 원인을 알면 그 칸 */
export function fixField({ id: step, fix, reason }: CheckStep, auth: DraftAuth['kind']): FixField {
  // 거절의 까닭이 사용자 이름일 수도 있지만, 다시 넣을 비밀번호를 가려지지 않는 칸에 치게 두지 않는다
  if (reason === 'password-rejected') return 'password'
  if (fix) return fix
  if (step === 'auth') return auth === 'password' ? 'password' : auth === 'key' ? 'key' : 'user'
  return ({ dns: 'host', port: 'port', 'host-key': 'host', facts: 'name' } as const)[step]
}
