// 연결 확인의 단계를 차례로 돌린다. 어떻게 끝나든, 지문을 묻느라 멈춰도 연 연결과 타이머를 남기지 않는다
import { randomUUID } from 'node:crypto'
import type { CheckStep, CheckStepId, ConnectionCheck, SecretKind } from '../../../shared/models/check'
import type { HostKey, ServerDraft } from '../../../shared/models/server'
import { timeoutReason } from '../connection/abort'
import type { VerifiedConnection } from '../connection/client'
import type { OpenConnection } from '../connection/connect'
import type { Result } from '../../../shared/models/result'
import type { ServerInfo } from '../../../shared/models/status'
import type { LoadedKey } from '../../keys/inspectKey'
import type { BlockReason, TrustedKey, TrustSource } from '../trust/judge'
import type { Address } from '../connection/lookup'
import { UNLOCKING } from './reasons'
import { secondMs } from '../../../shared/config/time'

/** 화면이 보여주는 순서 */
const ORDER: CheckStepId[] = ['dns', 'port', 'host-key', 'auth', 'facts']

/** 앞 단계가 찾아서 뒤 단계가 쓰는 것 */
export interface Found {
  addresses: Address[]
  connection?: OpenConnection
  /** SSH 연결에 소켓을 내준 포트 연결. 그 SSH 연결을 넘길 때는 이것도 닫지 않는다 */
  released?: OpenConnection
  /** 지문을 통과한 SSH 연결 */
  ssh?: VerifiedConnection
  /** 물은 키 암호로 푼 키. 인증 단계가 가져가면 지운다 */
  unlocked?: Result<LoadedKey>
  /** 서버 정보. 읽지 못했으면 없다 */
  info?: ServerInfo
  /** 통과한 로그인에서 agent가 서명함 */
  signed?: boolean
}

export interface StepContext {
  draft: ConnectionCheck['draft']
  /** 저장한 서버면 그 id */
  serverId?: string
  /** 이 단계의 시간 제한 */
  seconds: number
  /** 시간이 지나거나 취소되면 */
  signal: AbortSignal
  found: Found
  /** 앱이 이 서버에 저장한 지문 */
  trusted?: TrustedKey | TrustedKey[]
  /** 사용자에게 보여주고 신뢰를 받은 지문 */
  confirmed?: HostKey
  /** 바뀐 키 대신 신뢰하기로 한 지문 */
  replacing?: HostKey
  /** 이 확인에서 통과한 지문. 다시 연결하면 이것과 같아야 한다 */
  hostKey?: HostKey
  /** 물어서 받은 답 */
  answer?: Answer
  /** 서버 추가의 확인. 개요가 없어서 막혔을 때 할 일을 글로 알려야 한다 */
  adding?: boolean
  /** 단계 상태를 바꿔 알리고, 시간 제한 없이 기다린다. 취소는 그대로 된다 */
  wait(shown: { detail: string; loginUrl: string }): void
  /** 이 단계의 시간을 잠시 세지 않는다. 돌려준 함수를 부르면 처음부터 다시 센다. 취소는 그대로 된다 */
  hold(): () => void
  /** 확인이 끝나거나 멈출 때 닫을 것. 이미 끝났으면 바로 닫는다 */
  keep(close: () => void): void
}

export interface Answer {
  secret: SecretKind
  value: string
  remember: boolean
}

export type Down = 'dns' | 'timeout' | 'refused'

export type StepResult =
  | { state: 'ok'; detail: string; notes?: string[]; openKey?: CheckStep['openKey']; hostKey?: HostKey; source?: TrustSource }
  | {
      state: 'failed'
      detail: string
      hints?: string[]
      todo?: string[]
      command?: string
      openKey?: CheckStep['openKey']
      fix?: CheckStep['fix']
      changedKey?: CheckStep['changedKey']
      verifyCommand?: string
      reason?: CheckStep['reason']
      /** 지문 때문에 막음. 서버를 믿을 수 없으니 앞에서 통과한 지문도 저장하지 않는다 */
      blocked?: BlockReason
      /** 서버에 닿지 못함 */
      down?: Down
    }
  /** 비밀번호나 키 암호를 묻고 멈춘다. answer() 뒤에 같은 단계를 다시 돌린다 */
  | {
      state: 'needs-secret'
      detail: string
      secret: SecretKind
      /** 서버에 가지 않고 이 PC에서 맞는지 본다 */
      verify?: (value: string, signal: AbortSignal) => Promise<boolean>
      /** 틀렸을 때 보일 글 */
      wrong: string
      /** 저장했거나 적은 것이 틀려서 묻는다 */
      retry?: boolean
    }
  /** 사용자에게 지문을 묻고 멈춘다. trust() 뒤에 같은 단계를 다시 돌린다 */
  | { state: 'needs-trust'; detail: string; hostKey: HostKey; verifyCommand: string }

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
  /** 함수면 단계를 돌릴 때마다 다시 읽는다. 묻는 사이에 신뢰 기록이 바뀔 수 있다 */
  trusted?: TrustedKey | TrustedKey[] | (() => TrustedKey | TrustedKey[] | undefined)
  replacing?: HostKey
  adding?: boolean
  serverId?: string
  /**
   * 모든 단계를 통과했을 때 로그인한 연결을 받는다. true면 받은 쪽의 것이라 닫지 않는다.
   * 없거나 false거나 오류를 내면 닫는다
   */
  handOver?: (connection: VerifiedConnection, info: ServerInfo | undefined, notes: string[], signed: boolean) => boolean
}

