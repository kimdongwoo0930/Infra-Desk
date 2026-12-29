// 명령을 대신 넣지 못했다는 알림의 단추
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { untypedNotice } from '../../src/renderer/src/features/terminal/untyped'

test('[명령 복사]는 복사한 뒤 포커스를 터미널로 돌리고, 명령이 없으면 단추도 없다', () => {
  const did: string[] = []
  const by = { copy: (text: string) => void did.push(`copy ${text}`), focus: () => void did.push('focus') }
  const [action] = untypedNotice('t', "tail -f '/a'", by).actions!
  assert.deepEqual(did, [])
  action!.onClick()
  assert.deepEqual([action!.label, did], ['명령 복사', ["copy tail -f '/a'", 'focus']])
  assert.equal(untypedNotice('t', undefined, by).actions, undefined)
})
