// will-quit에서 막을지와 언제 다시 끌지
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { flushBeforeQuit, type Pending } from '../../src/main/quit/flush'

const run = (...pending: Pending[]) => {
  const seen = { prevented: false, quits: 0 }
  flushBeforeQuit({ preventDefault: () => void (seen.prevented = true) }, pending, () => void seen.quits++)
  return seen
}
const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const pending = (busy: boolean): Pending => ({ busy: () => busy, idle: () => Promise.resolve() })

test('적을 것이 없으면 막지도 다시 끄지도 않는다', async () => {
  const seen = run(pending(false), pending(false))
  await nextTurn()
  assert.deepEqual(seen, { prevented: false, quits: 0 })
})

test('적을 것이 곧바로 끝나도 다시 끄는 것은 이 사건이 끝난 뒤다. 그 전의 quit은 무시된다', async () => {
  const seen = run(pending(false), pending(true))
  assert.equal(seen.prevented, true)
  // 마이크로태스크는 아직 같은 사건이다
  for (let n = 0; n < 20; n++) await Promise.resolve()
  assert.equal(seen.quits, 0)
  await nextTurn()
  assert.equal(seen.quits, 1)
})
