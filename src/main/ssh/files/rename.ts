import { SFTP_STATUS, SftpError, type Session } from './session'

const statusOf = (error: unknown): number | undefined => (error instanceof SftpError ? error.status : undefined)

/**
 * 있는 것을 덮지 않고 이름을 붙인다. 맥의 sftp-server는 보통 이름 바꾸기를 하드 링크로 해서, 그것이 없는 디스크(exFAT, FAT)의
 * 파일에는 실패한다. 그때는 그 이름이 비어 있는 것을 본 뒤에 posix-rename으로 붙인다(그 사이에 생긴 것은 덮인다)
 */
export async function renameNew(session: Session, from: string, to: string): Promise<void> {
  try {
    await session.rename(from, to)
  } catch (error) {
    if (statusOf(error) !== SFTP_STATUS.failure) throw error
    const free = await session.lstat(to).then(
      () => false,
      (missing: unknown) => statusOf(missing) === SFTP_STATUS.noSuchFile
    )
    if (!free) throw error
    await session.posixRename(from, to)
  }
}
