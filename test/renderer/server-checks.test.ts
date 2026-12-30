// "확인할 것"의 글
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkLine, checkTip } from '../../src/renderer/src/features/checks/text'
import type { ServerCheck } from '../../src/shared/models/overview'

const GB = 1024 ** 3
const line = (check: Omit<ServerCheck, 'since'>): string => checkLine({ ...check, since: 0 })

test('무엇이 문제인지 글만으로 안다', () => {
  assert.equal(line({ kind: 'cpu', percent: 96 }), 'CPU를 많이 쓰고 있어요 · 5분 평균 96%')
  assert.equal(line({ kind: 'steal', percent: 23 }), '서버를 빌려준 쪽에서 CPU를 덜 주고 있어요 · 다른 이용자가 쓴 몫 23%')
  assert.equal(line({ kind: 'iowait', percent: 41 }), '디스크가 느려서 기다리고 있어요 · 41%')
  assert.equal(line({ kind: 'memory', percent: 93 }), '메모리가 거의 찼어요 · 93%')
  assert.equal(line({ kind: 'memory', percent: 93, swap: 1.2 * GB }), '메모리가 거의 찼어요 · 93% · 스왑 1.2 GB')
  assert.equal(line({ kind: 'disk', mount: '/data', free: 3.2 * GB, percent: 92 }), '/data에 3.2 GB 남았어요 · 92%')
  assert.equal(
    line({ kind: 'disk', mount: '/data', free: 3.2 * GB, percent: 92, fullInDays: 3, bytesPerDay: 1.1 * GB }),
    '/data에 3.2 GB 남았어요 · 92% · 약 3일 뒤 가득 차요, 하루 1.1 GB씩'
  )
  assert.equal(line({ kind: 'inode', mount: '/data', percent: 95 }), '/data에 만들 수 있는 파일 수가 거의 찼어요 · 95%')
  assert.equal(line({ kind: 'growth', mount: '/data', fullInDays: 5, bytesPerDay: 1.1 * GB }), '/data가 약 5일 뒤 가득 차요 · 하루 1.1 GB씩')
  assert.equal(line({ kind: 'slow', usualMs: 32, nowMs: 180 }), '인터넷이 평소보다 느려요 · 평소 32 ms, 지금 180 ms')
  assert.equal(line({ kind: 'loss', percent: 6.2 }), '보낸 데이터가 자꾸 다시 보내져요 · 6.2%')
  assert.equal(line({ kind: 'drops', count: 3 }), '최근 1시간에 3번 끊겼어요')
})

test('여러 서버가 같이 그러면 끝에 덧붙인다', () => {
  assert.equal(line({ kind: 'drops', count: 3, shared: true }), '최근 1시간에 3번 끊겼어요 · 여러 서버의 연결이 같이 나빠요. 이 컴퓨터의 인터넷일 수 있어요')
  assert.equal(line({ kind: 'loss', percent: 6.2, shared: true }), '보낸 데이터가 자꾸 다시 보내져요 · 6.2% · 여러 서버의 연결이 같이 나빠요. 이 컴퓨터의 인터넷일 수 있어요')
})

test('말풍선은 심한 것 다섯 줄까지. 긴 마운트 이름은 가운데를 줄인다', () => {
  const disks = Array.from({ length: 32 }, (_, i): ServerCheck => ({ kind: 'disk', mount: `/m${i}`, free: GB, percent: 99, since: 0 }))
  assert.equal(checkTip(disks.slice(0, 5)).split('\n').length, 5)
  const lines = checkTip(disks).split('\n')
  assert.deepEqual([lines.length, lines[0], lines[5]], [6, checkLine(disks[0]!), '외 27개'])
  const long = line({ kind: 'inode', mount: `/mnt/${'a'.repeat(200)}/끝`, percent: 95 })
  const mount = long.slice(0, long.indexOf('에 '))
  assert.equal([...mount].length, 40)
  assert.ok(mount.startsWith('/mnt/') && mount.includes('…') && mount.endsWith('/끝'), mount)
})

test('선을 낮춰서 켜진 메모리는 "거의 찼어요"라고 하지 않고, 끊김에는 끊긴 때를 적는다', () => {
  assert.equal(line({ kind: 'memory', percent: 72 }), '메모리를 많이 쓰고 있어요 · 72%')
  assert.equal(line({ kind: 'memory', percent: 90 }), '메모리가 거의 찼어요 · 90%')
  const at = (minute: number): number => new Date().setHours(16, minute, 0, 0)
  assert.equal(line({ kind: 'drops', count: 3, times: [at(2), at(20), at(41)] }), '최근 1시간에 3번 끊겼어요 · 16:02 · 16:20 · 16:41')
})
