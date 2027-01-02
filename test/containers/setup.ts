// 진짜 sshd(127.0.0.1)와 가짜 docker·sudo·id로 reader 하나를 만든다. 이 컴퓨터의 docker와 sudo는 부르지 않는다:
// docker를 찾는 곳은 임시 폴더뿐이고 sudo는 가짜의 절대 경로다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import ssh2 from 'ssh2'
import { createContainerReader, type ContainerReaderOptions } from '../../src/main/containers/reader'
import { createRest } from '../../src/main/containers/rest'
import { failuresOnly } from '../../src/main/log/failuresOnly'
import type { CommandEntry } from '../../src/main/log/record'
import { createAdmin, type AdminOptions } from '../../src/main/ssh/admin/admin'
import { openVerified } from '../../src/main/ssh/connection/client'
import type { Server } from '../../src/shared/models/server'
import { fakeCommand } from '../helpers/fake-command'
import { fakeDocker } from '../helpers/fake-docker'
import { fakeSudo, type SudoMode } from '../helpers/fake-sudo'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'
import { ID } from './samples'

export const skip = skipSshd || process.platform === 'win32'

type Options = { mode?: SudoMode; admin?: Partial<AdminOptions>; limitSec?: number; timeout?: string; sudoDelay?: number; plain?: boolean; now?: () => number; recording?: boolean; /** 접속한 계정의 HOME */ home?: string } & Partial<Omit<ContainerReaderOptions, 'admin'>>

export async function setup(t: TestContext, { mode = 'password', admin: adminOptions, limitSec, timeout, sudoDelay, plain, now, recording, home, ...more }: Options = {}) {
  const docker = fakeDocker()
  // 끊고 이어 붙지 않은 시험이 띄운 일이 남으면, 같은 이름을 쓰는 다음 시험이 "재배포하는 중"으로 막힌다
  t.after(async () => {
    // 아직 up을 부르기 전일 수 있어 폴더가 아니라 따로 띄운 프로세스를 본다
    const running = (): boolean => execFileSync('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).split('\n').some((row) => row.includes(' idr /tmp/infradesk-') && row.includes(docker.top))
    const end = Date.now() + 15_000
    while (!skip && running() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 100))
  })
  const server = await practiceSshd(t, { ...(home && { home }) })
  const dial = async () => {
    const socket = connect(server.port, '127.0.0.1')
    await new Promise((resolve) => socket.once('connect', resolve))
    const opened = await openVerified({ socket, username: userInfo().username, algorithms: ['ssh-ed25519'], hostVerifier: () => true, signal: AbortSignal.timeout(5000) })
    assert.ok(opened.ok)
    t.after(() => opened.connection.close())
    const key = ssh2.utils.parseKey(server.key.private) as ssh2.ParsedKey
    assert.ok((await opened.connection.login({ want: 'publickey', provide: async () => ({ type: 'publickey', key }), signal: AbortSignal.timeout(5000) })).ok)
    return opened.connection
  }
  const connection = await dial()

  const sudo = fakeSudo(mode)
  // 가짜 sudo 뒤에서는 가짜 id가 0이라고 답한다. 가짜 sudo는 권한을 올리지 않는다. pid는 exec를 지나도 같아서 root의 글의 것이다
  const pids = join(docker.top, 'pids')
  const raised = fakeCommand(join(docker.top, 'raised-sudo'), `case " $* " in *" -S "*) echo $$ >> '${pids}'${sudoDelay ? `; sleep ${sudoDelay}` : ''} ;; esac\n${plain ? '' : 'IDR_FAKE_ROOT=1; export IDR_FAKE_ROOT\n'}exec '${sudo.path}' "$@"\n`)
  const logged: CommandEntry[] = []
  const log = { record: (entry: CommandEntry) => void logged.push(entry) }
  const admin = createAdmin({ sudo: raised, log, waitMs: 5000, ...adminOptions })
  t.after(() => admin.forgetAll())
  const saved = { id: 'a', name: 'practice', host: '127.0.0.1', port: server.port, user: userInfo().username } as Server
  const reading = (over: typeof connection) => {
    const made = createContainerReader({ server: saved, connection: over, places: { ...docker.places, ...(limitSec && { limitSec }), ...(timeout && { timeout }) }, admin, log: failuresOnly(log), ...(recording && { record: log }), ...(now && { rest: createRest(now) }), ...more })
    t.after(() => made.close())
    return made
  }
  const reader = reading(connection)
  /** 끊긴 뒤에 다시 붙은 것 */
  const reconnect = async () => reading(await dial())
  /** root의 글을 띄운 횟수만큼의 pid */
  const launched = (): number[] => (existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : [])
  return { docker, sudo, reader, logged, admin, server: saved, connection, launched, reconnect }
}

/** 이 가짜 docker의 up이 쓴 폴더 중 남은 것. /tmp를 통째로 세면 나란히 도는 시험의 것이 섞인다 */
export function upsLeft(docker: ReturnType<typeof fakeDocker>): string[] {
  const parents = join(docker.top, 'box/up-parent')
  return [...new Set((existsSync(parents) ? readFileSync(parents, 'utf8') : '').match(/infradesk-compose\.[A-Za-z0-9]+/g))].filter((name) => existsSync(join('/tmp', name)))
}

export const listed = (docker: ReturnType<typeof fakeDocker>, ...lines: string[]): void => {
  docker.put('ids', lines.map((_, n) => `${ID(n + 1)}\n`).join(''))
  docker.put('inspect', lines.map((one) => `${one}\n`).join(''))
}

/** pid와 그 아래의 모든 프로세스 */
export function family(pid: number): number[] {
  const all = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number) as [number, number])
  const found = [pid]
  for (const parent of found) for (const [child, of] of all) if (of === parent) found.push(child)
  return found
}

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
