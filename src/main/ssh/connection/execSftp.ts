// 명령으로 띄운 sftp-server(sudo로 띄운 것)의 채널 위에 ssh2의 SFTP를 올린다.
// ssh2가 내놓은 방법이 아니라 안쪽 구조(_chanMgr, SFTP 생성자)를 쓴다. 그런 코드는 이 파일에만 두고,
// ssh2 판이 바뀌면 test/files/exec-sftp.test.ts가 깨진다. 판을 올릴 때 client.js의 sftp()와 함께 다시 본다
import { createRequire } from 'node:module'
import type { ClientChannel, Client } from 'ssh2'
import type { SftpChannel } from './client'

type Listener = (...args: unknown[]) => void
interface Mounted {
  on(event: 'ready' | 'error' | 'exit' | 'close', listener: Listener): Mounted
  removeListener(event: 'ready' | 'error' | 'exit' | 'close', listener: Listener): Mounted
  _init(): void
  end(): void
}
interface ChannelInfo {
  type: string
  incoming: { id: number }
  outgoing: object
}
interface ChannelManager {
  get(id: number): unknown
  update(id: number, value: unknown): void
}

const { SFTP } = createRequire(import.meta.url)('ssh2/lib/protocol/SFTP.js') as {
  SFTP: new (client: Client, info: ChannelInfo, config: object) => Mounted
}

/**
 * channel은 이 client가 연 명령 채널이고, 그 뒤로는 SFTP 서버가 읽고 쓴다. 지금까지 온 것은 모두 읽은 뒤에 부른다.
 * 채널의 번호와 창(window)을 그대로 넘겨받아, 오는 것은 새 SFTP로 가고 channel은 더 쓰지 않는다
 */
export function mountSftp(client: Client, channel: ClientChannel): Promise<SftpChannel> {
  return new Promise((resolve, reject) => {
    const manager = (client as unknown as { _chanMgr: ChannelManager })._chanMgr
    const { type, incoming, outgoing } = channel as unknown as ChannelInfo
    if (manager.get(incoming.id) !== channel || channel.readableLength > 0) return reject(new Error('SFTP를 올릴 수 없는 채널이에요'))
    const sftp = new SFTP(client, { type, incoming, outgoing }, {})
    // 처음 오류 뒤에는 듣는 곳이 없어 앱이 죽는다. 떼지 않는 것 하나를 먼저 붙인다
    sftp.on('error', () => {})
    const done = (error?: Error): void => {
      sftp.removeListener('ready', ready).removeListener('error', failed).removeListener('exit', ended).removeListener('close', ended)
      if (error) reject(error)
      else resolve(sftp as unknown as SftpChannel)
    }
    const ready = (): void => done()
    const failed = (error: unknown): void => done(error as Error)
    const ended = (): void => done(new Error('SFTP 서버가 끝났어요'))
    sftp.on('ready', ready).on('error', failed).on('exit', ended).on('close', ended)
    manager.update(incoming.id, sftp)
    sftp._init()
  })
}
