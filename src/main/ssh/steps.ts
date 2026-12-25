// 진짜로 확인하는 단계. 지금은 주소 찾기, 포트 연결, 지문 확인까지
import { join } from 'node:path'
import { openVerified } from './client'
import { connectPort, type Dial } from './connect'
import { algorithmsFor, describeHostKey, keyNameOfLabel, type ServerKey } from './hostKey'
import { judge, type Judgment } from './judge'
import { readKnownHosts } from './knownHosts'
import { resolveHost, type Lookup } from './lookup'
import {
  BLOCKED,
  handshakeFailure,
  HOST_KEY_ASK,
  HOST_KEY_ASK_OTHER_TYPE,
  HOST_KEY_PASSED,
  INVALID_HOST,
  portFailure,
  type PortTarget
} from './reasons'
import type { Step, StepContext, StepResult, Steps } from './runner'

export interface CheckStepOptions {
  os: PortTarget['os']
  /** 홈 폴더. 앱에서는 env.ts의 homeDir (테스트 홈을 따른다) */
  home: () => string
  /** 테스트에서 바꿔 끼운다 */
  lookup?: Lookup
  dial?: Dial
  staggerMs?: number
}

const dnsStep =
  ({ lookup }: CheckStepOptions): Step =>
  async ({ draft, seconds, signal, found }) => {
    if (draft.user.startsWith('-')) return { state: 'failed', detail: INVALID_HOST.detail, hints: INVALID_HOST.hints }
    const result = await resolveHost(draft.host, { signal, seconds, lookup })
    if (!result.ok) return { state: 'failed', detail: result.detail, hints: result.hints }
    found.addresses = result.addresses
    return { state: 'ok', detail: result.detail }
  }

/** 주소 찾기가 돌려준 주소로 연결한다. 실패하면 화면에 보일 결과 */
async function openPort(
  { os, dial, staggerMs }: CheckStepOptions,
  { draft: { host, port }, seconds, signal, found, keep }: StepContext
): Promise<StepResult> {
  const result = await connectPort(found.addresses, port, { signal, dial, staggerMs })
  if (!result.ok) {
    const { detail, hints } = portFailure(result.code, { host, address: result.address, port, seconds, os })
    return { state: 'failed', detail, hints }
  }
  const { connection } = result
  keep(connection.close)
  found.connection = connection
  return { state: 'ok', detail: `${port}번 포트 열림 · ${connection.ms}ms` }
}

const portStep =
  (options: CheckStepOptions): Step =>
  (context) =>
    openPort(options, context)

const hostKeyStep =
  (options: CheckStepOptions): Step =>
  async (context) => {
    const { draft, seconds, signal, found, keep, trusted, confirmed } = context
    const path = join(options.home(), '.ssh', 'known_hosts')
    const known = await readKnownHosts(path, draft.host, draft.port, signal)
    // 지문을 묻느라 끊었으면 포트부터 다시 연결한다
    if (!found.connection) {
      const opened = await openPort(options, context)
      if (opened.state !== 'ok') return opened
    }
    const socket = found.connection!.release()
    delete found.connection
    if (socket.destroyed) return { state: 'failed', ...handshakeFailure('closed', seconds) }

    let seen: { key: ServerKey; judgment: Judgment } | undefined
    const result = await openVerified({
      socket,
      username: draft.user,
      signal,
      // 판정이 보는 것과 같은 근거의 종류를 먼저 달라고 한다. 아니면 멀쩡한 서버가 바뀐 것으로 보인다
      algorithms: algorithmsFor(trusted ? [keyNameOfLabel(trusted.type)] : known.filter((e) => !e.revoked).map((e) => e.name)),
      hostVerifier: (blob) => {
        const key = describeHostKey(blob)
        if (!key) return false
        seen = { key, judgment: judge(key, { trusted, known, confirmed }) }
        return seen.judgment.action === 'pass'
      }
    })
    if (result.ok) keep(result.connection.close)

    const judgment = seen?.judgment
    const hostKey = seen && { type: seen.key.type, fingerprint: seen.key.fingerprint }
    if (judgment?.action === 'block') {
      const { reason, trusted: before } = judgment
      return { state: 'failed', ...BLOCKED[reason], ...(before && { changedKey: { trusted: before, received: hostKey! } }) }
    }
    if (judgment?.action === 'ask') {
      const detail = judgment.otherTypeKnown ? HOST_KEY_ASK_OTHER_TYPE : HOST_KEY_ASK
      return { state: 'needs-trust', detail, hostKey: hostKey! }
    }
    if (!result.ok) return { state: 'failed', ...handshakeFailure(result.code, seconds) }
    if (!judgment) return { state: 'failed', ...handshakeFailure('unknown', seconds) }
    found.ssh = result.connection
    return { state: 'ok', detail: HOST_KEY_PASSED[judgment.source], hostKey, source: judgment.source }
  }

export const checkSteps = (options: CheckStepOptions): Steps => ({
  dns: dnsStep(options),
  port: portStep(options),
  'host-key': hostKeyStep(options)
})
