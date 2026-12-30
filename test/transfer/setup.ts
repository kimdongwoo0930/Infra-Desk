// 전송 시험의 차림. 받는 폴더는 늘 임시 폴더다. 사용자의 홈과 ~/Downloads는 쓰지 않는다
import { mkdirSync, realpathSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type ssh2 from 'ssh2'
import { createSignLine } from '../../src/main/ssh/connection/signLine'
import { userConnect } from '../../src/main/ssh/pool/userConnect'
import { createTransfers, type TransfersOptions } from '../../src/main/ssh/transfer/transfers'
import type { NameAnswer, Transfer } from '../../src/shared/models/transfer'
import { boxedSshd } from '../helpers/boxed-sshd'
import { DIR, FILE, ok, sftpServer, STATUS, type ServerSftp } from '../helpers/files'
import { password, setup, until } from '../helpers/pool'
import { slowProxy, type Slow } from '../helpers/slow-proxy'
import { PASSWORD } from '../helpers/ssh-auth'
import { tempDir } from '../helpers/temp'
import { namesUnder } from '../helpers/tree'
import { watch, watchConnect, watchList, watchProxy } from './stuck'

type Options = Partial<Omit<TransfersOptions, 'data' | 'home' | 'log'>>

export async function transfersAt(t: TestContext, port: number, knownHosts: string | undefined, auth: Parameters<typeof setup>[0] extends never ? never : Parameters<ReturnType<typeof setup>['draft']>[2], options: Options, user?: string, settleMs?: number) {
  const base = setup(t, [port], { enabled: false, ...(knownHosts && { knownHosts }) })
  const saved = await base.save(base.draft(port, { ...(user && { user }), ...(auth?.kind === 'password' && { password: PASSWORD }) }, auth))
  const into = realpathSync.native(tempDir())
  await base.data.settings.update({ files: { downloadDir: into } })
  const awake = { held: 0, times: 0 }
  const shown: string[] = []
  const told: Transfer[][] = []
  const logged: string[] = []
  const stepOptions = { log: { record: () => {} }, os: 'mac' as const, home: () => base.home, agentSocket: () => undefined }
  const signLine = createSignLine()
  const connect: TransfersOptions['connect'] = (to, signal) => userConnect({ data: base.data, stepOptions, signLine, hostKeyPassed: base.pool.hostKeyPassed, looked: () => {} }, to, signal)
  watch(() => base.data.settings.get().servers.keepaliveSec)
  /** 같은 데이터로 하나 더. 앱을 다시 켠 것 */
  const reopen = (more: Options = {}) => createTransfers({
    data: base.data,
    log: { record: (entry) => void logged.push(entry.command) },
    home: () => base.home,
    holdAwake: () => {
      awake.held++
      awake.times++
      return () => void awake.held--
    },
    reveal: (path) => void shown.push(path),
    notifyMs: 20,
    ...options,
    ...more,
    // 시험이 connect를 바꿔 끼워도 연결이 닫히는 때를 본다
    connect: watchConnect(more.connect ?? options.connect ?? connect),
    ...((more.quietConnect ?? options.quietConnect) && { quietConnect: watchConnect((more.quietConnect ?? options.quietConnect)!) }),
    changed: (all) => {
      told.push(all)
      ;(more.changed ?? options.changed)?.(all)
    }
  })
  const transfers = reopen()
  watchList(() => transfers.list())
  t.after(() => transfers.closeAll())
  const id = saved.id
  const settled = async (): Promise<Transfer[]> => {
    await until(() => transfers.list().every(({ state }) => state !== 'waiting' && state !== 'running'), '전송이 끝남', settleMs)
    return transfers.list()
  }
  const get = async (paths: string[], answers: NameAnswer[] = []): Promise<Transfer[]> => {
    const look = ok(await transfers.look(id, paths))
    ok(await transfers.start(id, look.ticket, answers))
    return settled()
  }
  /** 받는 폴더의 모든 것(상대 경로). 남은 임시 파일을 본다 */
  const files = (): string[] => namesUnder(into).map((name) => name.replaceAll('\\', '/')).sort()
  return { ...base, id, connect, transfers, reopen, into, awake, shown, told, logged, settled, get, files }
}

/** 진짜 sshd. 서버는 상자 밖에 쓰지 못한다 */
export async function boxed(t: TestContext, options: Options = {}, { bin, restricted, slow, maxSessions }: { bin?: boolean; restricted?: boolean; slow?: Slow; maxSessions?: number } = {}) {
  const server = await boxedSshd(t, { bin, restricted, maxSessions })
  const proxy = slow && (await slowProxy(t, server.port, slow))
  const port = proxy?.port ?? server.port
  const made = await transfersAt(t, port, `[127.0.0.1]:${port} ${server.host.line}\n`, { kind: 'key-path', path: server.key.path }, options, userInfo().username,
    // 일부러 느리게 한 서버는 크기 ÷ 속도만으로도 몇 초라, 바쁜 컴퓨터에서 5초를 넘는다. 끝나면 바로 지나간다
    slow && 30_000)
  watchProxy(proxy)
  const source = join(server.box, 'source')
  mkdirSync(source)
  return { ...made, server, proxy, source, at: (...names: string[]) => join(source, ...names), local: (...names: string[]) => join(made.into, ...names) }
}

export interface Fake {
  /** 이름 → 크기라고 말하는 값과 실제 내용. 폴더는 '/'로 끝난다 */
  files: Record<string, { size?: number; data?: Buffer }>
  /** 폴더의 목록에 그대로 더할 이름 */
  extra?: string[]
  /** READ에 답하는 법을 바꾼다. true를 돌려주면 여기서 끝 */
  read?: (sftp: ServerSftp, request: number, offset: number, length: number, connection: ssh2.Connection, path: string) => boolean
  /** 목록이 끝나지 않는다 */
  endless?: boolean
  maxSessions?: number
  /** 파일을 열 때와 닫을 때. 동시에 받는 수를 센다 */
  opened?: (now: number, path: string) => void
}

/** 꾸민 서버. /srv 아래에 files가 있다 */
export async function hostile(t: TestContext, fake: Fake, options: Options = {}) {
  const isDir = (path: string): boolean => path === '/srv' || fake.files[`${path}/`] !== undefined
  const attrsAt = (path: string) => {
    const file = fake.files[path]
    const mode = isDir(path) ? DIR : FILE
    return { mode, uid: 1000, gid: 1000, size: file?.size ?? file?.data?.length ?? 0, atime: 0, mtime: 1_700_000_000 }
  }
  let reading = 0
  const server = await sftpServer(t, {
    maxSessions: fake.maxSessions,
    sftp: (sftp, connection) => {
      const handles = new Map<string, string>()
      const files = new Set<string>()
      const listed = new Set<string>()
      let next = 0
      let batch = 0
      const open = (id: number, path: string): void => {
        const handle = Buffer.from(`h${next++}`)
        handles.set(String(handle), path)
        sftp.handle(id, handle)
      }
      const stat = (id: number, path: string): void => (isDir(path) || fake.files[path] ? sftp.attrs(id, attrsAt(path)) : void sftp.status(id, STATUS.NO_SUCH_FILE))
      sftp.on('REALPATH', (id) => sftp.name(id, [{ filename: '/srv', longname: '', attrs: attrsAt('/srv') }]))
      sftp.on('LSTAT', stat)
      sftp.on('STAT', stat)
      sftp.on('OPENDIR', open)
      sftp.on('OPEN', (id, path) => {
        fake.opened?.(++reading, path)
        files.add(`h${next}`)
        open(id, path)
      })
      sftp.on('CLOSE', (id, handle) => {
        if (files.delete(String(handle))) reading--
        sftp.status(id, STATUS.OK)
      })
      sftp.on('FSTAT', (id, handle) => stat(id, handles.get(String(handle))!))
      sftp.on('READDIR', (id, handle) => {
        const folder = handles.get(String(handle))!
        if (fake.endless) {
          const n = batch++
          return void sftp.name(id, Array.from({ length: 50 }, (_, i) => ({ filename: `e${n}-${i}`, longname: '', attrs: attrsAt('/none') })))
        }
        if (listed.has(String(handle))) return void sftp.status(id, STATUS.EOF)
        listed.add(String(handle))
        const inside = Object.keys(fake.files)
          .map((path) => path.replace(/\/$/, ''))
          .filter((path) => path.slice(0, path.lastIndexOf('/')) === folder)
        const names = [...inside.map((path) => path.slice(folder.length + 1)), ...(folder === '/srv' ? [] : (fake.extra ?? []))]
        if (!names.length) return void sftp.status(id, STATUS.EOF)
        sftp.name(id, names.map((filename) => ({ filename, longname: '', attrs: attrsAt(`${folder}/${filename}`) })))
      })
      sftp.on('READ', (id, handle, offset, length) => {
        if (fake.read?.(sftp, id, offset, length, connection, handles.get(String(handle))!)) return
        const data = fake.files[handles.get(String(handle))!]?.data ?? Buffer.alloc(0)
        if (offset >= data.length) return void sftp.status(id, STATUS.EOF)
        sftp.data(id, data.subarray(offset, offset + length))
      })
    }
  })
  return transfersAt(t, server.port, undefined, password, options)
}
