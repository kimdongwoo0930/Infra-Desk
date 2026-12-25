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

/** `Key value`와 `Key=value`. 값이 없거나 따옴표가 안 닫힌 줄은 뺀다 (OpenSSH는 그런 파일을 쓰지 않는다) */
export function parseLines(text: string): Line[] {
  const lines: Line[] = []
  for (const raw of text.replace(/^\uFEFF/, '').split('\n')) {
    const found = /^[ \t]*([^ \t="#][^ \t="]*)[ \t]*=?[ \t]*(.*?)[ \t\r\f]*$/.exec(raw)
    if (!found) continue
    const args = words(found[2]!)
    if (args && args.length > 0) lines.push({ keyword: found[1]!.toLowerCase(), args })
  }
  return lines
}
