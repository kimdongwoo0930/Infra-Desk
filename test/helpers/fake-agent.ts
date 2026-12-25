// 진짜 키를 갖지 않는 가짜 ssh-agent. 임시 소켓에서만
import { rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { KeyFile } from './ssh-practice'
import { tempDir } from './temp'

const u32 = (n: number): Buffer => Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
const str = (data: Buffer | string): Buffer => Buffer.concat([u32(Buffer.from(data).length), Buffer.from(data)])
const frame = (body: Buffer): Buffer => Buffer.concat([u32(body.length), body])

/** mode: 답 없음, 키는 주고 서명은 거절, 서명은 답 없음 */
export async function fakeAgent(t: TestContext, mode: 'mute' | 'refuse' | 'stall-sign', key?: KeyFile) {
  const path = join(tempDir(), 'f.sock')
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
    rmSync(path, { force: true })
  })
  return { path, sockets }
}
