// 껐다 켠 뒤에 이어 하기. 강제로 꺼지는 것은 따로 띄운 node 프로세스를 SIGKILL한다
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test, type TestContext } from 'node:test'
import type { Transfer } from '../../src/shared/models/transfer'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { boxed } from './setup'
import { stops } from './stuck'

const skip = process.platform === 'win32'
const MB = 1024 * 1024
const SIZE = 24 * MB
const slow = { rate: 20 * MB, downRate: 20 * MB }
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

async function ready(t: TestContext) {
  const s = await boxed(t, { resumeMin: MB }, { slow })
  const options = { dataDir: s.dir, saveMs: 50, resumeMin: MB }
  /** 저장하는 앱 */
  const app = s.reopen(options)
  t.after(() => app.closeAll())
  const state = (): string => readFileSync(join(s.dir, 'transfers', 'state.json'), 'utf8')
  return { s, app, options, state }
}

/** 자식 프로세스. 한 줄마다 JSON을 받는다 */
function child(t: TestContext, spec: object) {
  const process_ = spawn(process.execPath, ['--import', './test/helpers/register.mjs', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'test/transfer/resume-child.ts', JSON.stringify(spec)], { stdio: ['ignore', 'pipe', 'pipe'] })
  const said: unknown[] = []
  let errors = ''
  createInterface({ input: process_.stdout }).on('line', (line) => said.push(JSON.parse(line)))
  process_.stderr.on('data', (data) => (errors += data))
  const exited = new Promise<void>((resolve) => process_.on('close', () => resolve()))
  t.after(() => void process_.kill('SIGKILL'))
  const last = <T>(pick: (value: any) => T | undefined): T | undefined => said.map(pick).findLast((value) => value !== undefined)
  return { kill: async () => (process_.kill('SIGKILL'), await exited), exited, last, errors: () => errors }
}

/** 반쯤 옮겼을 때 죽이고, 새 프로세스가 이어 한다 */
async function killAndResume(t: TestContext, s: Awaited<ReturnType<typeof ready>>['s'], start: object) {
  await s.data.idle()
  const spec = { dir: s.dir, home: s.home, serverId: s.id }
  const first = child(t, { ...spec, start })
  const bytes = (): number => first.last((value) => (Array.isArray(value) ? (value as Transfer[])[0]?.bytesDone : undefined)) ?? 0
  await until(() => bytes() >= SIZE / 2, `반쯤 ${first.errors()}`, 20_000)
  // 적을 틈
  await new Promise((done) => setTimeout(done, 200))
  await first.kill()
  const before = { ...s.proxy!.moved }
  const second = child(t, spec)
  await second.exited
  const restored = second.last((value) => (value as { restored?: Transfer[] }).restored)
  const end = second.last((value) => (value as { end?: Transfer[] }).end)
  assert.ok(restored && end, second.errors())
  return { restored, end, moved: { up: s.proxy!.moved.up - before.up, down: s.proxy!.moved.down - before.down } }
}

test('끄고 다시 켜면 "멈춤"으로 남고, 누르기 전에는 잇지 않고, 누르면 받은 데부터 받는다', { skip }, async (t) => {
  const { s, app, options, state } = await ready(t)
  writeFileSync(s.at('big'), randomBytes(SIZE))
  const look = ok(await app.look(s.id, [s.at('big')]))
  ok(await app.start(s.id, look.ticket, []))
  await until(() => app.list()[0]!.bytesDone >= SIZE / 2, '반쯤')
  app.closeAll()
  await app.idle()
  assert.equal(statSync(join(s.dir, 'transfers', 'state.json')).mode & 0o777, 0o600)
  assert.ok(!state().includes('PRIVATE KEY'))
  const parts = (): string[] => s.files().filter((name) => name.endsWith('.part'))
  assert.equal(parts().length, 1)

  const again = s.reopen(options)
  t.after(() => again.closeAll())
  await again.loaded
  const [line] = again.list()
  assert.deepEqual([line!.state, line!.auto, line!.name], ['paused', undefined, 'big'])
  assert.ok(line!.bytesDone > SIZE / 3, `${line!.bytesDone}`)
  // 연결됐다고 해도 누른 것이 아니면 잇지 않는다
  again.connected(s.id)
  await new Promise((done) => setTimeout(done, 200))
  assert.equal(again.list()[0]!.state, 'paused')
  const before = s.proxy!.moved.down
  again.resume(line!.id)
  await until(() => again.list()[0]!.state === 'done', '다 받음', 20_000)
  assert.equal(sha(s.local('big')), sha(s.at('big')))
  assert.deepEqual(s.files(), ['big'])
  assert.ok(s.proxy!.moved.down - before < SIZE / 2 + 4 * MB, `다시 받은 양 ${s.proxy!.moved.down - before}`)
  again.closeAll()
  await again.idle()
  // 끝난 것은 남기지 않는다
  assert.deepEqual([JSON.parse(state()).lines, readdirSync(join(s.dir, 'transfers'))], [[], ['state.json']])
})

