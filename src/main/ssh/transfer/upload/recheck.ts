// 이어 올리기 전의 확인: 지난번의 임시 파일과 덮다 만 대상
import { headHash } from '../../../localFiles/hash'
import { openSource, type SourceFile } from '../../../localFiles/source'
import type { Recorder } from '../../../log/record'
import { boundTo } from '../../files/bound'
import { attrsOf, whole } from '../../files/list'
import { removeTemp } from '../../files/save'
import { SFTP_STATUS, type Session } from '../../files/session'
import { S_IFDIR, S_IFREG } from '../download/scan'
import type { FileContext } from '../queue'
import type { Partial as Kept } from '../resume/ledger'
import { remoteHash } from '../resume/remoteHash'
import { AskError } from '../resume/signals'
import { verify } from '../resume/verify'
import { UploadError } from './file'
import { parentOf, stampAt, statusOf, typeOf } from './remote'
import type { LocalNode } from './scan'
import type { Temps } from './temps'

export function createRecheck({ log, resumeMin, resumeTail, temps }: { log: Recorder; resumeMin: number; resumeTail: number; temps: Temps }) {
  /** 이어 붙일 만큼 옮겼거나 다 옮겼다 */
  const resumable = (partial: Kept): boolean => partial.temp !== '' && partial.mark > 0 && (partial.mark >= resumeMin || partial.mark === partial.size)

  /** session의 손잡이에서 length만큼. 파일이 짧으면 덜 채운다 */
  async function readFully(session: Session, handle: Buffer, buffer: Buffer, length: number, position: number): Promise<number> {
    let got = 0
    while (got < length) {
      const more = await session.read(handle, buffer, got, length - got, position + got).catch((error: unknown) => {
        if (statusOf(error) === SFTP_STATUS.eof) return 0
        throw error
      })
      if (!more) break
      got += more
    }
    return got
  }

  async function localHash(source: LocalNode, length: number, signal: AbortSignal): Promise<string | undefined> {
    const file = await openSource(source.path, { follow: source.follow, within: source.within })
    try {
      return await headHash((buffer, size, position) => file.read(buffer, size, position), length, signal)
    } finally {
      await file.close()
    }
  }

  /** 덮다 만 그대로인지: 대상의 내용이 임시 파일의 앞부분(대상의 크기만큼)과 같다. 견줄 수 없으면 아니다 */
  async function halfWritten({ connection, server, signal, checking }: FileContext, partial: Kept, target: string, size: number): Promise<boolean> {
    if (size === 0) return true
    if (size > partial.size) return false
    checking(true)
    try {
      const [theirs, ours] = await Promise.all([target, partial.temp].map((path) => remoteHash({ connection, server, log, signal }, path, size)))
      return theirs !== undefined && theirs === ours
    } finally {
      checking(false)
    }
  }

  /**
   * 지난번의 임시 파일을 확인한다. 이어 올리면 확인한 손잡이를 돌려주고, 처음부터면 지우고 undefined,
   * 물어야 하면 던진다
   */
  async function again(context: FileContext, source: LocalNode, partial: Kept, guarded: boolean): Promise<{ handle: Buffer; local: SourceFile } | undefined> {
    const { server, session, connection, signal, checking } = context
    let handle: Buffer | undefined
    let local: SourceFile | undefined
    let used = false
    try {
      // 확인도 올리기도 이 손잡이로 한다. 크기와 때는 지금 연 것
      const now = await openSource(source.path, { follow: source.follow, within: source.within })
      local = now
      const verdict = await verify({
        partial,
        source: now,
        min: resumeMin,
        async temp() {
          if (guarded) {
            const folder = await session.lstat(parentOf(partial.temp)).catch(() => undefined)
            if (!folder || typeOf(folder) !== S_IFDIR || (whole(attrsOf(folder)['mode'], 0xffff) & 0o077) !== 0) return false
          }
          const named = await stampAt(session, partial.temp)
          if (named?.type !== S_IFREG) return false
          const opened = await session.openWritable(partial.temp).catch(() => undefined)
          if (!Buffer.isBuffer(opened)) return false
          handle = opened
          const attrs = attrsOf(await session.fstat(opened))
          const mode = whole(attrs['mode'], 0xffff)
          // 다 올리고 권한을 되돌린 뒤에 끊겼을 수 있다
          const restored = partial.mark === partial.size && partial.mode !== undefined && (mode & 0o777) === partial.mode
          if ((mode & 0o170000) !== S_IFREG || (!restored && (mode & 0o022) !== 0)) return false
          if ((partial.uid !== undefined && attrs['uid'] !== partial.uid) || whole(attrs['size'], Number.MAX_SAFE_INTEGER) < partial.mark) return false
          checking(true)
          const length = Math.min(resumeTail, partial.mark)
          const [theirs, mine] = [Buffer.alloc(length), Buffer.alloc(length)]
          for (let at = 0; at < length; ) {
            const got = await now.read(mine.subarray(at), length - at, partial.mark - length + at)
            if (!got) return false
            at += got
          }
          return (await readFully(session, opened, theirs, length, partial.mark - length)) === length && mine.equals(theirs)
        },
        async prefix() {
          const [theirs, mine] = await Promise.all([remoteHash({ connection, server, log, signal }, partial.temp, partial.mark), headHash((buffer, size, position) => now.read(buffer, size, position), partial.mark, signal)])
          return theirs !== undefined && theirs === mine
        }
      })
      if (signal.aborted) throw new UploadError('cancelled')
      if (verdict.do === 'resume') {
        used = true
        return { handle: handle!, local: now }
      }
      // 확인하다 끊긴 것은 다음에 다시 본다
      await session.stat(parentOf(partial.temp) || '/').catch((error: unknown) => {
        if (session.dead) throw new UploadError('disconnected')
        if (statusOf(error) === undefined) throw error
      })
      if (partial.temp && !(await removeTemp(session, partial.temp))) temps.remember(server.id, partial.temp, boundTo(server))
      context.keep(undefined)
      context.progress(0)
      if (verdict.do === 'ask') throw new AskError(verdict.ask)
      return undefined
    } finally {
      checking(false)
      if (!used) {
        if (handle) await session.closeHandle(handle).catch(() => {})
        await local?.close()
      }
    }
  }

  return { resumable, again, halfWritten, localHash }
}

export type Recheck = ReturnType<typeof createRecheck>
