// 화면이 파일에 보낸 값의 검사와 경로 정리
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createFileHandlers } from '../../src/main/ipc/fileHandlers'
import type { Result } from '../../src/shared/models/result'
import { normalizePath } from '../../src/shared/rules/path'
import { revealed } from '../../src/shared/rules/text'

test('겹친 /와 . ..은 정리한다', () => {
  for (const [from, to] of [
    ['/', '/'],
    ['//a///b/', '/a/b'],
    ['/a/./b/../c', '/a/c'],
    ['/../..', '/'],
    ['/a/..b/.c', '/a/..b/.c']
  ]) assert.equal(normalizePath(from!), to, from)
})

test('아는 서버와 /로 시작하는 4096바이트 이하의 경로만 받는다', async () => {
  const asked: string[] = []
  const answer = async (value: string): Promise<Result<never>> => (asked.push(value), { ok: false, code: 'x', message: '' })
  const handlers = createFileHandlers(
    { home: answer, list: (_id, path) => answer(path), read: (_id, path) => answer(path), drop: (_id, path) => void asked.push(`drop ${path}`) },
    { servers: { get: (id: string) => (id === 's1' ? ({} as never) : undefined) } as never }
  )
  const code = async (value: unknown): Promise<string> => {
    const result = (await value) as Result<unknown>
    return result.ok ? 'ok' : result.code
  }
  for (const [id, path] of [
    ['other', '/a'],
    [1, '/a'],
    ['s1', 'a'],
    ['s1', '~/a'],
    ['s1', ''],
    ['s1', '/a\0b'],
    ['s1', `/${'a'.repeat(4096)}`],
    ['s1', `/${'한'.repeat(1400)}`],
    ['s1', ['/a']]
  ] as const) assert.equal(await code(handlers.list(id, path)), 'invalid-request', String(path).slice(0, 20))
  assert.equal(await code(handlers.home('other')), 'invalid-request')
  assert.equal(asked.length, 0)

  assert.equal(await code(handlers.read('other', '/a')), 'invalid-request')
  assert.equal(await code(handlers.read('s1', 'a')), 'invalid-request')
  handlers.drop('s1', 'a')
  handlers.drop(1, '/a')
  assert.equal(asked.length, 0)

  await handlers.list('s1', '//etc/../var//log/')
  await handlers.list('s1', `/${'a'.repeat(4095)}`)
  assert.deepEqual([asked[0], asked[1]?.length], ['/var/log', 4096])
})

test('이름의 제어 글자와 방향을 뒤집는 글자는 보이게 바꾼다', () => {
  assert.equal(revealed('a\nb\x7f\u202Etxt.exe'), 'a␊b␡<U+202E>txt.exe')
  assert.equal(revealed("한글 it's 👨‍👩‍👧"), "한글 it's 👨‍👩‍👧")
})
