// 로그인 테스트가 같이 쓰는 것: 127.0.0.1의 로그인 연습 서버와 진행기를 돌리는 도우미
import { timingSafeEqual } from 'node:crypto'
import type { AddressInfo, Socket } from 'node:net'
import type { TestContext } from 'node:test'
import ssh2 from 'ssh2'
import { startCheck, type CheckOptions } from '../../src/main/ssh/check/runner'
import { checkSteps, type CheckStepOptions } from '../../src/main/ssh/check/steps'
import type { ConnectionCheck } from '../../src/shared/models/check'
import type { DraftAuth, ServerDraft } from '../../src/shared/models/server'
import { makeHome, NO_LOGIN, type KeyFile } from './ssh-practice'

/** 어디에 섞여도 눈에 띄는 값 */
export const PASSWORD = 'PW-7f3a9-비밀번호-SECRET'
export const PASSPHRASE = 'PP-c41d2-키암호-SECRET'
export const USER = 'practice-user'

export interface Attempt {
  method: string
  password?: string
  /** 서명이 붙은 키 로그인 */
  signed?: boolean
}

export interface Policy {
  /** 실패할 때 알려주는 방식 */
  methods?: string[]
  none?: boolean
  password?: string
  publicKeys?: KeyFile[]
  /** keyboard-interactive에서 물을 것들. 회차마다 한 묶음 */
  prompts?: { prompt: string; echo: boolean }[][]
  /** 맞아도 "더 필요하다" */
  partial?: boolean
  changePassword?: boolean
  /** 첫 로그인 요청을 받으면 (배너를 보내고 늦게 답하는 등). true면 기본 처리를 하지 않는다 */
  onNone?: (context: ssh2.AuthContext, connection: ssh2.Connection) => boolean
  /** none이 아닌 로그인 요청. true면 기본 처리를 하지 않는다 */
  onAuth?: (context: ssh2.AuthContext, connection: ssh2.Connection) => boolean
  /** 키를 내밀면 답하지 않고 이 이유 번호로 끊는다 */
  disconnectOnKey?: number
  /** 키를 받겠다는 답(PK_OK)을 이만큼 한꺼번에 보내고, 서명에도 이만큼까지 PK_OK로 답한다 */
  pkOk?: number
  /** 서버가 내세울 압축 방식 */
  compress?: string[]
  /** 연결마다 */
  onConnection?: (connection: ssh2.Connection) => void
  /** 로그인한 뒤의 명령. 없으면 채널을 받지 않는다 */
  exec?: (command: string, channel: ssh2.ServerChannel) => void
  /** 로그인한 뒤의 세션(pty, shell). reject를 부르면 채널을 받지 않는다 */
  session?: (accept: () => ssh2.Session, reject: () => void, connection: ssh2.Connection) => void
}

export function sendBanner(connection: ssh2.Connection, text: string): void {
  const protocol = (connection as unknown as { _protocol: Record<string, any> })._protocol
  const length = Buffer.byteLength(text)
  const at = protocol['_packetRW'].write.allocStart
  const packet = protocol['_packetRW'].write.alloc(1 + 4 + length + 4)
  packet[at] = 53
  packet.writeUInt32BE(length, at + 1)
  packet.utf8Write(text, at + 5, length)
  packet.writeUInt32BE(0, at + 5 + length)
  protocol['_cipher'].encrypt(protocol['_packetRW'].write.finalize(packet))
}