test('강제로 꺼져도 새 프로세스가 받은 데부터 이어 받는다', { skip, timeout: 150_000 }, async (t) => {
  const { s } = await ready(t)
  writeFileSync(s.at('big'), randomBytes(SIZE))
  const { restored, end, moved } = await killAndResume(t, s, { paths: [s.at('big')], answers: [] })
  assert.deepEqual(restored.map((line) => [line.state, line.auto]), [['paused', undefined]])
  assert.deepEqual(end.map((line) => [line.state, line.message]), [['done', undefined]])
  assert.equal(sha(s.local('big')), sha(s.at('big')))
  assert.deepEqual(s.files(), ['big'])
  assert.ok(moved.down < SIZE / 2 + 4 * MB, `다시 받은 양 ${moved.down}`)
})

test('강제로 꺼져도 올리던 덮어쓰기를 이어서 덮는다', { skip, timeout: 150_000 }, async (t) => {
  const { s } = await ready(t)
  const local = join(tempDir(), 'big')
  writeFileSync(local, randomBytes(SIZE))
  const dest = join(s.server.box, 'dest')
  mkdirSync(dest)
  writeFileSync(join(dest, 'big'), 'old')
  const { end, moved } = await killAndResume(t, s, { paths: [local], folder: dest, answers: [{ key: 0, do: 'overwrite' }] })
  assert.deepEqual(end.map((line) => [line.state, line.message]), [['done', undefined]])
  assert.equal(sha(join(dest, 'big')), sha(local))
  assert.deepEqual(readdirSync(dest), ['big'])
  assert.ok(moved.up < SIZE / 2 + 4 * MB, `다시 올린 양 ${moved.up}`)
})

test('이미 같은 파일이 있는데 이름 바꿔서 받다가 강제로 꺼지면, 이어 할 때 정말로 받는다', { skip, timeout: 150_000 }, async (t) => {
  const { s } = await ready(t)
  const data = randomBytes(SIZE)
  writeFileSync(s.at('big'), data)
  writeFileSync(s.local('big'), data)
  for (const path of [s.at('big'), s.local('big')]) utimesSync(path, 1_700_000_000, 1_700_000_000)
  const { end } = await killAndResume(t, s, { paths: [s.at('big')], answers: [{ key: 0, do: 'rename', name: 'copy' }] })
  assert.deepEqual(end.map((line) => [line.state, line.message]), [['done', undefined]])
  assert.equal(sha(s.local('copy')), sha(s.at('big')))
  assert.deepEqual(s.files(), ['big', 'copy'])
  assert.ok(!existsSync(s.local('copy (2)')))
})

test('이어 할 때 받는 폴더가 없으면 말하고 멈춘 채로, 돌아오면 이어 받는다. 화면에는 이 PC의 경로가 가지 않는다', { skip }, async (t) => {
  const { s, app, options } = await ready(t)
  writeFileSync(s.at('big'), randomBytes(SIZE))
  const look = ok(await app.look(s.id, [s.at('big')]))
  ok(await app.start(s.id, look.ticket, []))
  await until(() => app.list()[0]!.bytesDone >= SIZE / 2, '반쯤')
  app.closeAll()
  await app.idle()
  const away = `${s.into}-away`
  renameSync(s.into, away)
  const again = s.reopen(options)
  t.after(() => again.closeAll())
  await again.loaded
  const [line] = again.list()
  // 되살린 멈춘 줄은 한 번만 알려 준다
  assert.deepEqual((await again.takeRestored()).map((one) => [one.id, one.state, one.auto]), [[line!.id, 'paused', undefined]])
  assert.deepEqual(await again.takeRestored(), [])
  again.resume(line!.id)
  await until(() => again.list()[0]!.message !== undefined, '까닭')
  assert.deepEqual([again.list()[0]!.state, again.list()[0]!.auto], ['paused', undefined])
  assert.match(again.list()[0]!.message!, /받는 폴더가 없어요/)
  assert.ok(!JSON.stringify(again.list()).includes(s.into))
  renameSync(away, s.into)
  again.resume(line!.id)
  await until(() => again.list()[0]!.state === 'done', '다 받음', 20_000)
  assert.equal(sha(s.local('big')), sha(s.at('big')))
})

