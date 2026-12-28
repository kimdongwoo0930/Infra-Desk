// 서버의 폴더에 묻고 만들고 이름을 주는 것
import { randomBytes } from 'node:crypto'
import type { Stamp } from '../../../../shared/rules/changed'
import { numbered } from '../../../../shared/rules/localName'
import { joinPath } from '../../../../shared/rules/path'
import { attrsOf, whole } from '../../files/list'
import { renameNew } from '../../files/rename'
import { isTempPath } from '../../files/save'
import { SFTP_STATUS, SftpError, type Session } from '../../files/session'
import { S_IFDIR } from '../download/scan'
import type { FolderJob } from '../names'
import { stampOf, uploadError, UploadError } from './file'

export const NUMBERS_MAX = 1000

export const tempName = (folder: string): string => joinPath(folder, `.infradesk-${randomBytes(12).toString('hex')}`)
export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
export const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/'))
/** 우리 임시 폴더를 지운다. 비어 있지 않으면(남긴 새 파일) 두고 false */
export async function removeFolder(session: Session, path: string): Promise<boolean> {
  if (!isTempPath(path)) return true
  try {
    await session.rmdir(path)
    return true
  } catch (error) {
    return error instanceof SftpError && error.status === SFTP_STATUS.noSuchFile
  }
}
export const statusOf = (error: unknown): number | undefined => (error instanceof SftpError ? error.status : undefined)
export const typeOf = (attrs: unknown): number => whole(attrsOf(attrs)['mode'], 0xffff) & 0o170000

/** 없으면 undefined */
export async function at(session: Session, path: string): Promise<number | undefined> {
  try {
    return typeOf(await session.lstat(path))
  } catch (error) {
    if (statusOf(error) === SFTP_STATUS.noSuchFile) return undefined
    throw error
  }
}

/** 종류와 크기, 수정한 때. 없으면 undefined */
export async function stampAt(session: Session, path: string): Promise<(Stamp & { type: number }) | undefined> {
  try {
    return stampOf(await session.lstat(path))
  } catch (error) {
    if (statusOf(error) === SFTP_STATUS.noSuchFile) return undefined
    throw error
  }
}

/** 남은 자리(byte). 서버에 확장이 없으면 undefined */
export async function freeOn(session: Session, folder: string): Promise<number | undefined> {
  const space = attrsOf(await session.statvfs(folder).catch(() => undefined))
  const blocks = space['f_bavail']
  const size = space['f_frsize']
  return typeof blocks === 'number' && typeof size === 'number' && size > 0 ? blocks * size : undefined
}

/** merge: 이미 있으면 그때 다시 보고 폴더일 때만 그 안에 넣는다 */
export async function makeFolder(session: Session, parent: string, name: string, mode: 'fail' | 'next' | 'merge', unix: number): Promise<string> {
  for (let n = 0; n < NUMBERS_MAX; n++) {
    const path = joinPath(parent, numbered(name, n, true))
    try {
      await session.mkdirWith(path, unix)
      return path
    } catch (error) {
      const there = statusOf(error) === undefined ? undefined : await at(session, path)
      if (there === undefined) throw uploadError(session, error)
      if (mode === 'merge') {
        if (there !== S_IFDIR) throw new UploadError('unsafe')
        return path
      }
      if (mode === 'fail') break
    }
  }
  throw new UploadError('exists')
}

export function byDepth<N>(folders: FolderJob<N>[]): FolderJob<N>[][] {
  const levels: FolderJob<N>[][] = []
  const depth = new Map<FolderJob<N>, number>()
  // 부모가 앞에 온다
  for (const folder of folders) {
    const at = folder.parent ? depth.get(folder.parent)! + 1 : 0
    depth.set(folder, at)
    ;(levels[at] ??= []).push(folder)
  }
  return levels
}

/** 새 파일의 임시 파일에 이름을 준다. 돌려주는 것은 생긴 이름 */
export async function place(session: Session, temp: string, folder: string, name: string, mode: 'fail' | 'next', trying: (name: string) => void): Promise<string> {
  for (let n = 0; n < NUMBERS_MAX; n++) {
    const final = numbered(name, n, false)
    if (n > 0) trying(final)
    try {
      await renameNew(session, temp, joinPath(folder, final))
      return final
    } catch (error) {
      const there = statusOf(error) === undefined ? undefined : await at(session, joinPath(folder, final))
      if (there === undefined) throw uploadError(session, error)
      if (mode === 'fail') break
    }
  }
  throw new UploadError('exists')
}
