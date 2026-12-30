// 시험 도우미 namesUnder: 안쪽 폴더가 생겼다 없어지는 사이에도 읽는다
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs, { mkdirSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { tempDir } from '../helpers/temp'
import { namesUnder } from '../helpers/tree'

/** 끝내지 못해도 이만큼 뒤에는 스스로 끝난다 */
const churn = `
const { mkdirSync, rmSync, writeFileSync } = require('node:fs')
const inner = require('node:path').join(process.argv[1], 'inner')
process.stdout.write('go')
for (const end = Date.now() + 10_000; Date.now() < end; ) {
  mkdirSync(require('node:path').join(inner, 'sub'), { recursive: true })
  writeFileSync(require('node:path').join(inner, 'sub', 'f'), '')
  rmSync(inner, { recursive: true, force: true })
}
`

test('다른 프로세스가 안쪽 폴더를 쉬지 않고 만들고 지워도 던지지 않고, 늘 있는 파일은 늘 보인다', async (t) => {
  const dir = tempDir()
  writeFileSync(join(dir, 'kept'), '')
  const other = spawn(process.execPath, ['-e', churn, dir], { stdio: ['ignore', 'pipe', 'inherit'] })
  const exited = new Promise((resolve) => other.on('close', resolve))
  let reads = 0
  // t.after는 임시 폴더를 지우는 것(tempDir이 먼저 걸었다)보다 늦게 돈다. 그 프로세스가 끝난 것을 여기서 기다린다
  try {
    await new Promise((resolve) => other.stdout.once('data', resolve))
    for (const end = Date.now() + 500; Date.now() < end; reads++) assert.ok(namesUnder(dir).includes('kept'))
  } finally {
    other.kill('SIGKILL')
    await exited
  }
  assert.ok(reads > 10, `${reads}`)
})

test('맨 위 폴더가 없으면 던진다', () => {
  assert.throws(() => namesUnder(join(tempDir(), 'none')), { code: 'ENOENT' })
})

/** readdirSync가 처음 times번은 at에서 code로 실패하게. 부른 수를 돌려준다 */
function failing(t: TestContext, code: string, at: string, times: number): () => number {
  const read = fs.readdirSync
  const mocked = t.mock.method(fs, 'readdirSync', (...args: Parameters<typeof read>) => {
    if (mocked.mock.callCount() < times) throw Object.assign(new Error(code), { code, path: at })
    return read(...args)
  })
  syncBuiltinESMExports()
  t.after(() => {
    mocked.mock.restore()
    syncBuiltinESMExports()
  })
  return () => mocked.mock.callCount()
}

for (const code of ['EPERM', 'EBUSY']) {
  test(`안쪽 폴더의 ${code}는 다시 읽고, 끝내 안 되면 던진다. 맨 위의 것은 바로 던진다`, async (t) => {
    const dir = tempDir()
    const inner = join(dir, 'inner')
    mkdirSync(inner)
    await t.test('잠깐', (t) => {
      const calls = failing(t, code, inner, 3)
      assert.deepEqual(namesUnder(dir), ['inner'])
      assert.equal(calls(), 4)
    })
    await t.test('내내', (t) => {
      const calls = failing(t, code, inner, Infinity)
      assert.throws(() => namesUnder(dir), { code })
      assert.equal(calls(), 50)
    })
    await t.test('맨 위', (t) => {
      const calls = failing(t, code, dir, Infinity)
      assert.throws(() => namesUnder(dir), { code })
      assert.equal(calls(), 1)
    })
  })
}
