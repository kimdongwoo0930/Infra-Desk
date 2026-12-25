// 글 → 줄마다의 키워드와 낱말. OpenSSH의 argv_split과 같게 나눈다

export interface Line {
  /** 소문자 */
  keyword: string
  args: string[]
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
  if (keyword === 'host' || keyword === 'match') return { keyword: 'host', args: [] }
  // 다른 서버를 거치는 것으로 본다
  if (keyword === 'proxyjump' || keyword === 'proxycommand') return { keyword, args: ['unreadable'] }
  return null
}

export interface Parsed {
  lines: Line[]
  /** 값이 없거나 따옴표가 안 닫히거나 키워드를 알 수 없어서 쓰지 못한 줄의 수 */
  dropped: number
}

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
    while (at < line.length && !isSpace(line[at]) && line[at] !== '=' && line[at] !== '"') at++
    const keyword = line.slice(start, at).toLowerCase()
    at = skipSpaces(line, at)
    if (line[at] === '=') at = skipSpaces(line, at + 1)
    const args = keyword ? words(line.slice(at)) : null
    if (args && args.length > 0) lines.push({ keyword, args })
    else {
      dropped++
      const stand = broken(keyword)
      if (stand) lines.push(stand)
    }
  }
  return { lines, dropped }
}
