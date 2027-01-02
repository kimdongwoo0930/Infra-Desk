// 앱을 켜 보는 시험의 서버: 원래 소스의 앱이 접속해도 이 Mac의 docker에 닿지 못한다
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import ssh2 from 'ssh2'
import { appSshd, skipBoxed } from '../helpers/boxed-sshd'

test('상자에 가둔 것을 확인하고 뜬다. 상자 안의 가짜 docker는 돈다', { skip: skipBoxed || process.platform !== 'darwin' }, async (t) => {
  const server = await appSshd(t)
  mkdirSync(join(server.box, 'bin'))
  writeFileSync(join(server.box, 'bin/docker'), '#!/bin/sh\necho "fake $1"\n', { mode: 0o755 })
  const client = new ssh2.Client()
  t.after(() => void client.end())
  await new Promise<void>((resolve, reject) => client.once('ready', resolve).once('error', reject).connect({ host: '127.0.0.1', port: server.port, username: userInfo().username, privateKey: server.key.private }))
  const said = await new Promise<string>((resolve, reject) =>
    client.exec('docker ps', (error, channel) => {
      if (error) return reject(error)
      let out = ''
      channel.on('data', (data: Buffer) => (out += data)).on('close', () => resolve(out))
      channel.stderr.resume()
    })
  )
  assert.equal(said, 'fake ps\n')
})
