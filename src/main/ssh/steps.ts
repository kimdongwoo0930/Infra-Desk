// 진짜로 확인하는 단계. 지금은 주소 찾기와 포트 연결까지
import { connectPort, type Dial } from './connect'
import { resolveHost, type Lookup } from './lookup'
import { INVALID_HOST, portFailure, type PortTarget } from './reasons'
import type { Step, Steps } from './runner'

export interface NetworkOptions {
  os: PortTarget['os']
  /** 테스트에서 바꿔 끼운다 */
  lookup?: Lookup
  dial?: Dial
  staggerMs?: number
}

const dnsStep =
  ({ lookup }: NetworkOptions): Step =>
  async ({ draft, seconds, signal, found }) => {
    if (draft.user.startsWith('-')) return { state: 'failed', detail: INVALID_HOST.detail, hints: INVALID_HOST.hints }
    const result = await resolveHost(draft.host, { signal, seconds, lookup })
    if (!result.ok) return { state: 'failed', detail: result.detail, hints: result.hints }
    found.addresses = result.addresses
    return { state: 'ok', detail: result.detail }
  }

const portStep =
  ({ os, dial, staggerMs }: NetworkOptions): Step =>
  async ({ draft, seconds, signal, found, keep }) => {
    const { host, port } = draft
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

export const networkSteps = (options: NetworkOptions): Steps => ({ dns: dnsStep(options), port: portStep(options) })
