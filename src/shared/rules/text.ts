// 남이 만든 글(서버의 답, 설정 파일, 기기 이름)을 화면에 보일 때. 보여주는 글만 바꾸고, 접속에 쓰는 값은 바꾸지 않는다

/** 보여주는 경로·이름의 길이 */
const SHOWN_MAX = 200

/** 제어 문자, 방향 바꿈 같은 안 보이는 문자, 줄 바꿈을 뺀다 */
export const printable = (value: string): string => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')

/** 안 보이는 문자를 빼고 길면 자른다 */
export const shown = (value: string, max = SHOWN_MAX): string => {
  const clean = printable(value.slice(0, max * 4))
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

/** 제어 문자는 ␀~␡로, 방향 바꿈·폭 없는 문자·줄 바꿈은 <U+202E>처럼. 글자를 잇는 U+200C·200D는 둔다 */
export const revealed = (value: string): string =>
  value.replace(/[\p{Cc}\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu, (mark) => {
    const code = mark.codePointAt(0)!
    if (code < 0x20) return String.fromCodePoint(0x2400 + code)
    return code === 0x7f ? '\u2421' : `<U+${code.toString(16).toUpperCase().padStart(4, '0')}>`
  })
