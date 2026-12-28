// SFTP 채널 하나. 요청마다 시간 제한을 두고, 채널이 망가지면 기다리던 요청을 모두 실패로 끝낸다.
// 망가진 채널은 다시 쓰지 않는다(dead). 다음 요청 때 새로 연다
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

export type Session = ReturnType<typeof createSession>

export function createSession(channel: SftpChannel, { timeoutMs, stalled }: { timeoutMs: number; /** 답이 없었다 */ stalled?: () => void }) {
  let dead = false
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
  // 'error'를 듣는 곳이 없으면 main이 죽는다
  channel.on('error', drop)
  channel.on('end', drop)
  channel.on('close', drop)

  function request<T>(send: (done: SftpCallback<T>) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      if (dead) return reject(new SftpError())
      const fail = (error: SftpError = new SftpError()): void => {
        pending.delete(giveUp)
        clearTimeout(timer)
        reject(error)
      }
      const giveUp = (): void => fail()
      const timer = setTimeout(() => {
        drop()
        stalled?.()
      }, timeoutMs)
      pending.add(giveUp)
      try {
        send((error, value) => {
          // 시간이 지난 뒤에 온 답은 버린다
          if (!pending.has(giveUp)) return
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
    readdir: (handle: Buffer) => request<unknown>((done) => channel.readdir(handle, { full: true }, done)),
    openRead: (path: string) => request<unknown>((done) => channel.open(path, 'r', done)),
    fstat: (handle: Buffer) => request<unknown>((done) => channel.fstat(handle, done)),
    /** buffer의 at부터 length만큼 청한다. 돌려주는 것은 받은 byte 수. 0이면 파일 끝 */
    read: (handle: Buffer, buffer: Buffer, at: number, length: number, position: number) =>
      request<number>((done) => channel.read(handle, buffer, at, length, position, done)),
    closeHandle: (handle: Buffer) => request<void>((done) => channel.close(handle, done))
  }
}
