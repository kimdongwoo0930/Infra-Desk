import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { SecretStore } from '../../src/main/store/secrets'
import { testCipher } from '../../src/main/store/testCipher'
import { tempDir } from '../helpers/temp'

test('저장한 값은 암호문이고, 풀지 못하면 "저장 안 됨"', async () => {
  const dir = tempDir()
  const store = new SecretStore(dir, testCipher)
  store.load(() => {})
  await store.set('server:a', '평문 값')
  assert.ok(!readFileSync(join(dir, 'secrets.json'), 'utf8').includes('평문'))
  assert.equal(await store.get('server:a'), '평문 값')

  const broken = new SecretStore(dir, { ...testCipher, decrypt: async () => Promise.reject(new Error('x')) })
  broken.load(() => {})
  assert.equal(broken.has('server:a'), true)
  assert.equal(await broken.get('server:a'), undefined)
  assert.equal(broken.has('server:a'), false)
})
