// cgroup 줄에서 systemd 유닛 이름. 프로그램 이름을 보이는 곳이 같이 쓴다
import { shown } from '../../../shared/rules/text'
import { programNameMaxChars } from '../../config/monitoring'

/**
 * "0::/system.slice/discord-bot.service" → "discord-bot". 서비스가 아닌 것(로그인 세션의 scope, 컨테이너의 scope)과
 * 사용자 관리자(user@)는 무엇인지 알려 주는 것이 없어서 뺀다
 */
export function unitOf(line: string): string | undefined {
  const path = line.split(':').slice(2).join(':')
  const last = path.slice(path.lastIndexOf('/') + 1)
  if (!last.endsWith('.service') || last.startsWith('user@')) return undefined
  return shown(last.slice(0, -'.service'.length), programNameMaxChars) || undefined
}
