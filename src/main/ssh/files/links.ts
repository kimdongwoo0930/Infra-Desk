// 서버마다 파일 전용 연결 하나. 조회·터미널 연결과 따로다. 처음 필요할 때 맺고, 동시에 여러 요청이 와도 로그인은 한 번.
// 한동안 쓰지 않으면 닫는다. 실패해도 스스로 다시 하지 않는다. 다음 요청이 있어야 다시 맺는다
import type { Server } from '../../../shared/models/server'
import { sameLogin } from '../check/draft'
import type { SftpChannel, VerifiedConnection } from '../connection/client'
import type { Connected } from '../pool/userConnect'
import { FileError } from './list'
import { createSession, type Session } from './session'

export interface FileLinksOptions {
  connect: (server: Server, signal: AbortSignal) => Promise<Connected>
  idleMs: () => number
  openMs: number
  requestMs: number
  /** 요청의 답이 없을 때 연결이 살아 있는지 살피는 시간 */
  probeMs: number
}

interface Link {
  server: Server
  cancel: AbortController
  connection?: VerifiedConnection
  opening?: Promise<Session>
  session?: Session
  /** 지금 이 연결을 쓰는 요청 수 */
  active: number
  idle?: NodeJS.Timeout
}

/** 서버가 SFTP를 주지 않는다고 ssh2가 만드는 글 */
const NO_SFTP = /Unable to start subsystem|establishing SFTP session|SFTP session termination/

export function createFileLinks({ connect, idleMs, openMs, requestMs, probeMs }: FileLinksOptions) {
  const links = new Map<string, Link>()

  function close(link: Link): void {
    if (links.get(link.server.id) === link) links.delete(link.server.id)
    clearTimeout(link.idle)
    link.cancel.abort()
    link.session?.drop()
    link.connection?.close()
  }

  async function channelOn(link: Link, connection: VerifiedConnection): Promise<SftpChannel> {
    let timer: NodeJS.Timeout | undefined
    let stop = (): void => {}
    try {
      return await new Promise<SftpChannel>((resolve, reject) => {
        stop = () => reject(new FileError('failed'))
        timer = setTimeout(stop, openMs)
        link.cancel.signal.addEventListener('abort', stop, { once: true })
        connection.sftp().then(resolve, (error: unknown) => {
          reject(new FileError(error instanceof Error && NO_SFTP.test(error.message) ? 'no-sftp' : 'failed'))
        })
      })
    } finally {
      clearTimeout(timer)
      link.cancel.signal.removeEventListener('abort', stop)
    }
  }

  async function open(link: Link): Promise<Session> {
    const { signal } = link.cancel
    let { connection } = link
    if (!connection) {
      const made = await connect(link.server, signal)
      if (!made.ok || signal.aborted) {
        if (made.ok) made.connection.close()
        throw new FileError('failed')
      }
      connection = link.connection = made.connection
      connection.onClose(() => close(link))
    }
    const channel = await channelOn(link, connection)
    const session = createSession(channel, { timeoutMs: requestMs, stalled: () => link.connection?.probe(probeMs) })
    if (signal.aborted) {
      session.drop()
      throw new FileError('failed')
    }
    return (link.session = session)
  }

  return {
    async use<T>(server: Server, work: (session: Session) => Promise<T>): Promise<T> {
      let link = links.get(server.id)
      if (link && !sameLogin(link.server, server)) {
        close(link)
        link = undefined
      }
      if (!link) links.set(server.id, (link = { server, cancel: new AbortController(), active: 0 }))
      link.active++
      clearTimeout(link.idle)
      try {
        // 망가진 채널은 버리고 같은 연결에 새로 연다
        if (link.session?.dead) link.session = link.opening = undefined
        let session: Session
        try {
          session = await (link.opening ??= open(link))
        } catch (error) {
          // 채널을 열지 못한 연결은 남기지 않는다
          close(link)
          throw error
        }
        return await work(session)
      } finally {
        const mine = link
        if (--mine.active === 0 && links.get(server.id) === mine) mine.idle = setTimeout(() => close(mine), idleMs())
      }
    },
    /** 지워졌거나 로그인에 쓰는 것이 바뀐 서버의 연결은 닫는다 */
    serversChanged(current: (serverId: string) => Server | undefined): void {
      for (const link of [...links.values()]) {
        const now = current(link.server.id)
        if (!now || !sameLogin(link.server, now)) close(link)
      }
    },
    probe(): void {
      for (const link of links.values()) link.connection?.probe(probeMs)
    },
    closeAll(): void {
      for (const link of [...links.values()]) close(link)
    },
    count: (): number => links.size
  }
}
