// SFTP 채널 하나. 요청마다 시간 제한을 두고, 채널이 망가지면 기다리던 요청을 모두 실패로 끝낸다.
// 망가진 채널은 다시 쓰지 않는다(dead). 채널만 닫으면 서버가 계속 보내는 것이 ssh2에 쌓여서,
// broken을 받는 쪽(links.ts)이 연결까지 끊는다
import type { SftpCallback, SftpChannel } from '../connection/client'

/** status는 서버가 답한 SFTP 상태 번호. 없으면 답을 받지 못한 것 */
export class SftpError extends Error {
  readonly status?: number
  constructor(status?: number) {
    super('sftp')
    this.status = status
  }
}

/** SFTP 상태 번호 */
export const SFTP_STATUS = { eof: 1, noSuchFile: 2, permissionDenied: 3, failure: 4 } as const

/** 요청 하나가 아니라 읽기 전체의 시간이 다 됐다. 채널은 멀쩡하다 */
export class SftpOverdue extends SftpError {}

export type Session = ReturnType<typeof createSession>

export function createSession(channel: SftpChannel, { timeoutMs, broken }: { timeoutMs: number; /** 채널이 망가졌거나 답이 끊겼다. drop()으로 닫은 것은 아니다 */ broken?: (how: 'closed' | 'silent' | 'garbled') => void }) {
  let dead = false
  /** 이 채널에서 마지막으로 답이 온 때 */
  let answeredAt = 0
  const pending = new Set<() => void>()

  function drop(): void {
    if (dead) return
    dead = true
    for (const fail of [...pending]) fail()
    try {
      channel.end()
    } catch {
      // 이미 닫힌 채널
    }
  }
  function broke(how: 'closed' | 'silent' | 'garbled'): void {
    if (dead) return
    // drop이 끝낸 요청의 실패는 broken 다음에 돈다. 그래서 받는 쪽이 끊긴 까닭을 먼저 적을 수 있다
    drop()
    broken?.(how)
  }
  // 'error'를 듣는 곳이 없으면 main이 죽는다
  channel.on('error', () => broke('garbled'))
  channel.on('end', () => broke('closed'))
  channel.on('close', () => broke('closed'))

  /**
   * 답을 기다리는 timeoutMs는 보낸 때가 아니라 채널에서 마지막으로 답이 온 때부터 잰다.
   * 조각 여럿을 한꺼번에 청하면 느린 회선에서는 뒤의 것이 늦게 오는 것이 정상이다.
   * until은 읽기 전체의 마감(performance.now() 기준). 넘으면 이 요청만 그만둔다
   */
  function request<T>(send: (done: SftpCallback<T>) => void, until = Infinity): Promise<T> {
    return new Promise((resolve, reject) => {
      if (dead) return reject(new SftpError())
      const sentAt = performance.now()
      let timer: NodeJS.Timeout
      const fail = (error: SftpError = new SftpError()): void => {
        pending.delete(giveUp)
        clearTimeout(timer)
        reject(error)
      }
      const giveUp = (): void => fail()
      const wait = (): void => {
        const now = performance.now()
        if (now >= until) return fail(new SftpOverdue())
        const left = Math.max(sentAt, answeredAt) + timeoutMs - now
        if (left <= 0) return broke('silent')
        timer = setTimeout(wait, Math.ceil(Math.min(left, until - now)))
      }
      pending.add(giveUp)
      wait()
      if (!pending.has(giveUp)) return
      try {
        send((error, value) => {
          // 시간이 지난 뒤에 온 답은 버린다
          if (!pending.has(giveUp)) return
          // ssh2가 채널을 버리며 주는 실패에는 상태 번호가 없다. 서버의 답으로 치지 않는다
          if (!error || typeof error.code === 'number') answeredAt = performance.now()
          if (error) return fail(new SftpError(typeof error.code === 'number' ? error.code : undefined))
          pending.delete(giveUp)
          clearTimeout(timer)
          resolve(value as T)
        })
      } catch {
        fail()
      }
    })
  }

  return {
    get dead(): boolean {
      return dead
    },
    drop,
    realpath: (path: string) => request<unknown>((done) => channel.realpath(path, done)),
    stat: (path: string) => request<unknown>((done) => channel.stat(path, done)),
    opendir: (path: string) => request<unknown>((done) => channel.opendir(path, done)),
    /** full: ssh2의 . .. 거르기는 목록이 아닌 답이 오면 던진다. 거르기는 우리가 한다 */
    readdir: (handle: Buffer, until?: number) => request<unknown>((done) => channel.readdir(handle, { full: true }, done), until),
    openRead: (path: string) => request<unknown>((done) => channel.open(path, 'r', done)),
    fstat: (handle: Buffer) => request<unknown>((done) => channel.fstat(handle, done)),
    /** buffer의 at부터 length만큼 청한다. 돌려주는 것은 받은 byte 수. 0이면 파일 끝 */
    read: (handle: Buffer, buffer: Buffer, at: number, length: number, position: number, until?: number) =>
      request<number>((done) => channel.read(handle, buffer, at, length, position, done), until),
    closeHandle: (handle: Buffer) => request<void>((done) => channel.close(handle, done)),
    /** 쓸 수 있는지만 본다. 내용은 바뀌지 않는다 */
    openWritable: (path: string) => request<unknown>((done) => channel.open(path, 'r+', done)),
    /** 이미 있으면 실패. 만들 때부터 나만 읽는다 */
    createTemp: (path: string) => request<unknown>((done) => channel.open(path, 'wx', { mode: 0o600 }, done)),
    write: (handle: Buffer, buffer: Buffer, at: number, length: number, position: number, until?: number) =>
      request<void>((done) => channel.write(handle, buffer, at, length, position, done), until),
    fchmod: (handle: Buffer, mode: number) => request<void>((done) => channel.fsetstat(handle, { mode }, done)),
    unlink: (path: string) => request<void>((done) => channel.unlink(path, done)),
    lstat: (path: string) => request<unknown>((done) => channel.lstat(path, done)),
    mkdir: (path: string) => request<void>((done) => channel.mkdir(path, done)),
    rmdir: (path: string) => request<void>((done) => channel.rmdir(path, done)),
    /** 이미 있으면 실패. 만들 때의 권한은 서버의 umask가 깎는다 */
    createWith: (path: string, mode: number) => request<unknown>((done) => channel.open(path, 'wx', { mode }, done)),
    mkdirWith: (path: string, mode: number) => request<void>((done) => channel.mkdir(path, { mode }, done)),
    /** 초 단위 */
    ftimes: (handle: Buffer, atime: number, mtime: number) => request<void>((done) => channel.futimes(handle, atime, mtime, done)),
    /** 서버에 확장이 없으면 실패 */
    statvfs: (path: string) => request<unknown>((done) => channel.ext_openssh_statvfs(path, done)),
    /** 빈 새 파일. 이미 있으면 실패 */
    createNew: (path: string) => request<unknown>((done) => channel.open(path, 'wx', done)),
    rename: (from: string, to: string) => request<void>((done) => channel.rename(from, to, done)),
    posixRename: (from: string, to: string) => request<void>((done) => channel.ext_openssh_rename(from, to, done))
  }
}
