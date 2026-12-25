// Host 무늬(* ? !)와 Match 조건. 명령은 어떤 것도 실행하지 않는다
import { patternMaxChars } from '../../config/importFrom'

/** 글자 하나와 맞춰 보는 것. 별은 null */
type Token = ((char: string) => boolean) | null

/** 되돌아가기가 마지막 `*` 하나뿐이라 긴 무늬에도 오래 걸리지 않는다 */
function matchTokens(value: string, tokens: Token[]): boolean {
  let v = 0
  let p = 0
  let star = -1
  let mark = 0
  while (v < value.length) {
    const token = tokens[p]
    if (token === null) {
      star = p++
      mark = v
    } else if (token?.(value[v]!)) {
      p++
      v++
    } else if (star >= 0) {
      p = star + 1
      v = ++mark
    } else return false
  }
  while (tokens[p] === null) p++
  return p === tokens.length
}

const literal = (c: string): Token => (c === '*' ? null : c === '?' ? () => true : (char) => char === c)

/** `*`와 `?` */
export const matchPattern = (value: string, pattern: string): boolean => matchTokens(value, [...pattern.split('')].map(literal))

/** `[abc]`, `[a-z]`, `[!a]`의 안 */
function oneOf(body: string): Token {
  const not = body[0] === '!' || body[0] === '^'
  const ranges: [string, string][] = []
  for (let i = not ? 1 : 0; i < body.length; i++) {
    if (body[i + 1] === '-' && i + 2 < body.length) {
      ranges.push([body[i]!, body[i + 2]!])
      i += 2
    } else ranges.push([body[i]!, body[i]!])
  }
  return (char) => ranges.some(([from, to]) => char >= from && char <= to) !== not
}

/** 파일 이름의 무늬. `[ ]`까지 */
export function matchName(name: string, pattern: string): boolean {
  const tokens: Token[] = []
  const lastClose = pattern.lastIndexOf(']')
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!
    if (c === '[' && i < lastClose) {
      const first = pattern[i + 1] === '!' || pattern[i + 1] === '^' ? i + 2 : i + 1
      const close = pattern.indexOf(']', first)
      if (close > first) {
        tokens.push(oneOf(pattern.slice(i + 1, close)))
        i = close
        continue
      }
    }
    tokens.push(literal(c))
  }
  return matchTokens(name, tokens)
}

/** 무늬 여럿. `!무늬`에 맞으면 다른 것이 맞아도 아니다 */
export function matchList(value: string, patterns: string[], check?: () => void): boolean {
  let found = false
  for (const pattern of patterns) {
    // 한 줄에 긴 무늬가 수천 개일 수 있다
    check?.()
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

export function matchConditions(args: string[], context: MatchContext, check?: () => void): MatchResult {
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
    const against: [string, string[]] | undefined =
      value === undefined
        ? undefined
        : name === 'host'
          ? [context.host.toLowerCase(), lower()]
          : name === 'originalhost'
            ? [context.alias.toLowerCase(), lower()]
            : name === 'user'
              ? [context.user, list]
              : name === 'localuser'
                ? [context.localUser, list]
                : undefined
    if (name === 'all') result = true
    else if (against) {
      // 긴 값과 긴 무늬는 맞춰 보지 않고 블록을 켜지 않는다. 무늬만 빼면 `!무늬`가 사라져 넓어진다
      if (against[0].length > patternMaxChars || against[1].some((p) => p.length > patternMaxChars)) return { matched: false }
      result = matchList(...against, check)
    } else {
      unknown ??= name
      continue
    }
    // 아는 조건 하나가 틀리면 나머지와 상관없이 아니다
    if (result === not) return { matched: false }
  }
  return unknown === undefined ? { matched: args.length > 0 } : { matched: false, skipped: unknown }
}
