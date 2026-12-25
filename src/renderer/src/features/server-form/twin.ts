// 주소·포트·사용자가 모두 같은 서버가 이미 있을 때의 한 줄. React를 가져오지 않는다
import type { Server } from '../../../../shared/models'
import { sameAddress } from '../../../../shared/rules/serverRules'
import { namesText } from '../../lib/names'

export function twinNote(values: { host: string; port: string; user: string }, others: Server[]): string | undefined {
  const to = { host: values.host.trim(), port: Number(values.port.trim()) }
  const user = values.user.trim()
  const names = others.filter((s) => sameAddress(s, to) && s.user === user).map((s) => s.name)
  return names.length > 0 ? `${namesText(names)} 서버와 접속 정보가 같아요` : undefined
}
