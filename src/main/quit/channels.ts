// 끄려고 기다리는 것을 화면이 읽고 그만두는 채널
import { INVOKE } from '../../shared/bridge/bridge'
import type { Drain } from './drain'

export function quitChannels(drain: Pick<Drain, 'take' | 'stop'>) {
  return { [INVOKE.quitState]: () => drain.take(), [INVOKE.quitStop]: () => drain.stop() } satisfies Record<string, () => unknown>
}
