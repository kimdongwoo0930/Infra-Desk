// [Tailscale 열기]와 켜지고 꺼진 것 살피기. 진짜 Tailscale은 열지도 부르지도 않는다
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createTailscaleOpener } from '../../src/main/importFrom/tailscale/open'
import { watchTailscale } from '../../src/main/importFrom/tailscale/watch'
import { tempDir } from '../helpers/temp'
import { fakeCommand } from '../helpers/fake-command'

const posix = { skip: process.platform === 'win32' }

test('정해 둔 자리의 앱만 연다. 앱이 없으면 명령, 설치되지 않았으면 아무것도 없다', posix, async () => {
  const dir = tempDir()
  const app = join(dir, 'Fake.app')
  const cli = join(dir, 'tailscale')
  writeFileSync(app, '')
  fakeCommand(cli, '')
  const opened: string[] = []
  const openPath = async (path: string) => (opened.push(path), '')
  const none = join(dir, 'none')

  const installed = createTailscaleOpener({ openPath, app, paths: [cli] })
  assert.deepEqual(installed.kind(), { kind: 'app' })
  assert.deepEqual(await installed.open(), { ok: true, value: undefined })
  assert.deepEqual(opened, [app])
  const commandOnly = createTailscaleOpener({ openPath, app: null, paths: [cli] })
  assert.deepEqual(commandOnly.kind(), { kind: 'command', command: 'sudo tailscale up' })
  assert.equal((await commandOnly.open()).ok, false)
  assert.deepEqual(createTailscaleOpener({ openPath, app: none, paths: [none] }).kind(), { kind: 'none' })
  assert.equal(opened.length, 1)
  assert.equal((await createTailscaleOpener({ openPath: async () => '실패', app, paths: [] }).open()).ok, false)
})

test('켜지고 꺼질 때만 한 번씩 알린다', async () => {
  let up = false
  let changes = 0
  const stop = watchTailscale(() => up, () => changes++, 5)
  await sleep(30)
  assert.equal(changes, 0)
  up = true
  await sleep(40)
  assert.equal(changes, 1)
  up = false
  await sleep(40)
  assert.equal(changes, 2)
  stop()
  up = true
  await sleep(30)
  assert.equal(changes, 2)
})