export interface RunningCheck {
  id: string
  /** 끝나거나 지문을 물으며 처음 멈출 때 */
  done: Promise<ConnectionCheck>
  /** 보여준 지문을 신뢰하고 이어 간다. 지문을 묻는 중이 아니면 아무것도 하지 않고 undefined */
  trust(): Promise<ConnectionCheck> | undefined
  /** 물은 것에 답한다. 묻는 중이 아니면 undefined. remember는 저장하기 */
  answer(value: string, remember?: boolean): Promise<ConnectionCheck> | undefined
  cancel(): void
  /** 지문 때문에 막았으면 그 이유 */
  blocked(): BlockReason | undefined
  /** 서버에 닿지 못해 실패했으면 그 까닭 */
  down(): Down | undefined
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

export function startCheck({ draft: input, steps, timeoutSec, onChange, id = randomUUID(), trusted, replacing, adding, serverId, handOver }: CheckOptions): RunningCheck {
  const { password: _password, ...draft } = input as ServerDraft
  const check: ConnectionCheck = { id, draft, steps: ORDER.map((step) => ({ id: step, state: 'waiting' })), result: 'running' }
  const found: Found = { addresses: [] }
  let phase: 'running' | 'paused' | 'finished' = 'running'
  let closers: (() => void)[] = []
  let confirmed: HostKey | undefined
  // 답은 단계에만 건네고 check에는 넣지 않는다
  let answer: Answer | undefined
  let asked: { verify?: (value: string, signal: AbortSignal) => Promise<boolean>; wrong: string } | undefined
  let blocked: BlockReason | undefined
  let down: Down | undefined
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
    delete step.todo
    delete step.command
    delete step.notes
    delete step.openKey
    delete step.fix
    delete step.changedKey
    delete step.verifyCommand
    delete step.secret
    delete step.retry
    delete step.blocked
    delete step.down
    emit()
    // 알림을 받은 쪽이 바로 취소했을 수 있다
    if (cancelled) return false
    const countDown = (): NodeJS.Timeout => setTimeout(() => controller.abort(timeoutReason()), timeoutSec * secondMs)
    let timer = countDown()
    let running = true
    let result: StepResult
    let context: StepContext | undefined
    try {
      context = {
        draft,
        serverId,
        seconds: timeoutSec,
        signal: controller.signal,
        found,
        trusted: typeof trusted === 'function' ? trusted() : trusted,
        confirmed,
        replacing,
        adding,
        hostKey: check.hostKey && { ...check.hostKey },
        answer,
        wait: ({ detail, loginUrl }) => {
          if (opened !== closers || cancelled || controller.signal.aborted || step.state !== 'running') return
          clearTimeout(timer)
          Object.assign(step, { detail, loginUrl })
          emit()
        },
        hold: () => {
          clearTimeout(timer)
          return () => {
            clearTimeout(timer)
            if (running && !controller.signal.aborted) timer = countDown()
          }
        },
        // 그 구간이 이미 끝났으면 바로 닫는다
        keep: (closer) => (opened === closers && phase === 'running' ? void opened.push(closer) : close(closer))
      }
      result = await settle(run(context), controller.signal, timeoutSec)
    } catch {
      // 오류의 글은 화면에 옮기지 않는다. 무엇이 섞였는지 모른다
      result = { state: 'failed', detail: '확인하다가 문제가 생겼어요' }
    } finally {
      running = false
      clearTimeout(timer)
      // 연결이 남기는 함수가 context를 붙들어도 답은 따라가지 않는다
      if (context) context.answer = undefined
    }
    delete step.loginUrl
    if (cancelled) return false
    const { hostKey, source, verify, wrong, blocked: why, down: unreachable, ...fields } = result as StepResult & {
      hostKey?: HostKey
      source?: TrustSource
      verify?: (value: string, signal: AbortSignal) => Promise<boolean>
      wrong?: string
      blocked?: BlockReason
      down?: Down
    }
    Object.assign(step, fields)
    if (result.state === 'needs-secret') asked = { verify, wrong: wrong! }
    if (why) blocked = step.blocked = why
    down = unreachable
    if (unreachable) step.down = true
    if (hostKey) check.hostKey = { type: hostKey.type, fingerprint: hostKey.fingerprint }
    if (source) check.hostKeySource = source
    return result.state === 'ok'
  }

