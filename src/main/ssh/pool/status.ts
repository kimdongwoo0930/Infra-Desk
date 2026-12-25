// 연결 확인의 모습을 목록에 보일 상태로 바꾼다
import type { ConnectionCheck } from '../../../shared/models/check'
import type { InputNeed, ServerStatus } from '../../../shared/models/status'
import type { RunningCheck } from '../check/runner'

/** 사용자가 해야 하는 것. 없으면 undefined */
function needOf({ steps }: ConnectionCheck): InputNeed | undefined {
  if (steps.some((s) => s.loginUrl)) return 'browser-login'
  return steps.find((s) => s.state === 'needs-secret')?.secret
}

/** undefined면 말할 것이 없다 */
export function statusOf(check: ConnectionCheck, run: Pick<RunningCheck, 'blocked' | 'down'>): ServerStatus | undefined {
  if (check.result === 'needs-trust') return { kind: 'trust-needed' }
  if (check.result === 'ok') return { kind: 'connected' }
  const need = needOf(check)
  if (need) return { kind: 'input-needed', need }
  if (check.result === 'running') return { kind: 'checking' }
  if (check.result !== 'failed') return undefined
  const since = Date.now()
  if (run.blocked()) return { kind: 'key-changed', since }
  const step = check.steps.find((s) => s.state === 'failed')
  if (!step) return undefined
  if (step.reason === 'tailscale-off') return { kind: 'tailscale-off', since }
  const down = run.down()
  if (!down && step.id === 'auth') return { kind: 'auth-failed', since, reason: 'auth', message: step.detail ?? '' }
  return { kind: 'unreachable', since, reason: down ?? (step.id === 'dns' ? 'dns' : 'refused') }
}
