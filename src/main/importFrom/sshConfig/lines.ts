// 글 → 줄마다의 키워드와 낱말. OpenSSH의 argv_split과 같게 나눈다

import { valueMaxChars } from '../../config/importFrom'

export interface Line {
  /** 소문자 */
  keyword: string
  args: string[]
  /** 읽지 못한 줄의 자리에 남긴 것. 그 키워드가 적혀 있었다는 것만 안다. host면 어느 블록인지 알 수 없는 Host·Match 줄 */
  broken?: true
  /** 무엇인지 모르는 줄. 적힌 키워드(소문자). keyword와 args는 비어 있다 */
  unknown?: string
}

const isSpace = (c: string | undefined): boolean => c === ' ' || c === '\t'

/** 따옴표, 역슬래시, 낱말 앞의 #(주석). 따옴표가 안 닫히면 null */
function words(text: string): string[] | null {
  const out: string[] = []
  let i = 0
  while (i < text.length) {
    if (isSpace(text[i])) {
      i++
      continue
    }
    if (text[i] === '#') break
    let word = ''
    let quote = ''
    for (; i < text.length; i++) {
      const c = text[i]!
      const next = text[i + 1]
      if (c === '\\' && (next === '"' || next === "'" || next === '\\' || (!quote && next === ' '))) {
        word += next
        i++
      } else if (!quote && isSpace(c)) break
      else if (!quote && (c === '"' || c === "'")) quote = c
      else if (c === quote) quote = ''
      else word += c
    }
    if (quote) return null
    out.push(word)
  }
  return out
}

const skipSpaces = (text: string, at: number): number => {
  while (isSpace(text[at])) at++
  return at
}

/** 읽지 못한 줄이 설정의 흐름을 바꾸는 것이면, 빼지 않고 가장 조심스러운 것으로 바꿔 둔다 */
function broken(keyword: string): Line | null {
  // 어느 서버의 것인지 모르는 블록. 아무것도 맞지 않는 블록의 시작으로 친다
  if (keyword === 'host' || keyword === 'match') return { keyword: 'host', args: [], broken: true }
  // 다른 서버를 거치는 것으로 본다
  if (keyword === 'proxyjump' || keyword === 'proxycommand') return { keyword, args: ['unreadable'] }
  // 어느 곳에 접속할지, 어느 키를 쓸지 정하는 줄. 없는 셈 치면 다른 곳이나 다른 키로 넓어진다
  if (keyword === 'hostname' || keyword === 'identityfile' || keyword === 'identityagent' || keyword === 'identitiesonly') return { keyword, args: [''], broken: true }
  return null
}

export interface Parsed {
  lines: Line[]
  /** 값이 없거나 따옴표가 안 닫히거나 키워드를 알 수 없어서 쓰지 못한 줄의 수 */
  dropped: number
}

/** 키워드는 영문자와 숫자다. 그 밖의 것이 섞였으면 무엇인지 알 수 없는 줄이다 */
const KEYWORD = /^[a-z0-9]+$/

/** host·match로 시작하는 OpenSSH의 키워드. 그 밖의 것은 Host·Match 줄을 잘못 적었을 수 있다 */
const HOST_KEYWORDS = [
  'host', 'match', 'hostname', 'hostkeyalias', 'hostkeyalgorithms',
  'hostbasedauthentication', 'hostbasedacceptedalgorithms', 'hostbasedkeytypes'
]

/**
 * `Key value`와 `Key=value`. 값이 없거나 따옴표가 안 닫힌 줄은 쓰지 않는다 (OpenSSH는 그런 파일을 쓰지 않는다).
 * 남이 만든 파일이 앱을 멈추지 않게 정규식 없이 앞에서부터 한 번씩만 본다
 */
export function parseConfig(text: string): Parsed {
  const lines: Line[] = []
  let dropped = 0
  for (const raw of text.replace(/^\uFEFF/, '').split('\n')) {
    let end = raw.length
    while (end > 0 && (isSpace(raw[end - 1]) || raw[end - 1] === '\r' || raw[end - 1] === '\f')) end--
    const line = raw.slice(0, end)
    const start = skipSpaces(line, 0)
    if (start >= line.length || line[start] === '#') continue
    let at = start
    let written: string
    if (line[start] === '"') {
      // OpenSSH는 `"Host" dev`도 받는다
      const close = line.indexOf('"', start + 1)
      // 안 닫혔으면 적힌 것을 그대로 남긴다. Host·Match 줄이었는지 본다
      written = close < 0 ? line.slice(start) : line.slice(start + 1, close)
      at = close < 0 ? line.length : close + 1
    } else {
      while (at < line.length && !isSpace(line[at]) && line[at] !== '=' && line[at] !== '"') at++
      written = line.slice(start, at)
    }
    const keyword = written.toLowerCase()
    // IgnoreUnknown에 맞는지는 서버마다 달라서 여기서 정하지 않는다
    if (!KEYWORD.test(keyword) || (/^(host|match)/.test(keyword) && !HOST_KEYWORDS.includes(keyword))) {
      dropped++
      lines.push({ keyword: '', args: [], unknown: keyword })
      continue
    }
    at = skipSpaces(line, at)
    if (line[at] === '=') at = skipSpaces(line, at + 1)
    const args = words(line.slice(at))
    // Host의 이름과 무늬는 하나씩 따로 길이를 본다
    // 주석만 적은 Host는 OpenSSH도 받는다. 아무것도 맞지 않는 블록이다
    if (keyword === 'host' && args?.length === 0 && line[at] === '#') lines.push({ keyword, args })
    else if (args && args.length > 0 && (keyword === 'host' ? args.some((arg) => arg !== '') : args.every((arg) => arg.length <= valueMaxChars))) lines.push({ keyword, args })
    else {
      dropped++
      const stand = broken(keyword)
      if (stand) lines.push(stand)
    }
  }
  return { lines, dropped }
}
