// 키 파일의 권한 경고는 확인할 때 본 값으로
import assert from 'node:assert/strict'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { authStep, begin, loginServer } from '../../helpers/ssh-auth'
import { makeKey } from '../../helpers/ssh-practice'
import { tempDir } from '../../helpers/temp'

const HOST = makeKey()
const KEY = makeKey()

test('다른 사용자가 읽을 수 있으면 알리고, 고친 뒤의 확인에서는 아니라고 한다', { skip: process.platform === 'win32' }, async (t) => {
  const server = await loginServer(t, HOST, { publicKeys: [KEY] })
  const refusing = await loginServer(t, HOST, { publicKeys: [] })
  const path = join(tempDir(), 'k')
  writeFileSync(path, KEY.private)
  const check = async (port: number) => authStep(await begin(port, HOST, { kind: 'key-path', path }).done)
  for (const port of [server.port, refusing.port]) {
    chmodSync(path, 0o644)
    assert.deepEqual((await check(port)).openKey, { command: `chmod 600 '${path}'` }, String(port))
    chmodSync(path, 0o600)
    assert.equal((await check(port)).openKey, false, String(port))
  }
})
