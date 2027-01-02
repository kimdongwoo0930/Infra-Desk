// 다시 붙는 글: 바로 가기인지 본 뒤 들어가기까지의 틈에 남이 바꿔 놓아도 남의 폴더를 읽거나 지우지 않는다
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { reattachScript } from '../../src/main/commands/containers/common/detach'
import { tempDir } from '../helpers/temp'

const skip = process.platform === 'win32'

test('폴더와 바로 가기가 번갈아 놓여도 남의 것을 읽지도 지우지도 않는다', { skip }, async (t) => {
  const at = `/tmp/infradesk-pull.sw${process.pid}`
  const victim = join(tempDir(), 'other')
  const put = (): void => {
    mkdirSync(victim, { mode: 0o700, recursive: true })
    writeFileSync(join(victim, 'out'), 'OTHER-SECRET\n')
    writeFileSync(join(victim, 'rc'), '0\n')
  }
  put()
  const loop = spawn('/usr/bin/perl', ['-e', 'my ($v, $at) = @ARGV; while (1) { symlink($v, $at); unlink($at); mkdir($at, 0755); rmdir($at) }', victim, at], { stdio: 'ignore' })
  t.after(async () => {
    const gone = new Promise((resolve) => loop.once('exit', resolve))
    loop.kill()
    await gone
    rmSync(at, { recursive: true, force: true })
  })
  const { script } = reattachScript({ dirs: [], system: [], owners: [0], rootSocket: '/x' }, at, false).script
  const until = Date.now() + 6000
  for (let i = 0; i < 300 && Date.now() < until; i++) {
    const got = spawnSync('/bin/sh', ['-c', script], { input: 'ok\n', encoding: 'utf8', timeout: 4000 })
    assert.doesNotMatch(got.stdout, /OTHER-SECRET/, `${i}번째`)
    assert.ok(existsSync(join(victim, 'out')), `${i}번째에 남의 것을 지웠어요`)
  }
})
