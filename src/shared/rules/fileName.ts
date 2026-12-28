// 새로 만들거나 바꾸는 파일 이름. 화면과 main이 같이 쓴다
import { fileNameInputMaxBytes } from '../config/limits'

const bytes = new TextEncoder()

export type NameCheck = { ok: true; name: string } | { ok: false; message: string }

/** 앞뒤 공백은 떼고 NFC로 적는다 */
export function checkFileName(typed: string): NameCheck {
  const name = typed.trim().normalize('NFC')
  const no = (message: string): NameCheck => ({ ok: false, message })
  if (!name) return no('이름을 적어 주세요')
  if (name === '.' || name === '..') return no('쓸 수 없는 이름이에요')
  if (name.includes('/')) return no('이름에 /는 쓸 수 없어요')
  if (/[\p{Cc}\p{Cs}\uFFFD]/u.test(name)) return no('쓸 수 없는 글자가 있어요')
  if (bytes.encode(name).length > fileNameInputMaxBytes) return no('이름이 너무 길어요')
  return { ok: true, name }
}

/** 확장자를 뺀 부분과 확장자. '.env'는 통째로 이름이고 '.tar.gz'는 함께 확장자다 */
export function splitName(name: string): [string, string] {
  const found = /^(.+?)((?:\.tar)?\.[^.]*)$/s.exec(name)
  return found ? [found[1]!, found[2]!] : [name, '']
}

/** 견줄 때의 모습. 바이트가 달라도 눈에 같은 이름은 같다고 본다 */
export const sameNameKey = (name: string): string => name.normalize('NFC')

/** taken에 없는 '이름 (n).확장자' */
export function freeName(name: string, taken: ReadonlySet<string>, isFolder = false): string {
  if (!taken.has(sameNameKey(name))) return name
  const [stem, extension] = isFolder ? [name, ''] : splitName(name)
  for (let n = 1; ; n++) {
    const next = `${stem} (${n})${extension}`
    if (!taken.has(sameNameKey(next))) return next
  }
}
