// 가져올 서버 목록의 줄: 추가할 수 있는지, 어떤 이름으로 저장하는지. React를 가져오지 않는다 (시험에서 바로 부른다)
import { nameMaxChars } from '../../../../shared/config/limits'
import type { ImportHost, Server } from '../../../../shared/models'
import { sameAddress } from '../../../../shared/rules/serverRules'

export interface ImportRow {
  host: ImportHost
  /** 저장할 이름. 겹치면 뒤에 번호가 붙는다 */
  name: string
  state: 'addable' | 'added' | 'blocked'
}

type Saved = Pick<Server, 'name' | 'host' | 'port' | 'user'>

const key = (name: string): string => name.trim().toLowerCase()

/** 글자 하나를 반으로 가르지 않고 자른다 */
const cut = (text: string, length: number): string =>
  text
    .slice(0, length)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trim()

/** 겹치지 않는 이름. 64자를 넘으면 앞을 자르고 다시 본다 */
export function freeName(alias: string, taken: Set<string>): string {
  let name = cut(alias.trim(), nameMaxChars)
  for (let n = 2; taken.has(key(name)); n++) name = `${cut(alias.trim(), nameMaxChars - ` ${n}`.length)} ${n}`
  return name
}

export function importRows(hosts: ImportHost[], servers: Saved[]): ImportRow[] {
  const taken = new Set(servers.map((s) => key(s.name)))
  return hosts.map((host) => {
    // 이름이 같은 것만으로는 이미 추가한 것이 아니다
    const state = host.blocked ? 'blocked' : servers.some((s) => sameAddress(s, host) && s.user === host.user) ? 'added' : 'addable'
    if (state !== 'addable') return { host, name: host.alias, state }
    const name = freeName(host.alias, taken)
    taken.add(key(name))
    return { host, name, state }
  })
}

/**
 * 읽은 뒤에 골라 둘 것. 사용자가 고른 적이 있으면 그것을 남기고,
 * 없으면 문제없이 추가할 수 있는 것을 모두 고른다 (빈 목록을 한 번 읽은 것은 고른 것이 아니다)
 */
export function selectionAfter(rows: ImportRow[], picked: string[] | null): string[] {
  const addable = rows.filter((row) => row.state === 'addable')
  return picked
    ? picked.filter((alias) => addable.some((row) => row.host.alias === alias))
    : addable.filter((row) => !row.host.keyMissing).map((row) => row.host.alias)
}
