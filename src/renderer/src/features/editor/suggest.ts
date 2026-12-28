import { typedWordLookChars } from '../../../../shared/config/limits'

// 추천 목록에 넣을 것. 지금 파일의 낱말과 파일 형식의 자주 쓰는 이름뿐이다. 다른 파일의 것은 보지 않는다

/** 커서 앞에서 치고 있는 낱말. 한글은 보지 않는다(조합 중에 목록이 뜨면 안 된다) */
export const typedWord = (before: string): string => /[A-Za-z0-9_-]*$/.exec(before.slice(-typedWordLookChars))![0]

export function suggestions(text: string, typed: string, common: readonly string[], limits: { min: number; max: number }): { word: string; common: boolean }[] {
  if (typed.length < limits.min) return []
  const known = new Set(common)
  const found = new Set<string>()
  let skipped = false
  for (const [word] of text.matchAll(/[A-Za-z_][A-Za-z0-9_-]*[A-Za-z0-9_]/g)) {
    // 지금 치고 있는 것 하나는 뺀다
    if (word === typed && !skipped) {
      skipped = true
      continue
    }
    if (word.length > limits.min && !known.has(word)) found.add(word)
    if (found.size >= limits.max) break
  }
  return [...common.map((word) => ({ word, common: true })), ...[...found].map((word) => ({ word, common: false }))]
}
