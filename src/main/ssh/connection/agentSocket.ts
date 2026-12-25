// 따로 정한 agent(1Password 등)의 경로. 붙기 전에 여기서만 본다
import { statSync } from 'node:fs'
import { printable } from '../../../shared/rules/text'
import { errorCode } from '../../store/jsonDoc'
import { expandPath } from '../../system/paths'
import { platform } from '../../system/platform'

/** missing: 그 자리에 아무것도 없음 / unsafe: 소켓이 아니거나 남의 것이거나 쓸 수 없는 경로 */
export type AgentSocketCheck = { ok: true; path: string } | { ok: false; reason: 'missing' | 'unsafe' }

const PIPE = /^\\\\\.\\pipe\\([^\\]+)$/i

/** Windows의 이 PC 안 파이프면 그 모양으로. `\\서버\pipe\…`는 아니고, 안 보이는 글자나 `.` `..`인 이름도 아니다 */
export function agentPipe(written: string): string | null {
  const path = written.replaceAll('/', '\\')
  const name = PIPE.exec(path)?.[1]
  if (name === undefined || name !== printable(name) || /^[. ]*$/.test(name)) return null
  return path
}

/**
 * 맥·리눅스는 절대 경로(`~` 가능)의 소켓이고 주인이 나나 root일 때만. 링크는 따라간다 (`~/.1password/agent.sock`).
 * Windows는 이름 있는 파이프만
 */
export function checkAgentSocket(written: string, home: string, uid = process.getuid?.()): AgentSocketCheck {
  if (platform().os === 'windows') {
    const path = agentPipe(written)
    return path ? { ok: true, path } : { ok: false, reason: 'unsafe' }
  }
  const path = expandPath(written, home)
  if (path === null) return { ok: false, reason: 'unsafe' }
  try {
    const stats = statSync(path)
    if (!stats.isSocket() || (stats.uid !== 0 && stats.uid !== uid)) return { ok: false, reason: 'unsafe' }
    return { ok: true, path }
  } catch (error) {
    const code = errorCode(error)
    return { ok: false, reason: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unsafe' }
  }
}

/**
 * 같은 agent를 다른 경로(링크, `/./`)로 불러도 하나로 보게. 차례와 막음의 열쇠다. 볼 수 없으면 적힌 경로.
 * Windows의 파이프 이름은 대소문자와 끝의 빈칸·점을 가리지 않고, 파일로 보지 않는다
 */
export function agentIdentity(path: string): string {
  if (platform().os === 'windows') return path.replaceAll('/', '\\').toLowerCase().replace(/[ .]+$/, '')
  try {
    const { dev, ino } = statSync(path, { bigint: true })
    return `${dev}:${ino}`
  } catch {
    return path
  }
}
