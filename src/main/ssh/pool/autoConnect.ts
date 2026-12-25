// 묻지 않는 연결 확인 하나. [연결 확인]과 같은 단계를 쓰고, 사용자가 해야 할 것이 나오면 거기서 그만둔다.
// 브라우저를 열지 않고 확인 진행을 화면에 보내지 않는다
import type { HostKey, Server } from '../../../shared/models/server'
import type { ServerStatus } from '../../../shared/models/status'
import { draftOf } from '../check/draft'
import { startCheck, type CheckOptions } from '../check/runner'
import { checkSteps, keepaliveOf, type CheckStepOptions } from '../check/steps'
import type { DataService } from '../../store/dataService'
import type { SignAsking } from '../connection/agent'
import { statusOf } from './status'

export interface AutoOptions {
  server: Server
  data: DataService
  stepOptions: Omit<CheckStepOptions, 'secrets' | 'key'>
  handOver: NonNullable<CheckOptions['handOver']>
  hostKeyPassed: (hostKey: HostKey) => void
  /** agent에 서명을 부탁하기 전에. 사용자가 누른 연결에는 없다 */
  asking?: SignAsking
}

export interface AutoConnect {
  /** 목록에 보일 상태. 그만뒀으면 undefined */
  done: Promise<ServerStatus | undefined>
  cancel(): void
}

export function autoConnect({ server, data, stepOptions, handOver, hostKeyPassed, asking }: AutoOptions): AutoConnect {
  let browser = false
  const steps = checkSteps({
    ...stepOptions,
    agentAsking: asking,
    keepalive: stepOptions.keepalive ?? keepaliveOf(data.settings.get().servers.keepaliveSec),
    key: (keyId) => data.keys.list().find((k) => k.id === keyId),
    // 저장했거나 이번 실행에 기억한 것만. 없으면 단계가 needs-secret을 돌려주고 멈춘다
    secrets: {
      password: () => data.secrets.serverPassword(server.id, server),
      passphrase: async ({ keyId }) => (keyId ? data.secrets.passphrase(keyId) : undefined)
    }
  })
  const running = startCheck({
    draft: draftOf(server),
    serverId: server.id,
    steps,
    handOver,
    timeoutSec: data.settings.get().servers.checkTimeoutSec,
    trusted: () => data.servers.get(server.id)?.hostKey ?? data.servers.trustedKeysAt(server.host, server.port),
    onChange(check) {
      if (check.hostKey && check.steps.some((s) => s.id === 'host-key' && s.state === 'ok')) hostKeyPassed(check.hostKey)
      // 브라우저에서 로그인해야 한다. 기다리지 않는다
      if (check.steps.some((s) => s.loginUrl)) {
        browser = true
        running.cancel()
      }
    }
  })
  const done = running.done.then((check): ServerStatus | undefined => {
    const status = statusOf(check, running)
    // 지문이나 비밀값을 물으며 멈춘 확인을 끝낸다
    running.cancel()
    return browser ? { kind: 'input-needed', need: 'browser-login' } : status
  })
  return { done, cancel: () => running.cancel() }
}
