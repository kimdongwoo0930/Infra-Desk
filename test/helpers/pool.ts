// 연결 보관소 시험의 도우미. 진짜 저장소(시험용 암호화)와 127.0.0.1의 연습 서버
import assert from 'node:assert/strict'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type ssh2 from 'ssh2'
import { createCheckService, type CheckDeps } from '../../src/main/ssh/check/service'
import { createPool, type PoolOptions } from '../../src/main/ssh/pool/pool'
import { createSignLine } from '../../src/main/ssh/connection/signLine'
import type { CheckStepOptions } from '../../src/main/ssh/check/steps'
import type { CommandEntry } from '../../src/main/log/record'
import { createData, type DataService } from '../../src/main/store/dataService'
import { testCipher } from '../../src/main/store/testCipher'
import type { ConnectionCheck } from '../../src/shared/models/check'
import type { DraftAuth, ServerDraft } from '../../src/shared/models/server'
import type { ServerStatus } from '../../src/shared/models/status'
import { handles } from './net'
import { loginServer, PASSWORD, USER, type Policy } from './ssh-auth'
import { makeHome, makeKey, type KeyFile } from './ssh-practice'
import { tempDir } from './temp'

export const HOST = makeKey()
export const OTHER = makeKey()
export const WIN = 1
export const password = { kind: 'password', saved: false } as const

export const FACTS = '@@infradesk:begin\nkernel=Linux\nrelease=6.8\narch=aarch64\nhostname=practice-box\nuptime=3600.5 1\n@@infradesk:end\n'

export async function until(what: () => boolean, label: string, ms = 5000): Promise<void> {
  for (let i = 0; i < ms / 10; i++) {
    if (what()) return
    await sleep(10)
  }
  assert.fail(`기다리던 것이 오지 않았어요: ${label}`)
}

/** 연결을 세는 로그인 서버. 비밀번호가 맞으면 서버 정보도 답한다 */
export async function server(t: TestContext, policy: Policy = {}, hostKey: KeyFile = HOST, port = 0) {
  const connections: ssh2.Connection[] = []
  const ssh = await loginServer(t, hostKey, {
    password: PASSWORD,
    exec: (_command, channel) => {
      channel.write(FACTS)
      channel.exit(0)
      channel.end()
    },
    ...policy,
    onConnection: (connection) => {
      connections.push(connection)
      policy.onConnection?.(connection)
    }
  }, port)
  /** 로그인을 시도한 수. 시도마다 none으로 시작한다 */
  const logins = (): number => ssh.attempts.filter((a) => a.method === 'none').length
  return { ...ssh, connections, logins }
}

/** 사이에 끼는 프록시. freeze하면 지금 연결은 소켓을 연 채 아무것도 오가지 않는다. 한쪽이 끊어도 다른 쪽은 닫지 않는다 */
export async function proxy(t: TestContext, port: number) {
  const open = new Set<Socket>()
  const frozen = new Set<Socket>()
  const front = createServer({ allowHalfOpen: true }, (near) => {
    const far = connect({ port, host: '127.0.0.1' })
    open.add(near)
    near.on('error', () => {}).on('close', () => (open.delete(near), far.destroy()))
    far.on('error', () => {})
    near.on('data', (data) => frozen.has(near) || far.write(data))
    far.on('data', (data) => frozen.has(near) || near.write(data))
  })
  await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    for (const socket of open) socket.destroy()
    front.close()
  })
  return {
    port: (front.address() as AddressInfo).port,
    open,
    freeze: () => open.forEach((s) => frozen.add(s)),
    /** 새 연결을 받지 않는다. 지금 연결은 그대로 둔다 */
    shut: () => void front.close()
  }
}

export interface SetupOptions extends Partial<Pick<PoolOptions, 'maxConnecting' | 'stableMs' | 'enabled' | 'lostMs' | 'quickDropMs' | 'wokeMs' | 'isOnline' | 'networkKey' | 'addressMinMs' | 'probeMs' | 'pollMs' | 'agentWindowMs' | 'resumed' | 'listChanged' | 'dropped' | 'loginChanged' | 'connected' | 'statusesChanged' | 'infosChanged'>> {
  agentSocket?: () => string | undefined
  knownHosts?: string
  keepalive?: { intervalMs: number; countMax: number }
  addedMs?: number
  tailscaleOn?: () => boolean
  offered?: CheckDeps['offered']
  /** 앞에서 쓴 저장 폴더와 홈으로 다시 켠다 */
  dir?: string
  home?: string
  lookup?: CheckStepOptions['lookup']
  /** 저장소를 바꿔 끼운다 */
  wrap?: (data: DataService) => DataService
}

