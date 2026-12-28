// 명령으로 띄운 sftp-server 위에 SFTP를 올린다(관리자 통로). ssh2의 안쪽 구조를 써서, 판이 바뀌면 여기서 깨진다
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import ssh2 from 'ssh2'
import { mountSftp } from '../../src/main/ssh/connection/execSftp'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'

const SERVER = ['/usr/libexec/sftp-server', '/usr/lib/openssh/sftp-server', '/usr/lib/ssh/sftp-server'].find((path) => existsSync(path))

test('ssh2의 판이 살펴본 그대로다. 올리면 execSftp.ts와 client.js의 sftp()를 다시 견준다', () => {
  const version = (createRequire(import.meta.url)('ssh2/package.json') as { version: string }).version
  assert.equal(version, '1.17.0')
})

test('명령 채널 위에 올린 SFTP로 창보다 큰 파일을 읽고 쓴다', { skip: skipSshd || !SERVER }, async (t) => {
  const { port, key, dir } = await practiceSshd(t)
  const client = new ssh2.Client()
  t.after(() => void client.end())
  await new Promise<void>((resolve, reject) => client.on('ready', resolve).on('error', reject).connect({ host: '127.0.0.1', port, username: process.env['USER']!, privateKey: key.private }))
  const channel = await new Promise<ssh2.ClientChannel>((resolve, reject) => client.exec(`printf MARK; exec ${SERVER}`, (error, opened) => (error ? reject(error) : resolve(opened))))
  await new Promise<void>((resolve) => channel.once('data', (data: Buffer) => (assert.equal(String(data), 'MARK'), resolve())))
  const sftp = (await mountSftp(client, channel)) as unknown as ssh2.SFTPWrapper

  const big = Buffer.alloc(6 * 1024 * 1024, 7)
  writeFileSync(join(dir, 'big'), big)
  const read = await new Promise<Buffer>((resolve, reject) => sftp.readFile(join(dir, 'big'), (error, data) => (error ? reject(error) : resolve(data))))
  assert.ok(read.equals(big))
  await new Promise<void>((resolve, reject) => sftp.writeFile(join(dir, 'copy'), big, (error) => (error ? reject(error) : resolve())))
  const again = await new Promise<Buffer>((resolve, reject) => sftp.readFile(join(dir, 'copy'), (error, data) => (error ? reject(error) : resolve(data))))
  assert.ok(again.equals(big))
  const closed = new Promise((resolve) => sftp.once('close', resolve))
  sftp.end()
  await closed
})
