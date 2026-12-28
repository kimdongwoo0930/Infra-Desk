// 지우지 않는 곳의 규칙. 같은 목록으로 main의 검사와 root로 도는 글의 검사를 만든다
import { PROTECTED_EXCEPT, PROTECTED_HOME_PARENTS, PROTECTED_HOMES, PROTECTED_LOGIN, PROTECTED_TOP_PREFIX, PROTECTED_TREES } from '../../../config/protectedPaths'
import { shQuoted } from '../../quote'

const ALL = [...PROTECTED_TREES, ...PROTECTED_LOGIN]

/** 지우지 않는 곳을 안에 품은 폴더(/private, /private/etc …) */
const ANCESTORS = [...new Set(ALL.flatMap((path) => path.split('/').slice(1, -1).map((_, i) => path.split('/').slice(0, i + 2).join('/'))))]

/** real은 링크를 거친 진짜 경로 */
export function isProtected(real: string): boolean {
  const path = real.toLowerCase()
  if (path.startsWith(PROTECTED_EXCEPT)) return false
  return (
    ALL.some((kept) => path === kept || path.startsWith(`${kept}/`)) ||
    path.startsWith(PROTECTED_TOP_PREFIX) ||
    ANCESTORS.includes(path) ||
    (PROTECTED_HOMES as readonly string[]).includes(path) ||
    PROTECTED_HOME_PARENTS.some((parent) => path.startsWith(`${parent}/`) && !path.slice(parent.length + 1).includes('/'))
  )
}

/** 셸의 $r(진짜 경로)가 지우지 않는 곳이면 exit code로 끝내는 줄들 */
export function protectedLines(code: number): string[] {
  const out = `) exit ${code};;`
  return [
    // 끝의 줄바꿈이 $( )에서 잘리지 않게
    `l=$(printf '%sx' "$r" | LC_ALL=C tr 'A-Z' 'a-z'); l=\${l%x}`,
    'case $l in',
    `${shQuoted(PROTECTED_EXCEPT)}*) ;;`,
    `${ALL.flatMap((path) => [shQuoted(path), `${shQuoted(path)}/*`]).join('|')}|${shQuoted(PROTECTED_TOP_PREFIX)}*|${[...ANCESTORS, ...PROTECTED_HOMES].map(shQuoted).join('|')}${out}`,
    'esac',
    ...PROTECTED_HOME_PARENTS.flatMap((parent) => ['case $l in', `${shQuoted(parent)}/*/*) ;;`, `${shQuoted(parent)}/*${out}`, 'esac'])
  ]
}
