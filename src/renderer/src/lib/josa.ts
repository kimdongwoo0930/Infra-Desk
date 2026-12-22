/** 받침에 맞는 조사를 붙인다. 영문·숫자는 읽는 소리로 어림한다 */
export function josa(word: string, withFinal: string, withoutFinal: string): string {
  const last = word.trim().at(-1) ?? ''
  const code = last.charCodeAt(0)
  const hasFinal =
    code >= 0xac00 && code <= 0xd7a3 ? (code - 0xac00) % 28 !== 0 : /[013678lmnr]/i.test(last)
  return word + (hasFinal ? withFinal : withoutFinal)
}