test('작은 파일을 덮던 줄을 둔 채 껐다 켜도 서버에 빈 임시 폴더가 남지 않는다', { skip }, async (t) => {
  const s = await boxed(t, { resumeMin: MB }, { slow: { rate: 400_000 } })
  const options = { dataDir: s.dir, saveMs: 50, resumeMin: MB }
  const app = s.reopen(options)
  t.after(() => app.closeAll())
  const local = join(tempDir(), 'conf')
  writeFileSync(local, randomBytes(800_000))
  writeFileSync(s.at('conf'), 'old')
  const look = ok(await app.lookUpload(s.id, s.at(), [local]))
  ok(await app.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'overwrite' }]))
  await until(() => app.list()[0]!.bytesDone > 100_000, '올리는 중', 20_000)
  // 끊겨서 멈춘 뒤에 끈다(이어 붙이기에는 적어 임시 파일 없이 적힌다)
  s.proxy!.cut()
  await stops(() => app.list()[0]!.state === 'paused', '멈춤')
  app.closeAll()
  await app.idle()
  const folders = (): string[] => readdirSync(s.at()).filter((name) => name.startsWith('.infradesk-'))
  assert.equal(folders().length, 1)

  const again = s.reopen(options)
  t.after(() => again.closeAll())
  await again.loaded
  again.resume(again.list()[0]!.id)
  await until(() => again.list()[0]!.state === 'done', '다 올림', 20_000)
  await until(() => folders().length === 0, '남은 폴더를 치움')
  assert.equal(sha(s.at('conf')), sha(local))
  assert.deepEqual(readdirSync(s.at()), ['conf'])
})

test('적을 것이 없는 채로 끄면 저장을 세우지 않는다. 옮기던 중이면 세운다', { skip }, async (t) => {
  const { s, app, options, state } = await ready(t)
  const quit = async (running: typeof app): Promise<boolean> => {
    running.closeAll()
    const { saving } = running
    await running.idle()
    return saving
  }
  // 전송을 한 번도 안 한 앱
  const fresh = s.reopen({ ...options, dataDir: tempDir() })
  await fresh.loaded
  await fresh.idle()
  assert.equal(await quit(fresh), false)

  writeFileSync(s.at('small'), 'small')
  const look = ok(await app.look(s.id, [s.at('small')]))
  ok(await app.start(s.id, look.ticket, []))
  await until(() => app.list()[0]!.state === 'done' && !app.saving && JSON.parse(state()).lines.length === 0, '다 적음', 20_000)
  await app.idle()
  assert.equal(await quit(app), false)

  // 옮기는 중이어도 디스크가 지금과 같으면 세우지 않는다. 처음에 적은 뒤로는 끌 때까지 적지 않게 해서 늘 적을 것이 있게 한다
  const again = s.reopen({ ...options, saveMs: 60_000 })
  t.after(() => again.closeAll())
  await again.loaded
  await again.idle()
  writeFileSync(s.at('big'), randomBytes(SIZE))
  const big = ok(await again.look(s.id, [s.at('big')]))
  ok(await again.start(s.id, big.ticket, []))
  await until(() => again.list()[0]!.bytesDone >= SIZE / 4, '얼마쯤')
  assert.equal(await quit(again), true)
  const { lines } = JSON.parse(state()) as { lines: { bytesDone: number }[] }
  assert.equal(lines.length, 1)
  assert.ok(lines[0]!.bytesDone >= SIZE / 4, String(lines[0]!.bytesDone))
})

test('올리던 줄의 적어 둔 폴더가 계획의 폴더와 다르면 그 줄을 버린다', { skip }, async (t) => {
  const { s, app, options, state } = await ready(t)
  const local = join(tempDir(), 'big')
  writeFileSync(local, randomBytes(SIZE))
  const dest = join(s.server.box, 'dest')
  mkdirSync(dest)
  const look = ok(await app.lookUpload(s.id, dest, [local]))
  ok(await app.start(s.id, look.ticket, []))
  await until(() => app.list()[0]!.bytesDone >= SIZE / 4, '얼마쯤')
  app.closeAll()
  await app.idle()
  const saved = JSON.parse(state()) as { lines: Record<string, unknown>[] }
  assert.equal(saved.lines[0]!['folder'], dest)
  saved.lines[0]!['folder'] = s.server.box
  writeFileSync(join(s.dir, 'transfers', 'state.json'), JSON.stringify(saved))

  const again = s.reopen(options)
  t.after(() => again.closeAll())
  await again.loaded
  assert.deepEqual(again.list(), [])
})