  /** 통과한 연결을 받겠다는 곳에 건넨다. 가져갔으면 그 연결 */
  const offer = (): VerifiedConnection | undefined => {
    const { ssh } = found
    const passed = !cancelled && check.steps.every((s) => s.state === 'ok')
    if (!passed || !ssh || !handOver) return undefined
    try {
      return handOver(ssh, found.info, check.steps.flatMap((s) => s.notes ?? []), found.signed === true) ? ssh : undefined
    } catch {
      // 받다가 실패했으면 아래에서 닫는다
      return undefined
    }
  }

  /** 연 것을 모두 닫는다. 넘겨준 연결만 남긴다 */
  const release = (): void => {
    const kept = offer()
    const open = closers
    closers = []
    answer = undefined
    const spared = kept ? [kept.close, found.released?.close] : []
    for (const closer of open) if (!spared.includes(closer)) close(closer)
    delete found.connection
    delete found.released
    delete found.ssh
    delete found.info
  }

  const finish = (): void => {
    phase = 'finished'
    delete found.unlocked
    const passed = check.steps.every((s): boolean => s.state === 'ok')
    check.result = cancelled ? 'cancelled' : passed ? 'ok' : 'failed'
    // 지문을 통과하지 못했으면 저장할 값이 없다
    if (cancelled || blocked || check.steps.find((s) => s.id === 'host-key')?.state !== 'ok') {
      delete check.hostKey
      delete check.hostKeySource
    }
    for (const step of check.steps) {
      if (step.state !== 'ok' && step.state !== 'failed') {
        step.state = 'skipped'
        delete step.secret
        delete step.retry
        if (cancelled) {
          delete step.detail
          delete step.hints
          delete step.todo
          delete step.command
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
        const passed = await runStep(step, impl)
        // 물어서 받은 답은 로그인 단계까지만
        if (step.id === 'auth') answer = undefined
        if (!passed) break
      }
    } finally {
      release()
    }
    const paused = check.steps.find((s) => s.state === 'needs-trust' || s.state === 'needs-secret')
    if (!cancelled && paused) return pause(paused.state === 'needs-trust' ? 'needs-trust' : 'needs-secret')
    finish()
    return structuredClone(check)
  }

  const pause = (result: 'needs-trust' | 'needs-secret'): ConnectionCheck => {
    phase = 'paused'
    check.result = result
    // 알림을 받은 쪽이 바로 답해도 돌려주는 값은 묻는 모습이다
    const asking = structuredClone(check)
    emit()
    return asking
  }

  return {
    id,
    // 부른 쪽이 손잡이를 받은 뒤에 시작한다
    done: Promise.resolve().then(run),
    trust() {
      if (phase !== 'paused' || check.result !== 'needs-trust' || !check.hostKey) return undefined
      phase = 'running'
      confirmed = { ...check.hostKey }
      check.result = 'running'
      return Promise.resolve().then(run)
    },
    answer(value, remember = false) {
      const step = check.steps.find((s) => s.state === 'needs-secret')
      if (phase !== 'paused' || check.result !== 'needs-secret' || !step?.secret) return undefined
      const secret = step.secret
      const { verify, wrong } = asked!
      phase = 'running'
      return (async () => {
        await Promise.resolve()
        let right = value.length > 0
        // 틀린 키 암호는 연결하지 않고 바로 다시 묻는다
        if (right && verify) {
          const controller = (current = new AbortController())
          const timer = setTimeout(() => controller.abort(timeoutReason()), timeoutSec * secondMs)
          Object.assign(step, { state: 'running', detail: UNLOCKING })
          delete step.secret
          delete step.retry
          check.result = 'running'
          emit()
          right = await verify(value, controller.signal).catch(() => false)
          clearTimeout(timer)
          step.state = 'needs-secret'
          step.secret = secret
        }
        if (cancelled) {
          finish()
          return structuredClone(check)
        }
        if (!right) {
          step.detail = wrong
          step.retry = true
          return pause('needs-secret')
        }
        answer = { secret, value, remember }
        check.result = 'running'
        return run()
      })()
    },
    cancel() {
      if (phase === 'finished' || cancelled) return
      cancelled = true
      if (phase === 'paused') finish()
      else current?.abort()
    },
    blocked: () => blocked,
    down: () => down
  }
}
