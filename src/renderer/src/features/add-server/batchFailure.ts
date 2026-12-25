// 여러 대 확인에서 실패한 줄에 무엇을 둘지. React를 가져오지 않는다 (시험에서 바로 부른다)
import type { CheckStep } from '../../../../shared/models'

/** 승인·비밀 보관함·Tailscale은 config를 고쳐서 풀리는 것이 아니다 */
const NOT_CONFIG: CheckStep['reason'][] = ['agent-silent', 'agent-refused', 'keychain-silent', 'tailscale-off']

export function batchFailure({ id, reason, blocked, hints, todo, command }: CheckStep) {
  return {
    // 키 파일이 없으면 저장도 되지 않는다. 지문 때문에 막은 것은 저장할 수 없다
    savable: !blocked && reason !== 'key-missing',
    editable: !blocked && (id === 'dns' || id === 'port' || id === 'auth') && !NOT_CONFIG.includes(reason),
    wrongPassword: reason === 'password-rejected',
    hints,
    todo,
    command
  }
}
