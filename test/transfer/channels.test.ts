// 연결 하나에 여는 채널이 서버의 상한(sshd의 MaxSessions) 안이다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { boxed } from './setup'
import { stops } from './stuck'

const FILES = 300
const name = (n: number): string => `f${String(n).padStart(3, '0')}`

/** 300개가 든 폴더를 덮어쓰다 끊고, 저절로 이어서 끝낸다 */
async function cutFolderOverwrite(t: TestContext, how: 'cut' | 'silent' | 'none', maxSessions?: number) {
  const s = await boxed(t, { online: () => true, retryMs: [200], busyRetryMs: 300, replaceWait: { pollMs: 100, maxMs: 15_000 }, idleMs: () => 60_000 }, { bin: true, slow: { delayMs: maxSessions === undefined ? 30 : 5 }, maxSessions })
  const flag = join(s.server.box, 'slow')
  mkdirSync(join(s.server.box, 'bin'), { recursive: true })
  // 첫 덮어쓰기가 서버에서 잠깐 돈다
  writeFileSync(join(s.server.box, 'bin', 'cat'), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\nif [ -e "${flag}" ]; then /bin/rm -f "${flag}"; /bin/sleep 2; fi\nexec /bin/cat "$@"\n`, { mode: 0o755 })
  const from = join(s.into, 'many')
  mkdirSync(from)
  mkdirSync(s.at('many'))
  for (let n = 0; n < FILES; n++) {
    writeFileSync(join(from, name(n)), `new ${n} ${'n'.repeat(2000)}`)
    writeFileSync(s.at('many', name(n)), 'old')
  }
  writeFileSync(flag, '')
  const look = ok(await s.transfers.lookUpload(s.id, s.at(), [from]))
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key, existing }) => ({ key, do: existing === 'dir' ? ('merge' as const) : ('overwrite' as const) }))))
  const line = () => s.transfers.list()[0]!
  await until(() => line().finishing === true, '덮어쓰는 중', 20_000)
  if (how !== 'none') {
    if (how === 'cut') s.proxy!.cut()
    else s.proxy!.freeze()
    await stops(() => line().state === 'paused', '멈춤', 30_000)
  }
  await until(() => !['paused', 'running', 'waiting'].includes(line().state), '이어서 끝남', 60_000)
  const wrong = [...Array(FILES).keys()].filter((n) => !readFileSync(s.at('many', name(n)), 'utf8').startsWith(`new ${n} `))
  return { s, line: line(), wrong }
}

// 저마다 자기 서버를 써서 나란히 돌린다
describe('채널의 상한', { concurrency: true }, () => {
  test('300개 폴더를 덮어쓰다 끊기고 이어도, 모두 새 내용이 되고 묻거나 실패하지 않는다', { skip: skipBoxed, timeout: 180_000 }, async (t) => {
    const { line, wrong } = await cutFolderOverwrite(t, 'cut')
    assert.deepEqual([line.state, line.message, line.ask, wrong.length], ['done', undefined, undefined, 0])
  })

  test('말없이 죽은 연결에서도 같다', { skip: skipBoxed, timeout: 180_000 }, async (t) => {
    const { line, wrong } = await cutFolderOverwrite(t, 'silent')
    assert.deepEqual([line.state, line.message, line.ask, wrong.length], ['done', undefined, undefined, 0])
  })

  // SFTP 채널이 자리를 다 쥐면 글을 돌릴 채널이 없다. 곧 덜 열고 다시 한다
  test('채널을 3개만 주는 서버에서는 끊기지 않아도 끝까지 된다', { skip: skipBoxed, timeout: 180_000 }, async (t) => {
    const { line, wrong } = await cutFolderOverwrite(t, 'none', 3)
    assert.deepEqual([line.state, line.message, line.ask, wrong.length], ['done', undefined, undefined, 0])
  })

  for (const max of [2, 3]) {
    test(`채널을 ${max}개만 주는 서버에서도 끝까지 된다`, { skip: skipBoxed, timeout: 180_000 }, async (t) => {
      const { line, wrong } = await cutFolderOverwrite(t, 'cut', max)
      assert.deepEqual([line.state, line.message, line.ask, wrong.length], ['done', undefined, undefined, 0])
    })
  }
})
