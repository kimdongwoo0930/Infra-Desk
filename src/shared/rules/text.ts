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

/** 길면 가운데를 줄인다. 경로의 앞과 끝 이름이 보인다. 글자 가운데를 자르지 않는다 */
export const middled = (value: string, max: number): string => {
  const letters = [...value]
  if (letters.length <= max) return value
  const head = Math.floor((max - 1) / 2)
  return `${letters.slice(0, head).join('')}…${letters.slice(head + 1 - max).join('')}`
}

/** 안 보이는 것: 제어·서식·사설·안 정해진 글자(C), 줄 바꿈, 화면에 그려지지 않는 글자, 점자 빈칸, 주석·자리 글자, 보통 빈칸이 아닌 빈칸 */
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\ufff9-\ufffc]|(?! )\p{Zs}/gu
/** 빈칸이나 안 보이는 글자뿐이다 */
export const unseen = (value: string): boolean => value.replace(HIDDEN, '').trim() === ''
/** 앞이 그림 글자(꾸밈·살색 붙은 것까지) */
const AFTER_PICTURE = /\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?$/u
/** 글자를 잇거나 떼는 데 U+200C·200D를 쓰는 글 */
const JOINING = ['Arabic', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala']
const scripts = JOINING.map((name) => `\\p{Script_Extensions=${name}}`).join('')
const AFTER_JOINING = new RegExp(`(?=[\\p{L}\\p{M}])[${scripts}]$`, 'u')
const BEFORE_JOINING = new RegExp(`^(?=[\\p{L}\\p{M}])[${scripts}]`, 'u')

/** 쓰임이 맞는 U+200C·200D·FE0F인지. 아니면 똑같아 보이는 다른 이름을 만든 것일 수 있다 */
function belongs(mark: string, before: string, after: string): boolean {
  // 그림 글자를 그림 모양으로. 숫자와 # *는 네모 글쇠(1️⃣)일 때만
  if (mark === '\uFE0F') return /\p{Extended_Pictographic}$/u.test(before) || (/[0-9#*]$/.test(before) && after.startsWith('\u20E3'))
  if (mark !== '\u200C' && mark !== '\u200D') return false
  if (AFTER_JOINING.test(before) && BEFORE_JOINING.test(after)) return true
  return mark === '\u200D' && AFTER_PICTURE.test(before) && /^\p{Extended_Pictographic}/u.test(after)
}

const code = (mark: string): string => `<U+${mark.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`

/** 파일의 한 줄. 안 보이는 글자만 드러내고 빈칸은 그대로 */
export const revealedLine = (value: string): string =>
  value.replace(HIDDEN, (mark: string, at: number) => {
    if (belongs(mark, value.slice(Math.max(0, at - 8), at), value.slice(at + mark.length, at + mark.length + 2))) return mark
    const point = mark.codePointAt(0)!
    if (point < 0x20) return String.fromCodePoint(0x2400 + point)
    return point === 0x7f ? '\u2421' : code(mark)
  })

/**
 * 이름과 경로를 속일 수 없게 보인다. 제어 문자는 ␀~␡로, 그 밖의 안 보이는 글자는 <U+202E>처럼.
 * 이름 맨 앞의 결합 글자(앞 글자에 겹쳐 보인다)도 그렇게, 맨 앞과 맨 뒤 빈칸은 ␣로
 */
export const revealed = (value: string): string =>
  revealedLine(value)
    .replace(/(?<=^|\/)\p{M}/gu, code)
    .replace(/(?<=^|\/) +|(?<! ) +(?=\/|$)/g, (spaces) => '\u2423'.repeat(spaces.length))
