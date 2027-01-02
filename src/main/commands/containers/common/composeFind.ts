// compose 파일을 찾는 글. [다시 켜기]를 열 때와 [다시 찾기]에만 보내고, 늘 로그인한 계정의 권한으로 돈다.
// 바로 가기는 따라가지 않고 다른 파일 시스템으로 넘어가지 않는다. busybox와 맥의 find에서 모두 도는 것만 쓴다.
// 답은 곳마다 "r 곳", "./…" 경로, "x 종료 코드". 앱이 기억하는 파일 가운데 없는 것은 "n 번호"
import { containerFindMax, containerFindSec } from '../../../config/containers'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { FindPlaces } from '../places'
import { BEGIN, END, framed, limited } from './frame'

const NAMES = ['compose*.yml', 'compose*.yaml', 'docker-compose*.yml', 'docker-compose*.yaml']
/** 어디에서든 들어가지 않는 폴더. 점으로 시작하는 것도 */
const SKIP = ['.*', 'node_modules', 'vendor', 'venv', 'site-packages']

const anyOf = (test: string, values: readonly string[]): string => values.map((value) => `${test} ${shQuoted(value)}`).join(' -o ')

function search({ path, depth }: FindPlaces['roots'][number], skipHome: readonly string[]): string[] {
  const home = path === '~'
  const at = home ? '"$HOME"' : shQuoted(path)
  const skips = home && skipHome.length ? `\\( ${anyOf('-path', skipHome.map((name) => `./${name}`))} \\) -prune -o ` : ''
  return [
    // 홈이 /인 계정은 찾지 않는다
    `p=${at}; if [ -n "$p" ] && ${home ? '[ "$p" != / ] && ' : ''}cd "$p" 2>/dev/null; then`,
    'printf \'r %s\\n\' "$PWD"',
    // 제어 글자가 든 경로는 줄이 갈라져 없는 경로가 되지 않게 여기서 뺀다
    `{ limited find . -xdev -mindepth 1 -maxdepth ${Math.trunc(depth)} -path '*[[:cntrl:]]*' -prune -o -type d \\( ${anyOf('-name', SKIP)} \\) -prune -o ${skips}-type f \\( ${anyOf('-name', NAMES)} \\) -print; echo "x $?"; } 2>/dev/null </dev/null | awk -v max=${containerFindMax} '/^x /{print; next} {n++; if (n <= max) print} END {if (n > max) print "more"}'`,
    'cd /',
    'fi'
  ]
}

/** known은 앱이 기억하는 compose 파일의 절대 경로 */
export function composeFindScript(places: FindPlaces, known: readonly string[]): Script {
  if (!places?.roots.length) throw new TypeError('찾을 곳이 필요해요')
  const skipped = places.skipHome.map((name) => `"$HOME"/${shQuoted(name)}/*`).join('|')
  return {
    label: 'compose 파일 찾기',
    script:
      [
        'export LC_ALL=C',
        'set -f',
        limited({ limitSec: containerFindSec }),
        // 읽을 수 없는 폴더 안의 것은 없다고 하지 않는다
        'have() {',
        skipped ? `case $1 in ${skipped}) return ;; esac` : ':',
        '[ -f "$1" ] && return',
        'p=$1; while [ -n "$p" ] && [ ! -e "$p" ]; do p=${p%/*}; done',
        '[ -d "${p:-/}" ] && [ ! -x "${p:-/}" ] && return',
        'echo "n $2"',
        '}',
        ...framed(...places.roots.flatMap((root) => search(root, places.skipHome)), ...known.map((path, i) => `have ${shQuoted(path)} ${i}`))
      ].join('\n') + '\n',
    requester: 'user',
    risk: 'read'
  }
}

export interface FoundFiles {
  /** 절대 경로. 찾은 차례, 겹치지 않게 */
  files: string[]
  more: boolean
  /** 없는 것의 known에서의 번호 */
  missing: number[]
}

const UNFIT = /[\x00-\x1f\x7f-\x9f\u2028\u2029\ufffd]/

/** 답이 끝까지 오지 않았으면 undefined */
export function readFound(stdout: string): FoundFiles | undefined {
  const from = stdout.indexOf(`${BEGIN}\n`)
  const to = stdout.lastIndexOf(`\n${END}`)
  if (from < 0 || to < from) return undefined
  const files = new Set<string>()
  const missing: number[] = []
  let more = false
  let root: string | undefined
  for (const line of stdout.slice(from + BEGIN.length + 1, to).split('\n')) {
    if (line.startsWith('r /')) root = line.slice(2).replace(/\/+$/, '')
    else if (line.startsWith('./') && root !== undefined) {
      const path = `${root}${line.slice(1)}`
      if (!UNFIT.test(path)) files.add(path)
    } else if (line === 'more' || line === 'x 124' || line === 'x 143') more = true
    else if (/^n \d{1,4}$/.test(line)) missing.push(Number(line.slice(2)))
  }
  const all = [...files]
  return { files: all.slice(0, containerFindMax), more: more || all.length > containerFindMax, missing }
}
