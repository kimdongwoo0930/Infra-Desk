// OS마다 다른 것. 맥에서 Windows의 규칙으로 바꿔 끼워 본다 (실제 Windows에서 돌린 것은 아니다)
import assert from 'node:assert/strict'
import { chmodSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { posix } from 'node:path'
import { expandPath, samePath, tildify } from '../../src/main/system/paths'
import { platformOf, usePlatform } from '../../src/main/system/platform'
import { ensureDir, replaceFile } from '../../src/main/store/jsonDoc'
import { serverDoc } from '../../src/main/store/serverData'
import { osTextFor } from '../../src/shared/config/os'
import { tempDir, unixModes } from '../helpers/temp'

const under = async <T>(restore: () => void, run: () => T | Promise<T>): Promise<T> => {
  try {
    return await run()
  } finally {
    restore()
  }
}

test('Windows 경로는 `~/`로 저장하고 두 구분 글자를 다 읽는다', () =>
  under(usePlatform('win32'), () => {
    const home = 'C:\\Users\\me'
    assert.equal(expandPath('~/.ssh/id', home), 'C:\\Users\\me\\.ssh\\id')
    assert.equal(expandPath('~\\.ssh\\id', home), 'C:\\Users\\me\\.ssh\\id')
    assert.equal(expandPath('D:/keys/id', home), 'D:\\keys\\id')
    assert.equal(expandPath('/etc/id', home), null)
    assert.equal(expandPath('id', home), null)
    assert.equal(tildify('C:\\Users\\me\\.ssh\\id', home), '~/.ssh/id')
    assert.equal(tildify('c:\\users\\ME\\.ssh\\id', home), '~/.ssh/id')
    assert.equal(tildify('D:\\keys\\id', home), 'D:\\keys\\id')
    assert.equal(samePath('C:\\Keys\\ID', 'c:\\keys\\id'), true)
  }))

test('맥 경로', () =>
  under(usePlatform('darwin'), () => {
    assert.equal(expandPath('~/.ssh/id', '/Users/me'), '/Users/me/.ssh/id')
    assert.equal(expandPath('~\\.ssh', '/Users/me'), null)
    assert.equal(tildify('/Users/me/.ssh/id', '/Users/me'), '~/.ssh/id')
    assert.equal(samePath('/no/A', '/no/a'), false)
  }))

test('Windows에서는 권한을 바꾸지 않는다', () => {
  const dir = tempDir()
  chmodSync(dir, 0o755)
  // 진짜 Windows에서는 경로 규칙도 그대로 둔다. 흉내일 때만 posix
  return under(usePlatform('win32', process.platform === 'win32' ? {} : { path: posix }), () => {
    ensureDir(dir)
    writeFileSync(join(dir, 'servers.json'), '{"version":1,"groups":[],"servers":[]}')
    chmodSync(join(dir, 'servers.json'), 0o644)
    serverDoc(dir).load(() => {})
    if (unixModes) assert.equal(statSync(dir).mode & 0o777, 0o755)
    // 옮겨 둔 파일 이름에 Windows에서 못 쓰는 글자가 없다
    for (const name of readdirSync(dir)) assert.doesNotMatch(name, /[<>:"/\\|?*]/)
  })
})

test('바꿔치기가 잠깐 막히면 Windows에서만 다시 해 보고, 계속 막히면 실패', async () => {
  const dir = tempDir()
  const [from, to] = [join(dir, 'a'), join(dir, 'b')]
  for (const [name, retries] of [['win32', 6], ['darwin', 0]] as const) {
    assert.equal(platformOf(name).renameRetries, retries)
  }
  await under(usePlatform('win32'), async () => {
    writeFileSync(from, 'x')
    let tries = 0
    await replaceFile(from, to, (async (a: string, b: string) => {
      if (++tries < 3) throw Object.assign(new Error('held'), { code: 'EBUSY' })
      await rename(a, b)
    }) as typeof rename)
    assert.equal(tries, 3)

    tries = 0
    const held = (async () => {
      tries++
      throw Object.assign(new Error('held'), { code: 'EPERM' })
    }) as typeof rename
    await assert.rejects(replaceFile(from, to, held), { code: 'EPERM' })
    assert.equal(tries, 7)
  })
  await under(usePlatform('darwin'), async () => {
    let tries = 0
    await assert.rejects(
      replaceFile(from, to, (async () => {
        tries++
        throw Object.assign(new Error('no'), { code: 'EACCES' })
      }) as typeof rename)
    )
    assert.equal(tries, 1)
  })
})

test('화면 글: 맥은 그대로, Windows에는 키체인이 없다', () => {
  assert.equal(osTextFor('mac').savePassphrase, '키체인에 저장')
  for (const text of Object.values(osTextFor('windows'))) assert.doesNotMatch(text, /키체인|macOS|Finder/)
})
