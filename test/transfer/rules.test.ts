// 이 PC에서 쓸 이름, 빈틈없이 받은 곳, 화면이 받는 폴더를 바꾸지 못하는 것
import assert from 'node:assert/strict'
import { readFileSync, realpathSync, writeFileSync, type PathLike } from 'node:fs'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { createHandlers } from '../../src/main/ipc/handlers'
import { createTransferHandlers } from '../../src/main/ipc/transferHandlers'
import { place } from '../../src/main/localFiles/partFile'
import { usePlatform } from '../../src/main/system/platform'
import { createData } from '../../src/main/store/dataService'
import { testCipher } from '../../src/main/store/testCipher'
import { watermark } from '../../src/main/ssh/transfer/download/file'
import { INVOKE } from '../../src/shared/bridge/bridge'
import { DEFAULT_SETTINGS } from '../../src/shared/config/settings'
import { freeLocalName, localKey, localName } from '../../src/shared/rules/localName'
import { tempDir } from '../helpers/temp'

test('이름: 맥과 Windows에서 못 쓰는 것은 _', () => {
  assert.equal(localName('a:b<c>', 'mac'), 'a_b<c>')
  assert.equal(localName('a:b<c>"|?*\\', 'windows'), 'a_b_c______')
  for (const os of ['mac', 'windows'] as const) {
    assert.equal(localName('a\nb\u0007\u202Etxt.exe\u2066', os), 'a_b__txt.exe_')
    assert.equal(localName('..', os), os === 'mac' ? '_' : '__')
    assert.equal(localName('a/../b', os), 'a_.._b')
  }
  assert.equal(localName('end. . ', 'windows'), 'end____')
  for (const name of ['CON', 'con.txt', 'Nul .log', 'COM1', 'lpt9.tar.gz', 'com¹']) assert.equal(localName(name, 'windows'), `_${name}`, name)
  assert.equal(localName('console', 'windows'), 'console')
  assert.equal(localName('CON', 'mac'), 'CON')

  const long = localName(`${'가'.repeat(200)}.tar.gz`, 'mac')
  assert.ok(Buffer.byteLength(long) <= 240 && long.endsWith('.tar.gz'))
  assert.ok(localName('x'.repeat(400), 'windows').length <= 240)
})

test('대소문자와 정규화만 다른 이름은 같다', () => {
  assert.equal(localKey('Å.TXT'), localKey('A\u030A.txt'))
  assert.equal(freeLocalName('Read.md', new Set([localKey('read.md'), localKey('READ (1).md')]), false), 'Read (2).md')
  assert.equal(freeLocalName('v1.0', new Set(['v1.0']), true), 'v1.0 (1)')
})

test('빈틈없이 받은 곳은 순서 없이 끝나도 앞에서부터만 는다', () => {
  const mark = watermark()
  mark.add(20, 30)
  mark.add(10, 20)
  assert.equal(mark.at, 0)
  mark.add(0, 10)
  assert.equal(mark.at, 30)
})

test('화면은 받는 폴더를 바꾸지 못한다: 설정 저장, 옛 설정 옮기기, 폴더 고르기', async () => {
  const data = createData({ dir: tempDir(), home: tempDir(), cipher: testCipher, report: () => {} })
  const handlers = createHandlers({ data, settingsChanged: () => {} } as never)(1)
  const before = data.settings.get().files.downloadDir
  await handlers[INVOKE.settingsUpdate]({ files: { downloadDir: '/etc', showHidden: false } })
  assert.deepEqual([data.settings.get().files.downloadDir, data.settings.get().files.showHidden], [before, false])
  await handlers[INVOKE.settingsImportLegacy](JSON.stringify({ ...DEFAULT_SETTINGS, files: { ...DEFAULT_SETTINGS.files, downloadDir: '/etc' } }))
  assert.equal(data.settings.get().files.downloadDir, before)

  // [되돌리기]: 기본값 그대로만 지난다
  await data.settings.update({ files: { downloadDir: '/picked/by/main' } })
  await handlers[INVOKE.settingsUpdate]({ files: { downloadDir: `${DEFAULT_SETTINGS.files.downloadDir}/x` } })
  assert.equal(data.settings.get().files.downloadDir, '/picked/by/main')
  await handlers[INVOKE.settingsUpdate]({ files: { downloadDir: DEFAULT_SETTINGS.files.downloadDir } })
  assert.equal(data.settings.get().files.downloadDir, DEFAULT_SETTINGS.files.downloadDir)

  let asked: unknown[] = []
  const transfer = createTransferHandlers({} as never, data, async (...args: unknown[]) => ((asked = args), '~/picked'), async () => null)
  assert.equal(await (transfer.pickFolder as (...args: unknown[]) => unknown)('/etc'), '~/picked')
  assert.deepEqual(asked, [])
})

test('화면이 보낸 이상한 값은 거절한다', () => {
  const data = { servers: { get: () => ({}) } }
  const refused = { ok: false, code: 'invalid-request', message: '요청이 올바르지 않아요' }
  const h = createTransferHandlers({} as never, data as never, async () => null, async () => null)
  for (const paths of [['relative'], ['/'], ['/a/../b'], [], 'x']) assert.deepEqual(h.look('abc', paths), refused)
  for (const answers of [[{ key: 0, do: 'rename' }], [{ key: -1, do: 'skip' }], [{ key: 0, do: 'delete' }], null]) assert.deepEqual(h.start('abc', 1, answers), refused)
  assert.deepEqual(h.reveal('/etc/passwd'), refused)
})

test('Windows에서 이름을 주는 것이 잠깐 잡혀 있으면 다시 해 본다', async (t) => {
  t.after(usePlatform('win32'))
  const root = realpathSync.native(tempDir())
  for (const mode of ['fail', 'overwrite'] as const) {
    const temp = join(root, `.part-${mode}`)
    writeFileSync(temp, mode)
    writeFileSync(join(root, 'taken'), 'old')
    let held = 3
    const busy = async (from: PathLike, to: PathLike): Promise<void> => {
      if (held-- > 0) throw Object.assign(new Error('held'), { code: 'EPERM' })
      await rename(from, to)
    }
    const name = mode === 'overwrite' ? 'taken' : 'new'
    assert.equal(readFileSync(await place(root, temp, root, name, mode, { move: busy }), 'utf8'), mode)
  }
})
