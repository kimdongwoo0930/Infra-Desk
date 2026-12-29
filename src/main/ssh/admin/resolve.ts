// root로 손대기 전에 path가 든 폴더의 진짜 자리를 찾는다. 가는 길의 링크와 폴더를 남이 바꿀 수 있으면 거절한다.
// root의 일은 모두 이것이 돌려준 경로로 한다
import { randomBytes } from 'node:crypto'
import { joinPath } from '../../../shared/rules/path'
import { middled, revealed } from '../../../shared/rules/text'
import { REFUSED_MARK, RESOLVE_GONE, resolveScript, SAVE_EXIT } from '../../commands/files/common/save'
import type { CommandResult, Script } from '../../commands/run'
import { refusedPathMaxChars, refusedPathShownChars } from '../../config/serverFiles'

export type ResolveFailure = 'unsafe-folder' | 'gone' | 'no-command' | 'failed'

export interface ResolveOptions {
  /** 로그인한 사용자 */
  uid: number
  /** 같은 폴더의 다른 이름들 */
  siblings?: string[]
  /** path가 든 폴더 자체를 남이 쓸 수 없어야 한다(sticky여도) */
  closed?: boolean
  signal?: AbortSignal
  timeoutMs: number
}

/** 남이 바꿀 수 있어서 거절하는 말. chosen은 하려던 폴더, at은 걸린 폴더 */
export function unsafeReason(chosen: string, at: string | undefined): string {
  const why = '남이 바꿀 수 있어서 관리자 권한으로 하지 않았어요'
  // 빈 글은 어디인지 모르는 것이다
  if (!at || at === chosen) return '남이 바꿀 수 있는 폴더라서 관리자 권한으로 하지 않았어요'
  // 링크를 따라간 곳의 것은 위의 폴더라고 할 수 없다
  const above = chosen.startsWith(at === '/' ? '/' : `${at}/`)
  return `${above ? '위의 폴더' : '폴더'}(${revealed(middled(at, refusedPathShownChars))})를 ${why}`
}

export async function resolveFolder(
  run: (script: Script, limits: { signal: AbortSignal; timeoutMs: number }) => Promise<CommandResult>,
  path: string,
  { uid, siblings = [], closed, signal = new AbortController().signal, timeoutMs }: ResolveOptions
): Promise<{ path: string } | { failure: ResolveFailure; at?: string }> {
  const marks = { start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` }
  const ran = await run(resolveScript(path, marks, { uid }, '관리자 권한으로 할 폴더 확인', siblings, closed), { signal, timeoutMs })
  if (!ran.ok) return { failure: ran.code === 'refused' ? 'no-command' : 'failed' }
  if (ran.exit !== null && !ran.stdout.includes(`${marks.start}\n`)) return { failure: 'no-command' }
  if (ran.exit === SAVE_EXIT.unsafeFolder) {
    const mark = `${marks.start}${REFUSED_MARK}\n`
    const from = ran.stdout.indexOf(mark)
    const at = from >= 0 ? ran.stdout.slice(from + mark.length, ran.stdout.lastIndexOf('/\n')) : undefined
    // 서버가 준 글이다. 경로일 수 없게 긴 것은 버린다
    return { failure: 'unsafe-folder', ...(at !== undefined && at.length <= refusedPathMaxChars && { at }) }
  }
  if (ran.exit === RESOLVE_GONE) return { failure: 'gone' }
  if (ran.exit !== 0 || !ran.stdout.includes(`${marks.done}\n`)) return { failure: 'failed' }
  const parent = ran.stdout.slice(ran.stdout.indexOf(`${marks.start}\n`) + marks.start.length + 1, ran.stdout.lastIndexOf(`\n${marks.done}\n`))
  // 글은 폴더 끝에 /를 붙여 찍는다. 그대로 이으면 //가 되어 서버가 말하는 경로와 글자로 달라진다
  return { path: joinPath(parent.slice(0, -1) || '/', path.slice(path.lastIndexOf('/') + 1)) }
}
