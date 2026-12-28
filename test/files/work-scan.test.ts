// 파일 작업: 삭제하기 전에 훑는 글: 멈추는 것과 root 로그인. 임시 폴더(상자) 밖에 쓰지 못하는 sshd에서만 돈다(boxed-sshd.ts)
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { skipBoxed } from '../helpers/boxed-sshd'
import { code, ok } from '../helpers/files'
import { practice } from '../helpers/work'

const skip = skipBoxed
const mac = process.platform === 'darwin'

async function stuck(t: TestContext, options: Parameters<typeof practice>[2] = {}) {
  const s = await practice(t, { bin: true }, options)
  mkdirSync(join(s.box, 'bin'))
  const pids = join(s.box, 'pids')
  for (const name of ['find', 'du']) writeFileSync(join(s.box, 'bin', name), `#!/bin/sh\necho $$ >> '${pids}'\nexec sleep 60\n`, { mode: 0o755 })
  mkdirSync(s.at('deep'))
  s.write('deep/a')
  const started = (): number[] => (existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : [])
  const alive = (pid: number): boolean => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  const wait = async (done: () => boolean, what: string): Promise<void> => {
    for (let i = 0; i < 500 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(done(), what)
  }
  return { ...s, started, begun: () => wait(() => started().length > 0, '시작하지 않았어요'), gone: () => wait(() => !started().some(alive), '서버에 남아 있어요') }
}

test('훑는 글은 시간을 넘기면 서버에서도 멈춘다', { skip }, async (t) => {
  const s = await stuck(t, { countMs: 1500 })
  ok(await s.work.removeLook(s.id, [s.at('deep')]))
  await s.begun()
  await s.gone()
})

test('훑는 글은 창을 닫거나 끊기면 서버에서도 멈춘다', { skip }, async (t) => {
  for (const stop of ['drop', 'cut'] as const) {
    const s = await stuck(t, { countMs: 3000 })
    const look = ok(await s.work.removeLook(s.id, [s.at('deep')]))
    await s.gone()
    const before = s.started().length
    const counting = s.work.removeCount(s.id, look.ticket)
    await s.begun()
    for (let i = 0; i < 300 && s.started().length === before; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(s.started().length > before)
    if (stop === 'drop') s.work.removeDrop(s.id)
    else s.files.closeAll()
    const began = Date.now()
    await s.gone()
    assert.ok(Date.now() - began < 2000, stop)
    await counting
  }
})

test('root 로그인은 훑기가 시간을 넘겨도, uid를 몰라도 지우지 않는 곳이 더 많다. 이름도 바꾸지 않는다', { skip: skip || !mac }, async (t) => {
  for (const id of ['echo 0', 'exit 1']) {
    const s = await stuck(t, { countMs: 1 })
    writeFileSync(join(s.box, 'bin', 'id'), `#!/bin/sh\n${id}\n`, { mode: 0o755 })
    // 세기 전에 거절하는 것만 시스템 폴더로 본다. 훑는 글은 가지 않는다
    for (const path of ['/usr/share', '/private/etc/ssh']) {
      const removed = await s.work.removeLook(s.id, [path])
      const renamed = await s.work.rename(s.id, path, 'idr-renamed')
      assert.deepEqual([code(removed), code(renamed), !renamed.ok && /앱에서는 이름을 바꾸지 않아요/.test(renamed.message)], ['protected', 'protected', true], `${id} ${path}`)
    }
    assert.deepEqual(s.started(), [])
  }
})

test('계정을 묻다가 시간을 넘기면 명령을 막은 계정으로 여기지 않고 그만둔다', { skip }, async (t) => {
  const s = await practice(t, { bin: true }, { uidMs: 500 })
  mkdirSync(join(s.box, 'bin'))
  writeFileSync(join(s.box, 'bin', 'id'), '#!/bin/sh\nexec sleep 3\n', { mode: 0o755 })
  s.write('a')
  const result = await s.work.removeLook(s.id, [s.at('a')])
  assert.deepEqual([code(result), !result.ok && /제때 답하지 않아서/.test(result.message), existsSync(s.at('a'))], ['failed', true, true])
})

test('삭제하려고 살펴보는 중에 취소하면 그만두고, 훑는 글도 서버에서 멈춘다', { skip }, async (t) => {
  const s = await stuck(t, { countMs: 20_000 })
  // 부른 바로 뒤
  const early = s.work.removeLook(s.id, [s.at('deep')])
  s.work.removeDrop(s.id)
  assert.equal(code(await early), 'cancelled')
  const looking = s.work.removeLook(s.id, [s.at('deep')])
  await s.begun()
  const began = Date.now()
  s.work.removeDrop(s.id)
  assert.equal(code(await looking), 'cancelled')
  assert.ok(Date.now() - began < 2000)
  await s.gone()
})
