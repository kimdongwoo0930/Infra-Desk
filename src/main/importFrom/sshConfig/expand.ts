// `%h` 같은 표시, `${환경변수}`, `~`
import { expandPath } from '../../system/paths'
import { platform } from '../../system/platform'

export type Env = Record<string, string | undefined>

/** 모르는 표시나 없는 변수가 있으면 null. env가 없으면 `$`는 글자 그대로다 */
export function expandTokens(value: string, tokens: Record<string, string>, env?: Env): string | null {
  let bad = false
  const out = value.replace(/%([\s\S]?)|\$\{([^}]*)\}/g, (all, token: string | undefined, name: string | undefined) => {
    const found = name === undefined ? (token === '%' ? '%' : tokens[token!]) : env ? env[name] : all
    if (found === undefined) bad = true
    return found ?? ''
  })
  return bad ? null : out
}

/** 설정에 적힌 경로 → 절대 경로. base가 있으면 상대 경로는 거기서부터 (Include의 `~/.ssh`) */
export function configPath(value: string, home: string, base?: string): string | null {
  if (/[\p{Cc}]/u.test(value)) return null
  if (value === '~') return home
  const full = expandPath(value, home)
  if (full !== null || !base || value.startsWith('~')) return full
  return expandPath(platform().path.join(base, value), home)
}
