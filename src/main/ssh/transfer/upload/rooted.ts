// root로 올릴 때의 규칙: 남이 바꿀 수 있는 폴더에는 root의 손을 대지 않는다. 다운로드는 읽기만 해서 이 검사가 없다
import { randomBytes } from 'node:crypto'
import { joinPath } from '../../../../shared/rules/path'
import { folderReadMaxMs } from '../../../config/serverFiles'
import { placeScript } from '../../../commands/files/common/ops'
import { isProtected } from '../../../commands/files/common/protected'
import { resolveFolder } from '../../admin/resolve'
import { batches } from '../../../commands/files/common/ops'
import { attrsOf, whole } from '../../files/list'
import type { Session } from '../../files/session'
import { S_IFDIR } from '../download/scan'
import type { Hands } from '../hands'
import { UploadError } from './file'
import { parentOf } from './remote'

/** 그룹 쓰기가 있어도 되는 그룹: root(0), 맥의 admin(80) */
const TRUSTED_GROUPS = [0, 80]

interface Folder {
  owner: number
  group: number
  mode: number
}

/** 링크는 따라가지 않는다. 폴더가 아니거나 못 보면 undefined */
async function folderAt(session: Session, path: string): Promise<Folder | undefined> {
  const attrs = attrsOf(await session.lstat(path).catch(() => undefined))
  const mode = whole(attrs['mode'], 0xffff)
  if ((mode & 0o170000) !== S_IFDIR) return undefined
  return { owner: whole(attrs['uid'], 0xffffffff), group: whole(attrs['gid'], 0xffffffff), mode }
}

const trusted = (owner: number, uid: number): boolean => owner === 0 || owner === uid
const openToOthers = ({ mode, group }: Folder): boolean => (mode & 0o002) !== 0 || ((mode & 0o020) !== 0 && !TRUSTED_GROUPS.includes(group))

/** 이 폴더 안의 것을 root와 로그인한 사용자만 바꾼다. sticky여도 남이 쓸 수 있으면 아니다 */
export async function onlyOurs(session: Session, path: string, uid: number): Promise<boolean> {
  const found = await folderAt(session, path)
  return found !== undefined && trusted(found.owner, uid) && !openToOthers(found)
}

/**
 * 올릴 폴더와 위의 폴더를 남이 바꿀 수 있다고 '보인다'. 비밀번호를 묻기 전에 로그인한 사용자로 본다.
 * 못 보는 것은 여기서 말하지 않는다(root로 다시 본다). 위의 sticky 폴더(/tmp)는 그 안의 것이 우리 것이면 지난다
 */
export async function seenUnsafe(session: Session, folder: string, uid: number): Promise<boolean> {
  let child: Folder | undefined
  for (let path = folder; ; path = parentOf(path) || '/') {
    const found = await folderAt(session, path)
    if (found) {
      if (!trusted(found.owner, uid)) return true
      if (openToOthers(found) && (!child || (found.mode & 0o1000) === 0 || !trusted(child.owner, uid))) return true
    }
    if (path === '/') return false
    child = found
  }
}

/**
 * root의 손으로: 올릴 폴더의 진짜 자리를 찾고, 그 폴더와 위의 폴더를 남이 바꿀 수 없는지 본다. 진짜 자리를 돌려준다
 */
export async function rootFolder(hands: Hands, folder: string, signal?: AbortSignal): Promise<string> {
  const uid = hands.root!.uid
  // 글은 마지막 이름 위의 폴더들을 본다. 폴더 안의 없는 이름을 넘겨 폴더 자체까지 걷게 한다
  const found = await resolveFolder(hands.run, joinPath(folder, `.infradesk-${randomBytes(12).toString('hex')}`), { uid, signal, timeoutMs: folderReadMaxMs })
  if ('failure' in found) throw new UploadError(found.failure === 'unsafe-folder' ? 'admin-folder' : found.failure === 'gone' ? 'folder-gone' : found.failure === 'no-command' ? 'no-shell' : 'failed')
  const real = parentOf(found.path) || '/'
  // sticky(/tmp)여도 올릴 폴더 자체는 남이 쓰면 안 된다
  if (!(await onlyOurs(hands.session, real, uid))) throw new UploadError('admin-folder')
  return real
}

/**
 * 덮어쓰려는 것 가운데 앱이 덮지 않는 파일의 번호. 글자(isProtected)로도, 서버에서 같은 폴더인지(PLACED)로도 본다
 */
export async function protectedTargets(hands: Hands, targets: { index: number; path: string }[], signal: AbortSignal): Promise<Set<number>> {
  const found = new Set(targets.filter(({ path }) => isProtected(path)).map(({ index }) => index))
  const marks = { start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` }
  for (const part of batches(targets.map(({ path }) => path))) {
    const ran = await hands.run(placeScript(part.paths, part.first, marks, { home: hands.root!.home }), { signal })
    // 살펴보지 못하면 덮지 않는다
    if (!ran.ok || !ran.stdout.includes(`${marks.done}\n`)) throw new UploadError(hands.session.dead ? 'disconnected' : 'no-shell')
    for (const [, index] of ran.stdout.matchAll(/^deny (\d+)$/gm)) found.add(targets[Number(index)]!.index)
  }
  return found
}
