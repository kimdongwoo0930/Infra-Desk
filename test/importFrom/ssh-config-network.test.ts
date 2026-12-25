// 홈 폴더가 네트워크에 있는 PC의 Include, 읽지 않은 Include의 상한. 진짜 네트워크에는 접속하지 않는다:
// 이 Mac의 임시 폴더를 `//…`로 적으면 Windows 규칙에는 네트워크 모양이고 파일 함수에는 같은 폴더다
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { test } from 'node:test'
import { includeVisitsMax, unreadCountedMax, unreadListMax } from '../../src/main/config/importFrom'
import { readSshConfig } from '../../src/main/importFrom/sshConfig/read'
import { usePlatform } from '../../src/main/system/platform'
import { tempDir, unixModes } from '../helpers/temp'

/** 앞의 `//`를 지키는 posix */
const keep = (path: string, done: string): string => (path.startsWith('//') ? `/${done}` : done)
const share = {
  ...posix,
  join: (...parts: string[]) => keep(parts[0]!, posix.join(...parts)),
  normalize: (path: string) => keep(path, posix.normalize(path))
}

// Windows의 진짜 경로 규칙에는 이 방법이 맞지 않는다
const skip = !unixModes && 'Windows에는 `//임시폴더`로 같은 폴더를 가리키는 방법이 없음'

async function read(files: Record<string, string>, env: Record<string, string> = {}) {
  const dir = tempDir()
  mkdirSync(join(dir, '.ssh'), { mode: 0o700 })
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, '.ssh', name, '..'), { recursive: true })
    writeFileSync(join(dir, '.ssh', name), text)
    chmodSync(join(dir, '.ssh', name), 0o600)
  }
  const back = usePlatform('win32', { path: share })
  try {
    const result = await readSshConfig({ home: `/${dir}`, env, localUser: 'me' })
    assert.ok(result.ok, JSON.stringify(result))
    return result.value
  } finally {
    back()
  }
}

test('홈 폴더가 네트워크에 있어도 `~/`와 상대 Include를 읽는다. 적힌 것이 네트워크면 읽지 않는다', { skip }, async () => {
  const { hosts, unread } = await read(
    {
      config: 'Include conf.d/*\nInclude ~/.ssh/one\nInclude //evil/share/conf ${EVIL}/more\nHost a\n  HostName 192.0.2.1\n',
      'conf.d/x': 'Host b\n  HostName 192.0.2.2\nHost a\n  ProxyJump b\n',
      one: 'Host c\n  HostName 192.0.2.3\n'
    },
    { EVIL: '\\\\evil\\env' }
  )
  assert.deepEqual(hosts.map((h) => [h.alias, h.blocked?.reason]).sort(), [['a', 'jump'], ['b', undefined], ['c', undefined]])
  assert.deepEqual(unread.map((f) => [f.path, f.reason]), [['//evil/share/conf', 'network'], ['\\\\evil\\env/more', 'network']])
})

const includes = (count: number, hosts: number): string =>
  Array.from({ length: count }, (_, i) => `Include //s${i}/%n\n`).join('') + Array.from({ length: hosts }, (_, i) => `Host h${i}\n`).join('')

test('읽지 않은 네트워크 Include도 펼치는 횟수에 들고, 목록은 상한에서 자르고 나머지는 센다', { skip }, async () => {
  const { unread, unreadMore } = await read({ config: includes(500, 3) })
  assert.equal(unread.length, unreadListMax)
  assert.equal(unread.length + unreadMore, 3 * includeVisitsMax)
})

test('세는 것도 상한에서 멈춘다', { skip }, async () => {
  const { unread, unreadMore } = await read({ config: includes(300, 100) })
  assert.deepEqual([unread.length, unreadMore], [unreadListMax, unreadCountedMax])
})

test('다른 까닭으로 못 읽은 파일도 같은 상한', async () => {
  const count = unreadListMax + 50
  const names = Array.from({ length: count }, (_, i) => `d${i}`)
  const dir = tempDir()
  mkdirSync(join(dir, '.ssh'), { mode: 0o700 })
  for (const name of names) mkdirSync(join(dir, '.ssh', name))
  writeFileSync(join(dir, '.ssh', 'config'), names.map((name) => `Include ${name}\n`).join(''), { mode: 0o600 })
  const result = await readSshConfig({ home: dir, env: {}, localUser: 'me' })
  assert.ok(result.ok)
  assert.deepEqual([result.value.unread.length, result.value.unreadMore, result.value.unread[0]!.reason], [unreadListMax, 50, 'not-file'])
})
