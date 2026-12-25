// keyboard-interactive가 아무것도 묻지 않고 받아줘도 비밀번호를 들고 있지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runLogin, type Credential, type Reply } from '../../../src/main/ssh/connection/login'

test('keyboard-interactive: 묻지 않고 받아준 뒤에 비밀번호가 비어 있다', async () => {
  const replies: Reply[] = [{ type: 'failure', methods: ['keyboard-interactive'], partial: false }, { type: 'success' }]
  const credential: Credential = { type: 'password', password: 'secret' }
  const result = await runLogin(
    { username: 'u', allowed: () => true, keyChanged: () => false, send: () => {}, reply: async () => replies.shift()! },
    { want: 'password', provide: async () => credential, signal: new AbortController().signal }
  )
  assert.equal(result.ok, true)
  assert.equal(credential.password, '')
})
