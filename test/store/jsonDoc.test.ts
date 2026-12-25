import assert from 'node:assert/strict'
import fs, { chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { ensureDir, isRecord, JsonDoc, type DocSpec, type Problem } from '../../src/main/store/jsonDoc'
import { Queue } from '../../src/main/store/queue'
import { tempDir, unixModes } from '../helpers/temp'

interface Data {
  items: string[]
}

const spec = (path: string, more: Partial<DocSpec<Data>> = {}): DocSpec<Data> => ({
  path,
  version: 1,
  parse: (raw) => (Array.isArray(raw['items']) ? { items: raw['items'].map(String) } : null),
  serialize: (data) => data,
  fallback: () => ({ items: [] }),
  ...more
})

function open(path: string, more: Partial<DocSpec<Data>> = {}) {
  const problems: Problem[] = []
  const doc = new JsonDoc(spec(path, more))
  doc.load((p) => problems.push(p))
  return { doc, problems }
}

test('폴더는 700, 파일은 600', async () => {
  const dir = join(tempDir(), 'data')
  ensureDir(dir)
  const { doc } = open(join(dir, 'a.json'))
  await doc.save({ items: ['x'] })
  if (unixModes) assert.equal(statSync(dir).mode & 0o777, 0o700)
  if (unixModes) assert.equal(statSync(join(dir, 'a.json')).mode & 0o777, 0o600)
  assert.deepEqual(open(join(dir, 'a.json')).doc.data, { items: ['x'] })
})

test('쓰는 도중에 실패하면 원래 파일과 값이 그대로이고 임시 파일이 안 남는다', async () => {
  const dir = tempDir()
  const path = join(dir, 'a.json')
  await open(path).doc.save({ items: ['old'] })
  const { doc } = open(path, {
    write: async (handle, text) => {
      await handle.writeFile(text.slice(0, 5))
      throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    }
  })
  await assert.rejects(doc.save({ items: ['new'] }), { code: 'ENOSPC' })
  assert.deepEqual(doc.data, { items: ['old'] })
  assert.deepEqual(open(path).doc.data, { items: ['old'] })
  assert.deepEqual(readdirSync(dir), ['a.json'])
})

test('쓰다가 꺼져 남은 임시 파일은 읽을 때 지운다', () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'a.json.tmp-abc'), '{')
  open(join(dir, 'a.json'))
  assert.deepEqual(readdirSync(dir), [])
})

for (const [label, content, mark] of [
  ['깨진 JSON', '{"version":1,"items":[', 'broken'],
  ['모양이 틀린 파일', '{"version":1,"items":3}', 'broken'],
  ['버전이 없는 파일', '{"items":[]}', 'broken'],
  ['배열', '[]', 'broken'],
  ['더 새 형식', '{"version":2,"items":["future"]}', 'newer']
] as const) {
  test(`${label}: 덮어쓰지 않고 옮긴 뒤 알린다`, async () => {
    const dir = tempDir()
    const path = join(dir, 'a.json')
    writeFileSync(path, content)
    const { doc, problems } = open(path)
    assert.equal(doc.state, 'moved')
    assert.deepEqual(doc.data, { items: [] })
    assert.equal(problems.length, 1)
    const moved = readdirSync(dir).filter((f) => f.startsWith(`a.json.${mark}-`))
    assert.equal(moved.length, 1)
    assert.equal(readFileSync(join(dir, moved[0]!), 'utf8'), content)
    assert.match(problems[0]!.body, new RegExp(moved[0]!.replaceAll('.', '\\.')))
    await doc.save({ items: ['new'] })
    assert.equal(readFileSync(join(dir, moved[0]!), 'utf8'), content)
  })
}

test('옛 형식은 백업을 남기고 바꾼다', () => {
  const dir = tempDir()
  const path = join(dir, 'a.json')
  writeFileSync(path, '{"version":1,"names":["a"]}')
  const { doc, problems } = open(path, {
    version: 2,
    migrations: { 1: (old) => ({ ...old, items: isRecord(old) ? old['names'] : [] }) }
  })
  assert.deepEqual(doc.data, { items: ['a'] })
  assert.deepEqual(problems, [])
  assert.equal(readFileSync(`${path}.v1.backup`, 'utf8'), '{"version":1,"names":["a"]}')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).version, 2)
})

test('읽을 수 없는 파일은 저장을 막는다', { skip: !unixModes ? 'Windows에는 읽기 권한을 빼는 chmod가 없음' : process.getuid?.() === 0 }, async () => {
  const path = join(tempDir(), 'a.json')
  writeFileSync(path, '{"version":1,"items":["keep"]}')
  chmodSync(path, 0o000)
  const { doc, problems } = open(path)
  assert.equal(doc.state, 'blocked')
  assert.equal(problems.length, 1)
  await assert.rejects(doc.save({ items: [] }), { code: 'EBLOCKED' })
  chmodSync(path, 0o600)
  assert.match(readFileSync(path, 'utf8'), /keep/)
})

test('겹친 쓰기는 순서대로, 마지막 값이 남는다', async () => {
  const path = join(tempDir(), 'a.json')
  const { doc } = open(path)
  await Promise.all(Array.from({ length: 30 }, (_, i) => doc.save({ items: [String(i)] })))
  assert.deepEqual(open(path).doc.data, { items: ['29'] })
})

test('Queue는 실패한 일 뒤에도 순서대로 하고, idle은 다 끝날 때까지 기다린다', async () => {
  const queue = new Queue()
  const done: number[] = []
  void queue.run(async () => {
    await new Promise((r) => setTimeout(r, 20))
    done.push(1)
  })
  queue.run(() => Promise.reject(new Error('x'))).catch(() => done.push(2))
  void queue.run(() => done.push(3))
  await queue.idle()
  assert.deepEqual(done, [1, 2, 3])
  assert.equal(queue.busy, false)
})

test('백업을 쓰다 실패하고 지우기까지 실패해도 원래 까닭을 말한다', () => {
  const path = join(tempDir(), 'a.json')
  writeFileSync(path, '{"version":1,"items":["a"]}')
  const { writeFileSync: write, unlinkSync: unlink } = fs
  const fail = (code: string) => () => {
    throw Object.assign(new Error(code), { code })
  }
  Object.assign(fs, { writeFileSync: fail('ENOSPC'), unlinkSync: fail('EBUSY') })
  syncBuiltinESMExports()
  try {
    const { doc, problems } = open(path, { version: 2, migrations: { 1: (old) => old } })
    assert.equal(doc.state, 'blocked')
    assert.match(problems[0]!.body, /공간/)
  } finally {
    Object.assign(fs, { writeFileSync: write, unlinkSync: unlink })
    syncBuiltinESMExports()
  }
})
