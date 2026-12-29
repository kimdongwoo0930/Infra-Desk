// 새 폴더를 올리다 끄거나 강제로 꺼져도, 이어서 끝낸 뒤 서버에 우리 임시 파일이 남지 않는다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test, type TestContext } from 'node:test'
import type { Transfer } from '../../src/shared/models/transfer'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { boxed } from './setup'

const FILES = 150
const MB = 1024 * 1024

async function folder(t: TestContext) {
  const s = await boxed(t, {}, { slow: { delayMs: 10, rate: 3 * MB } })
  const from = join(s.into, 'photos')
  mkdirSync(from)
  const content = randomBytes(60_000)
  for (let n = 0; n < FILES; n++) writeFileSync(join(from, `f${n}`), content)
  const check = (): void => {
    const names = readdirSync(s.at('photos'))
    assert.deepEqual(names.filter((name) => name.includes('infradesk-')), [])
    assert.equal(names.length, FILES)
    assert.ok(readFileSync(s.at('photos', 'f149')).equals(content))
  }
  return { s, from, check }
}

test('끄고 다시 켜서 이어 하면 남지 않는다', { skip: skipBoxed, timeout: 90_000 }, async (t) => {
  const { s, from, check } = await folder(t)
  const options = { dataDir: s.dir, saveMs: 3000, online: () => true, idleMs: () => 60_000 }
  // 여러 번 끄면서 끝까지
  let app = s.reopen(options)
  t.after(() => app.closeAll())
  await app.loaded
  const look = ok(await app.lookUpload(s.id, s.at(), [from]))
  ok(await app.start(s.id, look.ticket, []))
  for (const done of [20, 60, 100]) {
    await until(() => app.list()[0]!.filesDone >= done, `${done}개`, 30_000)
    app.closeAll()
    await app.idle()
    app = s.reopen(options)
    await app.loaded
    app.resume(app.list()[0]!.id)
  }
  await until(() => app.list()[0]!.state === 'done', `끝(${app.list()[0]!.state})`, 30_000)
  await until(() => !readdirSync(s.at('photos')).some((name) => name.includes('infradesk-')), '치움', 10_000).catch(() => {})
  check()
})

test('강제로 꺼지고 이어서 끝내면 남지 않는다', { skip: skipBoxed, timeout: 90_000 }, async (t) => {
  const { s, from, check } = await folder(t)
  await s.data.idle()
  const spec = { dir: s.dir, home: s.home, serverId: s.id, saveMs: 3000 }
  const child = (more: object) => {
    const process_ = spawn(process.execPath, ['--import', './test/helpers/register.mjs', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'test/transfer/resume-child.ts', JSON.stringify({ ...spec, ...more })], { stdio: ['ignore', 'pipe', 'pipe'] })
    const said: unknown[] = []
    let errors = ''
    createInterface({ input: process_.stdout }).on('line', (line) => said.push(JSON.parse(line)))
    process_.stderr.on('data', (data) => (errors += data))
    const exited = new Promise<void>((resolve) => process_.on('close', () => resolve()))
    t.after(() => void process_.kill('SIGKILL'))
    return { process_, exited, line: () => (said.findLast(Array.isArray) as Transfer[] | undefined)?.[0], errors: () => errors, end: () => said.findLast((value: any) => value.end) as { end: Transfer[] } | undefined }
  }
  for (const [n, done] of [20, 60, 100].entries()) {
    const one = child(n === 0 ? { start: { kind: 'upload', paths: [from], folder: s.at(), answers: [] } } : {})
    await until(() => (one.line()?.filesDone ?? 0) >= done, `${done}개 ${one.errors()}`, 30_000)
    one.process_.kill('SIGKILL')
    await one.exited
  }
  const last = child({})
  await last.exited
  assert.equal(last.end()?.end[0]?.state, 'done', `${last.errors()} ${JSON.stringify(last.end())}`)
  check()
})

test('만들기 앞서 적은 것만 남은 채 꺼져도, 그 뒤에 이름까지 받은 파일을 다시 올리지 않는다', { skip: skipBoxed, timeout: 60_000 }, async (t) => {
  const s = await boxed(t, {}, { slow: { delayMs: 60, rate: MB } })
  const from = join(s.into, 'photos')
  mkdirSync(from)
  for (let n = 0; n < 4; n++) writeFileSync(join(from, `f${n}`), randomBytes(60_000))
  // 저장이 늦어 다음 저장이 오지 않는다
  const options = { dataDir: s.dir, saveMs: 60_000, online: () => true, idleMs: () => 60_000 }
  let app = s.reopen(options)
  t.after(() => app.closeAll())
  await app.loaded
  const look = ok(await app.lookUpload(s.id, s.at(), [from]))
  ok(await app.start(s.id, look.ticket, []))
  const saved = join(s.dir, 'transfers')
  const then = join(s.dir, 'then')
  /** 만들기 앞서 적은 때: 옮기던 것이 있고 도중의 값은 없다 */
  const making = (): boolean => {
    try {
      const state = JSON.parse(readFileSync(join(saved, 'state.json'), 'utf8'))
      return state.left?.[0]?.[1]?.length > 0 && state.lines[0].ledger.partials.length === 0
    } catch {
      return false
    }
  }
  await until(making, '만들기 전 저장', 20_000)
  cpSync(saved, then, { recursive: true })
  await until(() => app.list()[0]!.state === 'done', '끝', 30_000)
  app.closeAll()
  await app.idle()
  rmSync(saved, { recursive: true })
  cpSync(then, saved, { recursive: true })

  app = s.reopen(options)
  await app.loaded
  app.resume(app.list()[0]!.id)
  await until(() => !['waiting', 'running', 'paused'].includes(app.list()[0]!.state), '이어서', 30_000)
  assert.deepEqual([app.list()[0]!.state, app.list()[0]!.message], ['done', undefined])
  assert.deepEqual(readdirSync(s.at('photos')).sort(), ['f0', 'f1', 'f2', 'f3'])
})
