// 연결 확인의 모습을 목록에 보일 상태로 바꾼다
import type { ConnectionCheck } from '../../../shared/models/check'
import type { InputNeed, ServerStatus } from '../../../shared/models/status'
import type { RunningCheck } from '../check/runner'
import { BLOCKED } from '../check/reasons'

/** 사용자가 해야 하는 것. 없으면 undefined */
function needOf({ steps }: ConnectionCheck): InputNeed | undefined {
  if (steps.some((s) => s.loginUrl)) return 'browser-login'
  return steps.find((s) => s.state === 'needs-secret')?.secret
}

/** undefined면 말할 것이 없다 */
export function statusOf(check: ConnectionCheck, run: Pick<RunningCheck, 'blocked' | 'down'>): ServerStatus | undefined {
  if (check.result === 'needs-trust') return { kind: 'trust-needed' }
  if (check.result === 'ok') {
    const notes = check.steps.flatMap((s) => s.notes ?? [])
    return { kind: 'connected', since: Date.now(), ...(notes.length > 0 && { notes }) }
  }
  const need = needOf(check)
  if (need) return { kind: 'input-needed', need }
  if (check.result === 'running') return { kind: 'checking' }
  if (check.result !== 'failed') return undefined
  const since = Date.now()
  const step = check.steps.find((s) => s.state === 'failed')
  const blocked = run.blocked()
  if (blocked) {
    const { detail, todo }: { detail?: string; todo?: string[] } = step?.detail ? step : BLOCKED[blocked]
    return { kind: 'key-changed', since, reason: blocked, detail: detail!, ...(todo && { todo }) }
  }
  if (!step) return undefined
  if (step.reason === 'tailscale-off') return { kind: 'tailscale-off', since }
  if (step.reason === 'agent-silent') return { kind: 'input-needed', need: 'agent' }
  if (step.reason === 'keychain-silent') return { kind: 'input-needed', need: 'keychain' }
  const down = run.down()
  const why = {
    detail: step.detail ?? '',
    hints: step.hints ?? [],
    ...(step.todo && { todo: step.todo }),
    ...(step.reason === 'password-rejected' && { passwordRejected: true })
  }
  // 서버에 닿아 로그인을 시작한 뒤의 실패는 저절로 다시 하지 않는다. 서버 정보 단계는 로그인한 뒤다
  if (!down && (step.id === 'auth' || step.id === 'facts')) return { kind: 'auth-failed', since, reason: 'auth', ...why, ...(step.reason === 'agent-refused' && { agentRefused: true }) }
  return { kind: 'unreachable', since, reason: down ?? (step.id === 'dns' ? 'dns' : 'timeout'), ...why }
}
