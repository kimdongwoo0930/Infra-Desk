// 지우지 않는 곳의 규칙. 같은 목록으로 main의 검사와 root로 도는 글의 검사를 만든다
import { PROTECTED_EXCEPT, PROTECTED_HOME_PARENTS, PROTECTED_HOMES, PROTECTED_KEYS, PROTECTED_LOGIN, PROTECTED_SELF, PROTECTED_TOP_PREFIX, PROTECTED_TREES } from '../../../config/protectedPaths'
import { shQuoted } from '../../quote'

const ALL = [...PROTECTED_TREES, ...PROTECTED_LOGIN]

/** 지우지 않는 곳을 안에 품은 폴더(/private, /private/etc …) */
const ANCESTORS = [...new Set(ALL.flatMap((path) => path.split('/').slice(1, -1).map((_, i) => path.split('/').slice(0, i + 2).join('/'))))]

/** 그 자신만 지우지 않는 곳 */
const EXACT = [...ANCESTORS, ...PROTECTED_SELF, ...PROTECTED_HOMES]

/** real은 링크를 거친 진짜 경로 */
export function isProtected(real: string): boolean {
  const path = real.toLowerCase()
  if (path.startsWith(PROTECTED_EXCEPT)) return false
  return (
    ALL.some((kept) => path === kept || path.startsWith(`${kept}/`)) ||
    path.startsWith(PROTECTED_TOP_PREFIX) ||
    EXACT.includes(path) ||
    keysOfSomeone(path) ||
    PROTECTED_HOME_PARENTS.some((parent) => path.startsWith(`${parent}/`) && !path.slice(parent.length + 1).includes('/'))
  )
}

/** 다른 사용자(root 포함)의 .ssh와 authorized_keys */
function keysOfSomeone(path: string): boolean {
  return PROTECTED_KEYS.some((key) => {
    if (!path.endsWith(`/${key}`)) return false
    const home = path.slice(0, -key.length - 1)
    return (PROTECTED_HOMES as readonly string[]).includes(home) || PROTECTED_HOME_PARENTS.some((parent) => home.startsWith(`${parent}/`) && !home.slice(parent.length + 1).includes('/'))
  })
}

/** 셸의 $r(진짜 경로)가 지우지 않는 곳이면 exit code로 끝내는 줄들 */
export function protectedLines(code: number): string[] {
  const out = `) exit ${code};;`
  return [
    // 끝의 줄바꿈이 $( )에서 잘리지 않게
    `l=$(printf '%sx' "$r" | LC_ALL=C tr 'A-Z' 'a-z'); l=\${l%x}`,
    'case $l in',
    `${shQuoted(PROTECTED_EXCEPT)}*) ;;`,
    `${ALL.flatMap((path) => [shQuoted(path), `${shQuoted(path)}/*`]).join('|')}|${shQuoted(PROTECTED_TOP_PREFIX)}*|${EXACT.map(shQuoted).join('|')}|${PROTECTED_HOMES.flatMap((home) => PROTECTED_KEYS.map((key) => shQuoted(`${home}/${key}`))).join('|')}${out}`,
    'esac',
    ...PROTECTED_HOME_PARENTS.flatMap((parent) => ['case $l in', `${shQuoted(parent)}/*/*) ;;`, `${shQuoted(parent)}/*${out}`, 'esac']),
    // 셸의 *는 /도 먹는다. 한 칸 더 깊은 것을 먼저 거른다
    ...PROTECTED_HOME_PARENTS.flatMap((parent) => ['case $l in', `${shQuoted(parent)}/*/*/.ssh|${shQuoted(parent)}/*/*/.ssh/authorized_keys) ;;`, `${PROTECTED_KEYS.map((key) => `${shQuoted(parent)}/*/${key}`).join('|')}${out}`, 'esac'])
  ]
}

const list = (paths: readonly string[]): string => paths.map(shQuoted).join(' ')

/**
 * 글자가 아니라 같은 폴더인지(-ef: 장치와 inode)로 본다. 맥의 /System/Volumes/Data/…, 대소문자만 다른 이름, bind mount는
 * 글자가 달라도 같은 곳이다. placed 경로 는 $h(로그인 폴더의 진짜 자리)나 그 위면 home, 지우지 않는 곳이면 deny를 찍는다.
 * $safe가 있으면(root) 목록의 것까지 본다. 마지막 링크는 따라가지 않는다
 */
export const PLACED = [
  'placed() {',
  'b=$(printf %sx "${1##*/}" | LC_ALL=C tr A-Z a-z); b=${b%x}; d=${1%/*}; [ -n "$d" ] || d=/',
  'if [ -n "$h" ]; then',
  'if [ -d "$1" ] && [ ! -L "$1" ]; then',
  'c=$h',
  'while :; do [ "$1" -ef "$c" ] && { echo home; return; }; [ "$c" = / ] && break; c=${c%/*}; [ -n "$c" ] || c=/; done',
  'fi',
  'case $b in',
  '(.ssh) [ "$d" -ef "$h" ] && { echo deny; return; };;',
  '(authorized_keys) [ "$d" -ef "$h/.ssh" ] && { echo deny; return; };;',
  'esac',
  'fi',
  '[ -n "$safe" ] || return 0',
  `case $1 in (${shQuoted(PROTECTED_EXCEPT)}*) return 0;; esac`,
  'c=$1; [ ! -L "$c" ] || c=$d',
  `while [ "$c" != / ]; do for k in ${list(ALL)}; do [ "$c" -ef "$k" ] && { echo deny; return; }; done; c=\${c%/*}; [ -n "$c" ] || c=/; done`,
  `[ -L "$1" ] || for k in ${list(EXACT)}; do [ "$1" -ef "$k" ] && { echo deny; return; }; done`,
  `for k in ${list([...PROTECTED_HOME_PARENTS, '/Users'])}; do [ "$d" -ef "$k" ] && { echo deny; return; }; done`,
  '}'
]