/** ports의 지문이 known_hosts에 있는 홈에서 */
export function setup(t: TestContext, ports: number[], options: SetupOptions = {}) {
  const dir = options.dir ?? tempDir()
  const home = options.home ?? makeHome(options.knownHosts ?? ports.map((port) => `[127.0.0.1]:${port} ${HOST.line}\n`).join(''))
  const real = createData({ dir, home, cipher: testCipher, report: () => {} })
  const data = options.wrap?.(real) ?? real
  const events: ConnectionCheck[] = []
  const opened: string[] = []
  const recorded: CommandEntry[] = []
  const history: Record<string, ServerStatus>[] = []
  const stepOptions = { log: { record: (entry: CommandEntry) => void recorded.push(entry) }, os: 'mac' as const, home: () => home, agentSocket: options.agentSocket ?? (() => undefined), keepalive: options.keepalive, tailscaleOn: options.tailscaleOn, lookup: options.lookup }
  const signLine = createSignLine()
  const pool = createPool({
    signLine,
    data,
    stepOptions,
    enabled: options.enabled ?? true,
    maxConnecting: options.maxConnecting,
    stableMs: options.stableMs,
    lostMs: options.lostMs,
    quickDropMs: options.quickDropMs,
    wokeMs: options.wokeMs,
    isOnline: options.isOnline,
    networkKey: options.networkKey,
    addressMinMs: options.addressMinMs,
    probeMs: options.probeMs,
    pollMs: options.pollMs,
    agentWindowMs: options.agentWindowMs,
    resumed: options.resumed,
    listChanged: options.listChanged,
    dropped: options.dropped,
    loginChanged: options.loginChanged,
    connected: options.connected,
    statusesChanged: (all) => {
      history.push(all)
      options.statusesChanged?.(all)
    },
    infosChanged: (all) => options.infosChanged?.(all),
    dataChanged: () => {}
  })
  const deps: CheckDeps = {
    signLine,
    data,
    pool,
    ...stepOptions,
    offered: options.offered,
    openExternal: async (url) => void opened.push(url),
    send: (_owner, check) => events.push(check),
    dataChanged: () => {},
    report: () => {},
    addedMs: options.addedMs
  }
  const checks = createCheckService(deps)
  t.after(() => {
    pool.closeAll()
    checks.cancelAll()
  })

  const draft = (port: number, more: Partial<ServerDraft> = {}, auth: DraftAuth = password): ServerDraft => ({
    name: `s${port}`,
    groupId: data.groups.list()[0]!.id,
    host: '127.0.0.1',
    port,
    user: USER,
    auth,
    source: 'manual',
    ...more
  })
  const save = async (value: ServerDraft) => {
    const result = await data.servers.save(value)
    assert.ok(result.ok, JSON.stringify(result))
    return result.value
  }
  const status = (id: string) => pool.statuses()[id]
  const is = (id: string, kind: ServerStatus['kind']) => until(() => status(id)?.kind === kind, `${kind}, 지금 ${status(id)?.kind}`)
  const checkDone = (id: string) => until(() => events.some((c) => c.id === id && c.result === 'ok'), '확인 통과')
  const start = (value: ServerDraft): string => {
    const result = checks.start(WIN, value)
    assert.ok(result.ok, JSON.stringify(result))
    return result.value
  }
  const recheck = (serverId: string, ask = false): string => {
    const result = checks.startSaved(WIN, serverId, ask)
    assert.ok(result.ok, JSON.stringify(result))
    return result.value
  }
  return { dir, home, data, pool, checks, events, opened, history, recorded, draft, save, status, is, checkDone, start, recheck }
}

/** 서버 쪽에 남은 연결과 이쪽의 타이머가 없다 */
export async function quiet(before: number, ...servers: { sockets: Set<Socket> }[]): Promise<void> {
  await until(() => servers.every((s) => s.sockets.size === 0), '서버에 남은 연결')
  await until(() => handles() <= before, `남은 타이머와 소켓 ${handles() - before}`)
}
