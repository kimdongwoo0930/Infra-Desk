// `%h` 같은 표시, `${환경변수}`, `~`
import { valueMaxChars } from '../../config/importFrom'
import { pathMaxChars } from '../../../shared/config/limits'
import { expandPath, isNetworkPath } from '../../system/paths'
import { platform } from '../../system/platform'

export type Env = Record<string, string | undefined>

/** 모르는 표시나 없는 변수가 있거나 펼친 것이 너무 길면 null. env가 없으면 `$`는 글자 그대로다 */
export function expandTokens(value: string, tokens: Record<string, string>, env?: Env): string | null {
  let out = ''
  const lastBrace = value.lastIndexOf('}')
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!
    let found: string | undefined = c
    if (c === '%') {
      const token = value[++i] ?? ''
      found = token === '%' ? '%' : Object.hasOwn(tokens, token) ? tokens[token] : undefined
    } else if (c === '$' && value[i + 1] === '{' && i + 1 < lastBrace) {
      const close = value.indexOf('}', i + 2)
      found = env ? env[value.slice(i + 2, close)] : value.slice(i, close + 1)
      i = close
    }
    // 다 만든 뒤에 재면 늦다. 짧은 줄 하나가 몇백 MB가 될 수 있다
    if (found === undefined || out.length + found.length > valueMaxChars) return null
    out += found
  }
  return out
}

/**
 * 맨 앞의 `%d/`(Windows는 `%d\\`도)는 `~/`와 같은 말이다. 홈이 네트워크에 있으면 푼 결과가 네트워크 모양이 되니,
 * 적힌 글을 볼 때는 `~`로 바꿔 둔다
 */
export const homeAsTilde = (written: string): string =>
  written.startsWith('%d/') || (platform().os === 'windows' && written.startsWith('%d\\')) ? `~${written.slice(2)}` : written

/** 설정에 적힌 경로 → 절대 경로. base가 있으면 상대 경로는 거기서부터 (Include의 `~/.ssh`) */
export function configPath(value: string, home: string, base?: string): string | null {
  if (/[\p{Cc}]/u.test(value)) return null
  if (value === '~') return home
  if (isNetworkPath(value)) return null
  const full = expandPath(value, home)
  if (full !== null || !base || value.startsWith('~')) return full
  // 상대 경로. base는 홈 아래라서 홈이 네트워크에 있어도 막지 않는다
  const paths = platform().path
  const joined = paths.join(base, value)
  return joined.length <= pathMaxChars && paths.isAbsolute(joined) ? joined : null
}
