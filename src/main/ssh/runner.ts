// 연결 확인의 단계를 차례로 돌린다. 어떻게 끝나든, 지문을 묻느라 멈춰도 연 연결과 타이머를 남기지 않는다
import { randomUUID } from 'node:crypto'
import type { CheckStep, CheckStepId, ConnectionCheck } from '../../shared/models/check'
import type { HostKey, ServerDraft } from '../../shared/models/server'
import { timeoutReason } from './abort'
import type { VerifiedConnection } from './client'
import type { OpenConnection } from './connect'
import type { TrustedKey, TrustSource } from './judge'
import type { Address } from './lookup'

/** 화면이 보여주는 순서 */
const ORDER: CheckStepId[] = ['dns', 'port', 'host-key', 'auth', 'facts']

/** 앞 단계가 찾아서 뒤 단계가 쓰는 것 */
export interface Found {
  addresses: Address[]
  connection?: OpenConnection
  /** 지문을 통과한 SSH 연결 */
  ssh?: VerifiedConnection
}

export interface StepContext {
  draft: ConnectionCheck['draft']
  /** 이 단계의 시간 제한 */
  seconds: number
  /** 시간이 지나거나 취소되면 */
  signal: AbortSignal
  found: Found
  /** 앱이 이 서버에 저장한 지문 */
  trusted?: TrustedKey
  /** 사용자에게 보여주고 신뢰를 받은 지문 */
  confirmed?: HostKey
  /** 확인이 끝나거나 멈출 때 닫을 것. 이미 끝났으면 바로 닫는다 */
  keep(close: () => void): void
}

export type StepResult =
  | { state: 'ok'; detail: string; hostKey?: HostKey; source?: TrustSource }
  | { state: 'failed'; detail: string; hints?: string[]; changedKey?: CheckStep['changedKey'] }
  /** 사용자에게 지문을 묻고 멈춘다. trust() 뒤에 같은 단계를 다시 돌린다 */
  | { state: 'needs-trust'; detail: string; hostKey: HostKey }

export type Step = (context: StepContext) => Promise<StepResult>

/** 아직 만들지 않은 단계는 넣지 않는다. 통과한 것처럼 지나가지 않고 거기서 멈춘다 */
export type Steps = Partial<Record<CheckStepId, Step>>

export interface CheckOptions {
  /** 비밀번호는 받아도 갖지 않는다 */
  draft: ServerDraft | ConnectionCheck['draft']
  steps: Steps
  /** 단계마다의 시간 제한. 설정의 "연결 확인 시간 제한" */
  timeoutSec: number
  onChange?: (check: ConnectionCheck) => void
  id?: string
  /** 저장한 서버를 확인할 때 그 서버의 지문 */
  trusted?: TrustedKey
}

export interface RunningCheck {
  id: string
  /** 끝나거나 지문을 물으며 처음 멈출 때 */
  done: Promise<ConnectionCheck>
  /** 보여준 지문을 신뢰하고 이어 간다. 지문을 묻는 중이 아니면 아무것도 하지 않고 undefined */
  trust(): Promise<ConnectionCheck> | undefined
  cancel(): void
}

/** 단계가 신호를 무시해도 끝난다. 신호를 따르는 단계에는 제 글로 끝낼 틈을 먼저 준다 */
function settle(work: Promise<StepResult>, signal: AbortSignal, seconds: number): Promise<StepResult> {
  return new Promise((resolve, reject) => {
    let later: NodeJS.Immediate | undefined
    const giveUp = (): void => {
      later = setImmediate(() => resolve({ state: 'failed', detail: `${seconds}초 안에 끝나지 않았어요` }))
    }
    if (signal.aborted) giveUp()
    else signal.addEventListener('abort', giveUp, { once: true })
    work.then(resolve, reject).finally(() => {
      clearImmediate(later)
      signal.removeEventListener('abort', giveUp)
    })
  })
}

