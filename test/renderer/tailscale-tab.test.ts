// Tailscale 탭: 다시 읽어도 고친 것이 남는 것, 보는 동안에만 읽는 것. 가짜 실행 파일만 쓴다
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createTailscaleReader } from '../../src/main/importFrom/tailscale/read'
import { createPoller } from '../../src/renderer/src/features/add-server/poller'
import { afterRead, deviceRows, type TailscaleInputs } from '../../src/renderer/src/features/add-server/tailscaleRows'
import type { TailscaleImportDevice, TailscaleList } from '../../src/shared/models/importFrom'
import { tempDir } from '../helpers/temp'
import { fakeCommand } from '../helpers/fake-command'

const device = (name: string, ip: string, more: Partial<TailscaleImportDevice> = {}): TailscaleImportDevice => ({
  name,
  ip,
  id: `id-${name}`,
  dns: `${name}.tail1.ts.net`,
  owner: 'mine',
  addresses: [ip, `${name}.tail1.ts.net`, name],
  os: 'Linux',
  online: true,
  ssh: false,
  mobile: false,
  ...more
})

const on = (...devices: TailscaleImportDevice[]): TailscaleList => ({ state: 'on', tailnet: 'tail1.ts.net', suggestedUser: 'me', devices })

const empty: TailscaleInputs = { list: null, stale: false, selected: [], picked: false, users: {}, auths: {}, passwords: {}, errors: {}, seen: null }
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
  const next = read(form, on(device('0new', '100.1.1.9'), device('b', '100.1.1.2', { name: 'renamed', online: false }), device('a', '100.1.1.1')))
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

/** 두 기기에 고른 것과 적은 것이 있는 화면 */
function filled(): TailscaleInputs {
  const form = read(empty, on(device('web', '100.1.1.1'), device('db', '100.1.1.2')))
  const both = <T,>(value: T) => ({ '100.1.1.1': value, '100.1.1.2': value })
  return { ...form, picked: true, users: both('root'), auths: both('password'), passwords: both('pw-fake'), errors: both({ user: 'x' }) }
}
const kept = (form: TailscaleInputs) => [form.selected, ...[form.users, form.auths, form.passwords, form.errors].map((record) => Object.keys(record))]
const only = (...ips: string[]) => [ips, ips, ips, ips, ips]

test('같은 IP라도 ID나 전체 이름이 다르면 그 기기의 선택과 입력을 버린다. 다른 기기의 것은 남는다', () => {
  const db = device('db', '100.1.1.2')
  for (const changed of [{ id: 'id-other' }, { id: '' }, { dns: 'evil.tail1.ts.net' }, { dns: '' }]) {
    const next = read(filled(), on(device('web', '100.1.1.1', changed), db))
    assert.deepEqual(kept(next), only('100.1.1.2'), JSON.stringify(changed))
  }
  // 꺼졌다 켜진 사이에 바뀐 것, 못 읽은 것이 낀 것도 안다
  for (const between of [{ state: 'off' }, { state: 'logged-out', approval: false }, { state: 'unreadable' }] as TailscaleList[]) {
    const next = read(read(filled(), between), on(device('web', '100.1.1.1', { id: 'id-other' }), db))
    assert.deepEqual(kept(next), only('100.1.1.2'), between.state)
    assert.deepEqual(kept(read(read(filled(), between), on(device('web', '100.1.1.1'), db))), only('100.1.1.1', '100.1.1.2'), between.state)
  }
})

test('tailnet이 바뀌면 모두 버리고 처음처럼 고른다. 꺼진 사이에 바뀌어도', () => {
  const devices = [device('web', '100.1.1.1'), device('db', '100.1.1.2')]
  const other: TailscaleList = { state: 'on', tailnet: 'tail2.ts.net', suggestedUser: 'me', devices }
  for (const before of [filled(), read(filled(), { state: 'off' }), read(read(filled(), { state: 'unreadable' }), { state: 'off' })]) {
    const next = read({ ...before, selected: [] }, other)
    assert.deepEqual(kept(next), [['100.1.1.1', '100.1.1.2'], [], [], [], []])
    assert.equal(next.picked, false)
  }
})

test('남이 나눠 준 기기와 주인을 모르는 기기는 처음에 고르지 않는다. 나중에 나타나도', () => {
  const mine = device('web', '100.1.1.1')
  const shared = device('box', '100.1.1.2', { owner: 'shared' })
  const unknown = device('pc', '100.1.1.3', { owner: 'unknown', dns: '' })
  const first = read(empty, on(mine))
  assert.deepEqual(read(empty, on(mine, shared, unknown)).selected, ['100.1.1.1'])
  assert.deepEqual(read(first, on(mine, shared, unknown)).selected, ['100.1.1.1'])
  // 사용자가 고른 것은 남는다
  assert.deepEqual(read({ ...read(first, on(mine, shared)), picked: true, selected: ['100.1.1.2'] }, on(mine, shared)).selected, ['100.1.1.2'])
})

test('보이는 동안에만 읽고, 그만두면 프로그램을 더 부르지 않는다. 꺼짐 → 켜짐을 알림으로 바로 읽는다', { skip: process.platform === 'win32' }, async () => {
  const dir = tempDir()
  const file = join(dir, 'tailscale')
  const answer = join(dir, 'answer')
  writeFileSync(answer, '{"BackendState":"Stopped"}')
  fakeCommand(file, `echo x >> '${dir}/calls'\ncat '${answer}'\n`)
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
