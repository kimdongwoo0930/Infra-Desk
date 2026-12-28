// 사용자가 쓰려고 맺는 연결(터미널, 파일). 연결 확인과 같은 단계(지문 확인 → 로그인)이고,
// agent 서명 횟수에는 세지 않는다. 결과는 조회 연결 쪽에 알려 상태를 다시 보게 한다
import type { HostKey, Server } from '../../../shared/models/server'
import type { ServerInfo, ServerStatus } from '../../../shared/models/status'
import type { CheckStepOptions } from '../check/steps'
import type { VerifiedConnection } from '../connection/client'
import { userAsking, type SignLine } from '../connection/signLine'
import type { DataService } from '../../store/dataService'
import { autoConnect } from './autoConnect'

export type Connected = { ok: true; connection: VerifiedConnection; info?: ServerInfo } | { ok: false; status?: ServerStatus }

export interface UserConnectOptions {
  data: DataService
  stepOptions: Omit<CheckStepOptions, 'secrets' | 'key'>
  signLine: SignLine
  hostKeyPassed: (serverId: string, hostKey: HostKey, at: Server) => void
  /** 연결해 본 결과. failed가 없으면 성공. 서버의 상태를 다시 보라는 뜻이고 여기서 정하지 않는다 */
  looked?: (serverId: string, failed?: ServerStatus) => void
}

export async function userConnect({ data, stepOptions, signLine, hostKeyPassed, looked }: UserConnectOptions, server: Server, signal: AbortSignal): Promise<Connected> {
  let passed: { connection: VerifiedConnection; info?: ServerInfo } | undefined
  const attempt = autoConnect({
    server,
    data,
    stepOptions,
    asking: userAsking(signLine),
    hostKeyPassed: (hostKey) => hostKeyPassed(server.id, hostKey, server),
    handOver: (connection, info) => {
      if (signal.aborted) return false
      passed = { connection, info }
      return true
    }
  })
  signal.addEventListener('abort', attempt.cancel, { once: true })
  const status = await attempt.done.catch(() => undefined)
  signal.removeEventListener('abort', attempt.cancel)
  // 그만둔 것은 알게 된 것이 없다
  if (!signal.aborted && (passed || status)) looked?.(server.id, passed ? undefined : status)
  return passed ? { ok: true, ...passed } : { ok: false, status }
}
