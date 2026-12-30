// 끊긴 뒤 늦게 끝나는 채널은, 그 사이에 다시 돌린 전송을 멈추지 않는다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { createPart } from '../../src/main/localFiles/partFile'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { boxed } from './setup'
import { stops } from './stuck'

const MB = 1024 * 1024

test('끊긴 직후에 이어 한 줄은 늦게 끝난 채널이 다시 멈추지 않는다', { skip: skipBoxed, timeout: 150_000 }, async (t) => {
  let made = 0
  let release = (): void => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  // 둘째 파일의 일은 놓아 줄 때까지 끝나지 않아, 그 채널이 늦게 끝난다
  const makePart: typeof createPart = async (...args) => {
    if (++made === 2) await held
    return createPart(...args)
  }
  const s = await boxed(t, { makePart, filesPerServer: 2, idleMs: () => 60_000 }, { slow: { downRate: 4 * MB } })
  for (const name of ['a', 'b']) writeFileSync(s.at(name), randomBytes(6 * MB))
  const look = ok(await s.transfers.look(s.id, [s.at('a'), s.at('b')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  // 두 채널 가운데 어느 쪽이 먼저인지는 정해져 있지 않다. 붙들리지 않고 받고 있는 줄을 본다
  const going = () => s.transfers.list().find((one) => one.bytesDone > 2 * MB)
  await until(() => made === 2 && going() !== undefined, '둘 다 잡힘', 20_000)
  const first = going()!.id
  const line = () => s.transfers.list().find((one) => one.id === first)!
  s.proxy!.cut()
  await stops(() => line().state === 'paused', '멈춤')
  s.transfers.resume(first)
  release()
  await until(() => line().state === 'done', `끝(${line().state})`, 20_000)
  assert.equal(made >= 3, true)
})
