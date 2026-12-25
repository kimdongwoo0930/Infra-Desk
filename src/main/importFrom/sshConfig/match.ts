// Host 무늬(* ? !)와 Match 조건. 명령은 어떤 것도 실행하지 않는다

/** `*`와 `?`. 되돌아가기가 마지막 `*` 하나뿐이라 긴 무늬에도 오래 걸리지 않는다 */
export function matchPattern(value: string, pattern: string): boolean {
  let v = 0
  let p = 0
  let star = -1
  let mark = 0
  while (v < value.length) {
    if (pattern[p] === '*') {
      star = p++
      mark = v
    } else if (pattern[p] === '?' || pattern[p] === value[v]) {
      p++
      v++
    } else if (star >= 0) {
      p = star + 1
      v = ++mark
    } else return false
  }
  while (pattern[p] === '*') p++
  return p === pattern.length
}

/** 무늬 여럿. `!무늬`에 맞으면 다른 것이 맞아도 아니다 */
export function matchList(value: string, patterns: string[]): boolean {
  let found = false
  for (const pattern of patterns) {
    const not = pattern.startsWith('!')
    if (!matchPattern(value, not ? pattern.slice(1) : pattern)) continue
    if (not) return false
    found = true
  }
  return found
}

export interface MatchContext {
  alias: string
  /** 지금까지 정해진 HostName. 없으면 alias */
  host: string
  /** 지금까지 정해진 User. 없으면 이 컴퓨터의 사용자 */
  user: string
  localUser: string
}

/** 값이 없는 조건 */
const BARE = new Set(['all', 'canonical', 'final'])

export interface MatchResult {
  matched: boolean
  /** 따질 수 없는 조건이 있어서 맞지 않는 것으로 본 경우 그 이름 */
  skipped?: string
}

export function matchConditions(args: string[], context: MatchContext): MatchResult {
  let unknown: string | undefined
  for (let i = 0; i < args.length; i++) {
    let name = args[i]!
    let value: string | undefined
    const equals = name.indexOf('=')
    if (equals >= 0) [name, value] = [name.slice(0, equals), name.slice(equals + 1)]
    const not = name.startsWith('!')
    name = (not ? name.slice(1) : name).toLowerCase()
    if (!BARE.has(name) && value === undefined) value = args[++i]
    let result: boolean
    const list = (value ?? '').split(',')
    const lower = (): string[] => list.map((p) => p.toLowerCase())
    if (name === 'all') result = true
    else if (value !== undefined && name === 'host') result = matchList(context.host.toLowerCase(), lower())
    else if (value !== undefined && name === 'originalhost') result = matchList(context.alias.toLowerCase(), lower())
    else if (value !== undefined && name === 'user') result = matchList(context.user, list)
    else if (value !== undefined && name === 'localuser') result = matchList(context.localUser, list)
    else {
      unknown ??= name
      continue
    }
    // 아는 조건 하나가 틀리면 나머지와 상관없이 아니다
    if (result === not) return { matched: false }
  }
  return unknown === undefined ? { matched: args.length > 0 } : { matched: false, skipped: unknown }
}
