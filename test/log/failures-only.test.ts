// 주기 읽기의 실패 기록: 이어지는 것은 처음만, 번갈아 해도 한 시간의 수까지
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { failureLinesPerHour } from '../../src/main/config/files'
import { failuresOnly } from '../../src/main/log/failuresOnly'
import type { CommandEntry } from '../../src/main/log/record'

test('실패와 성공을 번갈아 하는 서버는 서버와 명령마다 한 시간에 정한 줄까지', () => {
  const written: CommandEntry[] = []
  let now = 0
  const log = failuresOnly({ record: (entry) => void written.push(entry) }, () => now)
  const entry = (result: CommandEntry['result'], id = 'a', label = '읽기'): CommandEntry => ({ server: { id, name: 'n' }, requester: 'app', risk: 'read', label, command: 'x', result, ms: 1 })
  const flap = (times: number, id?: string, label?: string): void => {
    for (let i = 0; i < times; i++) {
      log.record(entry('timeout', id, label))
      log.record(entry('ok', id, label))
      now += 5000
    }
  }
  flap(100)
  assert.equal(written.length, failureLinesPerHour)
  // 다른 서버와 다른 명령은 따로
  flap(1, 'b')
  flap(1, 'a', '디스크')
  assert.equal(written.length, failureLinesPerHour + 2)
  now += 3_600_000
  flap(100)
  assert.equal(written.length, failureLinesPerHour * 2 + 2)
})
