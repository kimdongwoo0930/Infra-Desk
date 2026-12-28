// 서버의 이름 → 이 PC에서 쓸 이름. main과 화면(같은 이름 창)이 같이 쓴다
import type { Os } from '../config/os'
import { splitName } from './fileName'

/** 제어 글자, 짝 없는 서로게이트, 글의 방향을 바꾸는 글자 */
const UNSEEN = /[\p{Cc}\p{Cs}\uFFFD\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu
const FORBIDDEN: Record<Os, RegExp> = { mac: /[/:]/g, linux: /\//g, windows: /[<>:"/\\|?*]/g }
/** Windows가 장치로 읽는 이름. 확장자가 붙어도 같다 */
const RESERVED = /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(COM|LPT)[0-9¹²³]) *(\.|$)/i
/** 파일 시스템의 상한(255)에서 번호 " (n)"과 앞에 붙일 _ 자리를 뺀 것 */
const NAME_MAX = 240

const bytes = new TextEncoder()
/** Windows는 UTF-16 글자 수, 나머지는 UTF-8 바이트 */
const size = (name: string, os: Os): number => (os === 'windows' ? name.length : bytes.encode(name).length)

/** 길면 확장자를 두고 앞부분을 자른다 */
function fit(name: string, os: Os): string {
  if (size(name, os) <= NAME_MAX) return name
  let [stem, extension] = splitName(name)
  if (size(extension, os) > NAME_MAX / 4) [stem, extension] = [name, '']
  const letters = [...stem]
  while (letters.length && size(letters.join('') + extension, os) > NAME_MAX) letters.pop()
  return letters.join('') + extension
}

/** 이 PC에서 못 쓰는 것은 _로. 돌려주는 것은 늘 이름 하나다(경로가 아니다) */
export function localName(name: string, os: Os): string {
  let out = fit(name.replace(UNSEEN, '_').replace(FORBIDDEN[os], '_'), os)
  if (os === 'windows') {
    out = out.replace(/[. ]+$/, (tail) => '_'.repeat(tail.length))
    if (RESERVED.test(out)) out = `_${out}`
  }
  return out === '' || out === '.' || out === '..' ? '_' : out
}

/** 겹치는지 견줄 때의 모습. 대소문자나 유니코드 정규화만 다른 이름은 같다고 본다 */
export const localKey = (name: string): string => name.normalize('NFC').toLowerCase()

/** '이름 (n).확장자'의 n번째. 0은 그대로 */
export function numbered(name: string, n: number, isFolder: boolean): string {
  if (n === 0) return name
  const [stem, extension] = isFolder ? [name, ''] : splitName(name)
  return `${stem} (${n})${extension}`
}

/** taken(localKey)에 없는 이름 */
export function freeLocalName(name: string, taken: { has(key: string): boolean }, isFolder: boolean): string {
  for (let n = 0; ; n++) {
    const next = numbered(name, n, isFolder)
    if (!taken.has(localKey(next))) return next
  }
}
