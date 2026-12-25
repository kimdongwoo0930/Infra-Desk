// [Tailscale 열기]. 화면에서 아무것도 받지 않고, 정해 둔 자리의 앱만 연다. 켜고 끄는 명령은 두지 않는다
import { existsSync } from 'node:fs'
import type { TailscaleOpener } from '../../../shared/models/importFrom'
import type { Result } from '../../../shared/models/result'
import { fail } from '../../../shared/rules/serverRules'
import { pc } from '../../commands/pc'
import { platform } from '../../system/platform'
import { runnable, tailscaleCandidates } from './read'

export interface OpenerOptions {
  /** `shell.openPath`. 실패하면 이유를 돌려준다. 환경 변수를 넘기지 않는다 */
  openPath: (path: string) => Promise<string>
  env?: Record<string, string | undefined>
  /** 시험에서만 바꾼다. null이면 열 앱이 없는 OS */
  app?: string | null
  /** 시험에서만 바꾼다 */
  paths?: readonly string[]
}

export function createTailscaleOpener({ openPath, env = process.env, app, paths }: OpenerOptions) {
  const target = (): string | null => {
    const found = app === undefined ? pc().tailscale.app(env, platform().path.join) : app
    return found !== null && existsSync(found) ? found : null
  }
  const kind = (): TailscaleOpener => {
    if (target()) return { kind: 'app' }
    const command = pc().tailscale.upCommand
    return command && (paths ?? tailscaleCandidates(env)).some(runnable) ? { kind: 'command', command } : { kind: 'none' }
  }
  return {
    kind,
    async open(): Promise<Result<void>> {
      const found = target()
      if (!found) return fail('not-found', 'Tailscale 앱을 찾지 못했어요')
      return (await openPath(found)) ? fail('open-failed', 'Tailscale을 열지 못했어요') : { ok: true, value: undefined }
    }
  }
}
