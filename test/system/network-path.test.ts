// Windows 흉내에서 네트워크 경로는 파일 함수에 닿지 않는다. 진짜 서버에는 접속하지 않는다
import assert from 'node:assert/strict'
import fs, { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join, posix } from 'node:path'
import { test } from 'node:test'
import { configPath } from '../../src/main/importFrom/sshConfig/expand'
import { parseConfig } from '../../src/main/importFrom/sshConfig/lines'
import { readSshConfig } from '../../src/main/importFrom/sshConfig/read'
import { resolve } from '../../src/main/importFrom/sshConfig/resolve'
import { inspectKey, loadKey } from '../../src/main/keys/inspectKey'
import { readPublicKey } from '../../src/main/keys/publicKey'
import { agentIdentity, agentPipe, checkAgentSocket } from '../../src/main/ssh/connection/agentSocket'
import { createData } from '../../src/main/store/dataService'
import { testCipher } from '../../src/main/store/testCipher'
import { expandPath } from '../../src/main/system/paths'
import { usePlatform } from '../../src/main/system/platform'
import { tempDir } from '../helpers/temp'

/** 시험의 네트워크 경로에는 모두 이 이름이 있다 */
const MARK = 'evil'
const SHAPES = [
  '\\\\evil\\share\\id',
  '//evil/share/id',
  '\\/evil\\share\\id',
  '/\\evil\\share\\id',
  '\\\\?\\UNC\\evil\\share\\id',
  '\\\\?\\C:\\evil\\id',
  '\\\\.\\pipe\\evil'
]

/** 그 이름이 든 경로로 파일 함수를 부르면 적어 두고 실패한다 */
function trap(): { calls: string[]; restore: () => void } {
  const calls: string[] = []
  const names = ['stat', 'lstat', 'open', 'realpath', 'readdir', 'readFile', 'access', 'exists']
  const restores: (() => void)[] = []
  for (const [target, suffix] of [[fs, 'Sync'], [fs.promises, '']] as const) {
    for (const name of names) {
      const owner = target as unknown as Record<string, ((...args: unknown[]) => unknown) | undefined>
      const key = name + suffix
      const original = owner[key]
      if (!original) continue
      owner[key] = Object.assign((...args: unknown[]) => {
        if (String(args[0]).includes(MARK)) {
          calls.push(`${key} ${String(args[0])}`)
          throw Object.assign(new Error('불리면 안 돼요'), { code: 'ENOENT' })
        }
        return original(...args)
      }, original)
      restores.push(() => (owner[key] = original))
    }
  }
  syncBuiltinESMExports()
  return {
    calls,
    restore: () => {
      for (const restore of restores) restore()
      syncBuiltinESMExports()
    }
  }
}

async function trapped(name: string, run: (calls: string[]) => Promise<void>, overrides = {}): Promise<void> {
  const back = usePlatform(name, overrides)
  const { calls, restore } = trap()
  try {
    await run(calls)
  } finally {
    restore()
    back()
  }
}

// 흉내가 아니라 이 OS의 규칙으로: 진짜 Windows에 mac 규칙을 씌우면 `C:\` 경로를 파일 함수에 닿기 전에 거절한다
test('바꿔 끼운 파일 함수는 정말로 불린다', () =>
  trapped(process.platform, async (calls) => {
    await inspectKey(join(tempDir(), 'evil'), '/no')
    assert.equal(calls.length, 1)
  }))

test('키를 보고 읽고 로그인하는 길은 네트워크 경로를 열지 않는다', () =>
  trapped('win32', async (calls) => {
    const home = 'C:\\Users\\me'
    for (const path of SHAPES) {
      assert.equal(expandPath(path, home), null, path)
      assert.equal(configPath(path, home, `${home}\\.ssh`), null, path)
      assert.equal((await inspectKey(path, home)).ok, false, path)
      assert.equal((await loadKey(path, home)).ok, false, path)
      assert.equal((await readPublicKey(path, home)).ok, false, path)
    }
    assert.deepEqual(calls, [])
  }))

test('홈 폴더가 네트워크에 있으면 `~/`는 막지 않는다', () =>
  trapped('win32', async () => {
    const home = '\\\\nas\\users\\me'
    assert.equal(expandPath('~/.ssh/id', home), '\\\\nas\\users\\me\\.ssh\\id')
    assert.equal(expandPath('~\\id', home), '\\\\nas\\users\\me\\id')
    // 상대 Include는 홈 아래에서 찾는다
    assert.equal(configPath('conf.d/a', home, `${home}/.ssh`), '\\\\nas\\users\\me\\.ssh\\conf.d\\a')
    assert.equal(expandPath('C:/keys/id', home), 'C:\\keys\\id')
    assert.equal(expandPath('C:\\keys\\id', home), 'C:\\keys\\id')
    assert.equal(expandPath('\\keys\\id', home), null)
  }))

