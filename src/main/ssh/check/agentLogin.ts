// 로그인에 쓸 agent를 준비한다: 어느 agent인지, 붙을 수 있는지, 어느 키를 내밀지
import type { Os } from '../../../shared/config/os'
import { shown } from '../../../shared/rules/text'
import { readPublicKey } from '../../keys/publicKey'
import { abandon } from '../connection/abort'
import { LoginAgent, type SignAsking } from '../connection/agent'
import { checkAgentSocket } from '../connection/agentSocket'
import { AGENT_FAILURE, agentKeyMissing, customAgentFailure, type AgentProblem } from './reasons'

export interface AgentRequest {
  os: Os
  home: string
  /** 서버에 따로 정한 agent. 없으면 defaultSocket */
  identityAgent?: string
  /** 있으면 이 공개키 파일의 키만 쓴다 */
  publicKey?: string
  defaultSocket: () => string | undefined
  signal: AbortSignal
  /** 연 것을 닫을 곳 */
  keep: (close: () => void) => void
  /** 저절로 하는 연결만. 서명을 부탁하기 전에 묻는다 */
  asking?: SignAsking
}

type Text = ReturnType<typeof customAgentFailure>

export type PreparedAgent = { agent: LoginAgent } | { failure: Text & { reason?: 'agent-silent' } }

export async function prepareAgent({ os, home, identityAgent, publicKey, defaultSocket, signal, keep, asking }: AgentRequest): Promise<PreparedAgent> {
  /** 따로 정한 agent면 그 말로 */
  const why = (problem: AgentProblem, plain: Text): Text => (identityAgent ? customAgentFailure(problem, identityAgent) : plain)

  let socket: string | undefined
  if (identityAgent) {
    const checked = checkAgentSocket(identityAgent, home)
    if (!checked.ok) return { failure: customAgentFailure(checked.reason, identityAgent) }
    socket = checked.path
  } else socket = defaultSocket()
  if (!socket) return { failure: AGENT_FAILURE.missing(os) }

  let only: Buffer | undefined
  if (publicKey) {
    const read = await abandon(readPublicKey(publicKey, home), signal)
    if (!read.ok) return { failure: { detail: `${read.message} · ${shown(publicKey)}`, hints: [], fix: 'method' } }
    only = read.value
  }

  const path = socket
  const agent = new LoginAgent(path, only, asking && (() => asking(path)))
  keep(() => agent.close())
  let usable: number
  try {
    usable = await abandon(agent.list(), signal)
  } catch {
    if (signal.aborted) return { failure: { ...why('silent', AGENT_FAILURE.silent), reason: 'agent-silent' } }
    // 소켓은 있는데 붙거나 답하지 못했다
    return { failure: why('silent', AGENT_FAILURE.missing(os)) }
  }
  if (agent.total === 0) return { failure: why('empty', AGENT_FAILURE.empty) }
  if (usable === 0) return { failure: agentKeyMissing(publicKey!) }
  return { agent }
}
