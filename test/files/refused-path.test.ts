// 거절의 글에 넣는, 서버가 준 경로
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveFolder, unsafeReason } from '../../src/main/ssh/admin/resolve'
import { middled, revealed } from '../../src/shared/rules/text'

test('긴 경로는 가운데를 줄여 앞과 끝의 이름을 보이고, 글자 가운데를 자르지 않는다', () => {
  assert.equal(middled('abcdef', 6), 'abcdef')
  assert.equal(middled('abcdefg', 6), 'ab…efg')
  assert.equal(middled('😀'.repeat(5), 4), '😀…😀😀')
  const at = `/srv/first/${'x/'.repeat(200)}last`
  const said = unsafeReason('/other', at)
  assert.ok(said.startsWith('폴더(/srv/first/') && said.includes('…') && said.includes('/last)를 '), said)
  assert.ok(said.length < 260, String(said.length))
  // 어디인지 모르면 빈 괄호를 보이지 않는다
  assert.ok(!unsafeReason('/other', '').includes('()'))
})

test('경로일 수 없게 긴 답은 버리고 걸린 폴더를 말하지 않는다', async () => {
  const answer = (at: string) =>
    resolveFolder(
      async ({ script }) => {
        const start = /printf '%s\\n' '([^']+)'/.exec(script)![1]!
        return { ok: true, exit: 15, stdout: `${start}\n${start}-refused\n${at}/\n` }
      },
      '/a/b',
      { uid: 1000, timeoutMs: 1000 }
    )
  assert.deepEqual(await answer(`/${'a'.repeat(4095)}`), { failure: 'unsafe-folder', at: `/${'a'.repeat(4095)}` })
  assert.deepEqual(await answer(`/${'a'.repeat(4096)}`), { failure: 'unsafe-folder' })
})

test('빈칸이 아주 많은 이름도 바로 보인다', { timeout: 2000 }, () => {
  const spaces = ' '.repeat(64_000)
  const from = performance.now()
  assert.equal(revealed(`/a${spaces}b`), `/a${spaces}b`)
  assert.equal(revealed(`/${spaces}a${spaces}`), `/${'␣'.repeat(64_000)}a${'␣'.repeat(64_000)}`)
  assert.ok(performance.now() - from < 500, String(performance.now() - from))
})
