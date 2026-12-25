// 지문 확인 테스트가 같이 쓰는 것: 임시 키, 임시 홈, 127.0.0.1의 ssh2 연습용 서버
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { AddressInfo, Socket } from 'node:net'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import ssh2 from 'ssh2'
import { checkSteps, type CheckStepOptions } from '../../src/main/ssh/check/steps'
import type { Steps } from '../../src/main/ssh/check/runner'
import { tempDir } from './temp'

export interface KeyFile {
  path: string
  private: Buffer
  /** "종류 base64" */
  line: string
  blob: Buffer
  fingerprint: string
}

export function makeKey(type = 'ed25519', bits?: number): KeyFile {
  const path = join(tempDir(), 'key')
  execFileSync('ssh-keygen', ['-q', '-t', type, ...(bits ? ['-b', String(bits)] : []), '-N', '', '-C', 'practice', '-f', path])
  const line = readFileSync(`${path}.pub`, 'utf8').trim().split(' ').slice(0, 2).join(' ')
  const fingerprint = execFileSync('ssh-keygen', ['-lf', `${path}.pub`], { encoding: 'utf8' }).split(' ')[1]!
  return { path, private: readFileSync(path), line, blob: Buffer.from(line.split(' ')[1]!, 'base64'), fingerprint }
}

/** .ssh/known_hosts를 가진 임시 홈. 내용이 없으면 파일도 없다 */
export function makeHome(knownHosts?: string): string {
  const home = tempDir()
  if (knownHosts !== undefined) {
    mkdirSync(join(home, '.ssh'))
    writeFileSync(join(home, '.ssh', 'known_hosts'), knownHosts)
  }
  return home
}

/** 연결 수와 로그인 요청을 세는 SSH 서버 */
export async function sshServer(t: TestContext, keys: KeyFile[], options: { port?: number; hostKeyAlgorithms?: string[]; debug?: (line: string) => void } = {}) {
  const sockets = new Set<Socket>()
  const seen = { connections: 0, logins: [] as string[] }
  const clients: ssh2.Connection[] = []
  const server = new ssh2.Server(
    {
      hostKeys: keys.map((k) => k.private),
      ...(options.debug && { debug: options.debug }),
      ...(options.hostKeyAlgorithms && { algorithms: { serverHostKey: options.hostKeyAlgorithms as never } })
    },
    (client) => {
      clients.push(client)
      client.on('error', () => {}).on('authentication', (context) => {
        seen.logins.push(`${context.username} ${context.method}`)
        context.reject()
      })
    }
  )
  // ssh2의 Server가 감싼 net.Server에서 소켓을 센다
  const net = (server as unknown as { _srv: import('node:net').Server })._srv
  net.on('connection', (socket) => {
    seen.connections++
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve))
  const stop = (): Promise<void> => {
    for (const socket of sockets) socket.destroy()
    return new Promise((resolve) => (net.listening ? void net.close(() => resolve()) : resolve()))
  }
  t.after(stop)
  return { port: (net.address() as AddressInfo).port, seen, sockets, clients, stop }
}

/** 로그인 정보가 하나도 없는 설정. 사용자의 agent와 키를 쓰지 않는다 */
export const NO_LOGIN: Pick<CheckStepOptions, 'secrets' | 'key' | 'agentSocket' | 'log'> = {
  log: { record: () => {} },
  secrets: { password: async () => undefined, passphrase: async () => undefined },
  key: () => undefined,
  agentSocket: () => undefined
}

/** 로그인 앞의 단계만 */
export function beforeLogin(home: () => string): Steps {
  const { auth: _auth, ...steps } = checkSteps({ os: 'mac', home, ...NO_LOGIN })
  return steps
}