test('홈 폴더가 네트워크에 있으면 Include의 `%d/`도 `~/`처럼 본다', () =>
  trapped('win32', async () => {
    const written: string[] = []
    const include = (value: string): [] => (written.push(value), [])
    const context = { home: '\\\\nas\\users\\me', env: { USERPROFILE: '\\\\nas\\users\\me' }, localUser: 'me', include, clock: { check: () => {}, pause: async () => {} } }
    const { lines } = parseConfig('Include %d/a %d\\b x/%d ${USERPROFILE}/c //evil/%n')
    resolve('h', { path: 'config', lines }, context, new Set())
    // 맨 앞의 것만. 환경변수로 적은 것은 푼 그대로다
    assert.deepEqual(written, ['~/a', '~\\b', 'x/\\\\nas\\users\\me', '\\\\nas\\users\\me/c', '//evil/h'])
    assert.equal(configPath('~/a', context.home, `${context.home}/.ssh`), '\\\\nas\\users\\me\\a')
  }))

test('agent 파이프는 이 PC의 것만', () =>
  trapped('win32', async (calls) => {
    assert.equal(agentPipe('//./pipe/op'), '\\\\.\\pipe\\op')
    assert.equal(agentPipe('\\\\evil\\pipe\\op'), null)
    assert.equal(checkAgentSocket('\\\\evil\\pipe\\op', 'C:\\Users\\me').ok, false)
    assert.deepEqual(calls, [])
  }))

test('파이프 이름의 제어·안 보이는·방향 바꾸는 글자와 `.` `..`는 거절한다', () =>
  trapped('win32', async () => {
    for (const name of ['a\x1b[31mb', 'a\0b', 'a\nb', 'a\u200bb', 'a\u202eb', 'a\u2028b', '.', '..', '.. ', ' ']) {
      assert.equal(agentPipe(`//./pipe/${name}`), null, JSON.stringify(name))
    }
    for (const name of ['op', 'openssh-ssh-agent', 'a.b', '..a', '한글 이름']) assert.ok(agentPipe(`//./pipe/${name}`), name)
  }))

test('같은 파이프를 다르게 적어도 같은 agent이고, 파일을 보지 않는다', () =>
  trapped('win32', async (calls) => {
    const written = ['\\\\.\\pipe\\evil', '\\\\.\\PIPE\\EVIL', '//./pipe/evil', '\\\\.\\pipe\\evil ', '\\\\.\\pipe\\Evil. .']
    assert.equal(new Set(written.map(agentIdentity)).size, 1, written.map(agentIdentity).join())
    assert.notEqual(agentIdentity('\\\\.\\pipe\\other'), agentIdentity(written[0]!))
    assert.deepEqual(calls, [])
  }))

// 홈은 이 Mac의 임시 폴더라 경로 규칙만 posix로
test('ssh config의 IdentityFile, Include, IdentityAgent, ${환경변수}', () => {
  const home = tempDir()
  mkdirSync(join(home, '.ssh'), { mode: 0o700 })
  writeFileSync(
    join(home, '.ssh', 'config'),
    [
      'Include //evil/share/conf ${EVIL}/more',
      'Host a',
      '  HostName 192.0.2.1',
      '  IdentityFile //evil/share/id',
      'Host b',
      '  HostName 192.0.2.2',
      '  IdentityFile ${EVIL}/id',
      'Host c',
      '  HostName 192.0.2.3',
      '  IdentityAgent //evil/pipe/op',
      'Host d',
      '  HostName 192.0.2.4',
      '  IdentityAgent //./pipe/op',
      ''
    ].join('\n')
  )
  chmodSync(join(home, '.ssh', 'config'), 0o600)
  return trapped(
    'win32',
    async (calls) => {
      const result = await readSshConfig({ home, env: { EVIL: '\\\\evil\\env' }, localUser: 'me' })
      assert.ok(result.ok, JSON.stringify(result))
      assert.deepEqual(calls, [])
      const { hosts, unread } = result.value
      assert.deepEqual(
        unread.map((f) => `${f.path} ${f.message}`),
        ['//evil/share/conf 네트워크 경로라 읽지 않았어요', '\\\\evil\\env/more 네트워크 경로라 읽지 않았어요']
      )
      const by = new Map(hosts.map((h) => [h.alias, h]))
      assert.equal(by.get('a')!.keyMissing, true)
      assert.equal(by.get('b')!.keyMissing, true)
      const c = by.get('c')!.auth
      assert.equal(c.kind === 'agent' && c.identityAgent !== undefined, false)
      assert.deepEqual(by.get('d')!.auth, { kind: 'agent', identityAgent: '\\\\.\\pipe\\op' })
    },
    { path: posix }
  )
})

test('저장된 keys.json에서 온 네트워크 경로도 열지 않는다', () => {
  const dir = tempDir()
  const key = { id: 'k1', name: 'old', path: '\\\\evil\\share\\id', type: 'ED25519', fingerprint: 'SHA256:x', passphrase: 'none' }
  writeFileSync(join(dir, 'keys.json'), JSON.stringify({ version: 1, keys: [key] }))
  return trapped('win32', async (calls) => {
    const data = createData({ dir, home: 'C:\\Users\\me', cipher: testCipher, report: () => {} })
    assert.equal(data.keys.list()[0]?.path, key.path)
    const added = await data.keys.add({ path: '\\\\evil\\share\\id', name: 'new', savePassphrase: false, fixMode: false, moveToSsh: false })
    assert.equal(added.ok, false)
    assert.equal((await loadKey(key.path, 'C:\\Users\\me')).ok, false)
    await data.idle()
    assert.deepEqual(calls, [])
  })
})
