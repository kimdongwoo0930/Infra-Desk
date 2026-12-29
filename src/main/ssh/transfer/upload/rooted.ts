// root로 올릴 때의 규칙: 남이 바꿀 수 있는 폴더에는 root의 손을 대지 않는다. 다운로드는 읽기만 해서 이 검사가 없다
import { randomBytes } from 'node:crypto'
import { joinPath } from '../../../../shared/rules/path'
import { folderReadMaxMs } from '../../../config/serverFiles'
import { batches, placeScript } from '../../../commands/files/common/ops'
import { isProtected } from '../../../commands/files/common/protected'
import { closedScript, type SaveMarks } from '../../../commands/files/common/save'
import type { Script } from '../../../commands/run'
import { resolveFolder, unsafeReason } from '../../admin/resolve'
import { attrsOf, whole } from '../../files/list'
import type { Session } from '../../files/session'
import { S_IFDIR } from '../download/scan'
import type { Hands } from '../hands'
import { UploadError } from './file'
import { parentOf } from './remote'

interface Folder {
  owner: number
  mode: number
}

/** 링크는 따라가지 않는다. 폴더가 아니거나 못 보면 undefined */
async function folderAt(session: Session, path: string): Promise<Folder | undefined> {
  const attrs = attrsOf(await session.lstat(path).catch(() => undefined))
  const mode = whole(attrs['mode'], 0xffff)
  if ((mode & 0o170000) !== S_IFDIR) return undefined
  return { owner: whole(attrs['uid'], 0xffffffff), mode }
}

const trusted = (owner: number, uid: number): boolean => owner === 0 || owner === uid

/**
 * 올릴 폴더와 위의 폴더를 남이 바꿀 수 있다고 '보인다'. 비밀번호를 묻기 전에 로그인한 사용자로 본다.
 * 확실한 것만 말한다(남의 것이거나 others 쓰기). 그룹 쓰기와 ACL은 root의 검사에 맡긴다.
 * 못 보는 것은 여기서 말하지 않는다(root로 다시 본다). 위의 sticky 폴더(/tmp)는 그 안의 것이 우리 것이면 지난다.
 * 걸린 폴더를 돌려준다
 */
export async function seenUnsafe(session: Session, folder: string, uid: number): Promise<string | undefined> {
  let child: Folder | undefined
  for (let path = folder; ; path = parentOf(path) || '/') {
    const found = await folderAt(session, path)
    if (found) {
      if (!trusted(found.owner, uid)) return path
      if ((found.mode & 0o002) !== 0 && (!child || (found.mode & 0o1000) === 0 || !trusted(child.owner, uid))) return path
    }
    if (path === '/') return undefined
    child = found
  }
}

/**
 * root의 손으로: 올릴 폴더의 진짜 자리를 찾고, 그 폴더와 위의 폴더를 남이 바꿀 수 없는지 본다. 진짜 자리를 돌려준다
 */
export async function rootFolder(hands: Hands, folder: string, signal?: AbortSignal): Promise<string> {
  const uid = hands.root!.uid
  // 글은 마지막 이름 위의 폴더들을 본다. 폴더 안의 없는 이름을 넘겨 폴더 자체까지 걷게 한다.
  // sticky(/tmp)여도 올릴 폴더 자체는 남이 쓰면 안 된다(closed)
  const found = await resolveFolder(hands.run, joinPath(folder, `.infradesk-${randomBytes(12).toString('hex')}`), { uid, closed: true, signal, timeoutMs: folderReadMaxMs })
  if ('failure' in found) {
    if (found.failure === 'unsafe-folder') throw new UploadError('admin-folder', undefined, { said: unsafeReason(folder, found.at) })
    throw new UploadError(found.failure === 'gone' ? 'folder-gone' : found.failure === 'no-command' ? 'no-shell' : 'failed')
  }
  return parentOf(found.path) || '/'
}

/** 'deny 번호'를 찍는 글을 나눠 돌린다. 끝까지 살펴보지 못하면 던진다 */
async function denied(hands: Hands, paths: string[], script: (paths: string[], first: number, marks: SaveMarks) => Script, signal: AbortSignal): Promise<number[]> {
  const found: number[] = []
  const marks = { start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` }
  for (const part of batches(paths)) {
    const ran = await hands.run(script(part.paths, part.first, marks), { signal })
    if (!ran.ok || !ran.stdout.includes(`${marks.done}\n`)) throw new UploadError(hands.session.dead ? 'disconnected' : 'no-shell')
    for (const [, index] of ran.stdout.matchAll(/^deny (\d+)$/gm)) found.push(Number(index))
  }
  return found
}

/** 합칠 폴더 가운데 남이 바꿀 수 있는 것의 번호 */
export const openFolders = (hands: Hands, paths: string[], signal: AbortSignal): Promise<number[]> =>
  denied(hands, paths, (part, first, marks) => closedScript(part, first, marks, { uid: hands.root!.uid }), signal)

/**
 * 덮어쓰려는 것 가운데 앱이 덮지 않는 파일의 번호. 글자(isProtected)로도, 서버에서 같은 폴더인지(PLACED)로도 본다
 */
export async function protectedTargets(hands: Hands, targets: { index: number; path: string }[], signal: AbortSignal): Promise<Set<number>> {
  const found = new Set(targets.filter(({ path }) => isProtected(path)).map(({ index }) => index))
  // 살펴보지 못하면 덮지 않는다
  for (const at of await denied(hands, targets.map(({ path }) => path), (part, first, marks) => placeScript(part, first, marks, { home: hands.root!.home }), signal)) found.add(targets[at]!.index)
  return found
}
