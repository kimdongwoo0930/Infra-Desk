// 끝을 모르는 저장의 글이 아직 도는지 묻는다. 두 글이 같은 파일을 같이 쓰면 내용이 섞이고,
// 앞의 글이 뒤늦게 견주고 되돌리면 새 저장이 덮인다
import { randomBytes } from 'node:crypto'
import { savingScript } from '../../commands/files/common/save'
import type { CommandResult, Script } from '../../commands/run'
import { commandTimeoutMs } from '../../config/ssh'
import { SudoError } from '../admin/sudo'

/** 글을 돌리는 손. root가 있으면 root의 것이다 */
export interface Asker {
  run(script: Script, limits: { signal: AbortSignal; timeoutMs?: number }): Promise<CommandResult>
  root?: unknown
}

export interface Writing {
  temp: string
  /** 원래 내용의 사본이 남았을 수 있는 곳 */
  backup?: string
  /** 글이 pid를 적은 곳. 없으면 서버에 도는 글이 없다(새로 만들기) */
  run?: string
  /** root의 글. root만 끝났는지 물을 수 있다 */
  admin?: true
  /** 끝난 것을 봤다. 다시 묻지 않는다 */
  ended?: true
}

/** 물을 수 없으면 아직 도는 것으로 본다. 비밀번호가 필요한 것은 그대로 던진다 */
export async function stillRunning(one: Writing, asker: Asker, signal: AbortSignal): Promise<boolean> {
  if (one.ended || !one.run || !one.backup) return false
  // root의 임시 파일은 사용자가 읽지 못해 '없으니 끝났다'로 보인다
  if (one.admin && !asker.root) return true
  const done = `infradesk-done-${randomBytes(12).toString('hex')}`
  const ran = await asker.run(savingScript({ run: one.run, temp: one.temp, backup: one.backup }, { done }), { signal, timeoutMs: commandTimeoutMs }).catch((error: unknown) => {
    if (error instanceof SudoError) throw error
    return undefined
  })
  if (!ran?.ok || !ran.stdout.includes(`${done}\n`)) return true
  one.ended = true
  return false
}