export async function loginServer(t: TestContext, hostKey: KeyFile, policy: Policy, port = 0) {
  const sockets = new Set<Socket>()
  const attempts: Attempt[] = []
  const users = new Set<string>()
  const server = new ssh2.Server({ hostKeys: [hostKey.private], ...(policy.compress && { algorithms: { compress: policy.compress as never } }) }, (connection) => {
    policy.onConnection?.(connection)
    let round = 0
    const { exec } = policy
    if (exec || policy.session) {
      connection.on('session', (accept, reject) => {
        const open = (): ssh2.Session => {
          const session = accept()
          if (exec) session.on('exec', (acceptExec, _reject, info) => exec(info.command, acceptExec()))
          return session
        }
        if (policy.session) policy.session(open, reject, connection)
        else open()
      })
    }
    connection.on('error', () => {}).on('authentication', (context) => {
      users.add(context.username)
      attempts.push({
        method: context.method,
        ...(context.method === 'password' && { password: context.password }),
        ...(context.method === 'publickey' && context.signature && { signed: true })
      })
      const methods = (policy.methods ?? ['publickey', 'password']) as ssh2.AuthenticationType[]
      const no = (): void => context.reject(methods)
      const yes = (): void => (policy.partial ? context.reject(methods, true) : context.accept())
      if (context.method === 'none') {
        if (policy.onNone?.(context, connection)) return
        return policy.none ? context.accept() : no()
      }
      if (policy.onAuth?.(context, connection)) return
      if (context.method === 'password') {
        if (policy.changePassword) return void context.requestChange('바꾸세요', () => {})
        return context.password === policy.password ? yes() : no()
      }
      if (context.method === 'publickey') {
        if (policy.disconnectOnKey !== undefined) {
          const { _protocol } = connection as unknown as { _protocol: { disconnect(reason: number): void } }
          _protocol.disconnect(policy.disconnectOnKey)
          return void connection.end()
        }
        const known = policy.publicKeys?.find((k) => k.blob.length === context.key.data.length && timingSafeEqual(k.blob, context.key.data))
        if (!known) return no()
        if (!context.signature) {
          const { _protocol, _sock } = connection as unknown as {
            _protocol: { authPKOK(algo: string, key: Buffer): void; _authsQueue: string[] }
            _sock: Socket
          }
          // 한 덩어리로 가야 받는 쪽이 모두 처리한다
          _sock.cork()
          for (let i = 1; i < (policy.pkOk ?? 1); i++) {
            // 서버 쪽 ssh2는 한 번만 보내게 막아 둬서 다시 채운다
            _protocol._authsQueue.unshift('publickey')
            _protocol.authPKOK(context.key.algo, context.key.data)
          }
          context.accept() // 이 키를 받겠다
          return void _sock.uncork()
        }
        // 서명을 보내와도 다시 PK_OK로 답해 또 서명하게 시킨다
        if (attempts.filter((x) => x.signed).length < (policy.pkOk ?? 0)) {
          const { _protocol } = connection as unknown as {
            _protocol: { authPKOK(algo: string, key: Buffer): void; _authsQueue: string[] }
          }
          _protocol._authsQueue.unshift('publickey')
          return _protocol.authPKOK(context.key.algo, context.key.data)
        }
        const key = ssh2.utils.parseKey(known.private) as ssh2.ParsedKey
        return key.verify(context.blob!, context.signature, context.hashAlgo) ? yes() : no()
      }
      if (context.method === 'keyboard-interactive' && policy.prompts) {
        const next = (): void => {
          const prompts = policy.prompts![round]
          if (!prompts) return yes()
          context.prompt(prompts, (answers) => {
            attempts.push({ method: 'answer', password: answers.join('|') })
            round++
            next()
          })
        }
        return next()
      }
      no()
    })
  })
  const net = (server as unknown as { _srv: import('node:net').Server })._srv
  net.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  const stop = (): Promise<void> => {
    for (const socket of sockets) socket.destroy()
    return new Promise((resolve) => (net.listening ? void net.close(() => resolve()) : resolve()))
  }
  t.after(stop)
  return { port: (net.address() as AddressInfo).port, attempts, users, sockets, stop, methods: () => attempts.map((a) => a.method) }
}

export interface BeginOptions extends Partial<CheckStepOptions> {
  timeoutSec?: number
  trusted?: CheckOptions['trusted']
  user?: string
  handOver?: CheckOptions['handOver']
}

/** 서버의 키가 known_hosts에 있는 임시 홈에서 진행기를 돌린다 */
export function begin(port: number, hostKey: KeyFile, auth: DraftAuth, options: BeginOptions = {}) {
  const { timeoutSec = 5, trusted, user = USER, handOver, ...steps } = options
  const home = steps.home?.() ?? makeHome(`[127.0.0.1]:${port} ${hostKey.line}\n`)
  const draft: ServerDraft = { name: 'p', groupId: 'g', host: '127.0.0.1', port, user, auth, source: 'manual', password: PASSWORD }
  const seen: ConnectionCheck[] = []
  const running = startCheck({
    draft,
    steps: checkSteps({ os: 'mac', ...NO_LOGIN, ...steps, home: () => home }),
    timeoutSec,
    trusted,
    handOver,
    onChange: (c) => seen.push(c)
  })
  return { ...running, seen }
}

export const authStep = (check: ConnectionCheck) => check.steps[3]!
export const states = (check: ConnectionCheck): string => check.steps.map((s) => s.state).join(' ')
export const LOGGED = 'ok ok ok ok ok'
export const DENIED = 'ok ok ok failed skipped'
export const ASKING = 'ok ok ok needs-secret waiting'

export const secrets = (values: { password?: string; passphrase?: string }) => {
  const asked: string[] = []
  const accepted: unknown[] = []
  return {
    asked,
    accepted,
    source: {
      password: async () => (asked.push('password'), values.password),
      passphrase: async () => (asked.push('passphrase'), values.passphrase),
      accepted: (answer: unknown) => void accepted.push(answer)
    }
  }
}
