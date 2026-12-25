// 지문 확인 창의 "같은 키" 한 줄

/** 마지막 글자를 읽었을 때 받침이 있는지. 영문과 숫자는 흔한 읽기로 짐작한다 */
function closed(word: string): boolean {
  const last = word.at(-1) ?? ''
  const code = last.charCodeAt(0) - 0xac00
  return code >= 0 && code <= 11171 ? code % 28 !== 0 : /[013678lmn]/i.test(last)
}

export const sameKeyNote = (names: string[]): string => {
  const who = names.length > 1 ? `${names[0]} 외 ${names.length - 1}대` : names[0]!
  return `${who}${closed(who) ? '과' : '와'} 같은 키예요. 같은 서버일 수 있어요`
}
