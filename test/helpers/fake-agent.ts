// 진짜 키를 갖지 않는 가짜 ssh-agent. 임시 소켓에서만. Windows에서는 시험마다 새 이름의 파이프
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import ssh2 from 'ssh2'
import type { KeyFile } from './ssh-practice'
import { tempDir } from './temp'

const u32 = (n: number): Buffer => Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
const str = (data: Buffer | string): Buffer => Buffer.concat([u32(Buffer.from(data).length), Buffer.from(data)])
const frame = (body: Buffer): Buffer => Buffer.concat([u32(body.length), body])

const windows = process.platform === 'win32'
const agentPath = (name: string): string => (windows ? `\\\\.\\pipe\\infradesk-test-${randomUUID()}` : join(tempDir(), name))
/** 파이프는 서버를 닫으면 사라진다 */
const remove = (path: string): void => void (windows || rmSync(path, { force: true }))

/** mode: 답 없음, 키는 주고 서명은 거절, 서명은 답 없음 */
export async function fakeAgent(t: TestContext, mode: 'mute' | 'refuse' | 'stall-sign', key?: KeyFile) {
  const path = agentPath('f.sock')
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {}).on('close', () => sockets.delete(socket))
    socket.on('data', (data) => {
      if (mode === 'mute') return
      if (data[4] === 11) return void socket.write(frame(Buffer.concat([Buffer.from([12]), u32(1), str(key!.blob), str('fake')])))
      if (data[4] === 13 && mode === 'refuse') socket.write(frame(Buffer.from([5])))
    })
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
    remove(path)
  })
  return { path, sockets }
}

/** 서명까지 하는 가짜 agent. 받은 서명 부탁을 세고 어느 사용자의 것인지 적는다. mode는 시험 중에 바꾼다 */
export async function countingAgent(t: TestContext, keys: KeyFile[], path = agentPath('c.sock')) {
  const agent = { path, mode: 'sign' as 'sign' | 'stall' | 'refuse', delayMs: 0, signs: 0, open: 0, mostOpen: 0, users: [] as string[] }
  const parsed = keys.map((key) => ssh2.utils.parseKey(key.private) as ssh2.ParsedKey)
  const sockets = new Set<Socket>()
  const read = (data: Buffer, at: number): [Buffer, number] => {
    const end = at + 4 + data.readUInt32BE(at)
    return [data.subarray(at + 4, end), end]
  }
  const server = createServer((socket) => {
    sockets.add(socket)
    let waiting = false
    const done = (): void => {
      if (waiting) agent.open--
      waiting = false
    }
    socket.on('error', () => {}).on('close', () => (done(), sockets.delete(socket)))
    socket.on('data', (data) => {
      if (data[4] === 11) {
        const list = keys.map((key) => Buffer.concat([str(key.blob), str('fake')]))
        return void socket.write(frame(Buffer.concat([Buffer.from([12]), u32(keys.length), ...list])))
      }
      if (data[4] !== 13) return
      agent.signs++
      agent.mostOpen = Math.max(agent.mostOpen, ++agent.open)
      waiting = true
      const [blob, next] = read(data, 5)
      const [message] = read(data, next)
      // 서명할 글은 세션 번호, 1바이트의 메시지 종류, 사용자 이름 차례다
      agent.users.push(read(message, read(message, 0)[1] + 1)[0].toString())
      if (agent.mode === 'stall') return
      setTimeout(() => {
        done()
        if (agent.mode === 'refuse') return void socket.write(frame(Buffer.from([5])))
        const at = keys.findIndex((key) => key.blob.equals(blob))
        const signature = Buffer.concat([str('ssh-ed25519'), str(parsed[at]!.sign(message))])
        socket.write(frame(Buffer.concat([Buffer.from([14]), str(signature)])))
      }, agent.delayMs)
    })
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
    remove(path)
  })
  return agent
}
