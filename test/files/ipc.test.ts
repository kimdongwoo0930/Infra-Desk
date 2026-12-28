// 화면이 파일에 보낸 값의 검사와 경로 정리
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createFileHandlers } from '../../src/main/ipc/fileHandlers'
import type { Result } from '../../src/shared/models/result'
import { normalizePath } from '../../src/shared/rules/path'
import { isServerPath } from '../../src/shared/rules/path'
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
    { home: answer, list: (_id, path) => answer(path), read: (_id, path) => answer(path), progress: () => null, save: (_id, path) => answer(path), check: async () => null, settle: async () => null, drop: (_id, path) => void asked.push(`drop ${path}`), sudoAsks: (id) => answer(id) , unlock: (_id, password) => answer(password), unlockCancel: () => {}, work: {} as never },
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

test('sudo 비밀번호는 줄바꿈과 NUL이 없는 1024자 이하의 글만 넘긴다. asAdmin은 참일 때만 참이다', async () => {
  const got: unknown[] = []
  const answer = async (...values: unknown[]): Promise<Result<never>> => (got.push(...values), { ok: false, code: 'x', message: '' })
  const handlers = createFileHandlers(
    { home: answer, list: answer, read: answer, progress: () => null, save: (_id, _path, _ticket, _text, asAdmin) => answer(asAdmin), check: async () => null, settle: async () => null, drop: () => {}, sudoAsks: answer, unlock: (_id, password) => answer(password), unlockCancel: () => {}, work: {} as never },
    { servers: { get: (id: string) => (id === 's1' ? ({} as never) : undefined) } as never }
  )
  const code = async (value: unknown): Promise<string> => ((await value) as { code: string }).code
  for (const password of ['', 'a\nb', 'a\rb', 'a\0b', 'a'.repeat(1025), 1, undefined, ['a']]) assert.equal(await code(handlers.unlock('s1', password)), 'invalid-request', String(password).slice(0, 10))
  assert.equal(await code(handlers.unlock('other', 'a')), 'invalid-request')
  assert.equal(await code(handlers.sudoAsks('other')), 'invalid-request')
  for (const asAdmin of ['true', 1, {}]) assert.equal(await code(handlers.save('s1', '/a', 1, 't', asAdmin)), 'invalid-request')
  assert.equal(got.length, 0)
  await handlers.unlock('s1', ` 'p" $x ${'a'.repeat(1000)}`)
  await handlers.save('s1', '/a', 1, 't')
  await handlers.save('s1', '/a', 1, 't', true)
  assert.deepEqual([(got[0] as string).slice(0, 7), got[1], got[2]], [` 'p" $x`, false, true])
})

test('이름의 제어 글자와 방향을 뒤집는 글자는 보이게 바꾼다', () => {
  assert.equal(revealed('a\nb\x7f\u202Etxt.exe'), 'a␊b␡<U+202E>txt.exe')
  assert.equal(revealed("한글 it's 👨‍👩‍👧"), "한글 it's 👨‍👩‍👧")
})

test('똑같아 보이는 이름을 만드는 글자는 보이게 한다', () => {
  const hidden = [0x00ad, 0x034f, 0x115f, 0x1160, 0x180e, 0x2800, 0x3164, 0xffa0, 0xfff9, 0xfffa, 0xfffb, 0xfe00, 0xfe0e, 0xfe0f, 0xe0000, 0xe0041, 0xe01ef, 0xe0fff, 0x00a0, 0x2000, 0x200a, 0x202f, 0x205f, 0x3000, 0x200c, 0x200d, 0xd800, 0xdfff]
  for (const code of hidden) {
    const shownAs = `<U+${code.toString(16).toUpperCase().padStart(4, '0')}>`
    const mark = String.fromCodePoint(code)
    for (const [before, after] of [['.env', ''], ['a', 'b'], ['1', '2'], ['가', '나'], ['', '.env']]) assert.equal(revealed(before + mark + after), before + shownAs + after, `${before}${shownAs}${after}`)
  }
  assert.equal(revealed(' .env '), '␣.env␣')
  assert.equal(revealed('  '), '␣␣')
  assert.equal(revealed('/srv/a b /c'), '/srv/a b␣/c')
})

test('쓰임이 맞는 이음 글자와 꾸밈 글자, 자모로 나뉜 한글은 그대로 둔다', () => {
  const keep = ['❤️', '👨‍👩‍👧', '1️⃣', '#️⃣', '🏳️‍🌈', '👩🏽‍💻', '❤️‍🔥', 'می‌روم', 'क्‍ष', 'क्‌ष', 'ශ්‍රී', '한글 파일.txt'.normalize('NFD'), 'ㄱㄴㄷ']
  for (const name of keep) assert.equal(revealed(name), name, JSON.stringify(name))
  assert.equal(revealed('1️.txt'), '1<U+FE0F>.txt')
  assert.equal(revealed('👨‍a'), '👨<U+200D>a')
  assert.equal(revealed('क‍'), 'क<U+200D>')
})

test('UTF-8로 적을 수 없는 경로는 받지 않는다', () => {
  for (const path of ['/a\uFFFD', '/a\ud800', '/\udc00/b']) assert.equal(isServerPath(path), false, JSON.stringify(path))
  assert.equal(isServerPath('/a/👨‍👩‍👧'), true)
})

test('바꾸는 일은 정리된 경로만, 정한 종류만 넘긴다', async () => {
  const asked: unknown[][] = []
  const take = (...values: unknown[]): Promise<Result<never>> => (asked.push(values), Promise.resolve({ ok: false, code: 'x', message: '' }))
  const handlers = createFileHandlers(
    { work: { create: take, rename: take, removeLook: take, removeCount: take, removeDrop: take, remove: take, pasteLook: take, paste: take, pasteCancel: take } } as never,
    { servers: { get: (id: string) => (id === 's1' ? ({} as never) : undefined) } as never }
  )
  for (const path of ['/', 'a', '/a/', '/a/../b', '/a//b', '/a\0', '/a\ufffd', '/a\ud800']) {
    handlers.rename('s1', path, 'x')
    handlers.removeLook('s1', ['/ok', path])
    handlers.paste('s1', path, '/to', 'new')
  }
  handlers.removeLook('s1', [])
  handlers.removeLook('s1', Array.from({ length: 501 }, (_, i) => `/a/${i}`))
  handlers.removeLook('other', ['/a'])
  handlers.remove('s1', '1')
  handlers.create('s1', '/a', 'n', 'link')
  handlers.paste('s1', '/a', '/b', 'move')
  assert.equal(asked.length, 0)
  handlers.create('s1', '/', 'n', 'dir')
  handlers.paste('s1', '/a', '/b', 'overwrite')
  handlers.remove('s1', 1)
  assert.equal(asked.length, 3)
})
