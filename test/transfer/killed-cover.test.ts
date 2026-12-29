// 덮어쓰는 중에 앱이 강제로 꺼져도, 이어서 끝낸 뒤 서버에 우리 것이 남지 않는다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test, type TestContext } from 'node:test'
import type { Transfer } from '../../src/shared/models/transfer'
import { skipBoxed } from '../helpers/boxed-sshd'
import { until } from '../helpers/pool'
import { namesUnder } from '../helpers/tree'
import { boxed } from './setup'

const FILES = 300

/** 자식 프로세스. 한 줄마다 JSON을 받는다 */
function child(t: TestContext, spec: object) {
  const process_ = spawn(process.execPath, ['--import', './test/helpers/register.mjs', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'test/transfer/resume-child.ts', JSON.stringify(spec)], { stdio: ['ignore', 'pipe', 'pipe'] })
  const said: unknown[] = []
  let errors = ''
  createInterface({ input: process_.stdout }).on('line', (line) => said.push(JSON.parse(line)))
  process_.stderr.on('data', (data) => (errors += data))
  const exited = new Promise<void>((resolve) => process_.on('close', () => resolve()))
  t.after(() => void process_.kill('SIGKILL'))
  const line = (): Transfer | undefined => (said.findLast(Array.isArray) as Transfer[] | undefined)?.[0]
  return { kill: async () => (process_.kill('SIGKILL'), await exited), exited, line, end: () => said.findLast((value: any) => value.end) as { end: Transfer[] } | undefined, errors: () => errors }
}

test('300개 폴더를 덮어쓰다 강제로 꺼지고 이어서 끝내면, .infradesk-가 남지 않는다', { skip: skipBoxed, timeout: 90_000 }, async (t) => {
  const s = await boxed(t, {}, { slow: { delayMs: 40, rate: 1024 * 1024 } })
  const from = join(s.into, 'many')
  mkdirSync(from)
  mkdirSync(s.at('many'))
  const text = (n: number): string => `new ${n} ${'n'.repeat(9000)}`
  for (let n = 0; n < FILES; n++) {
    writeFileSync(join(from, `f${n}`), text(n))
    writeFileSync(s.at('many', `f${n}`), 'old')
  }
  await s.data.idle()
  // 앱처럼 띄엄띄엄 적는다. 마지막으로 적은 뒤에 올린 것은 모른다
  const spec = { dir: s.dir, home: s.home, serverId: s.id, saveMs: 3000 }
  const answers = 'merge-overwrite'
  // 덮는 중에 두 번 죽인다
  for (const [n, done] of [40, 130].entries()) {
    const one = child(t, n === 0 ? { ...spec, start: { kind: 'upload', paths: [from], folder: s.at(), answers } } : spec)
    await until(() => (one.line()?.filesDone ?? 0) >= done && one.line()?.finishing === true, `덮는 중 ${one.errors()}`, 30_000)
    await one.kill()
  }

  const second = child(t, spec)
  await second.exited
  assert.equal(second.end()?.end[0]?.state, 'done', `${second.errors()} ${JSON.stringify(second.end())}`)
  assert.deepEqual([...Array(FILES).keys()].filter((n) => readFileSync(s.at('many', `f${n}`), 'utf8') !== text(n)), [])
  const left = namesUnder(s.at()).filter((name) => name.includes('.infradesk-'))
  assert.deepEqual(left.sort(), [])
  assert.deepEqual(readdirSync(join(s.dir, 'transfers')).filter((name) => name.includes('.tmp')), [])
})
