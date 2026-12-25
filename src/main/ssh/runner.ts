// 연결 확인의 단계를 차례로 돌린다. 어떻게 끝나든 연 연결과 타이머를 남기지 않는다
import { randomUUID } from 'node:crypto'
import type { CheckStep, CheckStepId, ConnectionCheck } from '../../shared/models/check'
import type { ServerDraft } from '../../shared/models/server'
import { timeoutReason } from './abort'
import type { OpenConnection } from './connect'
import type { Address } from './lookup'

/** 화면이 보여주는 순서 */
const ORDER: CheckStepId[] = ['dns', 'port', 'host-key', 'auth', 'facts']

/** 앞 단계가 찾아서 뒤 단계가 쓰는 것 */
export interface Found {
  addresses: Address[]
  connection?: OpenConnection
}

export interface StepContext {
  draft: ConnectionCheck['draft']
  /** 이 단계의 시간 제한 */
  seconds: number
  /** 시간이 지나거나 취소되면 */
  signal: AbortSignal
  found: Found
  /** 확인이 끝날 때 닫을 것. 이미 끝났으면 바로 닫는다 */
  keep(close: () => void): void
}

export type StepResult = { state: 'ok'; detail: string } | { state: 'failed'; detail: string; hints?: string[] }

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
}

export interface RunningCheck {
  id: string
  done: Promise<ConnectionCheck>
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

export function startCheck({ draft: input, steps, timeoutSec, onChange, id = randomUUID() }: CheckOptions): RunningCheck {
  const { password: _password, ...draft } = input as ServerDraft
  const check: ConnectionCheck = { id, draft, steps: ORDER.map((step) => ({ id: step, state: 'waiting' })), result: 'running' }
  const found: Found = { addresses: [] }
  const closers: (() => void)[] = []
  let current: AbortController | undefined
  let cancelled = false
  let finished = false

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

  const runStep = async (step: CheckStep, run: Step): Promise<void> => {
    const controller = (current = new AbortController())
    step.state = 'running'
    emit()
    // 알림을 받은 쪽이 바로 취소했을 수 있다
    if (cancelled) return
    const timer = setTimeout(() => controller.abort(timeoutReason()), timeoutSec * 1000)
    let result: StepResult
    try {
      const context: StepContext = {
        draft,
        seconds: timeoutSec,
        signal: controller.signal,
        found,
        keep: (closer) => (finished ? close(closer) : void closers.push(closer))
      }
      result = await settle(run(context), controller.signal, timeoutSec)
    } catch {
      // 오류의 글은 화면에 옮기지 않는다. 무엇이 섞였는지 모른다
      result = { state: 'failed', detail: '확인하다가 문제가 생겼어요' }
    } finally {
      clearTimeout(timer)
    }
    if (!cancelled) Object.assign(step, result)
  }

  const run = async (): Promise<ConnectionCheck> => {
    try {
      for (const step of check.steps) {
        if (cancelled) break
        const impl = steps[step.id]
        if (!impl) {
          step.detail = '아직 확인할 수 없어요'
          break
        }
        await runStep(step, impl)
        if (step.state !== 'ok') break
      }
    } finally {
      finished = true
      for (const closer of closers.splice(0)) close(closer)
    }
    check.result = cancelled ? 'cancelled' : check.steps.every((s) => s.state === 'ok') ? 'ok' : 'failed'
    for (const step of check.steps) {
      if (step.state === 'waiting' || step.state === 'running') {
        step.state = 'skipped'
        if (cancelled) delete step.detail
      }
    }
    emit()
    return structuredClone(check)
  }

  return {
    id,
    // 부른 쪽이 손잡이를 받은 뒤에 시작한다
    done: Promise.resolve().then(run),
    cancel() {
      if (finished) return
      cancelled = true
      current?.abort()
    }
  }
}