export function startCheck({ draft: input, steps, timeoutSec, onChange, id = randomUUID(), trusted }: CheckOptions): RunningCheck {
  const { password: _password, ...draft } = input as ServerDraft
  const check: ConnectionCheck = { id, draft, steps: ORDER.map((step) => ({ id: step, state: 'waiting' })), result: 'running' }
  const found: Found = { addresses: [] }
  let phase: 'running' | 'paused' | 'finished' = 'running'
  let closers: (() => void)[] = []
  let confirmed: HostKey | undefined
  let current: AbortController | undefined
  let cancelled = false

  const emit = (): void => {
    try {
      onChange?.(structuredClone(check))
    } catch {
      // 알림을 받는 쪽의 실패가 정리를 막지 않는다
    }
  }

  const close = (closer: () => void): void => {
    try {
      closer()
    } catch {
      // 나머지도 닫는다
    }
  }

  /** 통과하면 true */
  const runStep = async (step: CheckStep, run: Step): Promise<boolean> => {
    const controller = (current = new AbortController())
    /** 이 단계를 돌린 구간이 연 것을 담는 곳 */
    const opened = closers
    step.state = 'running'
    delete step.detail
    delete step.hints
    emit()
    // 알림을 받은 쪽이 바로 취소했을 수 있다
    if (cancelled) return false
    const timer = setTimeout(() => controller.abort(timeoutReason()), timeoutSec * 1000)
    let result: StepResult
    try {
      const context: StepContext = {
        draft,
        seconds: timeoutSec,
        signal: controller.signal,
        found,
        trusted,
        confirmed,
        // 그 구간이 이미 끝났으면 바로 닫는다
        keep: (closer) => (opened === closers && phase === 'running' ? void opened.push(closer) : close(closer))
      }
      result = await settle(run(context), controller.signal, timeoutSec)
    } catch {
      // 오류의 글은 화면에 옮기지 않는다. 무엇이 섞였는지 모른다
      result = { state: 'failed', detail: '확인하다가 문제가 생겼어요' }
    } finally {
      clearTimeout(timer)
    }
    if (cancelled) return false
    const { hostKey, source, ...fields } = result as StepResult & { hostKey?: HostKey; source?: TrustSource }
    Object.assign(step, fields)
    if (hostKey) check.hostKey = { type: hostKey.type, fingerprint: hostKey.fingerprint }
    if (source) check.hostKeySource = source
    return result.state === 'ok'
  }

  /** 연 것을 모두 닫는다 */
  const release = (): void => {
    const open = closers
    closers = []
    for (const closer of open) close(closer)
    delete found.connection
    delete found.ssh
  }

  const finish = (): void => {
    phase = 'finished'
    const passed = check.steps.every((s): boolean => s.state === 'ok')
    check.result = cancelled ? 'cancelled' : passed ? 'ok' : 'failed'
    // 지문을 통과하지 못했으면 저장할 값이 없다
    if (cancelled || check.steps.find((s) => s.id === 'host-key')?.state !== 'ok') {
      delete check.hostKey
      delete check.hostKeySource
    }
    for (const step of check.steps) {
      if (step.state !== 'ok' && step.state !== 'failed') {
        step.state = 'skipped'
        if (cancelled) {
          delete step.detail
          delete step.hints
        }
      }
    }
    emit()
  }

  const run = async (): Promise<ConnectionCheck> => {
    try {
      for (const step of check.steps) {
        if (cancelled) break
        if (step.state === 'ok') continue
        const impl = steps[step.id]
        if (!impl) {
          step.detail = '아직 확인할 수 없어요'
          break
        }
        if (!(await runStep(step, impl))) break
      }
    } finally {
      release()
    }
    if (!cancelled && check.steps.some((s) => s.state === 'needs-trust')) {
      phase = 'paused'
      check.result = 'needs-trust'
      // 알림을 받은 쪽이 바로 trust()를 불러도 돌려주는 값은 묻는 모습이다
      const asking = structuredClone(check)
      emit()
      return asking
    }
    finish()
    return structuredClone(check)
  }

  return {
    id,
    // 부른 쪽이 손잡이를 받은 뒤에 시작한다
    done: Promise.resolve().then(run),
    trust() {
      if (phase !== 'paused' || !check.hostKey) return undefined
      phase = 'running'
      confirmed = { ...check.hostKey }
      check.result = 'running'
      return Promise.resolve().then(run)
    },
    cancel() {
      if (phase === 'finished' || cancelled) return
      cancelled = true
      if (phase === 'paused') finish()
      else current?.abort()
    }
  }
}
