// 환경변수의 답. "e [...]"는 컨테이너의 것, "i [...]"는 이미지의 것
import type { Env } from '../tool'
import { body } from './answer'

function pairs(json: string): [string, string][] {
  let list: unknown
  try {
    list = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  return list.flatMap((one): [string, string][] => {
    if (typeof one !== 'string' || !one) return []
    const at = one.indexOf('=')
    return [at < 0 ? [one, ''] : [one.slice(0, at), one.slice(at + 1)]]
  })
}

export function readEnv(stdout: string): Env | undefined {
  const lines = body(stdout)
  if (!lines) return undefined
  for (const problem of ['untrusted', 'slow', 'gone'] as const) if (lines.includes(problem)) return { env: [], image: [], problem }
  const own = lines.find((line) => line.startsWith('e '))
  if (own === undefined) return { env: [], image: [], problem: 'failed' }
  return { env: pairs(own.slice(2)), image: pairs(lines.find((line) => line.startsWith('i '))?.slice(2) ?? '[]') }
}
