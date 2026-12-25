// Tailscale 탭: 다시 읽어도 고친 것이 남는 것, 보는 동안에만 읽는 것. 가짜 실행 파일만 쓴다
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createTailscaleReader } from '../../src/main/importFrom/tailscale/read'
import { createPoller } from '../../src/renderer/src/features/add-server/poller'
import { afterRead, deviceRows, type TailscaleInputs } from '../../src/renderer/src/features/add-server/tailscaleRows'
import type { TailscaleImportDevice, TailscaleList } from '../../src/shared/models/importFrom'
import { tempDir } from '../helpers/temp'

const device = (name: string, ip: string, more: Partial<TailscaleImportDevice> = {}): TailscaleImportDevice => ({
  name,
  ip,
  addresses: [ip, `${name}.tail1.ts.net`, name],
  os: 'Linux',
  online: true,
  ssh: false,
  mobile: false,
  ...more
})

const on = (...devices: TailscaleImportDevice[]): TailscaleList => ({ state: 'on', tailnet: 'tail1.ts.net', suggestedUser: 'me', devices })

const empty: TailscaleInputs = { list: null, stale: false, selected: [], picked: false, users: {}, auths: {}, passwords: {}, errors: {} }
const read = (form: TailscaleInputs, next: TailscaleList): TailscaleInputs => ({ ...form, ...afterRead(form, next, []) })

test('처음에는 켜져 있고 추가할 수 있는 것을 고른다. 이미 추가됨은 IP와 MagicDNS 이름, 포트 22', () => {
  const devices = [device('web', '100.1.1.1'), device('db', '100.1.1.2'), device('old', '100.1.1.3', { online: false }), device('full', '100.1.1.4')]
  const saved = [
    { name: 'a', host: 'DB', port: 22 },
    { name: 'b', host: 'full.tail1.ts.net.', port: 22 },
    { name: 'web', host: '100.1.1.1', port: 2222 }
  ]
  assert.deepEqual(
    deviceRows(devices, saved).map((r) => [r.name, r.state]),
    [['web 2', 'addable'], ['db', 'added'], ['old', 'addable'], ['full', 'added']]
  )
  assert.deepEqual(read(empty, on(...devices)).selected, ['100.1.1.1', '100.1.1.2', '100.1.1.4'])
})

test('다시 읽어도 고친 것은 그대로. 없어진 기기만 빠지고 순서를 지킨다. 이름이 바뀌어도 IP로 안다', () => {
  let form = read(empty, on(device('a', '100.1.1.1'), device('b', '100.1.1.2'), device('c', '100.1.1.3')))
  form = {
    ...form,
    picked: true,
    selected: ['100.1.1.2', '100.1.1.3'],
    users: { '100.1.1.2': 'root', '100.1.1.3': 'x' },
    passwords: { '100.1.1.2': 'secret' },
    auths: { '100.1.1.2': 'password' }
  }
  const next = read(form, on(device('0new', '100.1.1.9'), device('renamed', '100.1.1.2', { online: false }), device('a', '100.1.1.1')))
  assert.deepEqual(next.selected, ['100.1.1.2'])
  assert.deepEqual([next.users, next.passwords, next.auths], [{ '100.1.1.2': 'root' }, { '100.1.1.2': 'secret' }, { '100.1.1.2': 'password' }])
  assert.ok(next.list?.state === 'on')
  assert.deepEqual(next.list.devices.map((d) => d.name), ['a', 'renamed', '0new'])
})

test('한 번 못 읽으면 앞의 목록을 두고, 꺼졌다 켜져도 입력은 남는다', () => {
  const list = on(device('a', '100.1.1.1'))
  const form = { ...read(empty, list), picked: true, selected: [], users: { '100.1.1.1': 'root' } }
  const failed = read(form, { state: 'unreadable' })
  assert.deepEqual([failed.stale, failed.list?.state], [true, 'on'])
  const off = read(failed, { state: 'off' })
  assert.deepEqual([off.list?.state, off.stale], ['off', false])
  const back = read(off, list)
  assert.deepEqual([back.list?.state, back.users, back.selected], ['on', { '100.1.1.1': 'root' }, []])
})

test('보이는 동안에만 읽고, 그만두면 프로그램을 더 부르지 않는다. 꺼짐 → 켜짐을 알림으로 바로 읽는다', { skip: process.platform === 'win32' }, async () => {
  const dir = tempDir()
  const file = join(dir, 'tailscale')
  const answer = join(dir, 'answer')
  writeFileSync(answer, '{"BackendState":"Stopped"}')
  writeFileSync(file, `#!/bin/sh\necho x >> '${dir}/calls'\ncat '${answer}'\n`)
  chmodSync(file, 0o755)
  const calls = (): number => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').length : 0)
  const reader = createTailscaleReader({ paths: [file], env: {}, localUser: 'me' })
  const until = async (what: () => boolean): Promise<void> => {
    for (let i = 0; i < 500 && !what(); i++) await sleep(20)
    assert.ok(what())
  }

  let visible = true
  let again = (): void => {}
  let listening = false
  const got: string[] = []
  const poller = createPoller<TailscaleList>({
    read: () => reader(),
    got: (list) => got.push(list.state),
    everyMs: 30,
    visible: () => visible,
    subscribe(cb) {
      again = cb
      listening = true
      return () => (listening = false)
    }
  })
  await until(() => calls() >= 3)

  visible = false
  await sleep(300)
  const hidden = calls()
  await sleep(300)
  assert.equal(calls(), hidden)

  writeFileSync(answer, '{"BackendState":"Running"}')
  visible = true
  again()
  await until(() => got.at(-1) === 'on')

  poller.stop()
  await sleep(300)
  const stopped = calls()
  again()
  await sleep(300)
  assert.equal(calls(), stopped)
  assert.equal(listening, false)
})

test('읽는 사이에 온 알림은 버리지 않고 끝난 뒤 한 번 더. 동시에 둘은 돌지 않는다', async () => {
  let running = 0
  let most = 0
  let count = 0
  const release: (() => void)[] = []
  let again = (): void => {}
  const poller = createPoller<number>({
    read: () =>
      new Promise((resolve) => {
        most = Math.max(most, ++running)
        release.push(() => {
          running--
          resolve(++count)
        })
      }),
    got: () => {},
    visible: () => true,
    subscribe: (cb) => ((again = cb), () => {})
  })
  again()
  again()
  release.shift()!()
  await sleep(5)
  release.shift()!()
  await sleep(5)
  assert.deepEqual([count, most, release.length], [2, 1, 0])
  poller.stop()
})
