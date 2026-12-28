// 파일 시험의 도우미: 진짜 저장소와 연결 단계를 쓰는 createServerFiles, 그리고 꾸민 SFTP 서버
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import ssh2 from 'ssh2'
import { createServerFiles, type ServerFilesOptions } from '../../src/main/ssh/files/files'
import { createSignLine } from '../../src/main/ssh/connection/signLine'
import { userConnect } from '../../src/main/ssh/pool/userConnect'
import type { CommandEntry } from '../../src/main/log/record'
import type { Result } from '../../src/shared/models/result'
import type { DraftAuth } from '../../src/shared/models/server'
import type { ServerStatus } from '../../src/shared/models/status'
import { password, server, setup, type SetupOptions } from './pool'
import { PASSWORD, type Policy } from './ssh-auth'

export function ok<T>(result: Result<T>): T {
  assert.ok(result.ok, JSON.stringify(result))
  return result.value
}
export const code = (result: Result<unknown>): string => (result.ok ? 'ok' : result.code)

export type FilesOptions = Partial<Omit<ServerFilesOptions, 'data' | 'connect' | 'log'>> & SetupOptions

/** port의 서버를 저장하고 그 서버의 파일을 읽는 것을 만든다. 조회 연결은 쓰지 않는다 */
export async function filesAt(t: TestContext, port: number, options: FilesOptions = {}, auth: DraftAuth = password, user?: string) {
  const base = setup(t, [port], { ...options, enabled: false })
  const saved = await base.save(base.draft(port, { ...(user && { user }), ...(auth.kind === 'password' && { password: PASSWORD }) }, auth))
  const looked: (ServerStatus | undefined)[] = []
  const stepOptions = { log: { record: () => {} }, os: 'mac' as const, home: () => base.home, agentSocket: () => undefined }
  const signLine = createSignLine()
  const logged: CommandEntry[] = []
  const files = createServerFiles({
    log: { record: (entry) => void logged.push(entry) },
    // 이 컴퓨터의 진짜 sudo가 불리면 안 된다. 관리자 권한을 보는 시험은 가짜의 절대 경로를 넘긴다
    sudo: '/nonexistent/infradesk-test-sudo',
    ...options,
    data: base.data,
    connect: (to, signal) =>
      userConnect({ data: base.data, stepOptions, signLine, hostKeyPassed: base.pool.hostKeyPassed, looked: (_id, failed) => looked.push(failed) }, to, signal)
  })
  t.after(() => files.closeAll())
  return { ...base, files, saved, looked, logged }
}

export type ServerSftp = ssh2.SFTPWrapper

export interface Fake {
  /** 열린 SFTP마다 요청에 답하는 법을 정한다 */
  sftp?: (sftp: ServerSftp, connection: ssh2.Connection) => void
  /** 연결 하나에 동시에 열어 주는 SFTP 수(sshd의 MaxSessions) */
  maxSessions?: number
}

export const STATUS = ssh2.utils.sftp.STATUS_CODE

export const DIR = 0o040755
export const FILE = 0o100644
export const attrs = (mode: number) => ({ mode, uid: 1000, gid: 1000, size: 12, atime: 0, mtime: 1_700_000_000 })
export const item = (filename: string, mode = FILE) => ({ filename, longname: filename, attrs: attrs(mode) })

/** 목록을 batches대로 한 번씩 주고 끝을 알리는 답 */
export const listing =
  (batches: unknown[][]) =>
  (sftp: ServerSftp): void => {
    const sent = new Map<string, number>()
    let handles = 0
    sftp.on('OPENDIR', (id) => sftp.handle(id, Buffer.from(`h${handles++}`)))
    sftp.on('READDIR', (id, handle) => {
      const at = sent.get(String(handle)) ?? 0
      sent.set(String(handle), at + 1)
      const batch = batches[at]
      if (batch) sftp.name(id, batch as never)
      else sftp.status(id, STATUS.EOF)
    })
    sftp.on('CLOSE', (id) => sftp.status(id, STATUS.OK))
    sftp.on('REALPATH', (id) => sftp.name(id, [item('/home/practice', DIR)] as never))
    sftp.on('STAT', (id) => sftp.attrs(id, attrs(DIR)))
  }

/** 꾸민 서버. sftp를 주지 않으면 SFTP를 거절한다 */
export async function sftpServer(t: TestContext, fake: Fake = {}, policy: Policy = {}) {
  const channels: ServerSftp[] = []
  const sessions = new Map<ssh2.Connection, number>()
  const ssh = await server(t, {
    ...policy,
    exec: undefined,
    session: (accept, _reject, connection) => {
      const session = accept()
      const { sftp: answer } = fake
      if (!answer) return
      session.on('sftp', (acceptSftp, rejectSftp) => {
        const open = sessions.get(connection) ?? 0
        if (fake.maxSessions !== undefined && open >= fake.maxSessions) return void rejectSftp()
        sessions.set(connection, open + 1)
        session.on('close', () => sessions.set(connection, sessions.get(connection)! - 1))
        const sftp = acceptSftp()
        channels.push(sftp)
        sftp.on('error', () => {})
        answer(sftp, connection)
      })
    }
  })
  return { ...ssh, channels }
}

/** 프로토콜을 거치지 않고 바이트를 그대로 보낸다 */
export function raw(sftp: ServerSftp, bytes: Buffer): void {
  const inner = sftp as unknown as { _protocol: { channelData(id: number, data: Buffer): void }; outgoing: { id: number } }
  inner._protocol.channelData(inner.outgoing.id, bytes)
}
