// 서버가 일부러 만든 글: 아주 긴 줄과 되풀이에도 앱이 멈칫하지 않고, 이름에 든 표시에 속지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lineMaxChars, readMaxBytes } from '../../src/main/config/monitoring'
import { parseLinuxDisks, parseMacDisks } from '../../src/main/monitoring/parseDisks'
import { parseLinux } from '../../src/main/monitoring/parseLinux'
import { parseMac } from '../../src/main/monitoring/parseMac'
import { wrap } from './samples'

const FULL = readMaxBytes - 400
const fill = (unit: string, length: number): string => unit.repeat(Math.ceil(length / unit.length)).slice(0, length)

const row = '/dev/disk1 9 1 8 1% 1 1 1% /a'
/** size 길이의 나쁜 글 여러 모양 */
function shapesOf(size: number): Record<string, string> {
  /** 상한 바로 아래 길이의 줄 여럿. 긴 줄을 버리는 것에 기대지 않고도 빨라야 한다 */
  const lines = (head: string, unit: string): string => fill(`${head}${fill(unit, lineMaxChars - head.length)}\n`, size)
  const shapes: Record<string, string> = {}
  for (const [name, unit] of Object.entries({ 빈칸: ' ', 숫자: ' 1', 점: '1.', 괄호: ' (', 이름: '/dev/disk1 on x (', 표시: '@@infradesk:begin ', 칸: '@@df ' })) {
    for (const [where, head] of Object.entries({
      df: `@@mount\n@@df\n${row}\nx`,
      mount: '@@mount\n/dev/disk1 on x',
      vm: '@@vm\nAnonymous pages:',
      sysctl: '@@sysctl\nvm.loadavg: {',
      swap: '@@sysctl\nvm.swapusage: total = ',
      net: '@@net\nen0',
      proc: '/proc/meminfo:MemTotal:',
      stat: '/proc/stat:cpu  ',
      fs: 'fs ext4 /'
    })) {
      shapes[`${where} ${name} 한 줄`] = `${head}${fill(unit, size - head.length)}`
      const [last, ...before] = head.split('\n').reverse()
      shapes[`${where} ${name} 여러 줄`] = `${before.reverse().join('\n')}\n${lines(last!, unit)}`
    }
  }
  for (const [name, text] of Object.entries({ 줄바꿈: '\n', 장치: '/dev/disk1 on x\n', 열린괄호: '/dev/disk1 on x (\n', 짧은df: `${row}\nx 1 1 1\n`, 칸: '@@\n', 끝표시: '@@infradesk:end \n' }))
    shapes[name] = `@@mount\n${fill(text, size / 2)}\n@@df\n${fill(text, size / 2)}`
  return shapes
}

/** 잡으려는 것은 길이의 제곱으로 느려지는 것(고치기 전에는 수십 초). 느린 컴퓨터에서도 맞게 시간은 넉넉히 보고, 긴 것은 반 길이와 견준다 */
const CAP_MS = 1_000
const SHORT_MS = 50

test('256KB의 나쁜 글: 어느 파서도 1초를 넘기지 않고, 시간이 길이의 제곱으로 늘지 않는다', () => {
  const full = shapesOf(FULL)
  const half = shapesOf(FULL / 2)
  const took = (parse: (text: string) => unknown, text: string): number => {
    const began = performance.now()
    parse(text)
    return performance.now() - began
  }
  /** 다른 일에 밀린 것을 빼려고 세 번 가운데 가장 짧은 것 */
  const best = (parse: (text: string) => unknown, text: string): number => Math.min(took(parse, text), took(parse, text), took(parse, text))
  for (const [name, text] of Object.entries(full)) {
    const wrapped = wrap(text)
    for (const [parser, parse] of Object.entries({ parseLinux, parseMac, parseLinuxDisks, parseMacDisks })) {
      const once = took(parse, wrapped)
      if (once < SHORT_MS) continue
      const ms = best(parse, wrapped)
      assert.ok(ms < CAP_MS, `${parser} ${name}: ${ms.toFixed(0)}ms`)
      if (ms < SHORT_MS) continue
      // 곧게 늘면 두 배, 제곱이면 네 배
      const less = best(parse, wrap(half[name]!))
      assert.ok(ms < less * 3 + SHORT_MS / 2, `${parser} ${name}: 반 길이 ${less.toFixed(0)}ms, 온 길이 ${ms.toFixed(0)}ms`)
    }
  }
})

test('표시는 한 줄 전체일 때만: 이름에 든 끝 표시와 칸 표시가 뒤의 디스크를 가리지 않는다', () => {
  const linux = parseLinuxDisks(wrap('fs ext4 /a@@infradesk:end 4096 4096 10 5 5 0 0\nfs ext4 /b@@infradesk:begin 4096 4096 10 5 5 0 0\nfs ext4 /c 4096 4096 10 5 5 0 0'))!
  assert.deepEqual(linux.map((d) => d.mount), ['/a@@infradesk:end', '/b@@infradesk:begin', '/c'])
  const mac = parseMacDisks(
    wrap(
      [
        '@@mount',
        '/dev/disk2s1 on /Volumes/x @@infradesk:end (hfs, local)',
        '/dev/disk3s1 on /Volumes/y',
        '@@other (hfs, local, read-only)',
        '/dev/disk4s1 on /Volumes/z (hfs, local)',
        '@@df',
        '/dev/disk2s1 10 5 5 50% 1 1 50% /Volumes/x @@infradesk:end',
        '/dev/disk3s1 10 5 5 50% 1 1 50% /Volumes/y',
        '@@other',
        '/dev/disk4s1 10 5 5 50% 1 1 50% /Volumes/z'
      ].join('\n')
    )
  )!
  // 읽기 전용인 y는 빠지고, 이름의 줄바꿈은 지워진다
  assert.deepEqual(mac.map((d) => d.mount), ['/Volumes/x @@infradesk:end', '/Volumes/z'])
})
