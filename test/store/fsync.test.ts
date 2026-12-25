import assert from 'node:assert/strict'
import fs, { writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { mock, test } from 'node:test'
import { JsonDoc } from '../../src/main/store/jsonDoc'
import { tempDir } from '../helpers/temp'

test('옛 버전을 바꿔 쓸 때는 백업과 새 파일을 디스크에 내린 뒤에 이름을 바꾼다', () => {
  const path = join(tempDir(), 'a.json')
  writeFileSync(path, JSON.stringify({ version: 1, n: 1 }))
  const done: string[] = []
  const { fsyncSync, renameSync } = fs
  mock.method(fs, 'fsyncSync', (fd: number) => (done.push('sync'), fsyncSync(fd)))
  mock.method(fs, 'renameSync', (from: string, to: string) => (done.push('rename'), renameSync(from, to)))
  syncBuiltinESMExports()
  try {
    const doc = new JsonDoc<{ n: number }>({ path, version: 2, migrations: { 1: (old) => old }, parse: (raw) => ({ n: raw['n'] as number }), serialize: (d) => d, fallback: () => ({ n: 0 }) })
    doc.load(() => assert.fail('알림'))
    assert.deepEqual([doc.data.n, done], [1, ['sync', 'sync', 'rename']])
    assert.equal(fs.readFileSync(`${path}.v1.backup`, 'utf8'), '{"version":1,"n":1}')
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
  }
})
