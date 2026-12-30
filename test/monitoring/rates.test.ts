// 앞의 읽기와의 차이. 믿을 수 없으면 값이 없고, 음수·NaN·Infinity는 나오지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { values } from '../../src/main/monitoring/rates'
import type { Sample } from '../../src/main/monitoring/sample'

const gap = { minSec: 0.5, maxSec: 150 }
const first: Sample = {
  time: 100,
  bootId: 'a',
  cpuTicks: { total: 1000, idle: 800, iowait: 50, steal: 10 },
  net: new Map([['eth0', [1000, 2000]]]),
  disk: new Map([['sda', [512, 1024]]]),
  tcp: { out: 100, retrans: 1 },
  memory: { used: 1, total: 2 }
}
const next: Sample = {
  time: 105,
  bootId: 'a',
  cpuTicks: { total: 1500, idle: 1050, iowait: 100, steal: 60 },
  net: new Map([['eth0', [6000, 4000]], ['eth1', [9999, 9999]]]),
  disk: new Map([['sda', [5632, 3584]]]),
  tcp: { out: 300, retrans: 11 },
  memory: { used: 1, total: 2 }
}
const rates = (now: Sample, before: Sample | undefined = first) => {
  const { memory: _, ...rest } = values(now, before, gap)
  return rest
}

test('차이로 비율을 낸다. 새로 생긴 장치는 다음부터', () => {
  assert.deepEqual(rates(next), {
    // 500 중 idle 250, iowait 50
    cpu: { percent: 40, iowait: 10, steal: 10 },
    network: { rxPerSec: 1000, txPerSec: 400 },
    diskIo: { readPerSec: 1024, writePerSec: 512, totalPerSec: 1536 },
    retransPercent: 5
  })
})

test('첫 읽기, 재부팅, 시계가 되돌아감, 너무 짧거나 긴 사이에는 값이 없다(0이 아니다)', () => {
  assert.deepEqual(values(first, undefined, gap), { memory: { used: 1, total: 2 } })
  for (const now of [{ ...next, bootId: 'b' }, { ...next, time: 99 }, { ...next, time: 100.4 }, { ...next, time: 251 }, { ...next, time: undefined }]) {
    assert.deepEqual(rates(now), {}, JSON.stringify([now.bootId, now.time]))
  }
})

test('줄어든 값은 그 값만 버린다', () => {
  assert.equal(rates({ ...next, net: new Map([['eth0', [999, 4000]]]) }).network, undefined)
  assert.equal(rates({ ...next, disk: new Map([['sda', [0, 9999]]]) }).diskIo, undefined)
  assert.equal(rates({ ...next, cpuTicks: { total: 900, idle: 700, iowait: 1, steal: 1 } }).cpu, undefined)
  assert.equal(rates({ ...next, cpuTicks: { total: 1500, idle: 700, iowait: 60, steal: 20 } }).cpu, undefined)
  // iowait이 거꾸로 가도 CPU는 낸다
  assert.deepEqual(rates({ ...next, cpuTicks: { total: 1500, idle: 1050, iowait: 40, steal: 10 } }).cpu, { percent: 50, iowait: 0, steal: 0 })
  assert.equal(rates({ ...next, tcp: { out: 100, retrans: 1 } }).retransPercent, undefined)
  assert.equal(rates({ ...next, tcp: { out: 200, retrans: 0 } }).retransPercent, undefined)
  assert.equal(rates({ ...next, net: new Map([['other', [1, 1]]]) }).network, undefined)
  for (const now of [next, { ...next, cpuTicks: first.cpuTicks }]) {
    for (const n of JSON.stringify(rates(now)).match(/-?\d+(\.\d+)?|null/g) ?? []) assert.ok(n !== 'null' && Number(n) >= 0, n)
  }
})

test('맥: CPU는 첫 읽기부터, 디스크는 합만', () => {
  const before: Sample = { time: 1, diskTotal: new Map([['disk0', 1000]]), cpuPercent: 3 }
  assert.deepEqual(values(before, undefined, gap), { cpu: { percent: 3 } })
  assert.deepEqual(values({ time: 3, diskTotal: new Map([['disk0', 5000]]), cpuPercent: 7 }, before, gap), { cpu: { percent: 7 }, diskIo: { totalPerSec: 2000 } })
})
