// 일꾼이 푼 키를 담을 틀은 ssh2로 만든다. 그 함수는 가끔 ssh2가 읽지 못하는 키를 낸다.
// 틀을 한 번 만들면 기억하므로 다른 시험과 섞이지 않게 파일을 따로 둔다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ssh2 from 'ssh2'
import { unlockKey } from '../../src/main/keys/unlockKey'
import { PASSPHRASE } from '../helpers/ssh-auth'
import { makeKey } from '../helpers/ssh-practice'

test('읽지 못하는 틀이 나오면 다시 만들고, 기억하지 않는다', async (t) => {
  const key = makeKey()
  execFileSync('ssh-keygen', ['-q', '-p', '-P', '', '-N', PASSPHRASE, '-f', key.path])
  const data = readFileSync(key.path)
  const real = ssh2.utils.generateKeyPairSync
  let bad = Infinity
  t.mock.method(ssh2.utils, 'generateKeyPairSync', (...args: Parameters<typeof real>) =>
    bad-- > 0 ? { private: 'broken', public: 'broken' } : real(...args)
  )

  const never = await unlockKey(data, PASSPHRASE)
  assert.equal(!never.ok && never.reason, 'crashed')

  // 앞의 실패를 기억하지 않아서, 몇 번 만에 읽히는 것이 나오면 풀린다
  bad = 3
  const unlocked = await unlockKey(data, PASSPHRASE)
  assert.ok(unlocked.ok)
  assert.deepEqual(unlocked.key.getPublicSSH(), key.blob)
  assert.equal(unlocked.key.isPrivateKey(), true)
})
