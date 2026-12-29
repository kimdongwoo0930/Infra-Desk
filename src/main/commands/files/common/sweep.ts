// root의 손으로 우리 임시 파일과 폴더를 치운다. 보는 것과 지우는 것 사이에 폴더를 바꿔치기할 수 없게
// 들어간 뒤에 보고 상대 이름으로만 지운다
import type { Script } from '../../run'
import { shQuoted } from '../../quote'
import { onlyMine } from './private'
import { othersRule, type SaveMarks } from './save'

export interface Sweep {
  /** 들어갈 폴더 */
  folder: string
  /** 그 안에서 지울 이름 */
  names: string[]
  /** 지운 뒤에 폴더도 지운다(비었을 때만 지워진다) */
  remove?: boolean
  /**
   * 우리가 만든 나만 들어가는 폴더(root의 것, 0700)인지. 아니면 올린 곳이다: root나 로그인한 사용자(uid)의 것이고
   * 남이 쓸 수 없어야 한다
   */
  own: boolean
  uid: number
}

const REFUSED = 3

export function sweepScript({ folder, names, remove, own, uid }: Sweep, { start, done }: SaveMarks): Script {
  const finish = `printf '%s\\n' ${shQuoted(done)}`
  const script = [
    `printf '%s\\n' ${shQuoted(start)}`,
    'set -f',
    `d=${shQuoted(folder)}`,
    // 없어진 것은 치운 것이다
    `cd -P -- "$d" 2>/dev/null || { if [ -e "$d" ] || [ -L "$d" ]; then exit ${REFUSED}; fi; ${finish}; exit 0; }`,
    ...(own
      ? // 우리 이름이 링크로 바뀌었으면 들어간 곳의 이름이 다르다. 그 너머가 root의 0700 폴더일 수 있다
        ['w=$(pwd -P)', `[ "\${w##*/}" = ${shQuoted(folder.slice(folder.lastIndexOf('/') + 1))} ] || exit ${REFUSED}`, ...onlyMine(`exit ${REFUSED}`, true)]
      : [...othersRule(uid), 'set -- $(ls -ldn .)', `{ [ "$3" = 0 ] || [ "$3" = ${uid} ]; } || exit ${REFUSED}`, `if open_to_others "$1" "$4" .; then exit ${REFUSED}; fi`]),
    ...(names.length ? [`rm -f -- ${names.map((name) => shQuoted(`./${name}`)).join(' ')} || exit ${REFUSED}`] : []),
    ...(remove ? [`cd / && rmdir -- "$d" 2>/dev/null || [ ! -e "$d" ] || exit ${REFUSED}`] : []),
    finish
  ]
  return { label: '관리자 권한으로 임시 파일 치우기', script: `${script.join('\n')}\n`, requester: 'app', risk: 'change' }
}
