// 폴더 하나 읽기. 서버가 준 것은 믿지 않는다: 이름과 숫자를 확인하고, 항목 수와 시간에 상한을 둔다
import type { FileEntry, FileList } from '../../../shared/models/files'
import { joinPath, normalizePath } from '../../../shared/rules/path'
import { serverPathMaxBytes } from '../../../shared/config/limits'
import { fileNameMaxBytes, folderMaxEntries, folderReadMaxMs, linkLookupMax, linkLookupParallel } from '../../config/serverFiles'
import { SFTP_STATUS, SftpError, SftpOverdue, type Session } from './session'

export type FileFailure = 'permission' | 'not-found' | 'not-dir' | 'not-file' | 'not-text' | 'not-utf8' | 'too-slow' | 'disconnected' | 'cancelled' | 'no-sftp' | 'noisy' | 'failed'
  /** 관리자 권한으로 열 수 있다(비밀번호가 필요하다) */
  | 'need-admin'
  /** 맥이 보호하는 내 폴더 */
  | 'mac-protected'
  /** 관리자 권한으로도 거절됐다 */
  | 'admin-denied'
  /** 이 서버에는 관리자 통로로 쓸 sftp-server가 없다 */
  | 'no-admin'
  /** 앱에서 쓸 수 없는 sudo(다른 것을 묻거나 답이 없다) */
  | 'sudo-unusable'
  | 'wrong-password'

export class FileError extends Error {
  readonly kind: FileFailure
  constructor(kind: FileFailure) {
    super(kind)
    this.kind = kind
  }
}

export interface ListLimits {
  entries: number
  ms: number
  links: number
}
const LIMITS: ListLimits = { entries: folderMaxEntries, ms: folderReadMaxMs, links: linkLookupMax }

const S_IFMT = 0o170000
const S_IFDIR = 0o040000
const S_IFLNK = 0o120000
const S_IFREG = 0o100000

/** 종류 비트가 없으면(서버가 주지 않음) 파일로 친다. 열 때 다시 본다 */
const kindOf = (type: number): 'dir' | 'file' | 'other' => (type === S_IFDIR ? 'dir' : type === S_IFREG || type === 0 ? 'file' : 'other')

export const whole = (value: unknown, max: number): number => (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max ? (value as number) : 0)

export const attrsOf = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})

/** 다른 경로를 가리킬 수 있는 이름은 버린다 */
const usable = (name: unknown): name is string =>
  typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\0') && Buffer.byteLength(name) <= fileNameMaxBytes

function entryOf(folder: string, name: string, raw: unknown): FileEntry {
  const attrs = attrsOf(raw)
  const mode = whole(attrs['mode'], 0xffff)
  const type = mode & S_IFMT
  return {
    name,
    path: joinPath(folder, name),
    kind: type === S_IFLNK ? 'link' : kindOf(type),
    size: whole(attrs['size'], Number.MAX_SAFE_INTEGER),
    modifiedAt: whole(attrs['mtime'], 0xffffffff) * 1000,
    mode,
    uid: whole(attrs['uid'], 0xffffffff),
    gid: whole(attrs['gid'], 0xffffffff),
    // ssh2는 UTF-8이 아닌 바이트를 U+FFFD로 바꿔 준다. 그 이름을 되돌려 보내면 다른 이름이 된다
    ...(name.includes('\uFFFD') && { unopenable: true as const })
  }
}

/** 로그인 폴더 */
export async function loginFolder(session: Session): Promise<string> {
  const path = await session.realpath('.').catch(() => {
    throw new FileError('failed')
  })
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0') || Buffer.byteLength(path) > serverPathMaxBytes) throw new FileError('failed')
  return normalizePath(path)
}

/** 열지 못한 까닭. OpenSSH는 폴더가 아닌 것도 "없음"으로 답해서 한 번 더 묻는다 */
async function why(session: Session, path: string, error: unknown): Promise<FileError> {
  const status = error instanceof SftpError ? error.status : undefined
  if (status === SFTP_STATUS.permissionDenied) return new FileError('permission')
  if (status !== SFTP_STATUS.noSuchFile && status !== SFTP_STATUS.failure) return new FileError('failed')
  const mode = await session.stat(path).then(
    (attrs) => whole(attrsOf(attrs)['mode'], 0xffff),
    () => undefined
  )
  if (mode && (mode & S_IFMT) !== S_IFDIR) return new FileError('not-dir')
  return new FileError(status === SFTP_STATUS.noSuchFile ? 'not-found' : 'failed')
}

export async function listFolder(session: Session, path: string, limits: ListLimits = LIMITS): Promise<FileList> {
  const until = performance.now() + limits.ms
  let handle: unknown
  try {
    handle = await session.opendir(path)
  } catch (error) {
    throw await why(session, path, error)
  }
  if (!Buffer.isBuffer(handle)) throw new FileError('failed')

  const found = new Map<string, FileEntry>()
  let truncated = false
  try {
    // 버리는 이름이나 빈 묶음만 끝없이 주는 서버도 있어서, 받은 수와 물은 수에도 상한을 둔다
    let received = 0
    reading: for (let asked = 0; ; asked++) {
      if (asked > limits.entries + 100 || received > limits.entries * 2 + 100 || performance.now() > until) {
        truncated = true
        break
      }
      let batch: unknown
      try {
        batch = await session.readdir(handle, until)
      } catch (error) {
        if (error instanceof SftpError && error.status === SFTP_STATUS.eof) break
        // 폴더 하나에 쓰는 시간이 다 됐다. 읽은 데까지만
        if (error instanceof SftpOverdue) {
          truncated = true
          break
        }
        throw new FileError(error instanceof SftpError && error.status === SFTP_STATUS.permissionDenied ? 'permission' : 'failed')
      }
      if (!Array.isArray(batch)) throw new FileError('failed')
      for (const item of batch) {
        received++
        const { filename, attrs } = attrsOf(item)
        if (!usable(filename) || found.has(filename)) continue
        if (found.size >= limits.entries) {
          truncated = true
          break reading
        }
        found.set(filename, entryOf(path, filename, attrs))
      }
    }
  } finally {
    await session.closeHandle(handle).catch(() => {})
  }

  const entries = [...found.values()]
  await lookUpLinks(session, entries.filter((e) => e.kind === 'link' && !e.unopenable).slice(0, limits.links), until)
  return { path, entries, truncated }
}

/** 링크가 가리키는 것이 폴더인지 본다. 폴더면 펼칠 수 있다 */
async function lookUpLinks(session: Session, links: FileEntry[], until: number): Promise<void> {
  const queue = links.values()
  const worker = async (): Promise<void> => {
    for (const entry of queue) {
      if (session.dead || performance.now() > until) return
      try {
        const mode = whole(attrsOf(await session.stat(entry.path))['mode'], 0xffff)
        entry.linkTo = kindOf(mode & S_IFMT)
      } catch (error) {
        const status = error instanceof SftpError ? error.status : undefined
        // 없는 곳이거나 자기를 가리키며 도는 것
        if (status === SFTP_STATUS.noSuchFile || status === SFTP_STATUS.failure) entry.linkTo = 'broken'
      }
    }
  }
  await Promise.all(Array.from({ length: linkLookupParallel }, worker))
}
